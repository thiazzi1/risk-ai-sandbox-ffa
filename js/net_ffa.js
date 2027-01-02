// Alpha FFA: the neural net trained on RunPod (copied Seer 4, then improved by self-play and games against the bots).
// A browser copy of net.py and env.js from the training package: same inputs, same choices. Classic map, up to six players.
// It sees only public information: the board, its own cards, card counts, and the public record of who hit whom.
(function (root) {
  'use strict';
  const NODE = typeof module !== 'undefined' && module.exports;
  const FFA = NODE ? require('./ffa.js') : root.FFA, BOTS = NODE ? require('./bots.js') : root.FFA_BOTS, FIN = NODE ? require('./finisher.js') : root.FINISHER, S7 = NODE ? require('./seer7.js') : root.SEER7;
  const NP = 6, K = { trade: 0, deploy: 1, attack: 2, movein: 3, fortify: 4 };

  // ---------- small maths ----------
  const f16 = h => { const s = h >> 15 ? -1 : 1, e = (h >> 10) & 31, m = h & 1023; return e === 0 ? s * m * 2 ** -24 : e === 31 ? (m ? NaN : s * Infinity) : s * (1 + m / 1024) * 2 ** (e - 15); };
  // rows of x (n by i) through weights W (o by i) and bias b
  function lin(l, x, n) {
    const { W, b, i: I, o: O } = l, y = new Float32Array(n * O);
    for (let r = 0; r < n; r++) for (let o = 0, w = 0, xr = r * I; o < O; o++, w += I) { let s = b[o], k = 0; for (; k + 3 < I; k += 4) s += W[w + k] * x[xr + k] + W[w + k + 1] * x[xr + k + 1] + W[w + k + 2] * x[xr + k + 2] + W[w + k + 3] * x[xr + k + 3]; for (; k < I; k++) s += W[w + k] * x[xr + k]; y[r * O + o] = s; }
    return y;
  }
  const relu = x => { for (let i = 0; i < x.length; i++) if (x[i] < 0) x[i] = 0; return x; };
  const mlp = (m, x, n) => lin(m[1], relu(lin(m[0], x, n)), n);
  function norm(l, x, n, D) { for (let r = 0; r < n; r++) { let m = 0, v = 0; const o = r * D; for (let i = 0; i < D; i++) m += x[o + i]; m /= D; for (let i = 0; i < D; i++) v += (x[o + i] - m) ** 2; v = 1 / Math.sqrt(v / D + 1e-5); for (let i = 0; i < D; i++) x[o + i] = (x[o + i] - m) * v * l.W[i] + l.b[i]; } return x; }
  const argmax = (x, a, n) => { let b = a; for (let i = a + 1; i < a + n; i++) if (x[i] > x[b]) b = i; return b - a; };

  class Net {
    constructor(buf) {
      const dv = new DataView(buf), hl = dv.getInt32(0, true), h = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, hl))), base = 4 + hl;
      this.h = h; this.L = h.L; this.adj = h.adj; const N = this.N = h.adj.length;
      const get = k => { const [o, b, sh] = h.idx[k], n = sh.reduce((a, c) => a * c, 1); if (b === 4) return new Float32Array(buf, base + o, n); const u = new Uint16Array(buf, base + o, n), y = new Float32Array(n); for (let i = 0; i < n; i++) y[i] = f16(u[i]); return y; };
      const L1 = k => ({ W: get(k + '.weight'), b: get(k + '.bias'), i: h.idx[k + '.weight'][2][1], o: h.idx[k + '.weight'][2][0] }), L2 = k => [L1(k + '.0'), L1(k + '.2')];
      this.T = {}; for (const k of ['P', 'ES', 'ED', 'WS', 'TP']) this.T[k] = get('T.' + k);
      const Y = h.cfg.layers; this.pin = L2('p_in'); this.tin = L1('t_in'); this.et = get('etype'); this.pool = L1('pool');
      this.lay = Array.from({ length: Y }, (_, l) => ({ msg: L1('msg.' + l), upd: L2('upd.' + l), tn: L1('tn.' + l), pmsg: L2('pmsg.' + l), pupd: L2('pupd.' + l), pn: L1('pn.' + l) }));
      for (const k of ['deploy', 'dep_amt', 'att', 'att_stop', 'how', 'move', 'trade', 'fort', 'fort_none', 'fort_amt', 'val_p', 'val_none']) this[k] = L2(k);
      // fixed facts about the map
      const src = [], dst = []; h.adj.forEach((a, i) => a.slice().sort((x, y) => x - y).forEach(j => { src.push(i); dst.push(j); })); this.src = src; this.dst = dst;
      const C = this.C = h.conts, inC = this.inC = Array.from({ length: N }, (_, i) => C.findIndex(c => c.m.includes(i)));
      this.isent = h.adj.map((a, i) => a.some(j => !C.some(c => c.m.includes(i) && c.m.includes(j))) ? 1 : 0);
      const hop = h.adj.map((_, s) => { const d = new Array(N).fill(99); d[s] = 0; const q = [s]; for (let k = 0; k < q.length; k++) for (const j of h.adj[q[k]]) if (d[j] === 99) { d[j] = d[q[k]] + 1; q.push(j); } return d; });
      let e = new Array(N).fill(1); for (let t = 0; t < 100; t++) { const y = e.map((v, i) => v + h.adj[i].reduce((a, j) => a + e[j], 0)), m = Math.max(...y); e = y.map(v => v / m); }
      this.geo = hop.map((d, i) => [(N - 1) / d.reduce((a, v) => a + Math.min(20, v), 0), d.filter(v => v <= 3).length / N, e[i], h.adj[i].length / 6]);
    }
    look(t, a, d) { a = Math.max(0, Math.min(100, Math.round(a))); d = Math.max(0, Math.min(100, Math.round(d))); return this.T[t][a * 101 + d]; }

    features(r) {
      const { L, N, C, adj, src, dst } = this, me = r[L.seat], P6 = [0, 1, 2, 3, 4, 5], ord = P6.map(i => (me + i) % NP), R = r[L.R], cond = b => b ? 1 : 0;
      const own = new Int8Array(N), t = new Float64Array(N), live = new Float64Array(N);
      for (let i = 0; i < N; i++) { const o = r[L.o + i]; live[i] = o >= 0 ? 1 : 0; own[i] = o >= 0 ? (o - me + NP) % NP : 0; t[i] = live[i] * r[L.t + i]; }
      const z = () => new Float64Array(NP), zz = () => P6.map(z), terr = z(), troops = z(), big = z(), cnt = P6.map(() => new Float64Array(C.length));
      for (let i = 0; i < N; i++) if (live[i]) { const q = own[i]; terr[q]++; troops[q] += t[i]; big[q] = Math.max(big[q], t[i]); C.forEach((c, k) => { if (c.m.includes(i)) cnt[q][k]++; }); }
      const alive = P6.map(q => cond(terr[q] > 0)), held = P6.map(q => C.reduce((a, c, k) => a + (cnt[q][k] === c.m.length ? c.bonus : 0), 0)), inc = P6.map(q => (Math.max(3, Math.floor(terr[q] / 3)) + held[q]) * alive[q]);
      const cards = P6.map(i => r[L.cards + ord[i]]), trade = cards.map(c => c >= 3 ? 8 : 0), sum = a => a.reduce((x, y) => x + y, 0);
      const eff = P6.map(q => (troops[q] + inc[q] + 2.5 * cards[q]) * alive[q]), tot = Math.max(1, sum(eff)), share = eff.map(v => v / tot), s2 = Math.max(1e-6, sum(share.map(v => v * v))), sq = share.map(v => v * v / s2);
      const pp = (k, d) => P6.map(i => P6.map(j => r[L[k] + ord[i] * NP + ord[j]] / d)), hit = pp('hit', 10), brk = pp('brk', 10), kp = pp('kp', 100), kr = pp('kr', 100), kl = pp('kl', 100), kb = pp('kb', 100), ks = pp('ks', 100);
      const pair = P6.map(v => P6.map(q => v !== q && alive[v] && alive[q] ? 1 : 0));
      const second = k => { const all = P6.map(q => sum(P6.map(j => k[q][j] * alive[j]))); return P6.map(v => { const w = P6.map(q => (all[q] - k[q][v]) * pair[v][q]), n = Math.max(1, sum(pair[v])), m = sum(w) / n; return w.map((x, q) => (x - m) * pair[v][q]); }); };
      const sp = second(kp), sr = second(kr), sty = P6.map(i => [0, 1, 2, 3].map(j => r[L.sty + ord[i] * 4 + j] / 100));
      // threats
      const nb = Array.from({ length: N }, z), now = Array.from({ length: N }, z), soon = Array.from({ length: N }, z), danger = new Float64Array(N), nth = new Float64Array(N), border = new Float64Array(N);
      for (let e = 0; e < src.length; e++) if (live[src[e]]) nb[dst[e]][own[src[e]]] = Math.max(nb[dst[e]][own[src[e]]], t[src[e]]);
      const isO = (i, q) => live[i] && own[i] === q;
      for (let i = 0; i < N; i++) { let pr = 1; for (let q = 0; q < NP; q++) { if (isO(i, q)) continue; const av = nb[i][q]; if (av >= 2) { now[i][q] = this.look('P', av - 1, t[i]); soon[i][q] = this.look('P', av - 1 + inc[q] + (cards[q] >= 4 ? trade[q] : 0), t[i]); } if (alive[q]) { pr *= 1 - Math.min(.999, soon[i][q]); if (av > 0) nth[i]++; } } danger[i] = 1 - pr; border[i] = cond(nth[i] > 0); }
      // what it costs each player to kill each other player
      const front = zz(); for (let i = 0; i < N; i++) if (live[i]) for (let k = 0; k < NP; k++) front[k][own[i]] = Math.max(front[k][own[i]], nb[i][k]);
      const cost = P6.map(q => troops[q] * 1.18 + terr[q]), kill = P6.map(k => P6.map(v => k !== v && front[k][v] > 0 && alive[k] && alive[v] ? Math.min(2, (front[k][v] + (k === 0 ? R : inc[k] + (cards[k] >= 4 ? trade[k] : 0))) / Math.max(1, cost[v])) : 0));
      const at = P6.map(i => i / 5), trT = Math.max(1, sum(troops)), tsh = troops.map ? Array.from(troops, v => v / trT) : 0, score = P6.map(q => (troops[q] + 2.5 * inc[q] + 2.8 * cards[q]) * alive[q]), top = score.slice().sort((a, b) => b - a), nal = sum(alive), incT = sum(inc);
      const run = P6.map(q => { const oth = (incT - inc[q]) / Math.max(1, nal - 1); return cond(score[q] >= top[0] && alive[q] && nal >= 3 && (tsh[q] >= .39 || (tsh[q] >= .30 && inc[q] >= Math.max(8, oth * 1.52) && held[q] >= 5) || (score[q] >= top[1] * 1.4 && troops[q] >= 30 && held[q] >= 5))); });
      const shM = Math.max(...share), col = (m, j) => sum(P6.map(i => m[i][j])), PX = [];
      const bk = L.gw !== undefined, per = k => P6.map(i => r[L[k] + ord[i]]), who = k => P6.map(i => cond(r[L[k]] >= 0 && r[L[k]] === ord[i])), W = bk ? { gw: per('gw'), sav: per('sav'), esc: per('esc'), why: per('why'), enc: per('enc'), resp: per('resp'), pas: per('pas'), dry: per('dry'), s5: per('s5'), s10: per('s10'), ct: who('ct'), cp: who('cp'), bt: who('bt'), bp: who('bp'), bl: who('bl'), cm: r[L.cm] } : null;
      for (let q = 0; q < NP; q++) {
        let bt = 0, bn = 0; for (let i = 0; i < N; i++) if (isO(i, q)) { bt += t[i] * border[i]; bn += border[i]; }
        PX.push(alive[q], cond(q === 0), at[q], Math.log1p(troops[q]) / 5, tsh[q], terr[q] / N, inc[q] / 20, held[q] / 10, cards[q] / 5, cond(cards[q] >= 3), cond(cards[q] >= 4), big[q] / Math.max(1, troops[q]), share[q], sq[q], cond(share[q] >= shM), cond(share[q] > .5),
          cond(terr[q] % 3 === 0 && terr[q] >= 12), cond(terr[q] % 3 === 1 && terr[q] >= 12), cond(terr[q] >= 12), Math.log1p(cost[q]) / 5, kill[0][q], Math.max(...P6.slice(1).map(k => kill[k][q])), Math.max(...kill[q]), hit[q][0] / 20, hit[0][q] / 20, sum(hit[q]) / 40, col(hit, q) / 40,
          brk[q][0] / 5, brk[0][q] / 5, sum(brk[q]) / 10, sty[q][0] / 10, sty[q][1] / 5, sty[q][2], sty[q][3], bt / Math.max(1, troops[q]), bn / Math.max(1, terr[q]),
          kp[q][0] - kp[0][q], kr[q][0] - kr[0][q], sp[0][q], sr[0][q], run[q], sum(P6.map(v => kr[q][v] * run[v])), sum(kr[q]), inc[q] / Math.max(1, incT), cond(terr[q] % 3 === 2 && terr[q] >= 12));
        if (bk) PX.push(W.gw[q] / 1000, W.sav[q] / 1000, W.esc[q] / 3, cond(W.why[q] === 1), cond(W.why[q] === 2), cond(W.why[q] === 3), cond(W.enc[q] >= 0), W.resp[q], Math.min(2, W.pas[q] / 10), Math.min(2, W.dry[q] / 5), W.s5[q] / 100, W.s10[q] / 100, ...[1, 2, 3].map(m => W.ct[q] * cond(W.cm === m)), W.cp[q], W.bt[q], W.bp[q], W.bl[q]);
      }
      const cl = v => Math.max(-10, Math.min(10, v)), rel = [], Z = bk ? Object.fromEntries(['un', 'fo', 'ub', 'fe', 'lo'].map(k => [k, pp(k, 100)]).concat(['ef', 'ea', 'ec', 'em'].map(k => [k, pp(k, 1)]), [['ew', pp('ew', 3)]])) : null;
      for (let i = 0; i < NP; i++) for (let j = 0; j < NP; j++) rel.push(...[hit[i][j] / 20, hit[j][i] / 20, brk[i][j] / 5, kill[i][j], kill[j][i], kp[i][j], kp[j][i], kr[i][j], kr[j][i], kl[i][j], kl[j][i], kb[i][j], ks[i][j], sp[i][j], sr[i][j], ...(bk ? [Z.un[i][j], Z.un[j][i], Z.fo[i][j], Z.fo[j][i], Z.ub[i][j], Z.ub[j][i], Z.fe[i][j], Z.ef[i][j], Z.ef[j][i], Z.ew[i][j], Z.ew[j][i], Z.ea[i][j], Z.ea[j][i], Z.ec[i][j], Z.ec[j][i], Z.em[i][j], Z.em[j][i], Z.lo[i][j]] : [])].map(cl));
      // territories
      const foe = (a, b) => own[a] !== own[b] && live[b] ? 1 : 0, e1 = new Float64Array(N), e2 = new Float64Array(N), on = new Float64Array(N), od = new Float64Array(N), heldO = new Float64Array(N), TX = [];
      for (let e = 0; e < src.length; e++) { const a = src[e], b = dst[e]; e1[a] += foe(a, b); if (own[a] !== own[b] && live[b]) { if (live[a] && t[a] >= 2) on[a] = Math.max(on[a], this.look('P', t[a] - 1, t[b])); od[a] = Math.max(od[a], this.look('P', t[a] - 1 + R, t[b])); } }
      for (let e = 0; e < src.length; e++) e2[src[e]] += foe(src[e], dst[e]) * e1[dst[e]];
      let mx = 0; for (let i = 0; i < N; i++) if (isO(i, 0)) mx = Math.max(mx, t[i]);
      for (let i = 0; i < N; i++) {
        const k = this.inC[i], c = C[k], q = own[i], mine = cond(isO(i, 0)), sz = k < 0 ? 0 : c.m.length, bv = k < 0 ? 0 : c.bonus; heldO[i] = k >= 0 && live[i] && cnt[q][k] === sz ? 1 : 0;
        const a = cond(live[i] && t[i] <= 1);
        TX.push(mine, live[i], Math.log1p(t[i]) / 5, t[i] / 30, border[i], nth[i] / 3, heldO[i], bv / 7, sz / 12, this.isent[i], k < 0 ? 0 : cnt[0][k] / sz, k < 0 || !live[i] ? 0 : cnt[q][k] / sz, k < 0 ? 0 : Math.max(...P6.slice(1).map(v => cnt[v][k])) / sz, r[L.ht + i],
          on[i], od[i] * mine, Math.max(...now[i]), Math.max(...soon[i]), danger[i], now[i][0], soon[i][1] * alive[1], sum(Array.from(now[i])) / 3, e1[i] / 5, e2[i] / 15, a, cond(t[i] >= 3), ...this.geo[i], t[i] / Math.max(1, troops[q]), danger[i] * heldO[i], bv * heldO[i] / 7, cond(r[L.f] === i), cond(r[L.w] === i), cond(mine && t[i] === mx), cond(live[i] && q === 1));
        if (bk) TX.push(cond(P6.some(v => r[L.enc + v] === i)), cond([0, 1, 2, 3, 4, 5, 6, 7].some(v => r[L.gate + v] === i)));
      }
      const kd = r[L.kind], G = [0, 1, 2, 3, 4].map(i => cond(i === kd)); G.push(r[L.round] / 40, R / 20, r[L.a] / 30, r[L.mn] / 3, r[L.cap], r[L.hand] / 5, r[L.hand + 1] / 5, r[L.hand + 2] / 5, r[L.hand + 3] / 5, r[L.setv] / 10, ...[2, 3, 4, 5].map(n => cond(nal === n)), sum(run), Math.min(1, r[L.round] / this.h.cap));
      if (bk) G.push(r[L.imp] / 1000, Math.min(2, r[L.fro] / 20), ...[1, 2, 3, 4].map(v => cond(r[L.cr] === v)), ...[1, 2, 3].map(v => cond(r[L.cm] === v)), cond(r[L.bt] >= 0));
      return { PX, TX, G, rel, own, live, alive, t, terr, cards, cnt, kill, share, border, danger, heldO, isO };
    }

    body(r) {
      const { N, src, dst } = this, { H, D } = this.h.cfg, x = this.features(r), { own, live, alive } = x, nG = x.G.length, nP = x.PX.length / NP, nT = x.TX.length / N, RF = x.rel.length / 36;
      let a = new Float32Array(NP * (nP + nG)); for (let q = 0; q < NP; q++) { for (let i = 0; i < nP; i++) a[q * (nP + nG) + i] = x.PX[q * nP + i]; a.set(x.G, q * (nP + nG) + nP); }
      const mask = (y, n, W, m) => { for (let i = 0; i < n; i++) if (!m[i]) y.fill(0, i * W, i * W + W); return y; };
      let p = mask(mlp(this.pin, a, NP), NP, D, alive), I = nT + D + nG; a = new Float32Array(N * I);
      for (let i = 0; i < N; i++) { for (let k = 0; k < nT; k++) a[i * I + k] = x.TX[i * nT + k]; a.set(p.subarray(own[i] * D, own[i] * D + D), i * I + nT); a.set(x.G, i * I + nT + D); }
      let h = mask(relu(lin(this.tin, a, N)), N, H, live); const deg = new Float32Array(N), na = Math.max(2, alive.reduce((u, v) => u + v, 0)) - 1; for (let e = 0; e < src.length; e++) deg[dst[e]] += live[src[e]];
      const et = src.map((s, e) => { const o = own[s], d = own[dst[e]]; return o === d ? (o === 0 ? 0 : 2) : o === 0 || d === 0 ? 1 : 3; }), nO = new Float32Array(NP); for (let i = 0; i < N; i++) if (live[i]) nO[own[i]]++;
      const pairs = []; for (let i = 0; i < NP; i++) for (let j = 0; j < NP; j++) if (i !== j && alive[i] && alive[j]) pairs.push([i, j]);
      this.lay.forEach((Y, l) => {
        const m = lin(Y.msg, h, N), W = 2 * H + D, u = new Float32Array(N * W), E = this.et, eb = l * 8 * H;
        for (let i = 0; i < N; i++) { u.set(h.subarray(i * H, i * H + H), i * W); u.set(p.subarray(own[i] * D, own[i] * D + D), i * W + 2 * H); }
        for (let e = 0; e < src.length; e++) { const s = src[e], d = dst[e]; if (!live[s]) continue; const g = 1 / Math.max(1, deg[d]), o = d * W + H, b = eb + et[e] * 2 * H; for (let k = 0; k < H; k++) u[o + k] += (m[s * H + k] * (1 + E[b + k]) + E[b + H + k]) * g; }
        const V = 2 * D + RF, q = new Float32Array(pairs.length * V); pairs.forEach(([i, j], n) => { q.set(p.subarray(i * D, i * D + D), n * V); q.set(p.subarray(j * D, j * D + D), n * V + D); for (let k = 0; k < RF; k++) q[n * V + 2 * D + k] = x.rel[(i * NP + j) * RF + k]; });
        const Q = mlp(Y.pmsg, q, pairs.length), Z = 2 * D + H, z = new Float32Array(NP * Z); for (let i = 0; i < NP; i++) z.set(p.subarray(i * D, i * D + D), i * Z);
        pairs.forEach(([i], n) => { for (let k = 0; k < D; k++) z[i * Z + D + k] += Q[n * D + k] / na; }); for (let i = 0; i < N; i++) if (live[i]) for (let k = 0; k < H; k++) z[own[i] * Z + 2 * D + k] += h[i * H + k] / nO[own[i]];
        const dh = mlp(Y.upd, u, N), dp = mlp(Y.pupd, z, NP); for (let i = 0; i < dh.length; i++) dh[i] += h[i]; for (let i = 0; i < dp.length; i++) dp[i] += p[i];
        h = mask(norm(Y.tn, dh, N, H), N, H, live); p = mask(norm(Y.pn, dp, NP, D), NP, D, alive);
      });
      const g0 = new Float32Array(2 * H + 2 * D + nG), nl = live.reduce((u, v) => u + v, 0); for (let k = 0; k < H; k++) { let s = 0, m = -1e4; for (let i = 0; i < N; i++) { s += h[i * H + k]; if (live[i]) m = Math.max(m, h[i * H + k]); } g0[k] = s / nl; g0[H + k] = m; }
      for (let k = 0; k < D; k++) { g0[2 * H + k] = p[k]; let s = 0; for (let q = 0; q < NP; q++) s += p[q * D + k]; g0[2 * H + D + k] = s / (na + 1); } g0.set(x.G, 2 * H + 2 * D);
      return { x, h, p, g: relu(lin(this.pool, g0, 1)) };
    }
    join(n, W, f) { const a = new Float32Array(n * W); for (let i = 0; i < n; i++) { let o = i * W; for (const s of f(i)) { a.set(s, o); o += s.length; } } return a; }

    // chance of winning for each player (from the mover), last = nobody before the cap
    value(r) {
      const { h, p, g, x } = this.body(r), { H, D } = this.h.cfg, v = Array.from(mlp(this.val_p, this.join(NP, D + H, q => [p.subarray(q * D, q * D + D), g]), NP)).map((s, q) => x.alive[q] ? s : -1e9); v.push(mlp(this.val_none, g, 1)[0]); const m = Math.max(...v), e = v.map(s => Math.exp(s - m)), t = e.reduce((a, b) => a + b, 0); return e.map(s => s / t);
    }
    // the choice [a, b, c] for this moment, with the scores it chose from
    act(r) {
      const { N, src, dst, L, C } = this, { H, D } = this.h.cfg, { x, h, p, g } = this.body(r), k = r[L.kind], at = i => h.subarray(i * H, i * H + H);
      if (k === K.trade) { const s = mlp(this.trade, g, 1); return { a: [argmax(s, 0, 2), -1, -1], s }; }
      if (k === K.movein) { const s = mlp(this.move, this.join(1, 3 * H, () => [at(r[L.f]), at(r[L.w]), g]), 1); return { a: [argmax(s, 0, 7), -1, -1], s }; }
      if (k === K.deploy) { const s = mlp(this.deploy, this.join(N, 2 * H, i => [at(i), g]), N); for (let i = 0; i < N; i++) if (!x.isO(i, 0)) s[i] = -1e9; const i = argmax(s, 0, N), y = mlp(this.dep_amt, this.join(1, 2 * H, () => [at(i), g]), 1); return { a: [i, argmax(y, 0, 7), -1], s, y }; }
      if (k === K.attack) {
        const E = []; for (let e = 0; e < src.length; e++) if (x.isO(src[e], 0) && x.t[src[e]] >= 2 && x.live[dst[e]] && x.own[dst[e]] !== 0) E.push([src[e], dst[e]]);
        const base = n => Math.max(3, Math.floor(n / 3)), F = E.map(([f, w]) => {
          const a = x.t[f] - 1, d = x.t[w], q = x.own[w], P = this.look('P', a, d), TP = this.look('TP', a, d), last = x.terr[q] === 1 ? 1 : 0, c = this.inC[w], b = c < 0 ? 0 : C[c].bonus / 7, br = c >= 0 && x.cnt[q][c] === C[c].m.length ? b : 0, dn = c >= 0 && x.cnt[0][c] === C[c].m.length - 1 ? b : 0;
          return [P, this.look('ES', a, d) / 30, this.look('ED', a, d) / 30, this.look('WS', a, d) / 30, P >= 1 - 1e-4 ? 1 : 0, last, last * x.cards[q] / 5, last && x.cards[0] + x.cards[q] >= 5 ? 1 : 0, br, dn, base(x.terr[q]) - base(x.terr[q] - 1) + br, base(x.terr[0] + 1) - base(x.terr[0]), x.kill[0][q], x.share[q], x.danger[w], TP, TP - P];
        }), W = 3 * H + D + 17, z = this.join(E.length, W, i => [at(E[i][0]), at(E[i][1]), g, p.subarray(x.own[E[i][1]] * D, x.own[E[i][1]] * D + D), F[i]]);
        const s = E.length ? mlp(this.att, z, E.length) : new Float32Array(0), st = mlp(this.att_stop, g, 1)[0]; if (!E.length) return { a: [-1, -1, -1], s, st }; const i = argmax(s, 0, E.length);
        if (st >= s[i]) return { a: [-1, -1, -1], s, st, E }; const y = mlp(this.how, z.subarray(i * W, i * W + W), 1); return { a: [E[i][0], E[i][1], y[1] > y[0] ? 1 : 0], s, st, y, E };
      }
      const comp = new Int8Array(N).fill(-1); for (let i = 0, n = 0; i < N; i++) if (x.isO(i, 0) && comp[i] < 0) { const q = [i]; comp[i] = n; while (q.length) for (const j of this.adj[q.pop()]) if (x.isO(j, 0) && comp[j] < 0) { comp[j] = n; q.push(j); } n++; }
      const E = []; for (let f = 0; f < N; f++) if (x.isO(f, 0) && x.t[f] >= 2) for (let w = 0; w < N; w++) if (w !== f && comp[w] === comp[f]) E.push([f, w]);
      const W = 3 * H + 6, z = this.join(E.length, W, i => { const [f, w] = E[i]; return [at(f), at(w), g, [(x.t[f] - 1) / 30, x.border[f], x.border[w], x.danger[f], x.danger[w], x.heldO[w] * (this.inC[w] < 0 ? 0 : C[this.inC[w]].bonus) / 7]]; });
      const st = mlp(this.fort_none, g, 1)[0]; if (!E.length) return { a: [-1, -1, -1], st }; const s = mlp(this.fort, z, E.length), i = argmax(s, 0, E.length); if (st >= s[i]) return { a: [-1, -1, -1], s, st, E };
      const y = mlp(this.fort_amt, z.subarray(i * W, i * W + W), 1); return { a: [E[i][0], E[i][1], argmax(y, 0, 7)], s, st, y, E };
    }
  }

  // ---------- turning the game into the net's input (env.js: record) ----------
  function bestSet(hand, S, p, cards, k) {
    let best = null, bs = -1e9;
    for (let a = 0; a < hand.length; a++) for (let b = a + 1; b < hand.length; b++) for (let c = b + 1; c < hand.length; c++) { const cs = [hand[a], hand[b], hand[c]]; if (!FFA.isSet(cs)) continue; const v = FFA.setValue(cs, cards, k) + (FFA.bonusSpot(cs, S, p) >= 0 ? 2 : 0) - 2.6 * cs.filter(x => x.s === 3).length; if (v > bs) { bs = v; best = [a, b, c]; } }
    return best;
  }
  // pos: seat -> place in the turn order. The net counts players in the order they play.
  function record(net, kind, p, S, opts, x, pos) {
    const L = net.L, r = new Int16Array(net.h.REC), H = opts.hands, n = opts.nPlayers, G = opts.ledger, N = net.N, cl = v => Math.min(30000, Math.round(v));
    r[L.seat] = pos[p]; r[L.kind] = kind; r[L.round] = opts.roundIdx; r[L.R] = x.R || 0; r[L.a] = x.a || 0; r[L.mn] = x.mn || 0; r[L.f] = x.f === undefined ? -1 : x.f; r[L.w] = x.w === undefined ? -1 : x.w; r[L.cap] = S.cap; r[L.k] = S.k;
    const b = bestSet(H[p], S, p, opts.cards, S.k); if (b) { const cs = b.map(i => H[p][i]); r[L.setv] = FFA.setValue(cs, opts.cards, S.k) + (FFA.bonusSpot(cs, S, p) >= 0 ? 2 : 0); }
    for (let i = 0; i < N; i++) { r[L.o + i] = S.o[i] < 0 ? -1 : pos[S.o[i]]; r[L.t + i] = S.t[i]; } for (const c of H[p]) { if (c.t >= 0) r[L.ht + c.t] = 1; r[L.hand + c.s]++; } for (let q = 0; q < n; q++) r[L.cards + pos[q]] = H[q].length;
    if (G) for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) { const u = pos[i] * NP + pos[j], v = i * G.n + j; r[L.kp + u] = cl(G.perm[v] * 2000); r[L.kr + u] = cl(G.recent[v] * 2000); r[L.kl + u] = cl(G.lastTurn[v] * 2000); r[L.kb + u] = cl(G.recentBreaks[v] * 100); r[L.ks + u] = cl(G.recentSlow[v] * 100); if (G.seen) { r[L.hit + u] = cl(G.seen.hit[v] * 10); r[L.brk + u] = cl(G.seen.brk[v] * 10); } }
      if (G.seen) for (let j = 0; j < 4; j++) r[L.sty + pos[i] * 4 + j] = cl(G.seen.sty[i * 4 + j] * 100);
    }
    if (L.gw !== undefined) book(net, r, p, S, opts, pos);
    return r;
  }
  // Seer 7's book for this seat, the emotes, and the slow-moving facts (shares, land going back and forth). Same as `record` in the training package's env.js.
  const REASON = { runaway_leader: 1, three_way_partner: 2, free_rider: 3, advance_game: 4 }, CMODE = { OFFER: 1, ACTIVE: 2, ABANDONED: 3 }, WHY = { encroach: 1, break: 2, hit: 3, retal: 3 };
  function book(net, r, p, S, opts, pos) {
    const L = net.L, G = opts.ledger, n = opts.nPlayers, round = opts.roundIdx, cl = v => Math.min(30000, Math.round(v)), sc = G && G.social, tr = G && G.track, W = S7.getWorldSnapshot(opts.bookCtx, p), w = W && W.snap && W.snap.round === round ? W.snap : null, at = q => q >= 0 && q < n ? pos[q] : -1;
    for (let q = 0; q < NP; q++) r[L.enc + q] = -1; for (const k of ['ct', 'cp', 'bt', 'bp', 'bl']) r[L[k]] = -1; for (let i = 0; i < 8; i++) r[L.gate + i] = -1;
    if (sc) { r[L.fro] = sc.frozenRounds; for (let q = 0; q < n; q++) r[L.pas + pos[q]] = sc.passiveStreak[q]; }
    if (tr) for (let q = 0; q < n; q++) { r[L.dry + pos[q]] = tr.dry[q]; for (const [k, m] of [['s5', 5], ['s10', 10]]) { const h = tr.past, a = h[h.length - 1], b = h[h.length - 1 - m]; r[L[k] + pos[q]] = a && b ? Math.round((a[q] - b[q]) * 1000) : 0; } }
    if (w) {
      for (let q = 0; q < n; q++) { const v = pos[q]; r[L.gw + v] = Math.round(w.goodwill[q] * 1000); r[L.sav + v] = Math.round(w.savvy[q] * 1000); r[L.esc + v] = w.escLevel[q]; r[L.why + v] = w.escLevel[q] ? WHY[w.warnReason[q]] || 0 : 0; if (w.encroach[q]) r[L.enc + v] = w.encroach[q].spot; }
      const c = w.coal, b = w.block; r[L.imp] = Math.round(w.impatience * 1000);
      if (c && c.target >= 0) { r[L.cm] = CMODE[c.mode] || 0; r[L.ct] = at(c.target); r[L.cr] = REASON[c.reason] || 0; r[L.cp] = at(c.partner); for (const q of c.responders || []) r[L.resp + pos[q]] = 1; }
      if (b && b.active) { r[L.bt] = at(b.target); r[L.bp] = at(b.partner); r[L.bl] = at(b.leaker); (b.gates || []).slice(0, 8).forEach((g, i) => { r[L.gate + i] = g; }); }
    }
    if (sc) for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { const u = pos[i] * NP + pos[j], v = i * G.n + j; r[L.un + u] = cl(sc.unprovoked[v] * 2000); r[L.fo + u] = cl(sc.forced[v] * 2000); r[L.ub + u] = cl(sc.unprovokedBreaks[v] * 100); r[L.fe + u] = cl(sc.fedBlocked[v] * 100); if (tr) r[L.lo + u] = cl(tr.loop[v] * 100); }
    for (const e of G ? FFA.recentEmotes(G, round, 3) : []) {
      if (e.from === p && e.round === round) continue; const to = (e.to >= 0 ? [e.to] : Array.from({ length: n }, (_, q) => q)).map(at), a = pos[e.from] * NP, tg = at(e.target);
      if (e.type === 'fist_bump' || e.type === 'thumbs_up') for (const q of to) r[L.ef + a + q] = 1;
      else if (e.type === 'attack_me') for (const q of to) r[L.em + a + q] = 1;
      else if (e.type === 'frown' || e.type === 'furious' || e.type === 'gg') for (const q of to) r[L.ew + a + q] = Math.max(r[L.ew + a + q], e.type === 'frown' ? 1 : e.type === 'furious' ? 2 : 3);
      else if (tg >= 0 && (e.type === 'attack_target' || e.type === 'victory')) r[L.ea + a + tg] = 1;
      else if (tg >= 0 && e.type === 'cards') r[L.ec + a + tg] = 1;
    }
  }
  const chunk = (c, R) => Math.max(1, Math.min(R, Math.floor([1, 2, 3, R / 4, R / 2, 3 * R / 4, R][c] + 0.5)));
  const moveAmt = (c, a, mn) => c < 5 ? mn + Math.round([0, .25, .5, .75, 1][c] * (a - mn)) : Math.max(mn, a - (c - 4));
  const canAttack = (S, p, ctx) => ctx.live.some(f => S.o[f] === p && S.t[f] >= 2 && ctx.adj[f].some(w => S.o[w] >= 0 && S.o[w] !== p));
  const canFort = (S, p, ctx) => ctx.live.some(f => S.o[f] === p && S.t[f] >= 2 && ctx.adj[f].some(w => S.o[w] === p));

  function playTurn(net, S, p, ctx, opts, deps) {       // env.js: netTurn
    const H = opts.hands, n = opts.nPlayers, rng = opts.rng || Math.random, rec = deps.rec || (() => {}), G = opts.ledger, isCap = deps.isCap || (() => false), pos = Array.from({ length: n }, (_, q) => opts.order && opts.order.indexOf(q) >= 0 ? opts.order.indexOf(q) : q);
    const ask = (kind, x) => net.act(record(net, kind, p, S, opts, x, pos)).a, rollOnce = deps.rollOnce || FFA.rollDiceOnce; let R = FFA.incomeN(S, p, ctx, opts.capSet) + (opts.extra || 0), b;
    const best = () => bestSet(H[p], S, p, opts.cards, S.k), trade = s => { const r = deps.doTrade(p, s); rec('trade', r.spot, -1, r.v, 0, true, r); R += r.v; };
    // The finisher: if the whole game can be won this turn for certain, take it, now. No stalling.
    const bb = deps.bbBattle; let plan = null; const look = r => plan || (plan = FIN.surePlan(S, p, r, ctx, bb));
    const deploy = () => { if (look(R)) { let todo = plan.deploys; plan.deploys = []; if (!todo.length) todo = [[plan.steps[0].f, R]]; for (const [i, n] of todo) { const m = Math.min(n, R); if (m > 0) { S.t[i] += m; R -= m; rec('deploy', i, -1, m); } } } for (let k = 0; R > 0; k++) { const [i, c] = ask(K.deploy, { R }), m = k >= 11 ? R : chunk(c, R); S.t[i] += m; R -= m; rec('deploy', i, -1, m); } };
    while (H[p].length >= 5 && (b = best())) trade(b); while (!look(R) && (b = best())) { if (!FIN.surePlan(S, p, R + FFA.setValue(b.map(i => H[p][i]), opts.cards, S.k), ctx, bb) && ask(K.trade, { R })[0] !== 1) break; trade(b); } deploy();
    for (let k = 0; k < (plan ? 300 : 120) && canAttack(S, p, ctx); k++) {
      const step = look(0) ? plan.steps.shift() : null, [f, w, one] = step ? [step.f, step.w, 0] : ask(K.attack, {}); if (f < 0) break; const ow = S.o[w], d0 = S.t[w], t0 = G ? FFA.boardTotalTroops(S, ctx) : 0, i0 = G ? FFA.incomeN(S, ow, ctx, opts.capSet) : 0; let won, res = 0, least = 3, rr = null, commit = S.t[f] - 1;
      if (one === 1) { rr = rollOnce(S, f, w, isCap(w), rng); won = rr.won; least = rr.ad; } else { const mA = S.t[f] - 1; commit = step ? Math.min(mA, step.commit) : BOTS.optimalBlitzCommit(mA, S.t[w], isCap(w), deps.bbBattle); res = mA - commit; S.t[f] = commit + 1; won = deps.attack(S, f, w, rng); S.t[f] += res; }
      if (G) FFA.recordAttackKarma(G, p, ow, won ? d0 : Math.max(0, d0 - S.t[w]), Math.max(0, i0 - (FFA.isAlive(S, ow, ctx) ? FFA.incomeN(S, ow, ctx, opts.capSet) : 0)), t0, one === 1);
      if (!won && step) plan = null;
      if (won) { S.cap = 1; const surv = S.t[w], a = surv + res, mn = Math.min(least, surv); S.t[w] = a; S.t[f] = 1; if (step) { const later = plan.steps.filter(x => x.f === f).reduce((t, x) => t + x.commit + Math.max(0, x.send - FIN.certain(S.t[x.w], bb).s), 0), m = Math.max(mn, Math.min(a, a - later)); S.t[w] = m; S.t[f] = 1 + a - m; } else if (a > mn) { const m = moveAmt(ask(K.movein, { a, mn, f, w })[0], a, mn); S.t[w] = m; S.t[f] = 1 + a - m; } }
      const via = { portal: FFA.isPortalLink(ctx, opts.portals, f, w) }; if (rr) rec('roll', f, w, rr.la, rr.ld, won, Object.assign(via, { A: rr.A, D: rr.D })); else rec('attack', f, w, commit, d0, won, via);
      if (won && !FFA.isAlive(S, ow, ctx)) { const st = deps.onEliminate(p, ow); rec('elim', f, w, ow, st, true); if (deps.checkWin()) return; if (H[p].length >= 5) { while (H[p].length >= 5 && (b = best())) trade(b); deploy(); } }
    }
    if (canFort(S, p, ctx)) { const [f, w, c] = ask(K.fortify, {}); if (f >= 0) { const m = chunk(c, S.t[f] - 1); S.t[f] -= m; S.t[w] += m; rec('fortify', f, w, m); } }
  }

  // ---------- registering ----------
  const BOOK = S7 ? S7.buildSeer7Config({}) : null;
  const NETS = { alpha1: { name: 'Alpha 1 (Neural net)', short: 'Alpha 1', file: 'weights/alpha1.bin' }, alpha2: { name: 'Alpha 2 (Neural net)', short: 'Alpha 2', file: 'weights/alpha2.bin' }, alpha3: { name: 'Alpha 3 (Neural net)', short: 'Alpha 3', file: 'weights/alpha3.bin' } }, loaded = {}, pending = {};
  function ready(key) {                                 // resolves when the net's file is here; true for every other bot
    if (!NETS[key] || loaded[key]) return Promise.resolve(true);
    return pending[key] || (pending[key] = fetch(NETS[key].file).then(r => { if (!r.ok) throw new Error(NETS[key].file + ': HTTP ' + r.status); return r.arrayBuffer(); }).then(b => { loaded[key] = new Net(b); return true; }).catch(e => { delete pending[key]; throw e; }));
  }
  for (const key in NETS) {
    const other = FFA.getBot('seer4');                  // for the draft and placement, and for maps the net was never trained on
    FFA.registerBot(key, Object.assign({}, other, { key, name: NETS[key].name, shortName: NETS[key].short, playTurn(S, p, ctx, opts, deps) {
      if (!loaded[key] && NODE) { const b = require('fs').readFileSync(require('path').join(__dirname, '..', NETS[key].file)); loaded[key] = new Net(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)); }
      const net = loaded[key], fits = net && ctx.adj.length === net.N && ctx.live.length === net.N && opts.nPlayers <= NP && net.adj.every((a, i) => a.length === ctx.adj[i].length && a.every(j => ctx.adj[i].includes(j)));
      if (!fits || net.L.gw === undefined) return fits ? playTurn(net, S, p, ctx, opts, deps) : other.playTurn(S, p, ctx, opts, deps);
      const o2 = Object.assign({}, opts, { alliancesOn: false, bookCtx: ctx }), S0 = { o: S.o.slice(), t: S.t.slice(), c: S.c.slice(), k: S.k, cap: 0, mv: p }, hits = [], seen = new Set();
      if (FFA.watchRound) FFA.watchRound(opts.ledger, S, ctx, opts.roundIdx); BOOK.onTurnStart(S, p, ctx, o2);
      playTurn(net, S, p, ctx, o2, Object.assign({}, deps, { attack(S1, f, w, ...x) { if (!seen.has(w)) { seen.add(w); hits.push([f, w, true]); } return deps.attack(S1, f, w, ...x); }, rollOnce(S1, f, w, ...x) { hits.push([f, w, 'SLOW', 1]); return (deps.rollOnce || FFA.rollDiceOnce)(S1, f, w, ...x); } }));
      if (FFA.isAlive(S, p, ctx)) BOOK.onPlanChosen(S0, p, { tag: key, attacks: hits }, null, ctx, o2);
    } }));
  }
  const isReady = key => !NETS[key] || !!loaded[key];
  const api = { Net, record, ready, isReady, playTurn, NETS, loaded }; if (NODE) module.exports = api; else root.NETFFA = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
