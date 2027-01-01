// ================= Seer 6: Alpha 2 Behavioral Mimic =================
// Replicates Alpha 2's 5-phase Classic Fixed 6p FFA policy (Trade, Deploy, Attack/Slow/Stop,
// Move-In, Fortify + FINISHER.surePlan) using map-agnostic graph+threat+ledger features and a
// compact distilled scorer embedded directly in JS (zero external .bin downloads, <1.5 ms/turn).
//
// Strict fair play: reads ONLY public board state, shared public opts.ledger, and own hand.
// Zero botKey checks, zero hidden-hand reads, zero hardcoded Classic territory indices.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(
      require('./ffa.js'),
      require('./bots.js'),
      require('./finisher.js')
    );
  } else {
    root.SEER6 = factory(root.FFA, root.FFA_BOTS, root.FINISHER);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (FFA, BOTS, FIN) {
  'use strict';

  const { bbStats, optimalBlitzCommit } = BOTS;
  const chunk = (c, R) => Math.max(1, Math.min(R, Math.floor([1, 2, 3, R / 4, R / 2, 3 * R / 4, R][c] + 0.5)));
  const moveAmt = (c, a, mn) => c < 5 ? mn + Math.round([0, .25, .5, .75, 1][c] * (a - mn)) : Math.max(mn, a - (c - 4));
  const baseInc = n => Math.max(3, Math.floor(n / 3));

  // Feature dimensions (shared between inference and C++ trainer -> 0% train/serve skew)
  const DIMS = {
    trade: 28,
    deploy: 44,
    stop: 44,
    blitz: 76,
    slow: 35,
    movein: 28,
    fskip: 26,
    fort: 46
  };
  const MOV_CLASSES = 7; // [0=min, 1=25%, 2=50%, 3=75%, 4=all, 5=leave1, 6=leave2]

  // Fast memoized BB odds lookup (cuts live turn latency from ~4ms to <0.8ms!)
  const BB_FAST_CACHE = new Map();
  function bbFast(a, d, cap, bb) {
    if (a <= 0) return { p: 0, expA: 0, expD: d, winExpA: 0 };
    if (d <= 0) return { p: 1, expA: a, expD: 0, winExpA: a };
    let sa = a, sd = d, sc = 1;
    if (a > 100 || d > 100) {
      sc = 100 / Math.max(a, d);
      sa = Math.max(1, Math.round(a * sc));
      sd = Math.max(1, Math.round(d * sc));
    }
    const key = (sa << 8) | (sd << 1) | (cap ? 1 : 0);
    let r = BB_FAST_CACHE.get(key);
    if (!r) {
      const raw = bb(sa, sd, !!cap);
      let expA = 0, expD = 0;
      for (let i = 1; i <= sa; i++) if (raw.w[i]) expA += i * raw.w[i];
      for (let j = 1; j <= sd; j++) if (raw.l[j]) expD += j * raw.l[j];
      const winExpA = raw.p > 1e-6 ? expA / raw.p : 0;
      r = { p: raw.p, expA, expD, winExpA };
      if (BB_FAST_CACHE.size < 16384) BB_FAST_CACHE.set(key, r);
    }
    return sc === 1 ? r : { p: r.p, expA: r.expA / sc, expD: r.expD / sc, winExpA: r.winExpA / sc };
  }

  // Exact single-roll win probability approximation (or fast lookup for 1-3 vs 1-2)
  function bbWinP(a, d, cap, bb) {
    return bbFast(a, d, cap, bb).p;
  }

  // Cached per-map topology (closeness, 3-hop reach, eigenvector centrality, degree, hop matrix — 100% map-agnostic)
  const TOPO_CACHE = new WeakMap();
  function getTopo(ctx) {
    let tp = TOPO_CACHE.get(ctx);
    if (tp) return tp;
    const N = ctx.adj.length;
    const hop = Array.from({ length: N }, (_, s) => {
      const d = new Int8Array(N).fill(99);
      d[s] = 0;
      const q = [s];
      for (let k = 0; k < q.length; k++) {
        for (const j of ctx.adj[q[k]]) {
          if (d[j] === 99) { d[j] = d[q[k]] + 1; q.push(j); }
        }
      }
      return d;
    });
    let eig = new Float64Array(N).fill(1);
    for (let it = 0; it < 60; it++) {
      const y = new Float64Array(N);
      let mx = 1e-9;
      for (let i = 0; i < N; i++) {
        let s = eig[i];
        const nb = ctx.adj[i];
        for (let k = 0; k < nb.length; k++) s += eig[nb[k]];
        y[i] = s;
        if (s > mx) mx = s;
      }
      for (let i = 0; i < N; i++) y[i] /= mx;
      eig = y;
    }
    const geo = Array.from({ length: N }, (_, i) => {
      let sumD = 0, r3 = 0;
      const di = hop[i];
      for (let j = 0; j < N; j++) {
        sumD += Math.min(20, di[j]);
        if (di[j] <= 3) r3++;
      }
      return [
        (N - 1) / Math.max(1, sumD),
        r3 / Math.max(1, N),
        eig[i],
        ctx.adj[i].length / 6
      ];
    });
    const hub = new Float32Array(N);
    for (let i = 0; i < N; i++) hub[i] = 0.35 * geo[i][0] + 0.25 * geo[i][1] + 0.25 * geo[i][2] + 0.15 * geo[i][3];

    const nodeConts = Array.from({ length: N }, () => []);
    const nodeIsGate = new Uint8Array(N);
    for (let ci = 0; ci < ctx.conts.length; ci++) {
      const ct = ctx.conts[ci];
      if (!ct.m.length || !ct.bonus) continue;
      const inSet = new Set(ct.m);
      for (const u of ct.m) {
        nodeConts[u].push(ci);
        if (ctx.adj[u].some(w => !inSet.has(w))) nodeIsGate[u] = 1;
      }
    }
    tp = { hop, geo, hub, nodeConts, nodeIsGate };
    TOPO_CACHE.set(ctx, tp);
    return tp;
  }

  function bestSet(hand, S, p, cards, k) {
    let best = null, bs = -1e9;
    for (let a = 0; a < hand.length; a++) {
      for (let b = a + 1; b < hand.length; b++) {
        for (let c = b + 1; c < hand.length; c++) {
          const cs = [hand[a], hand[b], hand[c]];
          if (!FFA.isSet(cs)) continue;
          const v = FFA.setValue(cs, cards, k) + (FFA.bonusSpot(cs, S, p) >= 0 ? 2 : 0) - 2.6 * cs.filter(x => x.s === 3).length;
          if (v > bs) { bs = v; best = [a, b, c]; }
        }
      }
    }
    return best;
  }

  // ==================== SHARED RICH BOARD SNAPSHOT (MAP-AGNOSTIC) ====================
  function scanRich(S, p, R, ctx, opts, bb) {
    const nP = opts.nPlayers || 6;
    const N = S.o.length;
    const topo = getTopo(ctx);
    const L = opts.ledger || null;
    const seen = L && L.seen ? L.seen : null;

    const troops = new Int32Array(nP);
    const terrs = new Int16Array(nP);
    const maxS = new Int32Array(nP);
    const maxIdx = new Int16Array(nP).fill(-1);
    let alive = 0, totalTr = 0, maxF = -1, maxFT = -1;

    const isBd = new Uint8Array(N);
    const adjEnCnt = new Uint8Array(N);
    const adj1t = new Uint8Array(N);
    const adjMinD = new Int16Array(N).fill(9999);
    const adjMaxD = new Int16Array(N);
    const e1 = new Float32Array(N);
    const e2 = new Float32Array(N);

    // Per-node max adjacent stack of each player q
    const nb = Array.from({ length: N }, () => new Int32Array(nP));

    for (const i of ctx.live) {
      const o = S.o[i];
      if (o >= 0 && o < nP) {
        if (terrs[o] === 0) alive++;
        terrs[o]++;
        troops[o] += S.t[i];
        totalTr += S.t[i];
        if (S.t[i] > maxS[o]) { maxS[o] = S.t[i]; maxIdx[o] = i; }
      }
      let ec = 0, c1 = 0, mnD = 9999, mxD = 0;
      const aList = ctx.adj[i];
      for (let k = 0; k < aList.length; k++) {
        const w = aList[k], ow = S.o[w];
        if (ow >= 0 && ow < nP) {
          if (S.t[w] > nb[i][ow]) nb[i][ow] = S.t[w];
          if (ow !== o) {
            ec++;
            const d = S.t[w];
            if (d === 1) c1++;
            if (d < mnD) mnD = d;
            if (d > mxD) mxD = d;
          }
        }
      }
      adjEnCnt[i] = ec;
      e1[i] = ec;
      adj1t[i] = c1;
      adjMinD[i] = mnD;
      adjMaxD[i] = mxD;
      if (ec > 0) {
        isBd[i] = 1;
        if (o === p && S.t[i] > maxFT) { maxFT = S.t[i]; maxF = i; }
      }
    }
    for (const i of ctx.live) {
      const o = S.o[i];
      let s2 = 0;
      const aList = ctx.adj[i];
      for (let k = 0; k < aList.length; k++) {
        const w = aList[k];
        if (S.o[w] >= 0 && S.o[w] !== o) s2 += e1[w];
      }
      e2[i] = s2;
    }

    // Continent stats (owner, per-player counts, remaining enemy troops for ego)
    const nC = ctx.conts.length;
    const contOwner = new Int8Array(nC).fill(-1);
    const contRem = new Int16Array(nC);
    const contRemTr = new Int32Array(nC);
    const contCnt = Array.from({ length: nP }, () => new Int16Array(nC));
    const heldBon = new Int16Array(nP);
    const inc = new Int16Array(nP);
    for (let ci = 0; ci < nC; ci++) {
      const ct = ctx.conts[ci];
      if (!ct.m.length || !ct.bonus) continue;
      const o0 = S.o[ct.m[0]];
      let allSame = (o0 >= 0 && o0 < nP), remNotP = 0, remT = 0;
      for (const u of ct.m) {
        const ou = S.o[u];
        if (ou >= 0 && ou < nP) contCnt[ou][ci]++;
        if (ou !== o0) allSame = false;
        if (ou !== p) { remNotP++; remT += S.t[u]; }
      }
      contRem[ci] = remNotP;
      contRemTr[ci] = remT;
      if (allSame) {
        contOwner[ci] = o0;
        heldBon[o0] += ct.bonus;
      }
    }

    const cards = new Int8Array(nP);
    const eff = new Float64Array(nP);
    const share = new Float64Array(nP);
    const sq = new Float64Array(nP);
    const stRatio = new Float32Array(nP);
    const tsh = new Float64Array(nP);
    const score = new Float64Array(nP);
    const run = new Uint8Array(nP);
    const atOrder = new Float32Array(nP);
    let leader = -1, maxOppTr = -1, maxOppBon = 0, maxOppInc = 0, maxOppCards = 0, maxOppSq = 0;
    let totEff = 0, incT = 0, nextAlive = -1;

    for (let step = 1; step < nP; step++) {
      const q = (p + step) % nP;
      if (terrs[q] > 0) { nextAlive = q; break; }
    }
    for (let q = 0; q < nP; q++) {
      atOrder[q] = ((q - p + nP) % nP) / 5;
      if (terrs[q] <= 0) continue;
      inc[q] = FFA.incomeN(S, q, ctx, opts.capSet);
      incT += inc[q];
      cards[q] = opts.hands && opts.hands[q] ? opts.hands[q].length : (S.c[q] || 0);
      stRatio[q] = maxS[q] / Math.max(1, troops[q]);
      tsh[q] = troops[q] / Math.max(1, totalTr);
      eff[q] = troops[q] + inc[q] + 2.5 * cards[q];
      totEff += eff[q];
      score[q] = troops[q] + 2.5 * inc[q] + 2.8 * cards[q];
      if (q !== p) {
        if (troops[q] > maxOppTr) { maxOppTr = troops[q]; leader = q; }
        if (heldBon[q] > maxOppBon) maxOppBon = heldBon[q];
        if (inc[q] > maxOppInc) maxOppInc = inc[q];
        if (cards[q] > maxOppCards) maxOppCards = cards[q];
      }
    }
    let s2 = 1e-6;
    for (let q = 0; q < nP; q++) {
      share[q] = eff[q] / Math.max(1, totEff);
      s2 += share[q] * share[q];
    }
    for (let q = 0; q < nP; q++) {
      sq[q] = (share[q] * share[q]) / s2;
      if (q !== p && sq[q] > maxOppSq) maxOppSq = sq[q];
    }

    // Exact runaway-leader flag matching Alpha 2
    let top1 = -1, top2 = -1;
    for (let q = 0; q < nP; q++) {
      if (score[q] > top1) { top2 = top1; top1 = score[q]; }
      else if (score[q] > top2) top2 = score[q];
    }
    let sumRun = 0;
    for (let q = 0; q < nP; q++) {
      if (terrs[q] <= 0 || alive < 3) continue;
      const oth = (incT - inc[q]) / Math.max(1, alive - 1);
      if (score[q] >= top1 - 1e-6 && (
        tsh[q] >= 0.39 ||
        (tsh[q] >= 0.30 && inc[q] >= Math.max(8, oth * 1.52) && heldBon[q] >= 5) ||
        (score[q] >= top2 * 1.4 && troops[q] >= 30 && heldBon[q] >= 5)
      )) {
        run[q] = 1;
        sumRun++;
      }
    }

    // Exact per-node danger (probability ANY enemy takes i next turn) + next-player threat
    const danger = new Float32Array(N);
    const maxNow = new Float32Array(N);
    const maxSoon = new Float32Array(N);
    const soonNext = new Float32Array(N);
    const front = Array.from({ length: nP }, () => new Int32Array(nP));
    for (const i of ctx.live) {
      const oi = S.o[i];
      if (oi < 0 || oi >= nP) continue;
      let prSafe = 1, mnN = 0, mxS = 0;
      for (let q = 0; q < nP; q++) {
        if (q === oi || terrs[q] <= 0) continue;
        const av = nb[i][q];
        if (av > front[q][oi]) front[q][oi] = av;
        if (av >= 2 && bb) {
          const pNow = bbWinP(av - 1, S.t[i], false, bb);
          const pSoon = bbWinP(av - 1 + inc[q] + (cards[q] >= 4 ? 8 : 0), S.t[i], false, bb);
          if (pNow > mnN) mnN = pNow;
          if (pSoon > mxS) mxS = pSoon;
          if (q === nextAlive) soonNext[i] = pSoon;
          prSafe *= (1 - Math.min(0.999, pSoon));
        }
      }
      maxNow[i] = mnN;
      maxSoon[i] = mxS;
      danger[i] = 1 - prSafe;
    }

    // Exact pairwise kill feasibility (matching Alpha 2 line 63)
    const cost = new Float32Array(nP);
    const killMe = new Float32Array(nP);
    const killOnMe = new Float32Array(nP);
    let maxKillByMe = 0, maxKillOnMe = 0;
    for (let q = 0; q < nP; q++) cost[q] = troops[q] * 1.18 + terrs[q];
    for (let q = 0; q < nP; q++) {
      if (q === p || terrs[q] <= 0) continue;
      if (front[p][q] > 0) {
        killMe[q] = Math.min(2, (front[p][q] + R) / Math.max(1, cost[q]));
        if (killMe[q] > maxKillByMe) maxKillByMe = killMe[q];
      }
      if (front[q][p] > 0) {
        killOnMe[q] = Math.min(2, (front[q][p] + inc[q] + (cards[q] >= 4 ? 8 : 0)) / Math.max(1, cost[p]));
        if (killOnMe[q] > maxKillOnMe) maxKillOnMe = killOnMe[q];
      }
    }

    // Exact second-hand karma sp & sr + direct permanent/recent karma + style channels
    const kpDiff = new Float32Array(nP);
    const krDiff = new Float32Array(nP);
    const spArr = new Float32Array(nP);
    const srArr = new Float32Array(nP);
    const styAtk = new Float32Array(nP);
    const styBrk = new Float32Array(nP);
    const zeroRate = new Float32Array(nP);
    const styBig = new Float32Array(nP);
    let avgOppZero = 0, nOpp = 0;
    if (L) {
      // Compute total outgoing perm/recent karma per player
      const allP = new Float64Array(nP), allR = new Float64Array(nP);
      for (let q = 0; q < nP; q++) {
        if (terrs[q] <= 0) continue;
        for (let j = 0; j < nP; j++) if (terrs[j] > 0) {
          allP[q] += L.perm[q * nP + j];
          allR[q] += L.recent[q * nP + j];
        }
      }
      let sumWp = 0, sumWr = 0, cntO = 0;
      const wp = new Float64Array(nP), wr = new Float64Array(nP);
      for (let q = 0; q < nP; q++) {
        if (q === p || terrs[q] <= 0) continue;
        kpDiff[q] = L.perm[q * nP + p] - L.perm[p * nP + q];
        krDiff[q] = L.recent[q * nP + p] - L.recent[p * nP + q];
        wp[q] = allP[q] - L.perm[q * nP + p];
        wr[q] = allR[q] - L.recent[q * nP + p];
        sumWp += wp[q]; sumWr += wr[q]; cntO++;
      }
      const mp = sumWp / Math.max(1, cntO), mr = sumWr / Math.max(1, cntO);
      for (let q = 0; q < nP; q++) if (q !== p && terrs[q] > 0) {
        spArr[q] = Math.max(-2, Math.min(2, (wp[q] - mp) * 5));
        srArr[q] = Math.max(-2, Math.min(2, (wr[q] - mr) * 5));
      }
    }
    for (let q = 0; q < nP; q++) {
      if (terrs[q] <= 0) continue;
      if (seen) {
        styAtk[q] = Math.min(2, seen.sty[q * 4 + 0] / 10);
        styBrk[q] = Math.min(2, seen.sty[q * 4 + 1] / 5);
        zeroRate[q] = seen.sty[q * 4 + 2];
        styBig[q] = seen.sty[q * 4 + 3];
      }
      if (q !== p) { avgOppZero += zeroRate[q]; nOpp++; }
    }
    avgOppZero /= Math.max(1, nOpp);

    // 2-hop 1-troop reach count per node
    const twoHop1t = new Uint8Array(N);
    for (const i of ctx.live) {
      let c = 0;
      for (const a of ctx.adj[i]) {
        if (S.o[a] >= 0 && S.o[a] !== p && S.t[a] <= 2) {
          if (S.t[a] === 1) c++;
          for (const b of ctx.adj[a]) {
            if (b !== i && S.o[b] >= 0 && S.o[b] !== p && S.t[b] === 1) c++;
          }
        }
      }
      twoHop1t[i] = Math.min(12, c);
    }

    const myTr = Math.max(1, troops[p]);
    const myShare = troops[p] / Math.max(1, totalTr);
    const maxOppShare = Math.max(0, maxOppTr) / Math.max(1, totalTr);
    const leadGap = myShare - maxOppShare;

    const cardSpots = new Uint8Array(N);
    const symCnt = [0, 0, 0, 0];
    if (opts.hands && opts.hands[p]) {
      for (const cc of opts.hands[p]) {
        if (cc.t >= 0 && cc.t < N) cardSpots[cc.t] = 1;
        if (cc.s >= 0 && cc.s < 4) symCnt[cc.s]++;
      }
    }

    const bi = {
      nP, N, topo, L, seen, troops, terrs, maxS, maxIdx, maxF, maxFT, alive, totalTr,
      isBd, adjEnCnt, adj1t, adjMinD, adjMaxD, e1, e2, contOwner, contRem, contRemTr, contCnt,
      heldBon, inc, leader, maxOppTr, maxOppBon, maxOppInc, maxOppCards, maxOppSq,
      cards, share, sq, run, sumRun, nextAlive, atOrder, danger, maxNow, maxSoon, soonNext,
      killMe, killOnMe, maxKillByMe, maxKillOnMe, kpDiff, krDiff, spArr, srArr,
      styAtk, styBrk, zeroRate, styBig, avgOppZero, stRatio, twoHop1t,
      myTr, myShare, maxOppShare, leadGap, cardSpots, symCnt, nci: null
    };
    const nci = new Array(N);
    for (let u = 0; u < N; u++) {
      let bon = 0, ownByMe = 0, ownByOpp = 0, oppBon = 0, bestRem = 99, bestRemTr = 9999;
      let myFrac = 0, ownFrac = 0, maxOppFrac = 0;
      const ou = S.o[u];
      const cis = topo.nodeConts[u];
      for (let k = 0; k < cis.length; k++) {
        const ci = cis[k], ct = ctx.conts[ci], sz = Math.max(1, ct.m.length);
        if (ct.bonus > bon) bon = ct.bonus;
        if (contOwner[ci] === p) ownByMe = 1;
        else if (contOwner[ci] >= 0) { ownByOpp = 1; if (ct.bonus > oppBon) oppBon = ct.bonus; }
        if (contRem[ci] < bestRem) { bestRem = contRem[ci]; bestRemTr = contRemTr[ci]; }
        const mf = contCnt[p][ci] / sz;
        if (mf > myFrac) myFrac = mf;
        if (ou >= 0 && ou < nP) { const of = contCnt[ou][ci] / sz; if (of > ownFrac) ownFrac = of; }
        for (let q = 0; q < nP; q++) if (q !== p) { const qf = contCnt[q][ci] / sz; if (qf > maxOppFrac) maxOppFrac = qf; }
      }
      nci[u] = { bon, ownByMe, ownByOpp, oppBon, bestRem, bestRemTr, myFrac, ownFrac, maxOppFrac };
    }
    bi.nci = nci;

    // Multi-hop shortest-path distance arrays (GNN-equivalent 2-4 hop spatial lookahead, <0.02ms)
    const distOppCont = new Uint8Array(N).fill(8);
    const distMyCont = new Uint8Array(N).fill(8);
    const distKill = new Uint8Array(N).fill(8);
    const distLead = new Uint8Array(N).fill(8);
    // Find ego's best uncompleted continent (highest ownership fraction > 0.25)
    let bestMyCi = -1, bestMyF = 0.25;
    for (let ci = 0; ci < nC; ci++) {
      const ct = ctx.conts[ci];
      if (!ct.m.length || !ct.bonus || contOwner[ci] === p) continue;
      const mf = contCnt[p][ci] / ct.m.length;
      if (mf > bestMyF) { bestMyF = mf; bestMyCi = ci; }
    }
    const leadTarget = run.some(x => x) ? run.findIndex(x => x === 1 && x !== p) : leader;
    const oppContNodes = [], myContNodes = [], killNodes = [], leadNodes = [];
    for (const v of ctx.live) {
      const ov = S.o[v];
      if (ov < 0 || ov === p) continue;
      if (nci[v].ownByOpp) oppContNodes.push(v);
      if (bestMyCi >= 0 && topo.nodeConts[v].includes(bestMyCi)) myContNodes.push(v);
      if (terrs[ov] <= 3 || cards[ov] >= 4 || killMe[ov] >= 0.7) killNodes.push(v);
      if (ov === leadTarget) leadNodes.push(v);
    }
    const fillMinHop = (targets, outArr) => {
      if (!targets.length) return;
      for (const u of ctx.live) {
        let best = 8;
        const hu = topo.hop[u];
        for (let k = 0; k < targets.length; k++) {
          const d = hu[targets[k]];
          if (d < best) best = d;
        }
        outArr[u] = best;
      }
    };
    fillMinHop(oppContNodes, distOppCont);
    fillMinHop(myContNodes, distMyCont);
    fillMinHop(killNodes, distKill);
    fillMinHop(leadNodes, distLead);
    bi.distOppCont = distOppCont;
    bi.distMyCont = distMyCont;
    bi.distKill = distKill;
    bi.distLead = distLead;
    return bi;
  }

  function nodeContInfo(u, S, p, bi, ctx) {
    return bi.nci[u];
  }

  // ==================== EXACT FEATURE EXTRACTORS ====================
  function extractTradeFeats(S, p, R, ctx, opts, deps) {
    const out = new Float32Array(DIMS.trade);
    const hand = opts.hands && opts.hands[p] ? opts.hands[p] : [];
    const bs = bestSet(hand, S, p, opts.cards || 'fixed', S.k);
    if (!bs) return null;
    const cs = bs.map(i => hand[i]);
    const tv = FFA.setValue(cs, opts.cards || 'fixed', S.k);
    const bi = scanRich(S, p, R, ctx, opts, deps && deps.bbBattle);
    let minD = 999, maxMyDanger = 0;
    for (const i of ctx.live) if (S.o[i] === p) {
      if (bi.adjMinD[i] < minD) minD = bi.adjMinD[i];
      if (bi.danger[i] > maxMyDanger) maxMyDanger = bi.danger[i];
    }

    out[0] = hand.length === 3 ? 1 : 0;
    out[1] = hand.length >= 4 ? 1 : 0;
    out[2] = tv === 4 ? 1 : 0;
    out[3] = tv === 6 ? 1 : 0;
    out[4] = tv === 8 ? 1 : 0;
    out[5] = tv >= 10 ? 1 : 0;
    out[6] = cs.some(x => x.s === 3) ? 1 : 0;
    out[7] = FFA.bonusSpot(cs, S, p) >= 0 ? 1 : 0;
    out[8] = Math.min(2, R / 15);
    out[9] = Math.min(3, (opts.roundIdx || 0) / 40);
    out[10] = bi.alive / 6;
    out[11] = bi.myShare;
    out[12] = bi.maxOppShare;
    out[13] = bi.leadGap;
    out[14] = Math.min(2, bi.terrs[p] / 15);
    out[15] = Math.min(2, bi.heldBon[p] / 8);
    out[16] = Math.min(2, bi.maxOppBon / 8);
    out[17] = bi.stRatio[p];
    out[18] = minD <= 2 ? 1 : 0;
    out[19] = Math.log1p(bi.troops[p]) / 5;
    out[20] = bi.sq[p];
    out[21] = bi.sumRun;
    out[22] = bi.maxKillByMe;
    out[23] = bi.maxKillOnMe;
    out[24] = maxMyDanger;
    out[25] = bi.symCnt[3] / 2;
    out[26] = Math.min(1, (opts.roundIdx || 0) / 125);
    out[27] = bi.avgOppZero;
    return out;
  }

  function extractDeployCands(S, p, R, ctx, opts, deps) {
    const bb = deps && deps.bbBattle;
    const bi = scanRich(S, p, R, ctx, opts, bb);
    const round = opts.roundIdx || 0;
    const maxFHas1t = (bi.maxF >= 0 && bi.adj1t[bi.maxF] > 0) ? 1 : 0;
    const maxFMinD = bi.maxF >= 0 ? Math.min(2, Math.log1p(bi.adjMinD[bi.maxF]) / 3) : 2;
    const nodes = [];
    const feats = [];
    for (const i of ctx.live) {
      if (S.o[i] !== p) continue;
      const f = new Float32Array(DIMS.deploy);
      const ci = nodeContInfo(i, S, p, bi, ctx);
      let touchesOppCont = 0, adjLead = 0, adjWeak = 0, adjRun = 0;
      let onP = 0, odP = 0, bestKill = 0, canCompR = 0, canBrkR = 0;
      const aNow = S.t[i] - 1, aDep = S.t[i] - 1 + R;
      for (const w of ctx.adj[i]) {
        const ow = S.o[w];
        if (ow >= 0 && ow !== p) {
          if (ow === bi.leader) adjLead = 1;
          if (bi.terrs[ow] <= 3) adjWeak = 1;
          if (bi.run[ow]) adjRun = 1;
          if (bi.killMe[ow] > bestKill) bestKill = bi.killMe[ow];
          const pNow = (aNow >= 1 && bb) ? bbWinP(aNow, S.t[w], false, bb) : 0;
          const pDep = (aDep >= 1 && bb) ? bbWinP(aDep, S.t[w], false, bb) : 0;
          if (pNow > onP) onP = pNow;
          if (pDep > odP) odP = pDep;
          const cw = nodeContInfo(w, S, p, bi, ctx);
          if (cw.ownByOpp) {
            touchesOppCont = 1;
            if (pDep >= 0.85) canBrkR = 1;
          }
          if (!cw.ownByMe && cw.bestRem <= 4 && aDep >= cw.bestRemTr + cw.bestRem) canCompR = 1;
        }
      }
      const g = bi.topo.geo[i];
      f[0] = i === bi.maxIdx[p] ? 1 : 0;
      f[1] = i === bi.maxF ? 1 : 0;
      f[2] = S.t[i] / bi.myTr;
      f[3] = Math.log1p(S.t[i]) / 5;
      f[4] = bi.isBd[i];
      f[5] = bi.isBd[i] ? 0 : 1;
      f[6] = bi.adj1t[i] > 0 ? 1 : 0;
      f[7] = Math.min(1.5, bi.adj1t[i] / 4);
      f[8] = bi.adjMinD[i] === 1 ? 1 : 0;
      f[9] = bi.adjMinD[i] <= 2 ? 1 : 0;
      f[10] = bi.adjMinD[i] < 999 ? Math.log1p(bi.adjMinD[i]) / 4 : 1.5;
      f[11] = Math.log1p(bi.adjMaxD[i]) / 5;
      f[12] = bi.adjMaxD[i] > S.t[i] ? 1 : 0;
      f[13] = (ci.ownByMe && bi.topo.nodeIsGate[i]) ? 1 : 0;
      f[14] = touchesOppCont;
      f[15] = (!ci.ownByMe && ci.bestRem <= 3) ? 1 : 0;
      f[16] = ci.ownByMe;
      f[17] = ci.bon / 7;
      f[18] = g[0];
      f[19] = g[1];
      f[20] = g[2];
      f[21] = g[3];
      f[22] = Math.min(2, bi.twoHop1t[i] / 6);
      f[23] = adjLead;
      f[24] = adjWeak;
      f[25] = bi.cardSpots[i];
      f[26] = Math.min(3, round / 40);
      f[27] = bi.alive / 6;
      f[28] = Math.log1p(R) / 3;
      f[29] = bi.danger[i];
      f[30] = bi.maxSoon[i];
      f[31] = bi.soonNext[i];
      f[32] = onP;
      f[33] = odP;
      f[34] = ci.myFrac;
      f[35] = canCompR;
      f[36] = canBrkR;
      f[37] = bestKill;
      f[38] = maxFHas1t;
      f[39] = adjRun || maxFMinD * 0.5;
      f[40] = bi.distOppCont[i] / 8;
      f[41] = bi.distMyCont[i] / 8;
      f[42] = bi.distKill[i] / 8;
      f[43] = bi.distLead[i] / 8;
      nodes.push(i);
      feats.push(f);
    }
    return { nodes, feats, bi };
  }

  function extractAttackCands(S, p, ctx, opts, deps) {
    const bb = deps.bbBattle;
    const isCap = deps.isCap || (() => false);
    const bi = scanRich(S, p, 0, ctx, opts, bb);
    const round = opts.roundIdx || 0;
    const step = opts.stepInTurn || 0;
    const L = bi.L;
    const seen = bi.seen;
    const nP = bi.nP;

    const blitzEdges = [];
    const blitzFeats = [];
    const slowEdges = [];
    const slowFeats = [];

    let minAdjD = 999, bestBlitzP = 0, bestBlitzLoss = 10;
    let canBreakAny = 0, canCompCont = 0, canElimAny = 0;
    let bestContFrac = 0, bestCompTurn = 0, bestSlowRun = 0, maxGateDanger = 0, nFrontStacks = 0;

    for (const i of ctx.live) {
      if (S.o[i] !== p) continue;
      if (bi.isBd[i] && S.t[i] >= 3) nFrontStacks++;
      const ci = nodeContInfo(i, S, p, bi, ctx);
      if (ci.ownByMe && bi.topo.nodeIsGate[i] && bi.danger[i] > maxGateDanger) maxGateDanger = bi.danger[i];
    }

    const myBaseNow = baseInc(bi.terrs[p]);
    const myBasePlus = baseInc(bi.terrs[p] + 1) - myBaseNow;

    for (const f of ctx.live) {
      if (S.o[f] !== p || S.t[f] < 2) continue;
      const a = S.t[f] - 1;
      const fCi = nodeContInfo(f, S, p, bi, ctx);
      const fIsGate = (fCi.ownByMe && bi.topo.nodeIsGate[f]) ? 1 : 0;

      for (const w of ctx.adj[f]) {
        const ow = S.o[w];
        if (ow < 0 || ow === p) continue;
        const d = S.t[w];
        if (d < minAdjD) minAdjD = d;

        const commit = optimalBlitzCommit(a, d, isCap(w), bb);
        const st = bbFast(commit, d, isCap(w), bb);
        const stFull = bbFast(a, d, isCap(w), bb);
        const expLoss = commit - st.expA;
        if (st.p > bestBlitzP) bestBlitzP = st.p;
        if (st.p >= 0.75 && expLoss < bestBlitzLoss) bestBlitzLoss = expLoss;

        const wCi = nodeContInfo(w, S, p, bi, ctx);
        const breaks = wCi.ownByOpp;
        const comps = (!wCi.ownByMe && wCi.bestRem === 1) ? 1 : 0;
        const elims = bi.terrs[ow] === 1 ? 1 : 0;
        const canCompThisTurn = (!wCi.ownByMe && wCi.bestRem <= 4 && a >= wCi.bestRemTr + wCi.bestRem) ? 1 : 0;
        if (breaks && st.p >= 0.72) canBreakAny = 1;
        if (comps && st.p >= 0.72) canCompCont = 1;
        if (elims && st.p >= 0.75) canElimAny = 1;
        if (wCi.myFrac > bestContFrac) bestContFrac = wCi.myFrac;
        if (canCompThisTurn) bestCompTurn = 1;

        const wEnAfter = ctx.adj[w].some(z => z !== f && S.o[z] >= 0 && S.o[z] !== p) ? 1 : 0;
        const fEnAfter = ctx.adj[f].some(z => z !== w && S.o[z] >= 0 && S.o[z] !== p) ? 1 : 0;
        const hitMe = L ? L.recent[ow * nP + p] : 0;
        const klMe = L ? L.lastTurn[ow * nP + p] : 0;
        const brkMe = L ? Math.min(2, L.recentBreaks[ow * nP + p]) : 0;
        const seenHit = seen ? Math.min(2, seen.hit[ow * nP + p] / 20) : 0;
        const seenBrk = seen ? Math.min(2, seen.brk[ow * nP + p] / 5) : 0;
        const oppBaseDrop = baseInc(bi.terrs[ow]) - baseInc(bi.terrs[ow] - 1);
        const forcedMid = (elims && (bi.cards[p] + bi.cards[ow] >= 5)) ? 1 : 0;
        const gw = bi.topo.geo[w];

        // BLITZ candidate features (68)
        const bf = new Float32Array(DIMS.blitz);
        bf[0] = f === bi.maxIdx[p] ? 1 : 0;
        bf[1] = f === bi.maxF ? 1 : 0;
        bf[2] = S.t[f] / bi.myTr;
        bf[3] = Math.log1p(S.t[f]) / 5;
        bf[4] = d === 1 ? 1 : 0;
        bf[5] = d === 2 ? 1 : 0;
        bf[6] = d <= 4 ? 1 : 0;
        bf[7] = Math.log1p(d) / 4;
        bf[8] = Math.min(3, a / Math.max(1, d)) / 3;
        bf[9] = st.p;
        bf[10] = stFull.p >= 0.9999 ? 1 : 0;
        bf[11] = Math.min(3, expLoss / 5);
        bf[12] = Math.min(1, expLoss / bi.myTr);
        bf[13] = Math.min(2, stFull.expA / 30);
        bf[14] = Math.min(2, stFull.expD / 30);
        bf[15] = breaks;
        bf[16] = wCi.oppBon / 7;
        bf[17] = comps;
        bf[18] = (!wCi.ownByMe && wCi.bestRem <= 3) ? 1 : 0;
        bf[19] = (!wCi.ownByMe && wCi.bestRem <= 6) ? (1 / wCi.bestRem) : 0;
        bf[20] = wCi.bon / 7;
        bf[21] = wCi.myFrac;
        bf[22] = wCi.ownFrac;
        bf[23] = wCi.maxOppFrac;
        bf[24] = canCompThisTurn;
        bf[25] = Math.min(2, a / Math.max(1, wCi.bestRemTr + wCi.bestRem));
        bf[26] = elims;
        bf[27] = bi.terrs[ow] <= 3 ? 1 : 0;
        bf[28] = bi.cards[ow] / 5;
        bf[29] = forcedMid;
        bf[30] = bi.killMe[ow];
        bf[31] = oppBaseDrop + (breaks ? wCi.oppBon / 7 : 0);
        bf[32] = myBasePlus;
        bf[33] = ow === bi.leader ? 1 : 0;
        bf[34] = bi.run[ow];
        bf[35] = bi.troops[ow] / Math.max(1, bi.totalTr);
        bf[36] = bi.share[ow];
        bf[37] = bi.sq[ow];
        bf[38] = bi.heldBon[ow] / 7;
        bf[39] = Math.min(2, bi.inc[ow] / 15);
        bf[40] = bi.stRatio[ow];
        bf[41] = bi.styAtk[ow];
        bf[42] = bi.styBrk[ow];
        bf[43] = bi.zeroRate[ow];
        bf[44] = bi.styBig[ow];
        bf[45] = Math.max(-1, Math.min(1, bi.kpDiff[ow] * 4));
        bf[46] = Math.max(-1, Math.min(1, bi.krDiff[ow] * 4));
        bf[47] = bi.spArr[ow];
        bf[48] = bi.srArr[ow];
        bf[49] = Math.min(1, hitMe * 4);
        bf[50] = Math.min(1, klMe * 4);
        bf[51] = brkMe * 0.5 + seenBrk * 0.5;
        bf[52] = seenHit;
        bf[53] = bi.atOrder[ow];
        bf[54] = ow === bi.nextAlive ? 1 : 0;
        bf[55] = wEnAfter;
        bf[56] = fEnAfter;
        bf[57] = Math.min(1.5, bi.adj1t[w] / 4);
        bf[58] = Math.min(2, bi.twoHop1t[w] / 6);
        bf[59] = gw[0];
        bf[60] = gw[1];
        bf[61] = gw[2];
        bf[62] = gw[3];
        bf[63] = bi.danger[w];
        bf[64] = bi.danger[f];
        bf[65] = bi.soonNext[w];
        bf[66] = Math.min(2, bi.adjMaxD[w] / Math.max(1, S.t[f]));
        bf[67] = fIsGate * 0.5 + (S.cap ? 0.5 : 0);
        bf[68] = bi.distOppCont[w] / 8;
        bf[69] = (bi.distOppCont[f] - bi.distOppCont[w]) * 0.5;
        bf[70] = bi.distMyCont[w] / 8;
        bf[71] = (bi.distMyCont[f] - bi.distMyCont[w]) * 0.5;
        bf[72] = bi.distKill[w] / 8;
        bf[73] = (bi.distKill[f] - bi.distKill[w]) * 0.5;
        bf[74] = bi.distLead[w] / 8;
        bf[75] = (bi.distLead[f] - bi.distLead[w]) * 0.5;
        blitzEdges.push([f, w]);
        blitzFeats.push(bf);

        // SLOW-ROLL candidate features (35): separate MY slow rolls from OTHERS' slow rolls!
        if (S.t[f] >= 4 && d >= 4) {
          if (bi.run[ow]) bestSlowRun = 1;
          const sf = new Float32Array(DIMS.slow);
          let othersSlow = 0, mySlow = 0;
          if (L) {
            mySlow = L.recentSlow[p * nP + ow];
            for (let r = 0; r < nP; r++) if (r !== ow && r !== p) othersSlow += L.recentSlow[r * nP + ow];
          }
          sf[0] = f === bi.maxIdx[p] ? 1 : 0;
          sf[1] = f === bi.maxF ? 1 : 0;
          sf[2] = Math.log1p(S.t[f]) / 5;
          sf[3] = Math.log1p(d) / 5;
          sf[4] = Math.min(2, S.t[f] / Math.max(1, d)) / 2;
          sf[5] = S.t[f] >= 40 ? 1 : 0;
          sf[6] = d >= 40 ? 1 : 0;
          sf[7] = S.t[f] >= 100 ? 1 : 0;
          sf[8] = d >= 100 ? 1 : 0;
          sf[9] = ow === bi.leader ? 1 : 0;
          sf[10] = bi.run[ow];
          sf[11] = bi.troops[ow] / Math.max(1, bi.totalTr);
          sf[12] = bi.sq[ow];
          sf[13] = bi.heldBon[ow] / 7;
          sf[14] = bi.terrs[ow] <= 3 ? 1 : 0;
          sf[15] = bi.zeroRate[ow];
          sf[16] = bi.styAtk[ow];
          sf[17] = bi.terrs[p] <= 3 ? 1 : 0;
          sf[18] = bi.myShare;
          sf[19] = bi.sq[p];
          sf[20] = bi.leadGap;
          sf[21] = S.cap ? 1 : 0;
          sf[22] = Math.min(3, round / 40);
          sf[23] = Math.min(1, round / 125);
          sf[24] = bi.alive / 6;
          sf[25] = bi.alive <= 4 ? 1 : 0;
          sf[26] = Math.max(-1, Math.min(1, bi.kpDiff[ow] * 4));
          sf[27] = Math.max(-1, Math.min(1, bi.krDiff[ow] * 4));
          sf[28] = bi.spArr[ow];
          sf[29] = bi.srArr[ow];
          sf[30] = Math.min(2, othersSlow / 5);
          sf[31] = bi.danger[f];
          sf[32] = bi.sumRun;
          sf[33] = bi.atOrder[ow];
          sf[34] = Math.min(3, mySlow / 5);
          slowEdges.push([f, w]);
          slowFeats.push(sf);
        }
      }
    }

    let mySlowTotal = 0;
    if (L) for (let q = 0; q < nP; q++) if (q !== p) mySlowTotal += L.recentSlow[p * nP + q];

    // STOP global features (44) — strictly Markov (zero stepInTurn train/serve skew!)
    const gf = new Float32Array(DIMS.stop);
    gf[0] = S.cap ? 1 : 0;
    gf[1] = Math.min(3, mySlowTotal / 5);
    gf[2] = Math.min(3, round / 40);
    gf[3] = round < 7 ? 1 : 0;
    gf[4] = round < 15 ? 1 : 0;
    gf[5] = round >= 25 ? 1 : 0;
    gf[6] = round >= 50 ? 1 : 0;
    gf[7] = Math.min(1, round / 125);
    gf[8] = bi.alive / 6;
    gf[9] = bi.alive === 2 ? 1 : 0;
    gf[10] = bi.alive === 3 ? 1 : 0;
    gf[11] = bi.alive <= 4 ? 1 : 0;
    gf[12] = Math.min(2, bi.terrs[p] / 15);
    gf[13] = bi.terrs[p] <= 3 ? 1 : 0;
    gf[14] = bi.terrs[p] >= 9 ? 1 : 0;
    gf[15] = (bi.terrs[p] >= 11 && bi.terrs[p] % 3 === 2) ? 1 : 0;
    gf[16] = bi.myShare;
    gf[17] = bi.maxOppShare;
    gf[18] = bi.leadGap;
    gf[19] = bi.sq[p];
    gf[20] = bi.maxOppSq;
    gf[21] = bi.sumRun;
    gf[22] = bi.run[p];
    gf[23] = Math.min(2, bi.heldBon[p] / 8);
    gf[24] = Math.min(2, bi.maxOppBon / 8);
    gf[25] = Math.min(2, bi.inc[p] / 15);
    gf[26] = Math.min(2, bi.maxOppInc / 15);
    gf[27] = bi.stRatio[p];
    gf[28] = bi.cards[p] / 5;
    gf[29] = bi.maxOppCards / 5;
    gf[30] = minAdjD === 1 ? 1 : 0;
    gf[31] = minAdjD <= 2 ? 1 : 0;
    gf[32] = bestBlitzP;
    gf[33] = Math.min(2, bestBlitzLoss / 5);
    gf[34] = canBreakAny;
    gf[35] = canCompCont;
    gf[36] = canElimAny;
    gf[37] = bestContFrac;
    gf[38] = bestCompTurn;
    gf[39] = bi.maxKillByMe;
    gf[40] = bi.maxKillOnMe;
    gf[41] = bi.avgOppZero;
    gf[42] = Math.min(2, nFrontStacks / 4);
    gf[43] = Math.log1p(bi.totalTr) / 6;

    return { stopFeat: gf, blitzEdges, blitzFeats, slowEdges, slowFeats, bi };
  }

  function extractMoveInFeats(S, p, f, w, a, mn, ctx, opts, deps) {
    const bi = scanRich(S, p, 0, ctx, opts, deps && deps.bbBattle);
    const out = new Float32Array(DIMS.movein);
    let fEn = 0, wEn = 0, f1 = 0, w1 = 0, fMx = 0, wMx = 0, fEc = 0, wEc = 0;
    for (const z of ctx.adj[f]) if (z !== w && S.o[z] >= 0 && S.o[z] !== p) { fEn = 1; fEc++; if (S.t[z] === 1) f1++; if (S.t[z] > fMx) fMx = S.t[z]; }
    for (const z of ctx.adj[w]) if (z !== f && S.o[z] >= 0 && S.o[z] !== p) { wEn = 1; wEc++; if (S.t[z] === 1) w1++; if (S.t[z] > wMx) wMx = S.t[z]; }
    const fCi = nodeContInfo(f, S, p, bi, ctx);
    const wCi = nodeContInfo(w, S, p, bi, ctx);

    out[0] = fEn;
    out[1] = wEn;
    out[2] = (fCi.ownByMe && bi.topo.nodeIsGate[f]) ? 1 : 0;
    out[3] = (wCi.ownByMe && bi.topo.nodeIsGate[w]) ? 1 : 0;
    out[4] = fCi.ownByMe;
    out[5] = wCi.ownByMe;
    out[6] = f1 > 0 ? 1 : 0;
    out[7] = w1 > 0 ? 1 : 0;
    out[8] = Math.min(1.5, f1 / 4);
    out[9] = Math.min(1.5, w1 / 4);
    out[10] = Math.log1p(fMx) / 4;
    out[11] = Math.log1p(wMx) / 4;
    out[12] = Math.log1p(a) / 5;
    out[13] = mn / 3;
    out[14] = Math.min(1, (a - mn) / 30);
    out[15] = bi.topo.hub[w] - bi.topo.hub[f];
    out[16] = bi.alive / 6;
    out[17] = bi.alive === 2 ? 1 : 0;
    out[18] = Math.min(3, (opts.roundIdx || 0) / 40);
    out[19] = S.cap ? 1 : 0;
    out[20] = bi.sq[p];
    out[21] = Math.min(1.5, fEc / 4);
    out[22] = Math.min(1.5, wEc / 4);
    out[23] = bi.danger[f];
    out[24] = bi.danger[w];
    out[25] = wCi.myFrac;
    out[26] = fCi.myFrac;
    out[27] = Math.min(2, (bi.twoHop1t[w] - bi.twoHop1t[f]) / 6);
    return out;
  }

  function extractFortifyCands(S, p, ctx, opts, deps) {
    const bi = scanRich(S, p, 0, ctx, opts, deps && deps.bbBattle);
    const N = S.o.length;
    const round = opts.roundIdx || 0;

    const comp = new Int8Array(N).fill(-1);
    const comps = [];
    for (const i of ctx.live) {
      if (S.o[i] !== p || comp[i] >= 0) continue;
      const cid = comps.length;
      const list = [i];
      comp[i] = cid;
      for (let qi = 0; qi < list.length; qi++) {
        for (const v of ctx.adj[list[qi]]) {
          if (S.o[v] === p && comp[v] < 0) { comp[v] = cid; list.push(v); }
        }
      }
      comps.push(list);
    }

    let hasIntGe2 = 0, nBigFronts = 0, hasDeadEndBig = 0, maxGateDanger = 0, hasTrappedFront = 0;
    for (const i of ctx.live) {
      if (S.o[i] !== p) continue;
      if (!bi.isBd[i] && S.t[i] >= 2) hasIntGe2 = 1;
      if (bi.isBd[i] && S.t[i] >= 3) nBigFronts++;
      if (bi.isBd[i] && S.t[i] >= 5 && bi.adjEnCnt[i] === 1 && bi.adjMaxD[i] > S.t[i] * 0.7) hasDeadEndBig = 1;
      if (bi.isBd[i] && S.t[i] >= 5 && bi.adjMinD[i] >= 5) hasTrappedFront = 1;
      const ci = nodeContInfo(i, S, p, bi, ctx);
      if (ci.ownByMe && bi.topo.nodeIsGate[i] && bi.danger[i] > maxGateDanger) maxGateDanger = bi.danger[i];
    }

    const skipFeat = new Float32Array(DIMS.fskip);
    skipFeat[0] = hasIntGe2;
    skipFeat[1] = Math.min(2, nBigFronts / 4);
    skipFeat[2] = nBigFronts === 1 ? 1 : 0;
    skipFeat[3] = bi.stRatio[p];
    skipFeat[4] = bi.alive / 6;
    skipFeat[5] = Math.min(3, round / 40);
    skipFeat[6] = Math.min(1, round / 125);
    skipFeat[7] = Math.min(2, bi.terrs[p] / 15);
    skipFeat[8] = Math.min(2, bi.heldBon[p] / 8);
    skipFeat[9] = bi.maxF >= 0 ? 1 : 0;
    skipFeat[10] = (bi.maxF >= 0 && bi.adj1t[bi.maxF] > 0) ? 1 : 0;
    skipFeat[11] = bi.maxF >= 0 ? Math.min(2, bi.adjMaxD[bi.maxF] / Math.max(1, bi.maxFT)) : 0;
    skipFeat[12] = bi.maxF >= 0 ? bi.topo.hub[bi.maxF] : 0;
    skipFeat[13] = bi.maxF >= 0 ? bi.danger[bi.maxF] : 0;
    skipFeat[14] = bi.maxF >= 0 ? Math.min(2, Math.log1p(bi.adjMinD[bi.maxF]) / 3) : 2;
    skipFeat[15] = bi.myShare;
    skipFeat[16] = bi.sq[p];
    skipFeat[17] = bi.leadGap;
    skipFeat[18] = S.cap ? 1 : 0;
    skipFeat[19] = hasDeadEndBig;
    skipFeat[20] = hasTrappedFront;
    skipFeat[21] = maxGateDanger;
    skipFeat[22] = bi.sumRun;
    skipFeat[23] = bi.avgOppZero;
    skipFeat[24] = Math.log1p(bi.totalTr) / 6;
    skipFeat[25] = bi.cards[p] / 5;

    const pairs = [];
    const feats = [];
    for (const list of comps) {
      if (list.length < 2) continue;
      for (const f of list) {
        if (S.t[f] < 2) continue;
        const fCi = nodeContInfo(f, S, p, bi, ctx);
        const fIsGate = (fCi.ownByMe && bi.topo.nodeIsGate[f]) ? 1 : 0;
        const fDead = (bi.isBd[f] && bi.adjEnCnt[f] === 1) ? 1 : 0;
        const gf = bi.topo.geo[f];
        for (const w of list) {
          if (w === f) continue;
          if (!bi.isBd[w] && list.some(u => u !== f && bi.isBd[u])) continue;
          const wCi = nodeContInfo(w, S, p, bi, ctx);
          let wTouchesOppCont = 0, wAdjLead = 0, wAdjRun = 0, wAdjKill = 0;
          for (const z of ctx.adj[w]) {
            const oz = S.o[z];
            if (oz >= 0 && oz !== p) {
              if (oz === bi.leader) wAdjLead = 1;
              if (bi.run[oz]) wAdjRun = 1;
              if (bi.killMe[oz] > wAdjKill) wAdjKill = bi.killMe[oz];
              if (nodeContInfo(z, S, p, bi, ctx).ownByOpp) wTouchesOppCont = 1;
            }
          }
          const gw = bi.topo.geo[w];
          const pf = new Float32Array(DIMS.fort);
          pf[0] = bi.isBd[f] ? 0 : 1;
          pf[1] = bi.isBd[w];
          pf[2] = f === bi.maxIdx[p] ? 1 : 0;
          pf[3] = w === bi.maxIdx[p] ? 1 : 0;
          pf[4] = f === bi.maxF ? 1 : 0;
          pf[5] = w === bi.maxF ? 1 : 0;
          pf[6] = S.t[f] / bi.myTr;
          pf[7] = S.t[w] / bi.myTr;
          pf[8] = Math.log1p(S.t[f]) / 5;
          pf[9] = Math.log1p(S.t[w]) / 5;
          pf[10] = bi.adj1t[f] > 0 ? 1 : 0;
          pf[11] = bi.adj1t[w] > 0 ? 1 : 0;
          pf[12] = (bi.adjMinD[w] === 1 && bi.adjMinD[f] > 1) ? 1 : 0;
          pf[13] = Math.log1p(Math.min(100, bi.adjMinD[f])) / 4;
          pf[14] = Math.log1p(Math.min(100, bi.adjMinD[w])) / 4;
          pf[15] = Math.log1p(bi.adjMaxD[f]) / 4;
          pf[16] = Math.log1p(bi.adjMaxD[w]) / 4;
          pf[17] = bi.danger[f];
          pf[18] = bi.danger[w];
          pf[19] = bi.danger[w] - bi.danger[f];
          pf[20] = gw[0] - gf[0];
          pf[21] = gw[1] - gf[1];
          pf[22] = gw[2] - gf[2];
          pf[23] = gw[3] - gf[3];
          pf[24] = (bi.e1[w] - bi.e1[f]) / 5;
          pf[25] = (bi.e2[w] - bi.e2[f]) / 15;
          pf[26] = (bi.twoHop1t[w] - bi.twoHop1t[f]) / 6;
          pf[27] = (wCi.ownByMe && bi.topo.nodeIsGate[w]) ? 1 : 0;
          pf[28] = fIsGate;
          pf[29] = wCi.ownByMe ? (wCi.bon / 7) : 0;
          pf[30] = fCi.ownByMe ? (fCi.bon / 7) : 0;
          pf[31] = wCi.myFrac;
          pf[32] = wTouchesOppCont;
          pf[33] = fDead;
          pf[34] = wAdjLead;
          pf[35] = wAdjRun;
          pf[36] = wAdjKill;
          pf[37] = Math.min(2, bi.topo.hop[f][w] / 4);
          pf[38] = bi.distOppCont[w] / 8;
          pf[39] = (bi.distOppCont[f] - bi.distOppCont[w]) / 4;
          pf[40] = bi.distMyCont[w] / 8;
          pf[41] = (bi.distMyCont[f] - bi.distMyCont[w]) / 4;
          pf[42] = bi.distKill[w] / 8;
          pf[43] = (bi.distKill[f] - bi.distKill[w]) / 4;
          pf[44] = bi.distLead[w] / 8;
          pf[45] = (bi.distLead[f] - bi.distLead[w]) / 4;
          pairs.push([f, w]);
          feats.push(pf);
        }
      }
    }
    return { skipFeat, pairs, feats, bi };
  }

  // ==================== COMPACT DISTILLED SCORER RUNTIME (LINEAR / 1-LAYER / 2-LAYER MLP) ====================
  // Binary format: magic(u32=0x53364D32), mode(u32: 0=linear, 1=1-hidden MLP, 2=2-hidden MLP), H1(u32), H2(u32),
  // followed by packed float32 layers for each head:
  //   trade(D->1), deploy(D->1), stop(D->1), blitz(D->1), slow(D->1), movein(D->7), fskip(D->1), fort(D->1)
  let MODEL = null;

  function decodeB64(b64) {
    if (typeof Buffer !== 'undefined') {
      const buf = Buffer.from(b64, 'base64');
      return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    }
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes.buffer;
  }

  function loadModel(b64) {
    if (!b64) { MODEL = null; return false; }
    const ab = decodeB64(b64);
    const dv = new DataView(ab);
    const magic = dv.getUint32(0, true);
    if (magic !== 0x53364D33 && magic !== 0x53364D32 && magic !== 0x53364D31) throw new Error('Invalid Seer6 model magic');
    const mode = dv.getUint32(4, true);
    const gH1 = dv.getUint32(8, true);
    const gH2 = (magic === 0x53364D32 || magic === 0x53364D33) ? dv.getUint32(12, true) : 0;
    let off = (magic === 0x53364D32 || magic === 0x53364D33) ? 16 : 12;
    const takeU32 = () => { const v = dv.getUint32(off, true); off += 4; return v; };
    const takeF32 = n => { const a = new Float32Array(ab, off, n); off += n * 4; return a; };
    const readHead = (dIn, dOut) => {
      const H1 = magic === 0x53364D33 ? takeU32() : gH1;
      const H2 = magic === 0x53364D33 ? takeU32() : gH2;
      const hMode = H1 === 0 ? 0 : (H2 > 0 ? 2 : 1);
      if (hMode === 0) return { mode: 0, dIn, dOut, W1: takeF32(dIn * dOut), b1: takeF32(dOut) };
      if (hMode === 1) return {
        mode: 1, dIn, dOut, H1,
        W1: takeF32(H1 * dIn), b1: takeF32(H1),
        W2: takeF32(dOut * H1), b2: takeF32(dOut),
        h1: new Float32Array(H1)
      };
      return {
        mode: 2, dIn, dOut, H1, H2,
        W1: takeF32(H1 * dIn), b1: takeF32(H1),
        W2: takeF32(H2 * H1), b2: takeF32(H2),
        W3: takeF32(dOut * H2), b3: takeF32(dOut),
        h1: new Float32Array(H1), h2: new Float32Array(H2)
      };
    };
    MODEL = {
      mode, H1: gH1, H2: gH2,
      trade:  readHead(DIMS.trade, 1),
      deploy: readHead(DIMS.deploy, 1),
      stop:   readHead(DIMS.stop, 1),
      blitz:  readHead(DIMS.blitz, 1),
      slow:   readHead(DIMS.slow, 1),
      movein: readHead(DIMS.movein, MOV_CLASSES),
      fskip:  readHead(DIMS.fskip, 1),
      fort:   readHead(DIMS.fort, 1)
    };
    return true;
  }

  function evalScalar(head, x) {
    const dIn = head.dIn;
    if (head.mode === 0) {
      let s = head.b1[0];
      const W1 = head.W1;
      for (let i = 0; i < dIn; i++) s += W1[i] * x[i];
      return s;
    }
    const H1 = head.H1, W1 = head.W1, b1 = head.b1, W2 = head.W2;
    if (head.mode === 1) {
      let out = head.b2[0];
      for (let h = 0; h < H1; h++) {
        let z = b1[h];
        const row = h * dIn;
        for (let i = 0; i < dIn; i++) z += W1[row + i] * x[i];
        if (z > 0) out += W2[h] * z;
      }
      return out;
    }
    const H2 = head.H2, b2 = head.b2, W3 = head.W3, h1 = head.h1;
    for (let h = 0; h < H1; h++) {
      let z = b1[h];
      const row = h * dIn;
      for (let i = 0; i < dIn; i++) z += W1[row + i] * x[i];
      h1[h] = z > 0 ? z : 0;
    }
    let out = head.b3[0];
    for (let j = 0; j < H2; j++) {
      let z = b2[j];
      const row = j * H1;
      for (let h = 0; h < H1; h++) z += W2[row + h] * h1[h];
      if (z > 0) out += W3[j] * z;
    }
    return out;
  }

  function evalArgmax(head, x) {
    const dIn = head.dIn, dOut = head.dOut;
    let bestC = 0, bestV = -1e18;
    if (head.mode === 0) {
      const W1 = head.W1, b1 = head.b1;
      for (let c = 0; c < dOut; c++) {
        let s = b1[c];
        const row = c * dIn;
        for (let i = 0; i < dIn; i++) s += W1[row + i] * x[i];
        if (s > bestV) { bestV = s; bestC = c; }
      }
      return bestC;
    }
    const H1 = head.H1, W1 = head.W1, b1 = head.b1, W2 = head.W2, b2 = head.b2, h1 = head.h1;
    for (let h = 0; h < H1; h++) {
      let z = b1[h];
      const row = h * dIn;
      for (let i = 0; i < dIn; i++) z += W1[row + i] * x[i];
      h1[h] = z > 0 ? z : 0;
    }
    if (head.mode === 1) {
      for (let c = 0; c < dOut; c++) {
        let s = b2[c];
        const row = c * H1;
        for (let h = 0; h < H1; h++) s += W2[row + h] * h1[h];
        if (s > bestV) { bestV = s; bestC = c; }
      }
      return bestC;
    }
    const H2 = head.H2, W3 = head.W3, b3 = head.b3, h2 = head.h2;
    for (let j = 0; j < H2; j++) {
      let z = b2[j];
      const row = j * H1;
      for (let h = 0; h < H1; h++) z += W2[row + h] * h1[h];
      h2[j] = z > 0 ? z : 0;
    }
    for (let c = 0; c < dOut; c++) {
      let s = b3[c];
      const row = c * H2;
      for (let j = 0; j < H2; j++) s += W3[row + j] * h2[j];
      if (s > bestV) { bestV = s; bestC = c; }
    }
    return bestC;
  }

  // ==================== 5-PHASE DECISION FUNCTIONS ====================
  function decideTrade(S, p, R, ctx, opts, deps) {
    if (MODEL) {
      const x = extractTradeFeats(S, p, R, ctx, opts, deps);
      if (!x) return 0;
      return evalScalar(MODEL.trade, x) > 0 ? 1 : 0;
    }
    const hand = opts.hands && opts.hands[p] ? opts.hands[p] : [];
    const bs = bestSet(hand, S, p, opts.cards || 'fixed', S.k);
    if (!bs) return 0;
    const cs = bs.map(i => hand[i]);
    const tv = FFA.setValue(cs, opts.cards || 'fixed', S.k);
    const wild = cs.some(x => x.s === 3);
    if (tv >= 8) return 1;
    if (tv >= 6 && !wild) return 1;
    return 0;
  }

  function decideDeploy(S, p, R, ctx, opts, deps) {
    if (MODEL) {
      const { nodes, feats } = extractDeployCands(S, p, R, ctx, opts, deps);
      if (!nodes.length) return [0, 6];
      let bestI = nodes[0], bestS = -1e18;
      for (let k = 0; k < nodes.length; k++) {
        const sc = evalScalar(MODEL.deploy, feats[k]);
        if (sc > bestS) { bestS = sc; bestI = nodes[k]; }
      }
      return [bestI, 6];
    }
    const bi = scanRich(S, p, R, ctx, opts, deps && deps.bbBattle);
    if (bi.maxF >= 0) return [bi.maxF, 6];
    if (bi.maxIdx[p] >= 0) return [bi.maxIdx[p], 6];
    for (const i of ctx.live) if (S.o[i] === p) return [i, 6];
    return [0, 6];
  }

  function decideAttack(S, p, ctx, opts, deps) {
    if (MODEL) {
      const { stopFeat, blitzEdges, blitzFeats, slowEdges, slowFeats } = extractAttackCands(S, p, ctx, opts, deps);
      let bestAct = [-1, -1, 0];
      let bestS = evalScalar(MODEL.stop, stopFeat);
      for (let k = 0; k < blitzEdges.length; k++) {
        const sc = evalScalar(MODEL.blitz, blitzFeats[k]);
        if (sc > bestS) { bestS = sc; bestAct = [blitzEdges[k][0], blitzEdges[k][1], 0]; }
      }
      for (let k = 0; k < slowEdges.length; k++) {
        const sc = evalScalar(MODEL.slow, slowFeats[k]);
        if (sc > bestS) { bestS = sc; bestAct = [slowEdges[k][0], slowEdges[k][1], 1]; }
      }
      return bestAct;
    }
    return [-1, -1, 0];
  }

  function decideMoveIn(S, p, f, w, a, mn, ctx, opts, deps) {
    if (MODEL) {
      const x = extractMoveInFeats(S, p, f, w, a, mn, ctx, opts, deps);
      return evalArgmax(MODEL.movein, x);
    }
    const fEn = ctx.adj[f].some(z => z !== w && S.o[z] >= 0 && S.o[z] !== p);
    const wEn = ctx.adj[w].some(z => z !== f && S.o[z] >= 0 && S.o[z] !== p);
    return (fEn && !wEn) ? 0 : 4;
  }

  function decideFortify(S, p, ctx, opts, deps) {
    if (MODEL) {
      const { skipFeat, pairs, feats } = extractFortifyCands(S, p, ctx, opts, deps);
      let bestAct = [-1, -1, 0];
      let bestS = evalScalar(MODEL.fskip, skipFeat);
      for (let k = 0; k < pairs.length; k++) {
        const sc = evalScalar(MODEL.fort, feats[k]);
        if (sc > bestS) { bestS = sc; bestAct = [pairs[k][0], pairs[k][1], 6]; }
      }
      return bestAct;
    }
    return [-1, -1, 0];
  }

  // ==================== FULL TURN LOOP (MATCHING ALPHA 2 + FINISHER) ====================
  function playTurn(S, p, ctx, opts, deps) {
    const H = opts.hands, rng = opts.rng || Math.random, rec = deps.rec || (() => {});
    const G = opts.ledger, isCap = deps.isCap || (() => false), bb = deps.bbBattle;
    const rollOnce = deps.rollOnce || FFA.rollDiceOnce;
    let R = FFA.incomeN(S, p, ctx, opts.capSet) + (opts.extra || 0), b;
    const best = () => H && H[p] ? bestSet(H[p], S, p, opts.cards || 'fixed', S.k) : null;
    const trade = s => { const r = deps.doTrade(p, s); rec('trade', r.spot, -1, r.v, 0, true, r); R += r.v; };

    const canFinish = (!opts.mode || opts.mode === 'dom') && !(opts.capSet && opts.capSet.size > 0) && FIN && FIN.surePlan;
    let plan = null;
    const look = r => plan || (canFinish ? (plan = FIN.surePlan(S, p, r, ctx, bb)) : null);

    const deploy = () => {
      if (look(R)) {
        let todo = plan.deploys; plan.deploys = [];
        if (!todo.length) todo = [[plan.steps[0].f, R]];
        for (const [i, n] of todo) {
          const m = Math.min(n, R);
          if (m > 0 && S.o[i] === p) { S.t[i] += m; R -= m; rec('deploy', i, -1, m); }
        }
      }
      for (let k = 0; R > 0; k++) {
        const [i, c] = decideDeploy(S, p, R, ctx, opts, deps);
        const m = k >= 11 ? R : chunk(c, R);
        if (S.o[i] !== p) break;
        S.t[i] += m; R -= m; rec('deploy', i, -1, m);
      }
    };

    while (H && H[p] && H[p].length >= 5 && (b = best())) trade(b);
    while (!look(R) && (b = best())) {
      const tv = FFA.setValue(b.map(i => H[p][i]), opts.cards || 'fixed', S.k);
      if (!(canFinish && FIN.surePlan(S, p, R + tv, ctx, bb)) && decideTrade(S, p, R, ctx, opts, deps) !== 1) break;
      trade(b);
    }
    deploy();

    const canAtk = () => ctx.live.some(f => S.o[f] === p && S.t[f] >= 2 && ctx.adj[f].some(w => S.o[w] >= 0 && S.o[w] !== p));
    for (let k = 0; k < (plan ? 300 : 120) && canAtk(); k++) {
      opts.stepInTurn = k;
      const step = look(0) ? plan.steps.shift() : null;
      const [f, w, one] = step ? [step.f, step.w, 0] : decideAttack(S, p, ctx, opts, deps);
      if (f < 0 || S.o[f] !== p || S.t[f] < 2 || S.o[w] < 0 || S.o[w] === p) break;
      const ow = S.o[w], d0 = S.t[w];
      const t0 = G ? FFA.boardTotalTroops(S, ctx) : 0;
      const i0 = G ? FFA.incomeN(S, ow, ctx, opts.capSet) : 0;
      let won, res = 0, least = 3, rr = null, commit = S.t[f] - 1;
      if (one === 1) {
        rr = rollOnce(S, f, w, isCap(w), rng);
        won = rr.won; least = rr.ad;
      } else {
        const mA = S.t[f] - 1;
        commit = step ? Math.min(mA, step.commit) : optimalBlitzCommit(mA, S.t[w], isCap(w), bb);
        res = mA - commit;
        S.t[f] = commit + 1;
        won = deps.attack(S, f, w, rng);
        S.t[f] += res;
      }
      if (G) {
        FFA.recordAttackKarma(G, p, ow, won ? d0 : Math.max(0, d0 - S.t[w]),
          Math.max(0, i0 - (FFA.isAlive(S, ow, ctx) ? FFA.incomeN(S, ow, ctx, opts.capSet) : 0)), t0, one === 1);
      }
      if (!won && step) plan = null;
      if (won) {
        S.cap = 1;
        const surv = S.t[w], a = surv + res, mn = Math.min(least, surv);
        S.t[w] = a; S.t[f] = 1;
        if (step) {
          const later = plan.steps.filter(x => x.f === f).reduce((t, x) => t + x.commit + Math.max(0, x.send - FIN.certain(S.t[x.w], bb).s), 0);
          const m = Math.max(mn, Math.min(a, a - later));
          S.t[w] = m; S.t[f] = 1 + a - m;
        } else if (a > mn) {
          const c = decideMoveIn(S, p, f, w, a, mn, ctx, opts, deps);
          const m = moveAmt(c, a, mn);
          S.t[w] = m; S.t[f] = 1 + a - m;
        }
      }
      const via = { portal: FFA.isPortalLink(ctx, opts.portals, f, w) };
      if (rr) rec('roll', f, w, rr.la, rr.ld, won, Object.assign(via, { A: rr.A, D: rr.D }));
      else rec('attack', f, w, commit, d0, won, via);
      if (won && !FFA.isAlive(S, ow, ctx)) {
        const st = deps.onEliminate(p, ow);
        rec('elim', f, w, ow, st, true);
        if (deps.checkWin && deps.checkWin()) return;
        if (H && H[p] && H[p].length >= 5) {
          while (H[p].length >= 5 && (b = best())) trade(b);
          deploy();
        }
      }
    }

    const canFort = ctx.live.some(f => S.o[f] === p && S.t[f] >= 2 && ctx.adj[f].some(w => S.o[w] === p));
    if (canFort) {
      const [f, w, c] = decideFortify(S, p, ctx, opts, deps);
      if (f >= 0 && S.o[f] === p && S.o[w] === p && S.t[f] >= 2) {
        const m = chunk(c, S.t[f] - 1);
        S.t[f] -= m; S.t[w] += m;
        rec('fortify', f, w, m);
      }
    }
  }

  // Embedded distilled weights (populated after ablation & DAgger iterations)
  const DEFAULT_MODEL_B64 = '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';
  if (DEFAULT_MODEL_B64) loadModel(DEFAULT_MODEL_B64);

  BOTS.makeBot('seer6', 'Seer 6 (Alpha 2 Mimic)', 'Seer 6', 5, playTurn);

  return {
    DIMS, MOV_CLASSES,
    extractTradeFeats, extractDeployCands, extractAttackCands, extractMoveInFeats, extractFortifyCands,
    loadModel, decideTrade, decideDeploy, decideAttack, decideMoveIn, decideFortify, playTurn
  };
});
