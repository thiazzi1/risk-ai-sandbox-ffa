"""How long would one Alpha training round take on this machine, and what would it cost? About 6 minutes.
  python3 bench.py <price per hour> [seconds per setting]
Plays real training games (Alpha 3 against the usual table, from mid-game positions) and times the real learning step, separately.
A round = 1.65 million decisions, the average of Alpha 1's rounds 20 to 30, learned from twice in batches of 4,096."""
import json, os, subprocess, sys, time
HERE = os.path.dirname(os.path.abspath(__file__)); DECISIONS = 1.65e6
def cores():
    n = len(os.sched_getaffinity(0))
    try:
        q = open('/sys/fs/cgroup/cpu.max').read().split()
        if q[0] != 'max': n = min(n, int(q[0]) / int(q[1]))
    except OSError:                                      # older machines keep the limit somewhere else
        try:
            q = [int(open('/sys/fs/cgroup/cpu/cpu.cfs_' + k + '_us').read()) for k in ('quota', 'period')]
            if q[0] > 0: n = min(n, q[0] / q[1])
        except OSError: pass
    return n
def setup(**over):
    os.environ.setdefault('OMP_NUM_THREADS', '2'); os.chdir(HERE); sys.path.insert(0, HERE); sys.argv = ['train.py', 'league', '--out', f'/tmp/bench{os.getpid()}', '--set', 'start_share=1.0', 'starts=starts.jsonl'] + [f'{k}={v}' for k, v in over.items()]
    g = {'__name__': 'bench', '__file__': HERE + '/train.py'}; exec(compile(open('train.py').read().split("if __name__ ==")[0], 'train.py', 'exec'), g); return g
def player(k, workers, conc, warm, secs):
    """One process that plays: its own share of the game workers, its own copy of the nets on the graphics card."""
    import random, numpy as np, torch
    g = setup(concurrency=conc); C, L = g['C'], g['L']; nets = {i: g['M'].load('net.pt', g['META'], g['DEV'])[0].eval() for i in range(3)}
    if os.environ.get('COMPILE'):                         # let PyTorch fuse the many small steps of the network
        for x in nets.values(): x.body = torch.compile(x.body, dynamic=True)
    bots = [b for b in g['POOL'] if b not in g['DIPS']]; w = g['weights']({b: .1 for b in bots}, bots); rng = random.Random(k); ns = sum(1 for _ in open('starts.jsonl'))
    class S(g['Stream']):
        def collect(s, secs):                            # the real loop, stopped by the clock instead of by finished games
            n = cyc = 0; idle = gpu = 0.; t0 = time.time(); keep = []
            while time.time() - t0 < secs:
                t = time.time(); got = [s.q.get()]; idle += time.time() - t
                while not s.q.empty(): got.append(s.q.get())
                asks, new = [], {}
                for i, r in got:
                    if r is None: raise RuntimeError('a game worker died')
                    e = r[:, L['kind']] == g['M'].END; new[i] = []
                    for x in r[e]: s.live.pop(int(x[L['game']])); new[i].append(s.job())
                    asks.append((i, r[~e]))
                t = time.time(); R, act, lp, val, pol = s.answer(asks, nets, False); gpu += time.time() - t; o = 0; cyc += 1; n += len(R)
                for i, r in asks: b = json.dumps(new[i]).encode() if new[i] else b''; s.p[i].stdin.write(len(b).to_bytes(4, 'little') + b + act[o:o + len(r)].tobytes()); s.p[i].stdin.flush(); o += len(r)
                if len(keep) < 40: keep.append(R)
            return dict(rate=n / (time.time() - t0), batch=n / max(1, cyc), idle=idle / secs, answering=gpu / secs, cycle_ms=1000 * secs / max(1, cyc)), keep
    s = S(workers); s.start(lambda: g['make_job'](rng, w, bots, [1, 2], ns)); s.collect(warm); r, keep = s.collect(secs); s.close()
    if k == 0: np.save('/tmp/bench_R.npy', np.concatenate(keep)[:60000])
    print('RESULT ' + json.dumps(r), flush=True)
def learn(tuned=0):
    """The real learning step: batches of 4,096, the net it is pulled towards, both passes."""
    import numpy as np, torch
    g = setup(); M, C, D = g['M'], g['C'], g['DEV']; net, anchor = (M.load('net.pt', g['META'], D)[0] for _ in range(2)); M.SHARE = tuned == 1
    if tuned == 2:                                         # every learning batch is the same size, so PyTorch can fuse the network once and reuse it
        net.body = torch.compile(net.body); anchor.body = torch.compile(anchor.body)
    opt = torch.optim.Adam(net.parameters(), lr=1e-6, **({'fused': True} if tuned and D == 'cuda' else {}))
    R = np.load('/tmp/bench_R.npy'); B = C['batch']; R = np.concatenate([R] * max(1, -(-B * 24 // len(R))))[:B * 24]; act = np.zeros((len(R), 3), np.int16); lp = np.zeros(len(R), np.float32)
    with torch.no_grad():
        for i in range(0, len(R), B):
            with g['amp'](): a, l, _ = net.act(torch.from_numpy(R[i:i + B]).to(D)); 
            act[i:i + B] = a.cpu().numpy(); lp[i:i + B] = l.float().cpu().numpy()
    C['epochs'] = 1; C['kl_stop'] = 1e9; adv = np.random.randn(len(R)).astype(np.float32); win = np.zeros(len(R), np.int64); worth = np.ones(len(R), np.float32)
    f = lambda n: g['ppo'](net, opt, R[:B * n], act[:B * n], lp[:B * n], adv[:B * n], win[:B * n], worth[:B * n], anchor.eval(), .05)
    f(4); f(4); t = time.time(); f(24); print('RESULT ' + json.dumps(dict(step_ms=1000 * (time.time() - t) / 24)), flush=True)
def run(args):
    ps = [subprocess.Popen([sys.executable, HERE + '/bench.py', *map(str, a)], stdout=subprocess.PIPE, stderr=sys.stderr, text=True) for a in args]; out = []
    for p in ps:
        t = p.communicate()[0]; r = [x for x in t.splitlines() if x.startswith('RESULT ')]
        if p.returncode or not r: print('FAILED', args, t[-800:]); return None
        out.append(json.loads(r[-1][7:]))
    return out
if __name__ == '__main__':
    if sys.argv[1] == 'player': player(*map(int, sys.argv[2:]))
    elif sys.argv[1] == 'learn': learn(int(sys.argv[2]))
    else:
        price = float(sys.argv[1]); secs = int(sys.argv[2]) if len(sys.argv) > 2 else 40; n = cores(); sh = lambda c: subprocess.run(c, shell=True, capture_output=True, text=True).stdout.strip()
        print('MACHINE', sh("lscpu | grep 'Model name' | head -1 | sed 's/.*: *//'"), f'| {n:.1f} cores usable |', sh('nvidia-smi --query-gpu=name,clocks.max.sm,power.limit --format=csv,noheader'), f'| ${price}/h', flush=True); best = None; rows = []
        for hosts, conc in [tuple(map(int, x.split('x'))) for x in os.environ.get('BSETS', '1x48,2x48,3x48,1x96,2x96').split(',')]:
            w = max(1, int((n - hosts - 1) // hosts)); r = run([('player', k, w, conc, int(os.environ.get('WARM', 20)), secs) for k in range(hosts)])
            if not r: continue
            rate = sum(x['rate'] for x in r); rows.append((rate, hosts, conc)); m = lambda k: sum(x[k] for x in r) / len(r)
            print(f'PLAY {hosts} answering process(es), {w} workers each, {conc} games a worker: {rate:,.0f} decisions/s ({m("batch"):.0f} at a time, {m("cycle_ms"):.0f} ms a cycle, waited {100 * m("idle"):.0f}%, answering {100 * m("answering"):.0f}%)', flush=True)
        tl = []
        for tuned in (0, 1, 2): st = run([('learn', tuned)])[0]['step_ms']; tl.append(2 * DECISIONS / 4096 * st / 1000); print(f'LEARN {("as it is now", "shared inputs", "fused")[tuned]}: {st:.0f} ms a step, so {tl[-1]:.0f}s a round', flush=True)
        for name, rate, l in (('as it is now', rows[0][0], tl[0]), ('tuned', max(rows)[0], min(tl))): t = DECISIONS / rate + l; print(f'ROUND {name}: play {DECISIONS / rate:.0f}s + learn {l:.0f}s = {t:.0f}s, {100 * price * t / 3600:.1f} cents', flush=True)
        print('BEST', max(rows)[1:], flush=True)
