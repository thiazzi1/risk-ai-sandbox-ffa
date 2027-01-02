"""Copy a Seer, check the copy, then improve it by playing itself and a skill-weighted lineup.

  python train.py copy   --out runs/x                 learn from recorded games (data/*.bin)
  python train.py match  --out runs/x                 is the copy as strong as Seer? If not, correct it on its own games
  python train.py league --out runs/x --rounds 60     self-improvement
  python train.py test   --out runs/x --net best.pt   test against the bots it never trained against
Every stage picks up where it stopped if it is run again. Settings are in config.json.
"""
import argparse, copy as cp, glob, json, math, os, queue, random, struct, subprocess, sys, threading, time
import numpy as np, torch, torch.nn.functional as F
import net as M

HERE = os.path.dirname(os.path.abspath(__file__)); REC = 880
ap = argparse.ArgumentParser(); ap.add_argument('stage'); ap.add_argument('--out', default='runs/ffa1'); ap.add_argument('--config', default=HERE + '/config.json')
ap.add_argument('--rounds', type=int); ap.add_argument('--net', default='best.pt'); ap.add_argument('--set', nargs='*', default=[], help='key=value overrides'); A = ap.parse_args()
C = json.load(open(A.config))
for kv in A.set: k, v = kv.split('=', 1); assert k in C, k; C[k] = type(C[k])(json.loads(v)) if not isinstance(C[k], str) else v
OUT = A.out; os.makedirs(OUT, exist_ok=True); DEV = 'cuda' if torch.cuda.is_available() else 'cpu'
META = json.load(open(HERE + '/meta.json')); L = META['L']; assert META['REC'] == REC
torch.manual_seed(C['seed']); random.seed(C['seed']); np.random.seed(C['seed'])
torch.set_num_threads(min(4, max(1, int(os.environ.get('CORES') or os.cpu_count() or 4))))
if DEV == 'cuda': torch.backends.cuda.matmul.allow_tf32 = True
amp = lambda: torch.autocast('cuda', dtype=torch.bfloat16, enabled=DEV == 'cuda')


def log(*a):
    s = time.strftime('%H:%M:%S ') + ' '.join(str(x) for x in a); print(s, flush=True); open(OUT + '/log.txt', 'a').write(s + '\n')


def state(k=None, v=None):
    f = OUT + '/state.json'; d = json.load(open(f)) if os.path.exists(f) else {}
    if v is not None: d[k] = v; json.dump(d, open(f + '.tmp', 'w'), indent=1); os.replace(f + '.tmp', f)
    return d if k is None else d.get(k)


TEMPERS = list(json.load(open(HERE + '/tempers.json')))
BOTS = [b['key'] for b in json.load(open(C['repo'] + '/bots.json'))['bots'] if not b['key'].startswith('alpha')] + TEMPERS
EXPERT = C['expert']; assert EXPERT in BOTS, EXPERT
HOLD = C['holdout']; POOL = C['pool']; assert EXPERT in POOL and HOLD and not set(HOLD) & set(POOL) and set(HOLD + POOL + C['strong']) <= set(BOTS), 'check pool, holdout and strong in config.json'
DIPS = [b for b in POOL if b == EXPERT or b in TEMPERS]                                  # the diplomatic players: Seer 7 and its tempers
STATS = ['turns', 'passive', 'breaks', 'suffered', 'answered', 'held', 'rolls', 'stack']


# ---------- game workers ----------
class Host:
    """Runs env.js processes and answers their questions in batches. nets[i] plays every seat called net:i."""

    def __init__(s, workers=None):
        s.n = workers or C['workers'] or max(1, int(os.environ.get('CORES') or os.cpu_count() or 4) - 3); s.q = queue.Queue()
        env = dict(os.environ, STARTS=os.path.abspath(C['starts']), MIN_IN=str(C['min_in']))
        s.p = [subprocess.Popen(['node', HERE + '/env.js', 'serve', C['repo']], stdin=subprocess.PIPE, stdout=subprocess.PIPE, env=env, bufsize=1 << 20) for _ in range(s.n)]
        for i in range(s.n): threading.Thread(target=s._read, args=(i,), daemon=True).start()

    def _read(s, i):
        f = s.p[i].stdout
        while True:
            h = f.read(4)
            if len(h) < 4: s.q.put((i, None)); return
            n = struct.unpack('<i', h)[0]; s.q.put((i, n if n < 0 else np.frombuffer(f.read(n * REC * 2), dtype=np.int16).reshape(n, REC)))

    @torch.no_grad()
    def play(s, jobs, nets, greedy=False, keep=False, **common):
        """jobs: [{seats, seed, ...}]. Returns {game: end record} and, with keep, the learner's (net:0) decisions."""
        for i, j in enumerate(jobs): j['id'] = i
        order = sorted(jobs, key=lambda j: -sum(1 for x in j['seats'] if x.startswith('net') or x.startswith('seer'))); parts = [order[i::s.n] for i in range(s.n)]
        sh = common.pop('shadow_out', None)
        for i, p in enumerate(s.p):
            m = dict(jobs=parts[i], common=dict(maxRounds=C['max_rounds'], finish=C['finish'], **common), concurrency=C['concurrency'])
            if sh: m['shadowOut'] = f'{os.path.abspath(sh)}.{i}.bin'
            b = json.dumps(m).encode(); p.stdin.write(struct.pack('<i', len(b)) + b); p.stdin.flush()
        for x in nets: x.eval()
        left, ends, buf = s.n, {}, []
        while left:
            got = [s.q.get()]
            while True:
                try: got.append(s.q.get_nowait())
                except queue.Empty: break
            asks = []
            for i, r in got:
                if r is None: raise RuntimeError(f'game worker {i} died; its error is above')
                if isinstance(r, int): left -= 1; continue
                e = r[:, L['kind']] == M.END
                for x in r[e]: ends[int(x[L['game']])] = x
                r = r[~e]
                if len(r): asks.append((i, r))
            if not asks: continue
            R, act, lp, val, pol = s.answer(asks, nets, greedy); o = 0
            for i, r in asks: s.p[i].stdin.write(act[o:o + len(r)].tobytes()); s.p[i].stdin.flush(); o += len(r)
            if keep: m = pol == 0; buf.append((R[m], act[m], lp[m], val[m]))
        assert len(ends) == len(jobs), (len(ends), len(jobs))
        return ends, ([np.concatenate(x) for x in zip(*buf)] if keep else None)

    @torch.no_grad()
    def answer(s, asks, nets, greedy):
        R = np.concatenate([r for _, r in asks]); act = np.zeros((len(R), 3), np.int16); lp = np.zeros(len(R), np.float32); val = np.zeros(len(R), np.float32); pol = R[:, L['pol']]
        for k in np.unique(pol):
            ix = np.nonzero(pol == k)[0]; net = nets[int(k)]
            for c in range(0, len(ix), 4096):
                j = ix[c:c + 4096]
                with amp(): a, l, v = net.act(torch.from_numpy(R[j]).to(DEV), greedy)
                out = torch.cat([a.float(), l.float()[:, None], v.float()[:, None]], 1).cpu().numpy(); act[j] = out[:, :3]; lp[j] = out[:, 3]; val[j] = out[:, 4]
        f = R[:, L['force']] == 1; act[f] = R[f, L['la']:L['la'] + 3]                     # a certain win: the finisher's move, not the net's
        return R, act, lp, val, pol

    def close(s):
        for p in s.p: p.kill()


class Stream(Host):
    """Training games that never stop: when one ends, the next starts in its place. A round is the next `games` games to finish, so no round waits
    for its slowest game. Games under way carry over; each move keeps the odds it was really played with, which is what the learning step needs."""

    def start(s, new_job):
        s.new_job, s.live, s.count, s.left, s.ends = new_job, {}, 0, [], {}
        for p in s.p:
            b = json.dumps(dict(stream=True, jobs=[s.job() for _ in range(C['concurrency'])], common=dict(maxRounds=C['max_rounds'], finish=C['finish']), concurrency=C['concurrency'])).encode(); p.stdin.write(struct.pack('<i', len(b)) + b); p.stdin.flush()

    def job(s):
        while True:
            s.count += 1; i = s.count % 32000
            if i not in s.live: break
        j = s.new_job(); j['id'] = i; s.live[i] = j; return j

    def collect(s, games, nets):
        done, buf = [], s.left; idle = size = cycles = 0
        for x in set(nets.values()): x.eval()
        while len(done) < games:
            t = time.time(); got = [s.q.get()]; idle += time.time() - t
            while True:
                try: got.append(s.q.get_nowait())
                except queue.Empty: break
            asks, new = [], {}
            for i, r in got:
                if r is None: raise RuntimeError(f'game worker {i} died; its error is above')
                e = r[:, L['kind']] == M.END; new[i] = []
                for x in r[e]: g = int(x[L['game']]); done.append((g, x, s.live.pop(g))); new[i].append(s.job())
                asks.append((i, r[~e]))
            R, act, lp, val, pol = s.answer(asks, nets, False); o = 0; cycles += 1; size += len(R)
            for i, r in asks:
                b = json.dumps(new[i]).encode() if new[i] else b''; s.p[i].stdin.write(struct.pack('<i', len(b)) + b + act[o:o + len(r)].tobytes()); s.p[i].stdin.flush(); o += len(r)
            m = pol == 0; buf.append((R[m], act[m], lp[m], val[m]))
        d = [np.concatenate(x) for x in zip(*buf)]; fin = np.zeros(32768, bool); fin[[g for g, _, _ in done]] = True
        # learn only from finished games; moves of games still running wait for their result
        k = fin[d[0][:, L['game']]]; s.left = [tuple(x[~k] for x in d)]
        return done, [x[k] for x in d], dict(idle=idle, batch=size / max(1, cycles), cycles=cycles)


def table_jobs(mine, other, games, seed, table):
    rng = random.Random(seed); jobs = []
    for g in range(games // 2 if table == 'trio' else games):
        s0 = rng.randrange(1 << 30)
        if table == 'trio':
            s = [mine] * 3 + [other] * 3; rng.shuffle(s); jobs += [dict(seats=s, seed=s0), dict(seats=[other if x == mine else mine for x in s], seed=s0)]
        else: s = rng.sample(other, min(5, len(other))); s += [rng.choice(other) for _ in range(5 - len(s))]; s.insert(g % 6, mine); jobs.append(dict(seats=s, seed=s0))
    return jobs


def duels(host, tests, nets, talk=False):
    """Several tests at once, so they share the wait for the longest games. tests: [(mine, other, games, seed, table)].
    trio: 3 of mine against 3 of other, each board played both ways round. solo: 1 of mine against 5 drawn from the list `other`.
    Returns for each: mine's share of the wins, its margin, and the number of stalemates (which count as half in a trio, as not winning in a solo)."""
    parts = [table_jobs(*t) for t in tests]; jobs = [j for p in parts for j in p]; conc = C['concurrency']; C['concurrency'] = C['test_concurrency']
    ends, _ = host.play(jobs, nets, greedy=True); C['concurrency'] = conc; res, o = [], 0
    for (mine, other, _, _, table), p in zip(tests, parts):
        if talk:
            E = {i: ends[o + i] for i in range(len(p))}; Z = {i: j['seats'] for i, j in enumerate(p)}; log(f'  {table}: {mine}: {say(habits(E, Z, mine))}')
            for b in ([other] if isinstance(other, str) else other): log(f'  {table}: {b}: {say(habits(E, Z, b))}')
        x = []; st = 0
        for j in p: w = int(ends[o][L['win']]); o += 1; st += w < 0; x.append(0.5 if w < 0 and table == 'trio' else float(w >= 0 and j['seats'][w] == mine))
        x = np.array(x); x = x.reshape(-1, 2).mean(1) if table == 'trio' else x; res.append((float(x.mean()), float(1.96 * x.std() / math.sqrt(len(x))), st))
    return res


# ---------- copying ----------
def load_bins(fs):
    r = np.concatenate([np.fromfile(f, dtype=np.int16).reshape(-1, REC) for f in fs]); assert (r[:, L['win']] > -9).all(); return r


def win_loss(net, r, v):
    w = r[:, L['win']].long(); k = (w != -2).float(); return F.nll_loss(v, net.winner_target(r, w), reduction='none') * k, k.sum()


def fit(net, data, val, epochs, tag, lr):
    opt = torch.optim.AdamW(net.parameters(), lr=lr, weight_decay=1e-4); B = C['copy_batch']; steps = max(1, len(data) // B) * epochs; k = 0; best = (1e9, None)
    for ep in range(epochs):
        net.train(); pm = np.random.permutation(len(data)); t0 = time.time(); tot = 0
        for i in range(0, max(1, len(data) - B + 1), B):
            for g in opt.param_groups: g['lr'] = lr * min(1, (k + 1) / 200) * (0.5 + 0.5 * math.cos(math.pi * k / steps))
            r = torch.from_numpy(data[np.sort(pm[i:i + B])]).to(DEV)
            with amp(): lp, _, v = net.evaluate(r, r[:, L['la']:L['la'] + 3])
            wl, k1 = win_loss(net, r, v); loss = -lp.mean() + C['copy_value'] * wl.sum() / k1.clamp(min=1)
            opt.zero_grad(); loss.backward(); torch.nn.utils.clip_grad_norm_(net.parameters(), 1.0); opt.step(); k += 1; tot += loss.item()
        net.eval(); s = np.zeros((5, 3)); vl = 0; vn = 0
        with torch.no_grad():
            for i in range(0, len(val), B):
                r = torch.from_numpy(val[i:i + B]).to(DEV); lab = r[:, L['la']:L['la'] + 3].long()
                with amp(): lp, _, v = net.evaluate(r, lab); a, _, _ = net.act(r, True)
                wl, k1 = win_loss(net, r, v); vl += wl.sum().item(); vn += k1.item(); kd = r[:, L['kind']]
                same = (a[:, 0] == lab[:, 0]) & ((kd == M.TRADE) | (kd == M.MOVEIN) | (kd == M.DEPLOY) | (a[:, 0] < 0) | (a[:, 1] == lab[:, 1]))
                for q in range(5): m = kd == q; s[q] += [m.sum().item(), same[m].sum().item(), -lp[m].sum().item()]
        nll = s[:, 2].sum() / s[:, 0].sum(); vl = vl / max(1, vn); score = nll + C['copy_value'] * vl
        log(f'{tag} epoch {ep + 1}/{epochs} train {tot / max(1, len(data) // B):.3f} held-back {nll:.3f} win-loss {vl:.3f} | match ' + ' '.join(f'{n} {100 * x[1] / max(1, x[0]):.1f}%' for n, x in zip(M.KINDS, s)), f'{time.time() - t0:.0f}s')
        M.save(net, f'{OUT}/{tag}_pass{ep + 1}.pt')
        if score < best[0]: best = (score, cp.deepcopy(net.state_dict()))
    net.load_state_dict(best[1]); return net


def split(r):
    """Hold back whole games: the last 5% of each block of records, and at least one game."""
    cut = np.r_[0, np.nonzero(np.diff(r[:, L['game']]))[0] + 1]                  # where each game starts
    c = int(cut[max(1, len(cut) - max(1, round(len(cut) * 0.05)))]) if len(cut) > 1 else len(r)
    return r[:c], r[c:]


def table(fs):
    a, b = [], []
    for f in fs:
        if os.path.getsize(f): m = np.memmap(f, dtype=np.int16, mode='r').reshape(-1, REC); assert (m[:, L['win']] > -9).all(); x, y = split(m); a.append(x); b.append(np.array(y))
    tr = np.empty((sum(map(len, a)), REC), np.int16); o = 0
    for x in a: tr[o:o + len(x)] = x; o += len(x)
    return tr, np.concatenate(b)


def stage_copy():
    if os.path.exists(OUT + '/copy.pt'): return log('copy: already done')
    fs = sorted(glob.glob(C['data'] + '/*.bin')); assert fs, 'no recorded games in ' + C['data']
    tr, va = table(fs)
    n = M.Net(META, C['H'], C['D'], C['layers']).to(DEV); log(f'copy {EXPERT}: {len(tr):,} decisions, {len(va):,} held back, {sum(x.numel() for x in n.parameters()):,} weights, on {DEV}')
    M.save(fit(n, tr, va, C['copy_epochs'], 'copy', C['copy_lr']), OUT + '/copy.pt')


def stage_match():
    """Rule fixed in advance: matched when the copy wins at least match_at of a 3-against-3 duel. Otherwise it plays its own games,
    Seer says what it would have done in each spot (from a private copy of the board), and the copy trains on that too."""
    if state('match'): return log('match: already done', state('match'))
    host = Host(); cur = OUT + '/copy.pt'; extra = state('extra') or []; first = len(extra)
    for t in range(first, C['fix_rounds'] + 1):
        if t: cur = f'{OUT}/copy_fix{t}.pt'
        n, _ = M.load(cur, META, DEV); (sh, ci, st), = duels(host, [('net:0', EXPERT, C['match_games'], 11, 'trio')], [n]); log(f'match: {os.path.basename(cur)} wins {100 * sh:.1f}% (±{100 * ci:.1f}) of 3v3 duels with {EXPERT}, {st} stalemates')
        last = state('match_best'); gain = sh - last[0] if last and t else 1
        if t == 0 or sh > last[0]: state('match_best', [sh, cur])
        if sh >= C['match_at'] or t == C['fix_rounds']: break
        if gain < C['fix_worth'] and max(sh, last[0]) >= C['match_floor']: log(f'match: the last correction gained only {100 * gain:.1f} points, so self-improvement takes over'); break
        log(f'match: correction round {t + 1}, {C["fix_games"]} games'); rng = random.Random(100 + t); jobs = []; pool = POOL
        for g in range(C['fix_games']): k = rng.randint(1, 4); s = ['net:0'] * k + [rng.choice([EXPERT] + pool) for _ in range(6 - k)]; rng.shuffle(s); jobs.append(dict(seats=s, seed=rng.randrange(1 << 30)))
        out = f'{OUT}/fix{t + 1}'; host.play(jobs, [n], shadow=EXPERT, shadow_out=out); new = sorted(glob.glob(out + '.*.bin')); extra.append(new)
        old = sorted(glob.glob(C['data'] + '/*.bin'))
        n = fit(n, *table(old + sum(extra, [])), C['fix_epochs'], f'fix{t + 1}', C['copy_lr'] / 3); M.save(n, f'{OUT}/copy_fix{t + 1}.pt'); state('extra', extra)
    sh, cur = state('match_best'); n, _ = M.load(cur, META, DEV); M.save(n, OUT + '/start.pt'); host.close(); state('match', dict(share=round(sh, 4), net=cur, matched=sh >= C['match_at']))
    if sh >= C['match_at']: log('match: PASSED, starting the league from', cur)
    elif sh >= C['match_floor']: log(f'match: NOT matched ({100 * sh:.1f}%), but close enough for self-improvement to carry on')
    else: log(f'match: FAILED at {100 * sh:.1f}%. Stopping here rather than spending on a weak start.')


# ---------- self-improvement ----------
def weights(rate, bots):
    """Skill-weighted lineup: the more often a bot wins at the learner's table, the more often it is picked. Everyone keeps a small share."""
    d = np.array([rate[b] ** C['skill_power'] for b in bots]); d = d / d.sum(); w = C['floor'] / len(bots) + (1 - C['floor']) * d
    kin = np.array([b.startswith(('seer', 's3_')) for b in bots]); k = w[kin].sum(); cap = C['kin_cap']                     # Seer and its relatives think alike: keep room for other styles
    if k > cap and not kin.all(): w = np.where(kin, w * cap / k, w * (1 - cap) / (1 - k))
    return w


def make_job(rng, w, bots, past, nstarts):
    """past: the numbers of the earlier versions in use. Most tables are mostly diplomatic, like a human one at a decent level."""
    old = lambda: f'net:{rng.choice(past)}'; dip = lambda: rng.choice(DIPS)
    if rng.random() < C['self_share']:                  # itself, with earlier versions and diplomatic players in the other seats
        k = 6 if rng.random() < C['pure_self'] else rng.randint(2, 4); s = ['net:0'] * k + [old() if rng.random() < 0.5 else dip() for _ in range(6 - k)]
    else: k = rng.randint(1, 2); s = ['net:0'] * k + [dip() if rng.random() < C['dip_share'] else rng.choices(bots, weights=w)[0] for _ in range(6 - k)]
    rng.shuffle(s); j = dict(seats=s, seed=rng.randrange(1 << 30))
    if nstarts and rng.random() < C['start_share']: j['startIdx'] = rng.randrange(nstarts)                          # begin from a mid-game position
    return j


def habits(ends, seats, who):
    """How a kind of player behaves over these games: compare the net with Seer 7 to see whether it still plays like it."""
    t = np.zeros(8)
    for g, x in ends.items():
        for q in range(6):
            if seats[g][q] == who: t += x[L['hit'] + q * 8:L['hit'] + q * 8 + 8]
    d = dict(zip(STATS, t)); n = max(1, d['turns'])
    return dict(passive=100 * d['passive'] / n, breaks=100 * d['breaks'] / n, answered=100 * d['answered'] / max(1, d['suffered']), held=100 * d['held'] / n, rolls=d['rolls'] / n, stack=d['stack'] / n)


say = lambda h: f"no attack on {h['passive']:.0f}% of turns, holds a bonus on {h['held']:.0f}%, needless bonus breaks {h['breaks']:.1f} per 100 turns, answers {h['answered']:.0f}% of those done to it, {h['rolls']:.2f} slow rolls a turn, biggest stack {h['stack']:.0f}% of its troops"


def advantages(R, val, ends, jobs):
    """Credit for each decision, per seat per game. A win is worth a little less for every round it takes (discount), so a faster win is better:
    at round 200 it is worth half a win at round 1. Anything else, stalemates included, is worth 0.
    worth = what a win at the end of this game was worth, seen from the round of each decision."""
    key = R[:, L['game']].astype(np.int64) * 6 + R[:, L['seat']]; order = np.argsort(key, kind='stable'); adv = np.zeros(len(R), np.float32); win = np.zeros(len(R), np.int64); worth = np.ones(len(R), np.float32)
    k = key[order]; cut = np.r_[0, np.nonzero(np.diff(k))[0] + 1, len(k)]; lam, gam, rd = C['lam'], C['discount'], R[:, L['round']].astype(int)
    for a, b in zip(cut[:-1], cut[1:]):
        ix = order[a:b]; g, s = divmod(int(k[a]), 6); w, last = int(ends[g][L['win']]), int(ends[g][L['round']]); win[ix] = w; worth[ix] = gam ** (last - rd[ix]); nxt, acc, then = float(w == s), 0.0, last
        for i in ix[::-1]: y = gam ** (then - rd[i]); acc = y * nxt - val[i] + lam * y * acc; adv[i] = acc; nxt = val[i]; then = rd[i]
    return adv, win, worth


def ppo(net, opt, R, act, lp, adv, win, worth, anchor, pull):
    """Moves the finisher took (a certain win) weren't the net's own choice, so they can't be judged like its other moves. It copies them instead."""
    own = R[:, L['force']] != 1; adv = (adv - adv[own].mean()) / (adv[own].std() + 1e-6); B = C['batch']; net.train(); st = []; kl0 = None; T = lambda x, i: torch.from_numpy(x[i]).to(DEV); stop = False; ep = 0
    for ep in range(C['epochs']):
        pm = np.random.permutation(len(R))
        for i in range(0, max(1, len(R) - B + 1), B):
            j = np.sort(pm[i:i + B]); r = T(R, j)
            with amp():
                with torch.no_grad(): ref = anchor(r)[1]
                l, e, v, far = net.evaluate(r, T(act, j), ref)
            d = l - T(lp, j); ra = d.clamp(-10, 10).exp(); a = T(adv, j); k = (r[:, L['force']] != 1).float(); nk = k.sum().clamp(min=1); pg = -(torch.min(ra * a, ra.clamp(1 - C['clip'], 1 + C['clip']) * a) * k).sum() / nk; copy = -(l * (1 - k)).sum() / len(r); wt = T(worth, j); vl = -(wt * v.gather(1, net.winner_target(r, T(win, j))[:, None])[:, 0] + (1 - wt) * v[:, -1]).mean()      # the value guess is the discounted worth
            loss = pg + C['value_weight'] * vl - C['entropy'] * (e * k).sum() / nk + C['copy_finish'] * copy + pull * (far * k).sum() / nk; opt.zero_grad(); loss.backward(); gn = torch.nn.utils.clip_grad_norm_(net.parameters(), C['grad_clip']); opt.step()
            # capped per move, so one wild move can't end the learning step
            dc = d.clamp(-1, 1); kl = ((dc.exp() - 1 - dc) * k).sum().item() / nk.item(); st.append([pg.item(), vl.item(), e.mean().item(), kl, gn.item(), (far * k).sum().item() / nk.item()])
            if not math.isfinite(loss.item()): raise RuntimeError('training blew up; restart from the last checkpoint with a lower lr')
            kl0 = kl if kl0 is None else kl0                     # part of the gap was there already: some moves were played by last round's net
            if kl - kl0 > C['kl_stop']: stop = True; break
        if stop: break
    return np.mean(st, 0), ep + 1, stop


def agree(net, R):
    """How often the net's own top choice is the finisher's move, on a sample: is it learning to finish by itself?"""
    ix = np.nonzero(R[:, L['force']] == 1)[0]
    if not len(ix): return 0.0
    r = torch.from_numpy(R[np.random.choice(ix, min(len(ix), 2048), replace=False)]).to(DEV); net.eval()
    with torch.no_grad(), amp(): a, _, _ = net.act(r, True)
    b = r[:, L['la']:L['la'] + 2].long(); kd = r[:, L['kind']]; return ((a[:, 0] == b[:, 0]) & ((kd != M.ATTACK) | (a[:, 1] == b[:, 1]))).float().mean().item()


def stage_league():
    m = state('match'); assert m, 'run match first'
    if m['share'] < C['match_floor']: log('league: skipped, the copy was too weak'); return
    rounds = A.rounds or C['rounds']; bots = [b for b in POOL if b not in DIPS]; starts = sum(1 for _ in open(C['starts'])) if os.path.exists(C['starts']) else 0
    dev, ck = M.load(OUT + ('/latest.pt' if os.path.exists(OUT + '/latest.pt') else '/start.pt'), META, DEV); opt = torch.optim.Adam(dev.parameters(), lr=C['lr'], eps=1e-5)
    it = ck.get('it', 0); rate = ck.get('rate') or {b: 0.5 for b in bots}; past = ck.get('past') or [OUT + '/start.pt']
    if ck.get('rated_by') != 'wins': rate = {b: 0.1 for b in bots}              # skill = how often it wins at the net's table. Finishing above it rewarded a turtle for merely surviving
    for b in bots: rate.setdefault(b, 0.1)
    if 'opt' in ck: opt.load_state_dict(ck['opt'])
    if it >= rounds: log('league: already done'); return
    anchor = M.load(OUT + '/start.pt', META, DEV)[0].eval(); pull = max(ck.get('pull', C['pull']), float(os.environ.get('PULL', 0))); host = Stream(); tester = Host(); log(f'league: from round {it}, {len(DIPS)} diplomatic players + {len(bots)} other bots + itself + past versions; never trained against: {", ".join(HOLD)}; {starts} mid-game starts; {host.n} game workers')
    if not state('gate0'): gate(tester, 0, OUT + '/start.pt')
    nets = {0: dev}; now = dict(rng=random.Random(C['seed'] * 1000003 + it), w=weights(rate, bots), past=[])

    def choose_past():                                 # the newest saved version and a few older ones; net number = place in the list + 1
        ids = [len(past)] + now['rng'].sample(range(1, len(past)), min(len(past) - 1, C['past_loaded'] - 1)); used = {int(x[4:]) for j in getattr(host, 'live', {}).values() for x in j['seats'] if x.startswith('net:')}
        for k in ids: nets.get(k) or nets.update({k: M.load(past[k - 1], META, DEV)[0]})
        for k in list(nets):
            if k and k not in ids and k not in used: del nets[k]
        now['past'] = ids
    choose_past(); host.start(lambda: make_job(now['rng'], now['w'], bots, now['past'], starts)); began, first = time.time(), it
    for it in range(it + 1, rounds + 1):
        t0 = time.time(); done, (R, act, lp, val), sp = host.collect(C['games'], nets); t1 = time.time(); ends = {g: x for g, x, _ in done}
        up, tot = {b: 0 for b in bots}, {b: 0 for b in bots}; mw = ms = 0
        for _, x, j in done:
            pl = x[L['o']:L['o'] + 6]; w = int(x[L['win']])
            for s in range(6):
                if j['seats'][s] != 'net:0': continue
                ms += 1; mw += w == s
                if 'startIdx' in j: continue
                for q in range(6):
                    b = j['seats'][q]
                    if b in tot: tot[b] += 1; up[b] += w == q
        for b in bots: n = tot[b]; rate[b] = (C['memory'] * rate[b] + up[b]) / (C['memory'] + n)                       # smoothed over recent games
        adv, win, worth = advantages(R, val, ends, None); s, ep, stop = ppo(dev, opt, R, act, lp, adv, win, worth, anchor, pull); w = now['w'] = weights(rate, bots); top = np.argsort(-w)[:4]; err = sum(int(x[L['a']]) for x in ends.values())
        # the pull back towards Seer 7: stronger when the net has drifted past this round's allowance, weaker when it is well inside
        allow = C['drift'] * min(1, it / C['drift_rounds']); far = s[5]; used = pull; pull = min(5.0, pull * 2) if far > 1.05 * allow else max(0.005, pull / 1.5) if far < allow / 1.2 else pull
        seats = {g: j['seats'] for g, _, j in done}; h = habits(ends, seats, 'net:0')
        log(f'round {it}/{rounds}: {len(R):,} decisions, wins {100 * mw / max(1, ms):.1f}% per seat, stalemates {sum(int(x[L["win"]]) < 0 for x in ends.values())}, {np.mean([x[L["round"]] for x in ends.values()]):.0f} turns a game, finished off {sum(int(x[L["mn"]]) > 0 for x in ends.values())} ({100 * (R[:, L["force"]] == 1).mean():.1f}% of moves, net agrees {100 * agree(dev, R):.0f}%), value {s[1]:.3f}, entropy {s[2]:.3f}, change {s[3]:.4f}{" (stopped early)" if stop else ""}, drift from Seer 7 {far:.3f} of {allow:.3f} allowed (pull {used:.4f}); {say(h)};',
            f'play {t1 - t0:.0f}s ({sp["batch"]:.0f} at a time, waited {sp["idle"]:.0f}s for the bots) train {time.time() - t1:.0f}s; hardest: ' + ', '.join(f'{bots[i]} {100 * rate[bots[i]]:.0f}% ({100 * w[i]:.0f}% of picks)' for i in top) + (f'; BOT ERRORS {err}' if err else ''))
        if it % C['snapshot_every'] == 0: f = f'{OUT}/r{it}.pt'; M.save(dev, f); past.append(f); choose_past()
        M.save(dev, OUT + '/latest.pt', it=it, rate=rate, past=past, rated_by='wins', pull=pull, opt=opt.state_dict())
        if it % C['gate_every'] == 0 or it == rounds:
            f = f'{OUT}/r{it}.pt'; M.save(dev, f); gate(tester, it, f)
            if it == C['give_up_at'] and all(state(f'gate{k}')[2] <= state('gate0')[2] for k in range(C['gate_every'], it + 1, C['gate_every'])): log(f'league: no better than the start after {it} rounds. Stopping here to save money.'); break
        if it - first in (1, 3, 10) or it % 10 == 0: a = (time.time() - began) / (it - first); log(f'TIMING: {a:.0f}s a round so far, tests included; about {a * (rounds - it) / 3600:.1f} hours of rounds left')
    host.close(); tester.close(); log('league: finished. Best:', state('best'))


def gate(host, it, f):
    """Fixed boards every time, so rounds are comparable. Best = the two shares added together. Not the 3v3 share by itself: nets that beat the Seers and then
    stalemate each other would hide a gain."""
    n, _ = M.load(f, META, DEV); (a, ca, sa), (b, cb, sb) = duels(host, [('net:0', EXPERT, C['gate_games'], 21, 'trio'), ('net:0', [EXPERT], C['gate_solo'], 22, 'solo')], [n], True)
    log(f'GATE round {it}: {100 * a:.1f}% (±{100 * ca:.1f}) of 3v3 vs {EXPERT}, {100 * b:.1f}% (±{100 * cb:.1f}) alone against five of them (equal share 16.7%); stalemates {sa}+{sb}'); state(f'gate{it}', [a, ca, b, cb]); best = state('best')
    if not best or a + b > best['score']: M.save(n, OUT + '/best.pt'); state('best', dict(round=it, score=a + b, duel=a, alone=b))


def stage_test():
    """Fresh boards, and bots it never trained against. Look at this only at the end: tuning on it would spoil it."""
    host = Host(); f = A.net if os.path.exists(A.net) else OUT + '/' + A.net; n, _ = M.load(f, META, DEV); g, gs = C['test_games'], C['test_solo']; strong = [b for b in C['strong'] if b != EXPERT]
    names, tests = [f'3v3 vs {EXPERT}', f'alone vs 5 {EXPERT} (equal share 16.7%)'], [('net:0', EXPERT, g, 9001, 'trio'), ('net:0', [EXPERT], gs, 9003, 'solo')]
    for who in ('net:0', EXPERT):
        for nm, pool in (('bots it never met', HOLD), ('strong bots', strong)): names.append(f'{"net" if who == "net:0" else EXPERT} alone vs 5 {nm}'); tests.append((who, pool, gs, 9002, 'solo'))
    res = {k: x[:2] for k, x in zip(names, duels(host, tests, [n], True))}
    for k, (a, c) in res.items(): log(f'TEST {os.path.basename(f)}: {k}: {100 * a:.1f}% (±{100 * c:.1f})')
    state('test', res); host.close()


if __name__ == '__main__': {'copy': stage_copy, 'match': stage_match, 'league': stage_league, 'test': stage_test}[A.stage]()
