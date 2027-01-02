"""FFA network: turns raw records from env.js into inputs, and scores every legal choice.

Players are always listed from the mover's side: 0 = me, 1 = plays next, 2 = the one after, and so on.
The same small network reads every player's profile, so nothing depends on the seat or on how many are left.
"""
import json
import torch, torch.nn as nn, torch.nn.functional as F

TRADE, DEPLOY, ATTACK, MOVEIN, FORTIFY, END = 0, 1, 2, 3, 4, 9
KINDS = ['trade', 'deploy', 'attack', 'movein', 'fortify']
NP, NC = 6, 7                                       # players; size classes for amounts
PF, TF, GF, EF, RF, FF = 64, 39, 31, 17, 33, 6       # widths: player, territory, board, attack, player-pair, fortify inputs


class Features(nn.Module):
    """Raw int16 records -> inputs. No learned weights."""

    def __init__(s, meta):
        super().__init__()
        if isinstance(meta, str): meta = json.load(open(meta))
        s.cap = 200.                                    # the round cap in training (max_rounds)
        s.L, s.N, N = meta['L'], meta['N'], meta['N']
        A = torch.zeros(N, N)
        for i, a in enumerate(meta['adj']):
            for j in a: A[i, j] = 1
        src, dst = A.nonzero(as_tuple=True)
        M = torch.zeros(len(meta['conts']), N)
        for c, x in enumerate(meta['conts']): M[c, x['m']] = 1
        out = (A * (1 - (M.t() @ M).clamp(max=1))).sum(1).gt(0).float()       # touches another bonus area
        hop = torch.full((N, N), 99.); hop.fill_diagonal_(0); reach = torch.eye(N)
        for d in range(1, 20):
            nr = ((reach @ A) + reach).gt(0).float(); hop[(nr > 0) & (hop == 99)] = d; reach = nr
        close = (N - 1) / hop.clamp(max=20).sum(1); near3 = (hop <= 3).float().mean(1)
        e = torch.ones(N)
        for _ in range(100): e = A @ e + e; e = e / e.max()
        for k, v in dict(A=A, src=src, dst=dst, M=M, bonus=torch.tensor([float(x['bonus']) for x in meta['conts']]), size=M.sum(1), isent=out,
                         geo=torch.stack([close, near3, e, A.sum(1) / 6], 1), **{k: torch.tensor(meta[k]).float() for k in ('P', 'ES', 'ED', 'WS', 'TP')}).items():
            s.register_buffer(k, v, persistent=False)

    def look(s, T, a, d): return T[a.round().long().clamp(0, 100), d.round().long().clamp(0, 100)]

    @torch.autocast('cuda', enabled=False)                # the inputs are always worked out in full precision
    def forward(s, r):
        L, N, B, dev = s.L, s.N, r.shape[0], r.device
        r = r.long(); g = lambda k, n=1: r[:, L[k]:L[k] + n]
        me, kind = g('seat')[:, 0], g('kind')[:, 0]
        order = (me[:, None] + torch.arange(NP, device=dev)) % NP                          # player i, counted from me
        inv = torch.argsort(order, 1)
        o = g('o', N); live = (o >= 0).float(); own = torch.gather(inv, 1, o.clamp(min=0)) # owner, counted from me
        O = F.one_hot(own, NP).float() * live[..., None]                                   # B N P
        t = g('t', N).float() * live; tP = t[..., None] * O
        terr, troops = O.sum(1), tP.sum(1); big = tP.amax(1); alive = (terr > 0).float()
        cnt = torch.einsum('bnp,cn->bpc', O, s.M); full = (cnt == s.size).float()          # B P C
        held = full @ s.bonus
        inc = (torch.clamp((terr / 3).floor(), min=3) + held) * alive
        cards = torch.gather(g('cards', NP), 1, order).float()
        R = g('R').float(); a = g('a').float(); mn = g('mn').float()
        trade = 8.0 * (cards >= 3).float()                                                 # an average fixed set
        eff = (troops + inc + 2.5 * cards) * alive; tot = eff.sum(1, keepdim=True).clamp(min=1); share = eff / tot
        sq = share ** 2; sq = sq / sq.sum(1, keepdim=True).clamp(min=1e-6)                 # balance of the game
        pp = lambda k: torch.gather(torch.gather(g(k, 36).view(B, NP, NP).float(), 1, order[:, :, None].expand(-1, -1, NP)), 2, order[:, None].expand(-1, NP, -1))
        hit, brk = pp('hit') / 10, pp('brk') / 10                                          # [from][to], fading
        kp, kr, kl = pp('kp') / 100, pp('kr') / 100, pp('kl') / 100; kb, ks = pp('kb') / 100, pp('ks') / 100      # public grudge record, 1 = 5% of the board
        me0 = torch.eye(NP, device=dev); pair = alive[:, None] * alive[:, :, None] * (1 - me0)
        # second-hand karma, from every player's side: how much q fights v's other rivals, against the average of v's rivals. [v][q]
        def second(k): w = ((k * alive[:, None]).sum(2)[:, None] - k.transpose(1, 2)) * pair; return (w - w.sum(2, keepdim=True) / pair.sum(2, keepdim=True).clamp(min=1)) * pair
        sp, sr = second(kp), second(kr)
        sty = torch.gather(g('sty', 24).view(B, NP, 4).float() / 100, 1, order[:, :, None].expand(-1, -1, 4))

        # threats: best stack each player has next to each territory, now and after its next income
        nb = torch.einsum('ij,bjp->bijp', s.A, tP).amax(2) if N <= 20 else torch.zeros(B, N, NP, device=dev).scatter_reduce(1, s.dst[None, :, None].expand(B, -1, NP), tP[:, s.src], 'amax')
        notown = 1 - O; av = nb * notown; can = (av >= 2).float()
        soon = can * s.look(s.P, av - 1 + (inc + trade * (cards >= 4))[:, None], t[..., None].expand_as(av))
        now = can * s.look(s.P, av - 1, t[..., None].expand_as(av))
        ownerless = notown * alive[:, None]
        danger = 1 - (1 - (soon * ownerless).clamp(max=0.999)).prod(2)                     # anyone, before its owner plays again
        ispl = (nb > 0).float() * ownerless; nthreat = ispl.sum(2)
        border = (nthreat > 0).float()

        # what it costs each player to kill each other player: [killer][victim]
        touch = torch.einsum('bnk,bnv->bkv', torch.zeros_like(av).copy_((nb > 0).float()), O) > 0
        front = torch.stack([(nb * O[..., v:v + 1]).amax(1) for v in range(NP)], 2)        # killer's best stack touching victim
        cost = troops * 1.18 + terr
        budget = front + inc[:, :, None] + trade[:, :, None] * (cards >= 4)[:, :, None]
        budget = torch.cat([(front[:, :1] + R[:, None]), budget[:, 1:]], 1)                # mine: what I still have to place
        kill = (budget / cost[:, None].clamp(min=1)).clamp(max=2) * touch * alive[:, None] * alive[:, :, None] * (1 - torch.eye(NP, device=dev))

        at = torch.arange(NP, device=dev).float().expand(B, NP) / 5
        # runaway leader, by the same public test Seer 4 uses
        tsh = troops / troops.sum(1, keepdim=True).clamp(min=1); score = (troops + 2.5 * inc + 2.8 * cards) * alive; top2 = score.topk(2, 1).values; nal = alive.sum(1, keepdim=True)
        others = (inc.sum(1, keepdim=True) - inc) / (nal - 1).clamp(min=1); lead = (score >= top2[:, :1]).float() * alive
        run = lead * (nal >= 3) * ((tsh >= .39) | ((tsh >= .30) & (inc >= torch.clamp(others * 1.52, min=8)) & (held >= 5)) | ((score >= top2[:, 1:] * 1.4) & (troops >= 30) & (held >= 5))).float()
        chip = torch.einsum('bqv,bv->bq', kr, run)                                         # who has been working on the runaway leader
        # Seer 7's book on each player, and how everyone's share has moved
        per = lambda k: torch.gather(g(k, NP), 1, order).float()
        who = lambda k: F.one_hot((g(k)[:, 0] - me) % NP, NP).float() * (g(k) >= 0)
        cm = g('cm')[:, 0]; tgt = who('ct'); why = per('why')
        book = [per('gw') / 1000, per('sav') / 1000, per('esc') / 3, *((why == i).float() for i in (1, 2, 3)), (per('enc') >= 0).float(), per('resp'), (per('pas') / 10).clamp(max=2), (per('dry') / 5).clamp(max=2),
                per('s5') / 100, per('s10') / 100, *(tgt * (cm == i).float()[:, None] for i in (1, 2, 3)), who('cp'), who('bt'), who('bp'), who('bl')]
        P = torch.stack([alive, (at == 0).float(), at, torch.log1p(troops) / 5, troops / troops.sum(1, keepdim=True).clamp(min=1), terr / N, inc / 20, held / 10,
                         cards / 5, (cards >= 3).float(), (cards >= 4).float(), big / troops.clamp(min=1), share, sq, (share >= share.amax(1, keepdim=True)).float(), (share > 0.5).float(),
                         (terr % 3 == 0).float() * (terr >= 12), (terr % 3 == 1).float() * (terr >= 12), (terr >= 12).float(), torch.log1p(cost) / 5,
                         kill[:, 0], kill[:, 1:].amax(1), kill.amax(2), hit[:, :, 0] / 20, hit[:, 0] / 20, hit.sum(2) / 40, hit.sum(1) / 40,
                         brk[:, :, 0] / 5, brk[:, 0] / 5, brk.sum(2) / 10, sty[..., 0] / 10, sty[..., 1] / 5, sty[..., 2], sty[..., 3],
                         (tP * border[..., None]).sum(1) / troops.clamp(min=1), (O * border[..., None]).sum(1) / terr.clamp(min=1),
                         kp[:, :, 0] - kp[:, 0], kr[:, :, 0] - kr[:, 0], sp[:, 0], sr[:, 0], run, chip, kr.sum(2), inc / inc.sum(1, keepdim=True).clamp(min=1), (terr % 3 == 2).float() * (terr >= 12), *book], 2)
        un, fo, ub, fe, lo = pp('un') / 100, pp('fo') / 100, pp('ub') / 100, pp('fe') / 100, pp('lo') / 100; ef, ew, ea, ec, em = pp('ef'), pp('ew') / 3, pp('ea'), pp('ec'), pp('em'); tr = lambda k: k.transpose(1, 2)
        social = [un, tr(un), fo, tr(fo), ub, tr(ub), fe, ef, tr(ef), ew, tr(ew), ea, tr(ea), ec, tr(ec), em, tr(em), lo]
        rel = torch.stack([hit / 20, hit.transpose(1, 2) / 20, brk / 5, kill, kill.transpose(1, 2), kp, kp.transpose(1, 2), kr, kr.transpose(1, 2), kl, kl.transpose(1, 2), kb, ks, sp, sr, *social], 3).clamp(-10, 10)   # player pair inputs

        Mi = s.M.t()                                                                       # N C
        heldO = torch.einsum('bpc,nc,bnp->bn', full, Mi, O); mine = (cnt / s.size)[:, 0] @ s.M; ownsh = torch.einsum('bpc,nc,bnp->bn', cnt / s.size, Mi, O)
        bestsh = (cnt / s.size)[:, 1:].amax(1) @ s.M; bv = (s.bonus @ s.M).expand(B, N); sz = (s.size @ s.M).expand(B, N)
        ismine = O[..., 0]; mt = tP[..., 0]
        tn = t[:, s.dst]; atk = ((own[:, s.src] != own[:, s.dst]) & (t[:, s.src] >= 2) & (live[:, s.src] * live[:, s.dst] > 0))
        agg = lambda v, red='amax': torch.zeros(B, N, device=dev).scatter_reduce(1, s.src.expand(B, -1), v, red)
        outnow = agg(atk * s.look(s.P, t[:, s.src] - 1, tn)); outdep = agg(((own[:, s.src] != own[:, s.dst]) * live[:, s.dst]) * s.look(s.P, t[:, s.src] - 1 + R, tn)) * ismine
        foe = lambda f, d: ((own[:, f] != own[:, d]) * live[:, d]).float()
        e1 = agg(foe(s.src, s.dst), 'sum'); e2 = agg(foe(s.src, s.dst) * (e1[:, s.dst]), 'sum')
        ht = g('ht', N).float()
        fw = lambda k: (F.one_hot(g(k)[:, 0].clamp(min=0), N).float() * (g(k) >= 0))
        spots = lambda k, n: (F.one_hot(g(k, n).clamp(min=0), N).float() * (g(k, n) >= 0)[..., None]).amax(1)
        T = torch.stack([ismine, live, torch.log1p(t) / 5, t / 30, border, nthreat / 3, heldO, bv / 7, sz / 12, s.isent.expand(B, N), mine, ownsh, bestsh, ht,
                         outnow, outdep, now.amax(2), soon.amax(2), danger, now[..., 0], soon[..., 1] * (alive[:, 1:2]), now.sum(2) / 3, e1 / 5, e2 / 15, (t <= 1).float() * live, (t >= 3).float(),
                         *s.geo.t()[:, None].expand(-1, B, -1), t / troops.gather(1, own).clamp(min=1), danger * heldO, bv * heldO / 7, fw('f'), fw('w'),
                         (mt == mt.amax(1, keepdim=True)).float() * ismine, live * (own == 1), spots('enc', NP), spots('gate', 8)], 2)
        hand = g('hand', 4).float()
        G = torch.cat([F.one_hot(kind.clamp(max=4), 5).float(), g('round') / 40., R / 20, a / 30, mn / 3, g('cap').float(), hand / 5, g('setv') / 10.,
                       torch.stack([(nal[:, 0] == n).float() for n in range(2, 6)], 1), run.sum(1, keepdim=True), (g('round') / s.cap).clamp(max=1),
                       g('imp') / 1000., (g('fro') / 20.).clamp(max=2), torch.stack([(g('cr')[:, 0] == i).float() for i in (1, 2, 3, 4)] + [(cm == i).float() for i in (1, 2, 3)], 1), (g('bt') >= 0).float()], 1)
        # border types: mine-mine, me against an enemy, one enemy's own border, two enemies facing each other
        so, do = own[:, s.src], own[:, s.dst]
        et = torch.where(so == do, torch.where(so == 0, 0, 2), torch.where((so == 0) | (do == 0), 1, 3))
        out = dict(P=P, T=T, G=G, rel=rel, et=et, own=own, O=O, live=live, alive=alive, t=t, kind=kind, ismine=ismine, R=R, a=a, order=order, f=g('f')[:, 0], w=g('w')[:, 0])
        out.update(terr=terr, cards=cards, cnt=cnt, inc=inc, kill=kill, share=share, border=border, danger=danger, heldO=heldO, bv=bv)
        return out

    def attack(s, x, b, f, w):
        """Inputs for each legal attack (rows b, from f, into w)."""
        a, d = x['t'][b, f] - 1, x['t'][b, w]; q = x['own'][b, w]; P = s.look(s.P, a, d)
        last = (x['terr'][b, q] == 1).float(); c = s.M.argmax(0)[w] if len(s.M) else w; inb = s.M.sum(0)[w]
        brk = (x['cnt'][b, q, c] == s.size[c]).float() * inb; done = (x['cnt'][b, 0, c] == s.size[c] - 1).float() * inb
        tq, t0 = x['terr'][b, q], x['terr'][b, 0]; base = lambda n: torch.clamp((n / 3).floor(), min=3)
        return torch.stack([P, s.look(s.ES, a, d) / 30, s.look(s.ED, a, d) / 30, s.look(s.WS, a, d) / 30, (P >= 1 - 1e-4).float(), last, last * x['cards'][b, q] / 5,
                            last * (x['cards'][b, 0] + x['cards'][b, q] >= 5).float(), brk * s.bonus[c] / 7, done * s.bonus[c] / 7,
                            (base(tq) - base(tq - 1)) + brk * s.bonus[c] / 7, base(t0 + 1) - base(t0), x['kill'][b, 0, q], x['share'][b, q], x['danger'][b, w],
                            s.look(s.TP, a, d), s.look(s.TP, a, d) - P], 1)

    def fort(s, x, b, f, w):
        return torch.stack([(x['t'][b, f] - 1) / 30, x['border'][b, f], x['border'][b, w], x['danger'][b, f], x['danger'][b, w], x['heldO'][b, w] * x['bv'][b, w] / 7], 1)

    def connected(s, x):
        """Which of my territories are joined through my own land."""
        m = x['ismine']; C = (s.A[None] * m[:, None] * m[:, :, None] + torch.diag_embed(m)).gt(0).float()
        for _ in range(6): C = (C @ C).gt(0).float()
        return C


def rows_of(h, b, i):
    """h[b, i], written so that the learning step is quick on a GPU (plain indexing is about ten times slower in reverse)."""
    return h.reshape(-1, h.shape[-1]).index_select(0, b * h.shape[1] + i)


LAST = [None, None]


def inputs(feat, r):
    if not SHARE: return feat(r)
    if LAST[0] is not r: LAST[0], LAST[1] = r, feat(r)
    return dict(LAST[1])


SHARE = False


def mlp(i, h, o): return nn.Sequential(nn.Linear(i, h), nn.ReLU(), nn.Linear(h, o))


class Net(nn.Module):
    def __init__(s, meta, H=128, D=64, layers=5):
        super().__init__()
        s.cfg = dict(H=H, D=D, layers=layers); s.feat = Features(meta); s.N = s.feat.N
        s.p_in = mlp(PF + GF, H, D); s.t_in = nn.Linear(TF + D + GF, H)
        s.msg = nn.ModuleList(nn.Linear(H, H) for _ in range(layers)); s.etype = nn.Parameter(torch.zeros(layers, 4, 2, H))
        s.upd = nn.ModuleList(mlp(2 * H + D, 2 * H, H) for _ in range(layers)); s.tn = nn.ModuleList(nn.LayerNorm(H) for _ in range(layers))
        s.pmsg = nn.ModuleList(mlp(2 * D + RF, D, D) for _ in range(layers)); s.pupd = nn.ModuleList(mlp(2 * D + H, 2 * D, D) for _ in range(layers)); s.pn = nn.ModuleList(nn.LayerNorm(D) for _ in range(layers))
        s.pool = nn.Linear(2 * H + 2 * D + GF, H)
        s.deploy, s.dep_amt = mlp(2 * H, H, 1), mlp(2 * H, H, NC)
        s.att, s.att_stop = mlp(3 * H + D + EF, H, 1), mlp(H, H, 1)
        s.how = mlp(3 * H + D + EF, H, 2)                     # blitz, or one slow roll
        s.move, s.trade = mlp(3 * H, H, NC), mlp(H, H, 2)
        s.fort, s.fort_none, s.fort_amt = mlp(3 * H + FF, H, 1), mlp(H, H, 1), mlp(3 * H + FF, H, NC)
        s.val_p, s.val_none = mlp(D + H, H, 1), mlp(H, H, 1)      # who wins: one score per living player, plus "nobody before the cap"

    def body(s, r):
        x = inputs(s.feat, r); B, N, f = r.shape[0], s.N, s.feat
        p = s.p_in(torch.cat([x['P'], x['G'][:, None].expand(-1, NP, -1)], 2)) * x['alive'][..., None]
        pick = lambda p: torch.gather(p, 1, x['own'][..., None].expand(-1, -1, p.shape[2]))
        h = F.relu(s.t_in(torch.cat([x['T'], pick(p), x['G'][:, None].expand(-1, N, -1)], 2))) * x['live'][..., None]
        deg = (x['live'] @ f.A).clamp(min=1)[..., None]; al = x['alive']; na = al.sum(1).clamp(min=2)[:, None, None] - 1
        hasT = x['O'] / x['O'].sum(1, keepdim=True).clamp(min=1); pairok = (al[:, None] * al[:, :, None] * (1 - torch.eye(NP, device=r.device)))[..., None]
        kind4 = F.one_hot(x['et'], 4).float()                                      # B E 4: border types
        for l in range(len(s.msg)):
            scale, shift = (kind4 @ s.etype[l].flatten(1)).chunk(2, 2)             # B E H each
            m = s.msg[l](h).index_select(1, f.src) * (1 + scale) + shift
            ag = torch.zeros_like(h).index_add_(1, f.dst, (m * x['live'][:, f.src, None]).to(h.dtype)) / deg
            q = s.pmsg[l](torch.cat([p[:, :, None].expand(-1, -1, NP, -1), p[:, None].expand(-1, NP, -1, -1), x['rel']], 3)) * pairok
            h2 = s.tn[l](h + s.upd[l](torch.cat([h, ag, pick(p)], 2))) * x['live'][..., None]
            p = s.pn[l](p + s.pupd[l](torch.cat([p, q.sum(2) / na, torch.einsum('bnp,bnh->bph', hasT, h)], 2))) * al[..., None]
            h = h2
        lv = x['live'][..., None]; g = F.relu(s.pool(torch.cat([h.sum(1) / lv.sum(1), h.masked_fill(lv == 0, -1e4).amax(1), p[:, 0], p.sum(1) / al.sum(1, keepdim=True).clamp(min=1), x['G']], 1)))
        v = torch.cat([s.val_p(torch.cat([p, g[:, None].expand(-1, NP, -1)], 2))[..., 0].masked_fill(al == 0, -1e9), s.val_none(g)], 1)
        return x, h, p, g, F.log_softmax(v.float(), 1)

    def forward(s, r):
        """Returns log-chance of winning per player (from me; last = nobody) and, per decision kind, its rows and scores."""
        x, h, p, g, v = s.body(r); N, f, out = s.N, s.feat, {}
        rows = lambda k: (x['kind'] == k).nonzero()[:, 0]
        neg = -1e9; at = lambda b, i: rows_of(h, b, i)
        b = rows(TRADE)
        if len(b): out[TRADE] = (b, s.trade(g[b]).float())
        b = rows(DEPLOY)
        if len(b):
            z = torch.cat([h[b], g[b][:, None].expand(-1, N, -1)], 2); out[DEPLOY] = (b, s.deploy(z)[..., 0].float().masked_fill(x['ismine'][b] == 0, neg), s.dep_amt(z).float())
        b = rows(ATTACK)
        if len(b):
            ok = (x['own'][b][:, f.src] == 0) & (x['own'][b][:, f.dst] != 0) & (x['live'][b][:, f.dst] > 0) & (x['live'][b][:, f.src] > 0) & (x['t'][b][:, f.src] >= 2)
            i, e = ok.nonzero(as_tuple=True); bi, fr, to = b[i], f.src[e], f.dst[e]
            z = torch.cat([at(bi, fr), at(bi, to), g.index_select(0, bi), rows_of(p, bi, x['own'][bi, to]), f.attack(x, bi, fr, to)], 1)
            S = torch.full((len(b), len(f.src) + 1), neg, device=r.device); S[:, -1] = s.att_stop(g[b])[:, 0].float(); S = S.index_put((i, e), s.att(z)[:, 0].float())
            Y = torch.zeros((len(b), len(f.src), 2), device=r.device).index_put((i, e), s.how(z).float()); out[ATTACK] = (b, S, Y)
        b = rows(MOVEIN)
        if len(b): out[MOVEIN] = (b, s.move(torch.cat([at(b, x['f'][b]), at(b, x['w'][b]), g[b]], 1)).float())
        b = rows(FORTIFY)
        if len(b):
            C = f.connected({'ismine': x['ismine'][b]}); ok = (C > 0) & ~torch.eye(N, dtype=torch.bool, device=r.device) & (x['t'][b] >= 2)[:, :, None]
            i, fr, to = ok.nonzero(as_tuple=True); bi = b[i]; z = torch.cat([at(bi, fr), at(bi, to), g.index_select(0, bi), f.fort(x, bi, fr, to)], 1)
            S = torch.full((len(b), N * N + 1), neg, device=r.device); S[:, -1] = s.fort_none(g[b])[:, 0].float(); S = S.index_put((i, fr * N + to), s.fort(z)[:, 0].float())
            amt = lambda k, fr, to: s.fort_amt(torch.cat([at(b[k], fr), at(b[k], to), g[b[k]], f.fort(x, b[k], fr, to)], 1)).float()
            out[FORTIFY] = (b, S, amt)
        return v, out

    # ----- choices: act = [a, b, c] exactly as env.js expects them -----
    def edge(s, fr, to):
        if not hasattr(s, '_em') or s._em.device != fr.device: s._em = torch.full((s.N, s.N), -1, device=fr.device, dtype=torch.long); s._em[s.feat.src, s.feat.dst] = torch.arange(len(s.feat.src), device=fr.device)
        return s._em[fr, to]

    def evaluate(s, r, act, ref=None):
        """Log-chance of the given choices, how open each decision was (entropy), and the win log-chances. With ref (another net's scores for the same rows), also how far each decision has moved away from it."""
        v, out = s(r); B = r.shape[0]; lp = torch.zeros(B, device=r.device); en = torch.zeros(B, device=r.device); act = act.long()

        far = torch.zeros(B, device=r.device)

        def cat(S, i, Z=None):
            l = F.log_softmax(S, 1); p = l.clamp(min=-50); d = 0
            if Z is not None: q = F.log_softmax(Z, 1); d = (q.exp() * (q.clamp(min=-50) - p)).sum(1)
            return l.gather(1, i[:, None])[:, 0], -(l.exp() * p).sum(1), d
        for k, o in out.items():
            b, S = o[0], o[1]; a = act[b]; z = ref[k] if ref is not None else None; n = torch.arange(len(b), device=r.device); Z = z[1] if z else None
            if k == DEPLOY: l, e, d = cat(S, a[:, 0], Z); l2, e2, d2 = cat(o[2][n, a[:, 0]], a[:, 1], z[2][n, a[:, 0]] if z else None); l, e, d = l + l2, e + e2, d + d2
            elif k == ATTACK:
                ed = s.edge(a[:, 0].clamp(min=0), a[:, 1].clamp(min=0)); go = (a[:, 0] >= 0).float(); l, e, d = cat(S, torch.where(a[:, 0] < 0, S.shape[1] - 1, ed), Z)
                l2, e2, d2 = cat(o[2][n, ed.clamp(min=0)], a[:, 2].clamp(0, 1), z[2][n, ed.clamp(min=0)] if z else None); l, e, d = l + l2 * go, e + e2 * go, d + d2 * go
            elif k == FORTIFY:
                l, e, d = cat(S, torch.where(a[:, 0] < 0, S.shape[1] - 1, a[:, 0] * s.N + a[:, 1]), Z); m = (a[:, 0] >= 0).nonzero()[:, 0]
                if len(m):
                    l2, e2, d2 = cat(o[2](m, a[m, 0], a[m, 1]), a[m, 2], z[2](m, a[m, 0], a[m, 1]) if z else None); l = l.index_add(0, m, l2); e = e.index_add(0, m, e2)
                    if z: d = d.index_add(0, m, d2)
            else: l, e, d = cat(S, a[:, 0], Z)
            lp = lp.index_put((b,), l); en = en.index_put((b,), e)
            if z: far = far.index_put((b,), d)
        return (lp, en, v, far) if ref is not None else (lp, en, v)

    @torch.no_grad()
    def act(s, r, greedy=False):
        v, out = s(r); B = r.shape[0]; A = torch.full((B, 3), -1, device=r.device, dtype=torch.long); lp = torch.zeros(B, device=r.device)

        def pick(S):
            l = F.log_softmax(S, 1); i = l.argmax(1) if greedy else torch.multinomial(l.exp(), 1)[:, 0]; return i, l.gather(1, i[:, None])[:, 0]
        for k, o in out.items():
            b, (i, l) = o[0], pick(o[1])
            if k == DEPLOY: c, l2 = pick(o[2][torch.arange(len(b), device=r.device), i]); A[b, 0], A[b, 1] = i, c; l = l + l2
            elif k == ATTACK: stop = i == o[1].shape[1] - 1; e = i.clamp(max=len(s.feat.src) - 1); A[b, 0] = torch.where(stop, -1, s.feat.src[e]); A[b, 1] = torch.where(stop, -1, s.feat.dst[e]); c, l2 = pick(o[2][torch.arange(len(b), device=r.device), e]); A[b, 2] = torch.where(stop, -1, c); l = l + l2 * (~stop)
            elif k == FORTIFY:
                go = (i < s.N * s.N).nonzero()[:, 0]
                if len(go): fr, to = i[go] // s.N, i[go] % s.N; c, l2 = pick(o[2](go, fr, to)); A[b[go]] = torch.stack([fr, to, c], 1); l = l.index_add(0, go, l2)
            else: A[b, 0] = i
            lp[b] = l
        return A, lp, v[:, 0].exp()

    def winner_target(s, r, win):
        """Winning seat (-1 = nobody) -> its place counted from the mover."""
        return torch.where(win < 0, NP, (win - r[:, s.feat.L['seat']].long()) % NP)


def save(net, path, **info):
    import os
    torch.save(dict(cfg=net.cfg, sd={k: v.cpu() for k, v in net.state_dict().items()}, **info), path + '.tmp'); os.replace(path + '.tmp', path)


def load(path, meta, dev='cpu'):
    c = torch.load(path, map_location=dev, weights_only=False); n = Net(meta, **c['cfg']); n.load_state_dict(c['sd']); return n.to(dev), c
