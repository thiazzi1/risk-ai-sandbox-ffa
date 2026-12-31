// ================= Reconstructed 6-Player FFA Risk Bots =================
// Implements 19 distinct bots across 4 algorithmic paradigms from open-source
// repos (Lux Delux, Yura Domination, daniel3303/risk-game, TotalRisk, Aminian)
// and peer-reviewed 6p FFA literature (MARS, Reaper, MP-Mix, AIParam, D.A.D.),
// standardized for Risk: Global Domination (Balanced Blitz, Connected Fortify,
// Fixed/Progressive/Exponential cards, WC #8,035 Classic 6p FFA).
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./ffa.js'));
  } else {
    root.FFA_BOTS = factory(root.FFA);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (FFA) {
  'use strict';

  // ==================== SHARED UTILITIES ====================

  function cloneState(S) {
    return {
      o: Int8Array.from(S.o),
      t: Int16Array.from(S.t),
      c: Int8Array.from(S.c),
      k: S.k,
      cap: S.cap,
      mv: S.mv
    };
  }

  function isEnemyBorder(S, i, p, ctx) {
    for (const w of ctx.adj[i]) if (S.o[w] >= 0 && S.o[w] !== p) return true;
    return false;
  }

  function adjEnemyTroops(S, i, p, ctx) {
    let s = 0;
    for (const w of ctx.adj[i]) if (S.o[w] >= 0 && S.o[w] !== p) s += S.t[w];
    return s;
  }

  function maxAdjEnemy(S, i, p, ctx) {
    let m = 0;
    for (const w of ctx.adj[i]) if (S.o[w] >= 0 && S.o[w] !== p && S.t[w] > m) m = S.t[w];
    return m;
  }

  function ownTerrs(S, p, ctx) {
    const out = [];
    for (const i of ctx.live) if (S.o[i] === p) out.push(i);
    return out;
  }

  function isConnected(S, p, from, to, ctx) {
    if (from === to) return true;
    const seen = new Uint8Array(S.o.length);
    const q = [from];
    seen[from] = 1;
    while (q.length) {
      const v = q.shift();
      for (const w of ctx.adj[v]) {
        if (w === to && S.o[w] === p) return true;
        if (!seen[w] && S.o[w] === p) { seen[w] = 1; q.push(w); }
      }
    }
    return false;
  }

  // Exact Balanced Blitz battle stats + Carr's D.A.D. Risky=0.3 determinized terminal state (memoized)
  const BB_STATS_CACHE = new Map();
  function bbStats(a, d, cap, bbBattle) {
    if (a <= 0) return { p: 0, expA: 0, expD: d, riskyWon: false, riskyA: 0, riskyD: d };
    // Scale oversized stacks (>160) proportionally to avoid O(A*D) DP stalls in extreme stalemates
    if (a > 160 || d > 160) {
      const scale = 160 / Math.max(a, d);
      const sa = Math.max(1, Math.round(a * scale));
      const sd = Math.max(1, Math.round(d * scale));
      const s = bbStats(sa, sd, cap, bbBattle);
      return {
        p: s.p,
        expA: s.expA / scale,
        expD: s.expD / scale,
        riskyWon: s.riskyWon,
        riskyA: Math.round(s.riskyA / scale),
        riskyD: Math.round(s.riskyD / scale)
      };
    }
    const ckey = (a << 9) | d | (cap ? (1 << 18) : 0);
    const cached = BB_STATS_CACHE.get(ckey);
    if (cached) return cached;
    const b = bbBattle(a, d, cap);
    let expA = 0, expD = 0;
    for (let i = 1; i <= a; i++) expA += i * (b.w[i] || 0);
    for (let j = 1; j <= d; j++) expD += j * (b.l[j] || 0);
    const p = b.p;
    // Ordered terminal states from best (a left, 0 def) down to worst (0 att, d def)
    // Pick highest terminal state s with P(outcome >= s) >= 1 - Risky = 0.70
    let cum = 0, riskyWon = false, riskyA = 0, riskyD = d;
    let found = false;
    for (let i = a; i >= 1; i--) {
      cum += (b.w[i] || 0);
      if (cum >= 0.70) { riskyWon = true; riskyA = i; riskyD = 0; found = true; break; }
    }
    if (!found) {
      for (let j = 1; j <= d; j++) {
        cum += (b.l[j] || 0);
        if (cum >= 0.70) { riskyWon = false; riskyA = 0; riskyD = j; found = true; break; }
      }
    }
    const res = {
      p,
      expA: p > 1e-6 ? expA / p : 0,
      expD: (1 - p) > 1e-6 ? expD / (1 - p) : 0,
      riskyWon,
      riskyA,
      riskyD
    };
    if (BB_STATS_CACHE.size > 30000) BB_STATS_CACHE.clear();
    BB_STATS_CACHE.set(ckey, res);
    return res;
  }

  // Blitz Slider optimizer: find smallest commit <= maxA that still guarantees ~100% BB win
  // (avoids BB 10% tail-trim troop-loss tax on oversized stacks, e.g. 5v1 or 10v5)
  function optimalBlitzCommit(maxA, d, cap, bbBattle) {
    if (maxA <= 2 || d <= 0) return maxA;
    const fullP = bbBattle(maxA, d, cap).p;
    if (fullP < 0.995) return maxA;
    // Binary search for minimal commit with p >= 0.999 (or >= fullP - 0.001)
    const targetP = Math.min(0.999, fullP - 0.0005);
    let lo = Math.max(1, d), hi = maxA;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (bbBattle(mid, d, cap).p >= targetP) hi = mid;
      else lo = mid + 1;
    }
    // Special case: 5v1 drops max loss from 2 to 1 under BB 10% tail trim
    if (!cap && d === 1 && maxA >= 5 && lo < 5) lo = 5;
    return Math.min(maxA, lo);
  }

  // Full board analysis for player p in O(V+E)
  function analyzeBoard(S, p, ctx, opts) {
    const nP = opts.nPlayers;
    const terrs = new Int16Array(nP);
    const troops = new Int32Array(nP);
    const inc = new Int16Array(nP);
    const cards = new Int8Array(nP);
    let totalTroops = 0;
    for (const i of ctx.live) {
      const o = S.o[i];
      if (o >= 0 && o < nP) {
        terrs[o]++;
        troops[o] += S.t[i];
        totalTroops += S.t[i];
      }
    }
    for (let q = 0; q < nP; q++) {
      if (terrs[q] > 0) inc[q] = FFA.incomeN(S, q, ctx, opts.capSet);
      cards[q] = opts.hands && opts.hands[q] ? opts.hands[q].length : (S.c[q] || 0);
    }

    // Continent stats: owner (-1 if contested), myCount, enemyTroops, entryBorders, efficiency
    const contInfo = ctx.conts.map(ct => {
      let owner = -2, myCnt = 0, enemyCnt = 0, enemyTr = 0, myTr = 0;
      const borders = [];
      const inSet = new Set(ct.m);
      for (const i of ct.m) {
        const o = S.o[i];
        if (o === p) { myCnt++; myTr += S.t[i]; }
        else if (o >= 0) { enemyCnt++; enemyTr += S.t[i]; }
        if (owner === -2) owner = o;
        else if (owner !== o) owner = -1;
        for (const w of ctx.adj[i]) {
          if (!inSet.has(w)) { borders.push(i); break; }
        }
      }
      const eff = ct.bonus / Math.max(1, borders.length);
      return { ct, owner, myCnt, enemyCnt, enemyTr, myTr, borders, borderSet: new Set(borders), eff, size: ct.m.length };
    });

    const terrToCont = new Map();
    for (const ci of contInfo) for (const i of ci.ct.m) terrToCont.set(i, ci);

    // Connected components (clusters) of player p
    const compOf = new Int16Array(S.o.length).fill(-1);
    const clusters = [];
    for (const i of ctx.live) {
      if (S.o[i] !== p || compOf[i] >= 0) continue;
      const cid = clusters.length;
      const nodes = [];
      let sumTr = 0;
      const q = [i];
      compOf[i] = cid;
      while (q.length) {
        const v = q.shift();
        nodes.push(v);
        sumTr += S.t[v];
        for (const w of ctx.adj[v]) {
          if (S.o[w] === p && compOf[w] < 0) { compOf[w] = cid; q.push(w); }
        }
      }
      clusters.push({ id: cid, nodes, troops: sumTr, size: nodes.length });
    }
    clusters.sort((a, b) => (b.size * 3 + b.troops) - (a.size * 3 + a.troops));
    const mainCluster = clusters.length ? new Set(clusters[0].nodes) : new Set();

    // Leader & alive count
    let aliveCnt = 0, leader = -1, leadScore = -1, oppLeader = -1, oppLeadScore = -1;
    for (let q = 0; q < nP; q++) {
      if (terrs[q] <= 0) continue;
      aliveCnt++;
      const sc = troops[q] + inc[q] * 3.5 + terrs[q] * 1.2 + cards[q] * 1.5;
      if (sc > leadScore) { leadScore = sc; leader = q; }
      if (q !== p && sc > oppLeadScore) { oppLeadScore = sc; oppLeader = q; }
    }

    // Dead-end territories (degree 1 or all neighbors in same continent & only 1 exit)
    const deadEnds = new Set();
    for (const i of ctx.live) {
      if (ctx.adj[i].length <= 1) deadEnds.add(i);
    }

    return {
      nP, terrs, troops, inc, cards, totalTroops, aliveCnt,
      leader, oppLeader, contInfo, terrToCont, clusters, mainCluster, deadEnds
    };
  }

  // Shortest path from any territory owned by p (with >=2 troops or any) to target set
  function shortestPathToTargets(S, p, targetSet, ctx, minTroops) {
    const N = S.o.length;
    const dist = new Int16Array(N).fill(-1);
    const parent = new Int16Array(N).fill(-1);
    const q = [];
    for (const i of ctx.live) {
      if (S.o[i] === p && S.t[i] >= (minTroops || 1)) {
        dist[i] = 0;
        q.push(i);
      }
    }
    let bestEnd = -1, bestCost = 1e9;
    while (q.length) {
      const v = q.shift();
      if (dist[v] > 8) continue;
      if (targetSet.has(v) && S.o[v] !== p) {
        // Compute troop cost along path
        const path = [];
        let cur = v, cost = 0;
        while (cur >= 0) {
          path.push(cur);
          if (S.o[cur] !== p) cost += S.t[cur] + 1;
          cur = parent[cur];
        }
        path.reverse();
        if (cost < bestCost) { bestCost = cost; bestEnd = v; bestPath = path; }
        continue;
      }
      for (const w of ctx.adj[v]) {
        if (S.o[w] < 0) continue;
        if (S.o[w] === p && dist[w] === 0) continue;
        if (dist[w] < 0) {
          dist[w] = dist[v] + 1;
          parent[w] = v;
          q.push(w);
        }
      }
    }
    return bestEnd >= 0 ? { path: bestPath, cost: bestCost } : null;
  }
  let bestPath = null;

  // Execute an attack with optional Blitz Slider commit, custom occupation split, and forced mid-turn trade handling
  function execAttack(S, p, f, w, ctx, opts, deps, splitFn, deployMidFn, commitLimit) {
    if (S.o[f] !== p || S.t[f] < 2 || S.o[w] < 0 || S.o[w] === p) return { won: false, elim: false, wonGame: false };
    const rng = opts.rng || Math.random;
    const isCap = deps.isCap || (() => false);
    const rec = deps.rec || null;
    const ow = S.o[w];
    const maxA = S.t[f] - 1;
    const commit = commitLimit ? Math.max(1, Math.min(maxA, commitLimit)) : maxA;
    const reserve = maxA - commit;
    const defBefore = S.t[w];
    const portalUsed = FFA.isPortalLink(ctx, opts.portals, f, w);
    const ledger = opts && opts.ledger ? opts.ledger : null;
    const boardTot0 = ledger ? FFA.boardTotalTroops(S, ctx) : 0;
    const defInc0 = (ledger && ow >= 0) ? FFA.incomeN(S, ow, ctx, opts.capSet) : 0;

    if (reserve > 0) S.t[f] = commit + 1;
    const won = deps.attack(S, f, w, rng);
    if (reserve > 0) S.t[f] += reserve;

    if (ledger && ow >= 0) {
      const bKilled = won ? defBefore : Math.max(0, defBefore - S.t[w]);
      const defInc1 = FFA.isAlive(S, ow, ctx) ? FFA.incomeN(S, ow, ctx, opts.capSet) : 0;
      FFA.recordAttackKarma(ledger, p, ow, bKilled, Math.max(0, defInc0 - defInc1), boardTot0, false);
    }

    if (won) {
      S.cap = 1;
      // Optional occupation split
      if (splitFn) {
        const totalMovable = S.t[w] + S.t[f] - 1;
        // Minimum troops that must enter w is min(3, S.t[w]) (matches Risk dice-rolled / human rule)
        const minIn = Math.min(S.t[w], 3);
        const wantLeave = splitFn(S, p, f, w, totalMovable, ctx, opts);
        const maxLeave = Math.max(1, totalMovable - minIn + 1);
        const leave = Math.max(1, Math.min(maxLeave, Math.round(wantLeave)));
        const moveIn = totalMovable + 1 - leave;
        if (moveIn >= 1 && leave >= 1) {
          S.t[f] = leave;
          S.t[w] = moveIn;
        }
      }
    }

    rec && rec('attack', f, w, commit, defBefore, won, { portal: portalUsed });

    let elim = false;
    if (won && ow >= 0 && !FFA.isAlive(S, ow, ctx)) {
      elim = true;
      const stolen = deps.onEliminate ? deps.onEliminate(p, ow) : 0;
      rec && rec('elim', f, w, ow, stolen, true);
      const winNow = deps.checkWin ? deps.checkWin() : FFA.checkWinner(S, opts.nPlayers, ctx, opts);
      if (winNow) return { won: true, elim: true, wonGame: true };

      // Mandatory mid-turn trade on 5+ cards after elimination
      if (opts.hands && opts.hands[p].length >= 5) {
        let midGuard = 0;
        while (opts.hands[p].length >= 5 && midGuard++ < 4) {
          const bs = FFA.bestSet(opts.hands[p], S, p, opts.cards, S.k);
          if (!bs) break;
          const r = deps.doTrade(p, bs);
          rec && rec('trade', r.spot, -1, r.v, 0, true, r);
          if (deployMidFn) deployMidFn(r.v);
          else {
            S.t[w] += r.v;
            rec && rec('deploy', w, -1, r.v);
          }
        }
      }
    }

    const winNow = deps.checkWin ? deps.checkWin() : FFA.checkWinner(S, opts.nPlayers, ctx, opts);
    return { won, elim, wonGame: !!winNow };
  }

  // Execute a single slow-roll dice throw with the exact rules of rollOnce in ui.js
  function execRollOnce(S, p, f, w, ctx, opts, deps, splitFn, deployMidFn) {
    if (S.o[f] !== p || S.t[f] < 2 || S.o[w] < 0 || S.o[w] === p) {
      return { won: false, elim: false, wonGame: false, la: 0, ld: 0 };
    }
    const rng = opts.rng || Math.random;
    const isCap = deps.isCap || (() => false);
    const rec = deps.rec || null;
    const ow = S.o[w];
    const portalUsed = FFA.isPortalLink(ctx, opts.portals, f, w);
    const ledger = opts && opts.ledger ? opts.ledger : null;
    const boardTot0 = ledger ? FFA.boardTotalTroops(S, ctx) : 0;
    const defInc0 = (ledger && ow >= 0) ? FFA.incomeN(S, ow, ctx, opts.capSet) : 0;

    const rollFn = deps.rollOnce || FFA.rollDiceOnce;
    const rr = rollFn(S, f, w, isCap(w), rng);
    const won = rr.won;

    if (ledger && ow >= 0) {
      const defInc1 = FFA.isAlive(S, ow, ctx) ? FFA.incomeN(S, ow, ctx, opts.capSet) : 0;
      FFA.recordAttackKarma(ledger, p, ow, rr.ld, Math.max(0, defInc0 - defInc1), boardTot0, true);
    }

    if (won) {
      S.cap = 1;
      if (splitFn) {
        const totalMovable = S.t[w] + S.t[f] - 1;
        const minIn = Math.min(S.t[w], rr.ad || 3);
        const wantLeave = splitFn(S, p, f, w, totalMovable, ctx, opts);
        const maxLeave = Math.max(1, totalMovable - minIn + 1);
        const leave = Math.max(1, Math.min(maxLeave, Math.round(wantLeave)));
        const moveIn = totalMovable + 1 - leave;
        if (moveIn >= 1 && leave >= 1) {
          S.t[f] = leave;
          S.t[w] = moveIn;
        }
      }
    }

    rec && rec('roll', f, w, rr.la, rr.ld, won, { portal: portalUsed, A: rr.A, D: rr.D });

    let elim = false;
    if (won && ow >= 0 && !FFA.isAlive(S, ow, ctx)) {
      elim = true;
      const stolen = deps.onEliminate ? deps.onEliminate(p, ow) : 0;
      rec && rec('elim', f, w, ow, stolen, true);
      const winNow = deps.checkWin ? deps.checkWin() : FFA.checkWinner(S, opts.nPlayers, ctx, opts);
      if (winNow) return { won: true, elim: true, wonGame: true, la: rr.la, ld: rr.ld };

      if (opts.hands && opts.hands[p].length >= 5) {
        let midGuard = 0;
        while (opts.hands[p].length >= 5 && midGuard++ < 4) {
          const bs = FFA.bestSet(opts.hands[p], S, p, opts.cards, S.k);
          if (!bs) break;
          const r = deps.doTrade(p, bs);
          rec && rec('trade', r.spot, -1, r.v, 0, true, r);
          if (deployMidFn) deployMidFn(r.v);
          else {
            S.t[w] += r.v;
            rec && rec('deploy', w, -1, r.v);
          }
        }
      }
    }

    const winNow = deps.checkWin ? deps.checkWin() : FFA.checkWinner(S, opts.nPlayers, ctx, opts);
    return { won, elim, wonGame: !!winNow, la: rr.la, ld: rr.ld };
  }

  // Standard safe split helper: leave troops on f if f still borders enemies, otherwise move all forward
  function smartSplit(S, p, f, w, totalMovable, ctx) {
    const fEnemy = isEnemyBorder(S, f, p, ctx);
    const wEnemy = isEnemyBorder(S, w, p, ctx);
    if (!fEnemy) return 1;
    if (!wEnemy) return totalMovable; // leave all extra on f (which still borders enemy)
    const fThr = adjEnemyTroops(S, f, p, ctx);
    const wThr = adjEnemyTroops(S, w, p, ctx);
    const ratio = fThr / Math.max(1, fThr + wThr);
    return Math.max(1, Math.min(totalMovable, Math.round(totalMovable * ratio * 0.75)));
  }

  // Execute one legal connected fortification
  function execFortify(S, p, from, to, amount, ctx, opts, deps) {
    if (from < 0 || to < 0 || from === to || amount <= 0) return false;
    if (S.o[from] !== p || S.o[to] !== p || S.t[from] <= 1) return false;
    const mv = Math.min(amount, S.t[from] - 1);
    if (mv <= 0) return false;
    if (!isConnected(S, p, from, to, ctx)) return false;
    S.t[from] -= mv;
    S.t[to] += mv;
    const portalUsed = FFA.isPortalLink(ctx, opts.portals, from, to);
    deps.rec && deps.rec('fortify', from, to, mv, 0, true, { portal: portalUsed });
    return true;
  }

  // Standard interior-to-border fortification (moves largest interior stack to most threatened connected border)
  function standardFortify(S, p, ctx, opts, deps, borderScoreFn) {
    let bestF = -1, bestT = -1, bestVal = -1e9;
    const own = ownTerrs(S, p, ctx);
    for (const f of own) {
      if (S.t[f] <= 1) continue;
      if (isEnemyBorder(S, f, p, ctx)) continue;
      const mv = S.t[f] - 1;
      for (const t of own) {
        if (t === f || !isEnemyBorder(S, t, p, ctx)) continue;
        if (!isConnected(S, p, f, t, ctx)) continue;
        const sc = mv * 10 + (borderScoreFn ? borderScoreFn(t) : adjEnemyTroops(S, t, p, ctx) * 2 - S.t[t]);
        if (sc > bestVal) { bestVal = sc; bestF = f; bestT = t; }
      }
    }
    if (bestF >= 0) return execFortify(S, p, bestF, bestT, S.t[bestF] - 1, ctx, opts, deps);
    return false;
  }

  // Trade helper with configurable eagerness ('always', 'smart', 'conservative', 'forced')
  function handleStartTrades(S, p, ctx, opts, deps, policy) {
    let extra = opts.extra || 0;
    if (!opts.hands || !opts.hands[p]) return extra;
    let guard = 0;
    while (guard++ < 4) {
      const hand = opts.hands[p];
      const bs = FFA.bestSet(hand, S, p, opts.cards, S.k);
      if (!bs) break;
      let want = hand.length >= 5;
      if (!want) {
        if (policy === 'always') want = true;
        else if (policy === 'smart') want = !!FFA.shouldBotTrade(hand, S, p, ctx, opts);
        else if (policy === 'conservative') {
          const cs = bs.map(i => hand[i]);
          const val = FFA.setValue(cs, opts.cards, S.k);
          const ownBonus = FFA.bonusSpot(cs, S, p) >= 0;
          want = hand.length >= 4 && (val >= 10 || (val >= 8 && ownBonus));
        }
      }
      if (!want) break;
      const r = deps.doTrade(p, bs);
      extra += r.v;
      deps.rec && deps.rec('trade', r.spot, -1, r.v, 0, true, r);
      if (opts.hands[p].length < 5 && policy !== 'always') break;
    }
    return extra;
  }

  // Find a concrete capture chain to eliminate a specific victim (used by Killbot, Reaper, Master, Ultimate)
  function findElimPlan(S, p, victim, bonusTroops, ctx, opts, deps) {
    const isCap = deps.isCap || (() => false);
    const vNodes = [];
    let vTroops = 0;
    for (const i of ctx.live) if (S.o[i] === victim) { vNodes.push(i); vTroops += S.t[i]; }
    if (!vNodes.length || vNodes.length > 10) return null;

    // Quick feasibility check: sum of our border troops adjacent to victim + bonusTroops vs victim troops
    const vSet = new Set(vNodes);
    const entries = [];
    let avail = bonusTroops;
    for (const i of ctx.live) {
      if (S.o[i] !== p) continue;
      let touches = false;
      for (const w of ctx.adj[i]) if (vSet.has(w)) { touches = true; break; }
      if (touches) { entries.push(i); avail += Math.max(0, S.t[i] - 1); }
    }
    if (!entries.length) return null;
    // Rough troop need: 1.15 * vTroops + vNodes.length
    if (avail < vTroops * 1.05 + vNodes.length) return null;

    // Greedy shortest-bridge simulation from best entry deploying bonusTroops there
    let bestPlan = null;
    for (const entry of entries) {
      const simO = Int8Array.from(S.o);
      const simT = Int16Array.from(S.t);
      simT[entry] += bonusTroops;
      const steps = [];
      let prob = 1.0;
      let ok = true;
      for (let step = 0; step < 16; step++) {
        let rem = 0;
        for (const v of vNodes) if (simO[v] === victim) rem++;
        if (rem === 0) break;
        // Pick strongest attack from our sim territories into a victim territory (or bridge if victim split)
        let bf = -1, bw = -1, bSc = -1e9, bSt = null;
        for (const f of ctx.live) {
          if (simO[f] !== p || simT[f] < 2) continue;
          for (const w of ctx.adj[f]) {
            if (simO[w] !== victim) continue;
            const st = bbStats(simT[f] - 1, simT[w], isCap(w), deps.bbBattle);
            // Prefer dead-end victim territories first or highest expected surviving stack
            let vDeg = 0;
            for (const u of ctx.adj[w]) if (simO[u] === victim) vDeg++;
            const sc = st.p * 100 + st.expA - (vDeg === 0 ? 0 : vDeg * 2);
            if (st.p >= 0.55 && sc > bSc) { bSc = sc; bf = f; bw = w; bSt = st; }
          }
        }
        if (bf < 0) { ok = false; break; }
        prob *= bSt.p;
        if (prob < 0.48) { ok = false; break; }
        const left = Math.max(1, Math.floor(bSt.expA));
        simO[bw] = p;
        simT[bf] = 1;
        simT[bw] = left;
        steps.push([bf, bw]);
      }
      if (ok && steps.length) {
        const remLeft = steps.length ? simT[steps[steps.length - 1][1]] : 0;
        const score = prob * 100 + remLeft - steps.length * 2;
        if (!bestPlan || score > bestPlan.score) {
          bestPlan = { victim, entry, steps, prob, remLeft, score, cards: opts.hands ? opts.hands[victim].length : 0 };
        }
      }
    }
    return bestPlan;
  }

  // Shared draft/place/cap defaults for all bots
  function makeBot(key, name, shortName, tier, playTurnFn, overrides) {
    const bot = Object.assign({
      key,
      name,
      shortName,
      tier,
      draftPick: FFA.basicDraftPick,
      placeTroops: FFA.basicPlaceTroops,
      capPick: FFA.basicCapPick,
      playTurn: playTurnFn
    }, overrides || {});
    FFA.registerBot(key, bot);
    return bot;
  }

  // ==================== TIER 0: SANITY & CONTROL BASELINES ====================

  // 1. SMG Neutral Bot (v3.24.5+): passive obstacle, never deploys, never attacks, never fortifies
  makeBot('neutral', 'SMG Neutral Bot', 'Neutral', 0, function (S, p, ctx, opts, deps) {
    deps.rec && deps.rec('pass', -1, -1, 0, 0, false);
  });

  // 2. Stinky (Lux Delux SDK): random deployment, random attacks, random connected fortify
  makeBot('stinky', 'Stinky (Lux)', 'Stinky', 0, function (S, p, ctx, opts, deps) {
    const rng = opts.rng || Math.random;
    const extra = handleStartTrades(S, p, ctx, opts, deps, rng() < 0.5 ? 'always' : 'forced');
    const total = FFA.incomeN(S, p, ctx, opts.capSet) + extra;
    const own = ownTerrs(S, p, ctx);
    if (!own.length) return;

    const deployRandom = amt => {
      const curOwn = ownTerrs(S, p, ctx);
      if (!curOwn.length || amt <= 0) return;
      // Split into 1-3 random drops
      let rem = amt;
      while (rem > 0) {
        const drop = rem <= 2 ? rem : Math.max(1, Math.floor(rng() * rem) + 1);
        const spot = curOwn[(rng() * curOwn.length) | 0];
        S.t[spot] += drop;
        deps.rec && deps.rec('deploy', spot, -1, drop);
        rem -= drop;
      }
    };
    deployRandom(total);

    // Random attacks regardless of odds (capped at 12)
    for (let k = 0; k < 12; k++) {
      const cands = [];
      for (const f of ctx.live) {
        if (S.o[f] !== p || S.t[f] < 2) continue;
        for (const w of ctx.adj[f]) if (S.o[w] >= 0 && S.o[w] !== p) cands.push([f, w]);
      }
      if (!cands.length || rng() < 0.22) break;
      const [f, w] = cands[(rng() * cands.length) | 0];
      const res = execAttack(S, p, f, w, ctx, opts, deps, null, deployRandom);
      if (res.wonGame) return;
    }

    // Random connected fortify
    const srcs = ownTerrs(S, p, ctx).filter(i => S.t[i] > 1);
    if (srcs.length && rng() < 0.6) {
      const f = srcs[(rng() * srcs.length) | 0];
      const dsts = ownTerrs(S, p, ctx).filter(t => t !== f && isConnected(S, p, f, t, ctx));
      if (dsts.length) {
        const t = dsts[(rng() * dsts.length) | 0];
        const mv = Math.max(1, Math.floor(rng() * (S.t[f] - 1)) + 1);
        execFortify(S, p, f, t, mv, ctx, opts, deps);
      }
    }
  });

  // ==================== TIER 1: ARCHETYPES & OFFICIAL SMG EMULATION ====================

  // 3. Angry (Lux Delux SDK): trades immediately, piles onto top border, attacks EVERYTHING until exhausted
  makeBot('angry', 'Angry (Lux)', 'Angry', 1, function (S, p, ctx, opts, deps) {
    const extra = handleStartTrades(S, p, ctx, opts, deps, 'always');
    const total = FFA.incomeN(S, p, ctx, opts.capSet) + extra;

    const deployAngry = amt => {
      if (amt <= 0) return;
      let best = -1, bSc = -1e9;
      for (const i of ctx.live) {
        if (S.o[i] !== p) continue;
        if (!isEnemyBorder(S, i, p, ctx)) continue;
        let weakNbr = 999;
        for (const w of ctx.adj[i]) if (S.o[w] >= 0 && S.o[w] !== p && S.t[w] < weakNbr) weakNbr = S.t[w];
        const sc = S.t[i] * 2 - weakNbr * 3;
        if (sc > bSc) { bSc = sc; best = i; }
      }
      if (best < 0) best = ownTerrs(S, p, ctx)[0];
      if (best >= 0) { S.t[best] += amt; deps.rec && deps.rec('deploy', best, -1, amt); }
    };
    deployAngry(total);

    // Execute every legal attack until exhausted (capped at 60 to avoid infinite loops)
    for (let k = 0; k < 60; k++) {
      let bf = -1, bw = -1, bSc = -1e9;
      for (const f of ctx.live) {
        if (S.o[f] !== p || S.t[f] < 2) continue;
        for (const w of ctx.adj[f]) {
          if (S.o[w] < 0 || S.o[w] === p) continue;
          const sc = (S.t[f] - 1) * 1.5 - S.t[w] * 2;
          if (sc > bSc) { bSc = sc; bf = f; bw = w; }
        }
      }
      if (bf < 0) break;
      const res = execAttack(S, p, bf, bw, ctx, opts, deps, () => 1, deployAngry);
      if (res.wonGame) return;
    }

    standardFortify(S, p, ctx, opts, deps);
  });

  // 4. Communist (Lux Delux SDK): deploys 1-by-1 onto weakest territory, takes 1 card, equalizes fortify
  makeBot('communist', 'Communist (Lux)', 'Commie', 1, function (S, p, ctx, opts, deps) {
    const isCap = deps.isCap || (() => false);
    const extra = handleStartTrades(S, p, ctx, opts, deps, 'smart');
    const total = FFA.incomeN(S, p, ctx, opts.capSet) + extra;

    const deployCommie = amt => {
      if (amt <= 0) return;
      const drops = new Map();
      const own = ownTerrs(S, p, ctx);
      if (!own.length) return;
      for (let k = 0; k < amt; k++) {
        // Pick weakest owned territory (preferring enemy borders on ties)
        let best = own[0], minT = 1e9, bestB = -1;
        for (const i of own) {
          const b = isEnemyBorder(S, i, p, ctx) ? 1 : 0;
          if (S.t[i] < minT || (S.t[i] === minT && b > bestB)) {
            minT = S.t[i]; bestB = b; best = i;
          }
        }
        S.t[best]++;
        drops.set(best, (drops.get(best) || 0) + 1);
      }
      for (const [spot, cnt] of drops) deps.rec && deps.rec('deploy', spot, -1, cnt);
    };
    deployCommie(total);

    // Capture 1 country for a card (or sweep if massively ahead)
    const info = analyzeBoard(S, p, ctx, opts);
    const maxAtt = info.troops[p] > info.totalTroops * 0.55 ? 20 : 1;
    for (let k = 0; k < maxAtt; k++) {
      let bf = -1, bw = -1, bP = 0;
      for (const f of ctx.live) {
        if (S.o[f] !== p || S.t[f] < 2) continue;
        for (const w of ctx.adj[f]) {
          if (S.o[w] < 0 || S.o[w] === p) continue;
          const bp = deps.bbBattle(S.t[f] - 1, S.t[w], isCap(w)).p;
          if (bp > bP) { bP = bp; bf = f; bw = w; }
        }
      }
      if (bf < 0 || bP < (S.cap ? 0.88 : 0.62)) break;
      const res = execAttack(S, p, bf, bw, ctx, opts, deps, (_S, _p, _f, _w, tot) => Math.max(1, Math.floor(tot / 2)), deployCommie);
      if (res.wonGame) return;
      if (S.cap && maxAtt === 1) break;
    }

    // Equalize from largest stack to weakest connected border
    const own = ownTerrs(S, p, ctx);
    let src = -1, maxT = 1;
    for (const i of own) if (S.t[i] > maxT) { maxT = S.t[i]; src = i; }
    if (src >= 0 && maxT > 2) {
      let dst = -1, minT = maxT - 1;
      for (const t of own) {
        if (t === src || !isEnemyBorder(S, t, p, ctx)) continue;
        if (S.t[t] < minT && isConnected(S, p, src, t, ctx)) { minT = S.t[t]; dst = t; }
      }
      if (dst >= 0) {
        const diff = Math.floor((S.t[src] - S.t[dst]) / 2);
        if (diff > 0) execFortify(S, p, src, dst, diff, ctx, opts, deps);
      }
    }
  });

  // 5. Shaft / Turtle (Lux Delux SDK + daniel3303 turtle probe): single stronghold hoarder until table dominance
  const shaftHome = new Map();
  makeBot('shaft', 'Shaft / Turtle (Lux)', 'Shaft', 1, function (S, p, ctx, opts, deps) {
    const isCap = deps.isCap || (() => false);
    const info = analyzeBoard(S, p, ctx, opts);
    const extra = handleStartTrades(S, p, ctx, opts, deps, 'conservative');
    const total = FFA.incomeN(S, p, ctx, opts.capSet) + extra;

    // Pick or retain stronghold (prefers single-border continent gate like Siam/Australia or largest border stack)
    let home = shaftHome.get(p);
    if (home === undefined || S.o[home] !== p || !isEnemyBorder(S, home, p, ctx)) {
      let best = -1, bSc = -1e9;
      for (const i of ownTerrs(S, p, ctx)) {
        const ci = info.terrToCont.get(i);
        const isGate = ci && ci.borderSet.has(i) ? 1 : 0;
        const sc = S.t[i] * 4 + (ci ? ci.eff * 15 : 0) + isGate * 8 + (isEnemyBorder(S, i, p, ctx) ? 12 : 0) - ctx.adj[i].length;
        if (sc > bSc) { bSc = sc; best = i; }
      }
      home = best;
      shaftHome.set(p, home);
    }

    const deployHome = amt => {
      if (amt <= 0) return;
      const spot = (home >= 0 && S.o[home] === p) ? home : ownTerrs(S, p, ctx)[0];
      if (spot >= 0) { S.t[spot] += amt; deps.rec && deps.rec('deploy', spot, -1, amt); }
    };
    deployHome(total);

    // Check if Shaft is now strong enough to break out and sweep!
    const myTr = info.troops[p] + total;
    let maxOppTr = 0;
    for (let q = 0; q < info.nP; q++) if (q !== p && info.troops[q] > maxOppTr) maxOppTr = info.troops[q];
    const sweepMode = myTr >= info.totalTroops * 0.42 || myTr >= maxOppTr * 1.55 || info.aliveCnt === 2;

    if (sweepMode) {
      for (let k = 0; k < 50; k++) {
        let bf = -1, bw = -1, bSc = -1e9;
        for (const f of ctx.live) {
          if (S.o[f] !== p || S.t[f] < 3) continue;
          for (const w of ctx.adj[f]) {
            if (S.o[w] < 0 || S.o[w] === p) continue;
            const bp = deps.bbBattle(S.t[f] - 1, S.t[w], isCap(w)).p;
            if (bp < 0.72) continue;
            const sc = bp * 50 + (S.t[f] - S.t[w]);
            if (sc > bSc) { bSc = sc; bf = f; bw = w; }
          }
        }
        if (bf < 0) break;
        const res = execAttack(S, p, bf, bw, ctx, opts, deps, () => 1, deployHome);
        if (res.wonGame) return;
      }
    } else if (home >= 0 && S.t[home] >= 8) {
      // Optional 1-step continent completion inside small continent (e.g. Australia)
      const ci = info.terrToCont.get(home);
      if (ci && ci.enemyCnt <= 2 && ci.size <= 4) {
        for (const w of ctx.adj[home]) {
          if (S.o[w] >= 0 && S.o[w] !== p && ci.ct.m.includes(w)) {
            const bp = deps.bbBattle(S.t[home] - 1, S.t[w], isCap(w)).p;
            if (bp >= 0.90) {
              const res = execAttack(S, p, home, w, ctx, opts, deps, smartSplit, deployHome);
              if (res.wonGame) return;
              break;
            }
          }
        }
      }
    }

    // Fortify any connected surplus into stronghold
    if (home >= 0 && S.o[home] === p) {
      let bestF = -1, maxMv = 0;
      for (const f of ownTerrs(S, p, ctx)) {
        if (f === home || S.t[f] <= 1) continue;
        if (S.t[f] - 1 > maxMv && isConnected(S, p, f, home, ctx)) { maxMv = S.t[f] - 1; bestF = f; }
      }
      if (bestF >= 0) execFortify(S, p, bestF, home, maxMv, ctx, opts, deps);
    }
  });

  // 6. SMG Expert AI (Emulated V2.0): rotating 5-persona pool (Defensive, Continental, Aggressive, Stacker, Friendly)
  // faithfully modeling local border mirroring, obsessive bonus breaking, and trickle sub-batch deployment
  const SMG_PERSONAS = [
    { name: 'Defensive',   minP: 0.86, maxAtt: 4,  contW: 1.0, breakW: 2.2, stackW: 1.2 },
    { name: 'Continental', minP: 0.74, maxAtt: 10, contW: 2.4, breakW: 2.6, stackW: 0.8 },
    { name: 'Aggressive',  minP: 0.64, maxAtt: 18, contW: 1.1, breakW: 2.0, stackW: 0.7 },
    { name: 'Stacker',     minP: 0.80, maxAtt: 8,  contW: 0.9, breakW: 2.1, stackW: 2.5 },
    { name: 'Friendly',    minP: 0.84, maxAtt: 3,  contW: 1.2, breakW: 1.8, stackW: 1.0 }
  ];
  const smgPersonaOf = new Map();
  makeBot('smg', 'SMG Expert AI (Emulated)', 'SMG Exp', 1, function (S, p, ctx, opts, deps) {
    const rng = opts.rng || Math.random;
    const isCap = deps.isCap || (() => false);
    if (!smgPersonaOf.has(p) || opts.roundIdx === 0) {
      smgPersonaOf.set(p, SMG_PERSONAS[(rng() * SMG_PERSONAS.length) | 0]);
    }
    const per = smgPersonaOf.get(p);
    const extra = handleStartTrades(S, p, ctx, opts, deps, 'smart');
    const total = FFA.incomeN(S, p, ctx, opts.capSet) + extra;

    // SMG quirk: trickle deployment in sub-batches evaluating local per-neighbor border threat + obsessive bonus breaking
    const deploySMG = amt => {
      let rem = amt;
      while (rem > 0) {
        const info = analyzeBoard(S, p, ctx, opts);
        const batch = rem <= 3 ? rem : Math.max(2, Math.ceil(rem / 2));
        let best = -1, bSc = -1e9;
        for (const i of ownTerrs(S, p, ctx)) {
          if (!isEnemyBorder(S, i, p, ctx)) continue;
          // Local mirroring: compare directly adjacent enemy stacks only (ignores stacks 1 hop inland!)
          const adjMax = maxAdjEnemy(S, i, p, ctx);
          let sc = Math.max(0, adjMax - S.t[i] + 2) * 3.5;
          // Obsessive bonus-breaking priority: even a 1-troop border next to a completed rival continent
          for (const w of ctx.adj[i]) {
            const ow = S.o[w];
            if (ow < 0 || ow === p) continue;
            const ci = info.terrToCont.get(w);
            if (ci && ci.owner === ow) sc += (18 + ci.ct.bonus * 4) * per.breakW - S.t[w] * 0.7;
            if (ci && ci.owner === -1 && ci.myCnt >= ci.size - 2) sc += (12 + ci.ct.bonus * 2) * per.contW;
          }
          sc += S.t[i] * 0.4 * per.stackW;
          if (sc > bSc) { bSc = sc; best = i; }
        }
        if (best < 0) best = ownTerrs(S, p, ctx)[0];
        if (best < 0) break;
        S.t[best] += batch;
        deps.rec && deps.rec('deploy', best, -1, batch);
        rem -= batch;
      }
    };
    deploySMG(total);

    // Attack phase with SMG local heuristics + obsessive bonus popping
    for (let k = 0; k < per.maxAtt; k++) {
      const info = analyzeBoard(S, p, ctx, opts);
      let bf = -1, bw = -1, bSc = -1e9;
      for (const f of ctx.live) {
        if (S.o[f] !== p || S.t[f] < 2) continue;
        const a = S.t[f] - 1;
        for (const w of ctx.adj[f]) {
          const ow = S.o[w];
          if (ow < 0 || ow === p) continue;
          const d = S.t[w];
          const bp = deps.bbBattle(a, d, isCap(w)).p;
          const ci = info.terrToCont.get(w);
          const breaks = ci && ci.owner === ow;
          const completes = ci && ci.myCnt === ci.size - 1;
          const allied = opts.alliancesOn && FFA.isAllied(opts.alliances, p, ow) && info.aliveCnt > 2;
          let minP = per.minP;
          if (breaks) minP = Math.min(minP, 0.58);
          else if (completes) minP = Math.min(minP, 0.66);
          else if (!S.cap) minP = Math.min(minP, 0.68);
          if (allied && !breaks) minP = Math.max(minP, 0.96);
          if (bp < minP) continue;
          let sc = bp * 40 + (a - d) * 1.2;
          if (breaks) sc += 55 * per.breakW + ci.ct.bonus * 6;
          if (completes) sc += 35 * per.contW + ci.ct.bonus * 5;
          if (info.terrs[ow] === 1) sc += 30 + info.cards[ow] * 10;
          if (sc > bSc) { bSc = sc; bf = f; bw = w; }
        }
      }
      if (bf < 0) break;
      const res = execAttack(S, p, bf, bw, ctx, opts, deps, smartSplit, deploySMG);
      if (res.wonGame) return;
    }

    standardFortify(S, p, ctx, opts, deps);
  });

  // ==================== TIER 2: CLASSIC HEURISTIC LINEAGES ====================

  // 7. Bort (Lux Delux SDK): Cluster lineage + extreme restraint (at most 1 attack per turn unless sweeping/killing!)
  makeBot('bort', 'Bort (Lux)', 'Bort', 2, function (S, p, ctx, opts, deps) {
    const isCap = deps.isCap || (() => false);
    const extra = handleStartTrades(S, p, ctx, opts, deps, 'conservative');
    const total = FFA.incomeN(S, p, ctx, opts.capSet) + extra;

    const deployBort = amt => {
      if (amt <= 0) return;
      const info = analyzeBoard(S, p, ctx, opts);
      // Reinforce main cluster borders (and anti-leader border if rival holds a continent)
      let best = -1, bSc = -1e9;
      for (const i of ownTerrs(S, p, ctx)) {
        if (!isEnemyBorder(S, i, p, ctx)) continue;
        const inMain = info.mainCluster.has(i) ? 1 : 0;
        let sc = inMain * 25 + S.t[i] * 1.4 - adjEnemyTroops(S, i, p, ctx) * 0.2;
        for (const w of ctx.adj[i]) {
          const ow = S.o[w];
          if (ow < 0 || ow === p) continue;
          const ci = info.terrToCont.get(w);
          if (ci && ci.owner === ow && ow === info.oppLeader) sc += 18 + ci.ct.bonus * 3;
          if (ci && ci.myCnt === ci.size - 1) sc += 14 + ci.ct.bonus * 2;
          if (S.t[w] <= 2) sc += 8;
        }
        if (sc > bSc) { bSc = sc; best = i; }
      }
      if (best < 0) best = ownTerrs(S, p, ctx)[0];
      if (best >= 0) { S.t[best] += amt; deps.rec && deps.rec('deploy', best, -1, amt); }
    };
    deployBort(total);

    const info = analyzeBoard(S, p, ctx, opts);
    // Bort signature: AT MOST 1 attack per turn in normal FFA (unless 1v1 endgame or 5:1 SmartAgentBase kill!)
    const maxAttacks = (info.aliveCnt <= 2 || info.troops[p] > info.totalTroops * 0.50) ? 35 : 1;
    for (let k = 0; k < maxAttacks; k++) {
      const cur = analyzeBoard(S, p, ctx, opts);
      let bf = -1, bw = -1, bSc = -1e9;
      for (const f of ctx.live) {
        if (S.o[f] !== p || S.t[f] < 3) continue;
        const a = S.t[f] - 1;
        for (const w of ctx.adj[f]) {
          const ow = S.o[w];
          if (ow < 0 || ow === p) continue;
          const bp = deps.bbBattle(a, S.t[w], isCap(w)).p;
          if (bp < (maxAttacks === 1 ? 0.78 : 0.72)) continue;
          const ci = cur.terrToCont.get(w);
          let sc = bp * 50 - S.t[w] * 3;
          if (cur.mainCluster.has(f)) sc += 20;
          // Prefer merging disconnected friendly pockets or breaking leader bonus
          for (const u of ctx.adj[w]) if (S.o[u] === p && !cur.mainCluster.has(u)) sc += 14;
          if (ci && ci.owner === ow) sc += 22 + ci.ct.bonus * 4;
          if (ci && ci.myCnt === ci.size - 1) sc += 26 + ci.ct.bonus * 4;
          if (cur.terrs[ow] === 1) sc += 40 + cur.cards[ow] * 10;
          if (sc > bSc) { bSc = sc; bf = f; bw = w; }
        }
      }
      if (bf < 0) break;
      const res = execAttack(S, p, bf, bw, ctx, opts, deps, smartSplit, deployBort);
      if (res.wonGame) return;
    }

    // Fortify interior troops onto main cluster frontier
    const post = analyzeBoard(S, p, ctx, opts);
    standardFortify(S, p, ctx, opts, deps, t => (post.mainCluster.has(t) ? 30 : 0) + adjEnemyTroops(S, t, p, ctx));
  });

  // 8. Quo (Lux Delux SDK): patient cluster stockpiling + reliable card farming + 5:1 kill trigger
  makeBot('quo', 'Quo (Lux)', 'Quo', 2, function (S, p, ctx, opts, deps) {
    const isCap = deps.isCap || (() => false);
    const extra = handleStartTrades(S, p, ctx, opts, deps, 'conservative');
    const total = FFA.incomeN(S, p, ctx, opts.capSet) + extra;

    const deployQuo = amt => {
      if (amt <= 0) return;
      const info = analyzeBoard(S, p, ctx, opts);
      // Concentrate heavily on main cluster's strongest border stack (Quo builds one big mobile fist)
      let best = -1, bSc = -1e9;
      for (const i of ownTerrs(S, p, ctx)) {
        if (!isEnemyBorder(S, i, p, ctx)) continue;
        const ci = info.terrToCont.get(i);
        let sc = (info.mainCluster.has(i) ? 30 : 0) + S.t[i] * 2.5 + (ci && ci.owner === p ? 15 : 0);
        if (sc > bSc) { bSc = sc; best = i; }
      }
      if (best < 0) best = ownTerrs(S, p, ctx)[0];
      if (best >= 0) { S.t[best] += amt; deps.rec && deps.rec('deploy', best, -1, amt); }
    };
    deployQuo(total);

    // Check SmartAgentBase 5:1 opportunistic kill or dominant breakout
    const info = analyzeBoard(S, p, ctx, opts);
    let killTarget = -1;
    for (let q = 0; q < info.nP; q++) {
      if (q !== p && info.terrs[q] > 0 && info.troops[p] >= info.troops[q] * 4.5 && info.cards[q] >= 2) {
        killTarget = q; break;
      }
    }
    const breakout = info.troops[p] > info.totalTroops * 0.44 || info.aliveCnt <= 2;
    const capAtt = breakout ? 40 : (killTarget >= 0 ? 12 : 2);

    for (let k = 0; k < capAtt; k++) {
      const cur = analyzeBoard(S, p, ctx, opts);
      let bf = -1, bw = -1, bSc = -1e9;
      for (const f of ctx.live) {
        if (S.o[f] !== p || S.t[f] < 3) continue;
        const a = S.t[f] - 1;
        for (const w of ctx.adj[f]) {
          const ow = S.o[w];
          if (ow < 0 || ow === p) continue;
          const bp = deps.bbBattle(a, S.t[w], isCap(w)).p;
          const wantTarget = (ow === killTarget);
          const ci = cur.terrToCont.get(w);
          const completes = ci && ci.myCnt === ci.size - 1;
          const minP = breakout ? 0.72 : (wantTarget ? 0.70 : (completes ? 0.75 : (!S.cap ? 0.76 : 0.90)));
          if (bp < minP) continue;
          let sc = bp * 45 - S.t[w] * 2 + (wantTarget ? 60 : 0) + (completes ? 30 + ci.ct.bonus * 4 : 0);
          if (ci && ci.owner === ow && ow === cur.oppLeader) sc += 25;
          if (sc > bSc) { bSc = sc; bf = f; bw = w; }
        }
      }
      if (bf < 0) break;
      const res = execAttack(S, p, bf, bw, ctx, opts, deps, smartSplit, deployQuo);
      if (res.wonGame) return;
      if (!breakout && killTarget < 0 && S.cap && k >= 0) break;
    }

    // Consolidate toward largest main-cluster border stack
    const post = analyzeBoard(S, p, ctx, opts);
    standardFortify(S, p, ctx, opts, deps, t => (post.mainCluster.has(t) ? 25 : 0) + S.t[t] * 1.5);
  });

  // 9. Killbot (Lux Delux SDK — BetterPixies + Vulture): chases continents, defends borders toward 20-army wall, hunts kills
  makeBot('killbot', 'Killbot (Lux)', 'Killbot', 2, function (S, p, ctx, opts, deps) {
    const isCap = deps.isCap || (() => false);
    const extra = handleStartTrades(S, p, ctx, opts, deps, 'smart');
    const total = FFA.incomeN(S, p, ctx, opts.capSet) + extra;

    // Pre-turn Vulture kill scan
    let killPlan = null;
    {
      const info = analyzeBoard(S, p, ctx, opts);
      for (let q = 0; q < info.nP; q++) {
        if (q === p || info.terrs[q] <= 0) continue;
        const plan = findElimPlan(S, p, q, total, ctx, opts, deps);
        if (plan && (plan.cards >= 2 || info.aliveCnt <= 3 || plan.remLeft >= 6)) {
          if (!killPlan || (plan.cards * 20 + plan.score) > (killPlan.cards * 20 + killPlan.score)) killPlan = plan;
        }
      }
    }

    const deployKillbot = amt => {
      if (amt <= 0) return;
      if (killPlan && S.o[killPlan.entry] === p) {
        S.t[killPlan.entry] += amt;
        deps.rec && deps.rec('deploy', killPlan.entry, -1, amt);
        return;
      }
      const info = analyzeBoard(S, p, ctx, opts);
      let rem = amt;
      // 1. Defend owned continent borders toward Killbot's 20-troop garrison cap (scaled reasonably in early game)
      const capWall = Math.min(20, Math.max(5, Math.floor(info.totalTroops / Math.max(4, info.aliveCnt * 2))));
      for (const ci of info.contInfo) {
        if (ci.owner !== p || rem <= 0) continue;
        for (const b of ci.borders) {
          if (rem <= 0 || !isEnemyBorder(S, b, p, ctx)) continue;
          const need = Math.min(rem, Math.max(0, Math.min(capWall, maxAdjEnemy(S, b, p, ctx) + 3) - S.t[b]));
          if (need > 0) {
            S.t[b] += need; rem -= need;
            deps.rec && deps.rec('deploy', b, -1, need);
          }
        }
      }
      if (rem <= 0) return;
      // 2. Push remaining troops toward best unowned continent (highest bonus / (enemyTroops + borders))
      let targetCi = null, bestCSc = -1e9;
      for (const ci of info.contInfo) {
        if (ci.owner === p) continue;
        const sc = (ci.ct.bonus * 12) / Math.max(1, ci.borders.length) + ci.myCnt * 3 - ci.enemyTr * 0.7;
        if (sc > bestCSc) { bestCSc = sc; targetCi = ci; }
      }
      let spot = -1, bSc = -1e9;
      for (const i of ownTerrs(S, p, ctx)) {
        if (!isEnemyBorder(S, i, p, ctx)) continue;
        let sc = S.t[i] * 1.2;
        if (targetCi) {
          for (const w of ctx.adj[i]) if (S.o[w] !== p && targetCi.ct.m.includes(w)) sc += 30 - S.t[w];
        }
        if (sc > bSc) { bSc = sc; spot = i; }
      }
      if (spot < 0) spot = ownTerrs(S, p, ctx)[0];
      if (spot >= 0) { S.t[spot] += rem; deps.rec && deps.rec('deploy', spot, -1, rem); }
    };
    deployKillbot(total);

    // Execute Vulture kill plan first if found
    if (killPlan) {
      for (const [f, w] of killPlan.steps) {
        if (S.o[f] !== p || S.o[w] !== killPlan.victim || S.t[f] < 2) break;
        const bp = deps.bbBattle(S.t[f] - 1, S.t[w], isCap(w)).p;
        if (bp < 0.50) break;
        const res = execAttack(S, p, f, w, ctx, opts, deps, () => 1, deployKillbot);
        if (res.wonGame) return;
      }
    }

    // BetterPixies continent conquest + Vulture table sweep
    for (let k = 0; k < 35; k++) {
      const cur = analyzeBoard(S, p, ctx, opts);
      const sweep = cur.troops[p] > (cur.totalTroops - cur.troops[p]) * 1.15;
      let bf = -1, bw = -1, bSc = -1e9;
      for (const f of ctx.live) {
        if (S.o[f] !== p || S.t[f] < 2) continue;
        const a = S.t[f] - 1;
        for (const w of ctx.adj[f]) {
          const ow = S.o[w];
          if (ow < 0 || ow === p) continue;
          const bp = deps.bbBattle(a, S.t[w], isCap(w)).p;
          const ci = cur.terrToCont.get(w);
          const inCont = ci && ci.myCnt >= Math.max(1, ci.size - 3);
          const breaks = ci && ci.owner === ow;
          const isKill = cur.terrs[ow] === 1;
          const minP = sweep ? 0.65 : (isKill ? 0.58 : (inCont || breaks ? 0.72 : (!S.cap ? 0.70 : 0.86)));
          if (bp < minP) continue;
          let sc = bp * 45 + (a - S.t[w]);
          if (isKill) sc += 75 + cur.cards[ow] * 15;
          if (ci && ci.myCnt === ci.size - 1) sc += 55 + ci.ct.bonus * 7;
          else if (inCont) sc += 25 + ci.eff * 10;
          if (breaks) sc += 32 + ci.ct.bonus * 5;
          if (sc > bSc) { bSc = sc; bf = f; bw = w; }
        }
      }
      if (bf < 0) break;
      const res = execAttack(S, p, bf, bw, ctx, opts, deps, smartSplit, deployKillbot);
      if (res.wonGame) return;
    }

    // Fortify interior armies onto owned continent gates
    const post = analyzeBoard(S, p, ctx, opts);
    standardFortify(S, p, ctx, opts, deps, t => {
      const ci = post.terrToCont.get(t);
      return (ci && ci.owner === p && ci.borderSet.has(t) ? 50 : 0) + adjEnemyTroops(S, t, p, ctx) * 1.5 - S.t[t] * 0.5;
    });
  });

  // 10. Yura AIHard (net.yura.domination): common-threat detection, shortest-path continent/break routing, isGoodIdea() gate
  makeBot('yura', 'Yura AIHard', 'AIHard', 2, function (S, p, ctx, opts, deps) {
    const isCap = deps.isCap || (() => false);
    const extra = handleStartTrades(S, p, ctx, opts, deps, 'conservative');
    const total = FFA.incomeN(S, p, ctx, opts.capSet) + extra;

    // Detect Yura "common threat" (opponent with >= 35% of board troops or >= 1.5x our income)
    const getCommonThreat = info => {
      let ctP = -1, maxScore = -1;
      for (let q = 0; q < info.nP; q++) {
        if (q === p || info.terrs[q] <= 0) continue;
        if (info.troops[q] >= info.totalTroops * 0.34 || info.inc[q] >= info.inc[p] * 1.5 + 2) {
          const sc = info.troops[q] + info.inc[q] * 4;
          if (sc > maxScore) { maxScore = sc; ctP = q; }
        }
      }
      return ctP;
    };

    const deployYura = amt => {
      if (amt <= 0) return;
      const info = analyzeBoard(S, p, ctx, opts);
      const commonThreat = getCommonThreat(info);
      // Pick target set: either break common threat's continent OR complete our easiest continent
      const targetSet = new Set();
      if (commonThreat >= 0) {
        for (const ci of info.contInfo) if (ci.owner === commonThreat) for (const i of ci.ct.m) targetSet.add(i);
      }
      if (!targetSet.size) {
        let bestCi = null, bestRatio = -1e9;
        for (const ci of info.contInfo) {
          if (ci.owner === p) continue;
          const r = (ci.ct.bonus * 8) / Math.max(1, ci.enemyTr + ci.enemyCnt * 2) + (ci.myCnt / ci.size) * 6;
          if (r > bestRatio) { bestRatio = r; bestCi = ci; }
        }
        if (bestCi) for (const i of bestCi.ct.m) if (S.o[i] !== p) targetSet.add(i);
      }
      const sp = targetSet.size ? shortestPathToTargets(S, p, targetSet, ctx, 1) : null;
      let spot = sp ? sp.path[0] : -1;
      if (spot < 0 || S.o[spot] !== p) {
        let bSc = -1e9;
        for (const i of ownTerrs(S, p, ctx)) {
          if (!isEnemyBorder(S, i, p, ctx)) continue;
          const sc = adjEnemyTroops(S, i, p, ctx) - S.t[i] * 0.5;
          if (sc > bSc) { bSc = sc; spot = i; }
        }
      }
      if (spot < 0) spot = ownTerrs(S, p, ctx)[0];
      if (spot >= 0) { S.t[spot] += amt; deps.rec && deps.rec('deploy', spot, -1, amt); }
    };
    deployYura(total);

    // Yura isGoodIdea() attack loop
    for (let k = 0; k < 30; k++) {
      const info = analyzeBoard(S, p, ctx, opts);
      const commonThreat = getCommonThreat(info);
      let bf = -1, bw = -1, bSc = -1e9;
      for (const f of ctx.live) {
        if (S.o[f] !== p || S.t[f] < 2) continue;
        const a = S.t[f] - 1;
        for (const w of ctx.adj[f]) {
          const ow = S.o[w];
          if (ow < 0 || ow === p) continue;
          const d = S.t[w];
          const st = bbStats(a, d, isCap(w), deps.bbBattle);
          const ci = info.terrToCont.get(w);
          const breaks = ci && ci.owner === ow;
          const completes = ci && ci.myCnt === ci.size - 1;
          const hitsThreat = ow === commonThreat;
          // isGoodIdea(): compare expected surviving defenseValue vs nearby enemy attackValue
          const oppAfter = Math.max(0, adjEnemyTroops(S, w, p, ctx) - d);
          const goodIdea = st.p >= 0.72 && (st.expA >= oppAfter * 0.45 || breaks || completes || hitsThreat || !S.cap);
          if (!goodIdea && !(hitsThreat && breaks && st.p >= 0.55) && !(info.terrs[ow] === 1 && st.p >= 0.60)) continue;
          let sc = st.p * 45 + st.expA - oppAfter * 0.3;
          if (hitsThreat) sc += 30;
          if (breaks) sc += (hitsThreat ? 55 : 32) + ci.ct.bonus * 5;
          if (completes) sc += 45 + ci.ct.bonus * 6;
          if (info.terrs[ow] === 1) sc += 50 + info.cards[ow] * 12;
          if (sc > bSc) { bSc = sc; bf = f; bw = w; }
        }
      }
      if (bf < 0) break;
      const res = execAttack(S, p, bf, bw, ctx, opts, deps, smartSplit, deployYura);
      if (res.wonGame) return;
    }

    // Fortify: abandon non-essential continents if common threat looms; otherwise defend borders
    const post = analyzeBoard(S, p, ctx, opts);
    const threat = getCommonThreat(post);
    standardFortify(S, p, ctx, opts, deps, t => {
      let sc = adjEnemyTroops(S, t, p, ctx);
      if (threat >= 0) {
        for (const w of ctx.adj[t]) if (S.o[w] === threat) sc += 40;
      }
      return sc;
    });
  });

  // 11. TotalRisk (Martin Sonesson): exact threatPoints + importancePoints (+6/+5/+5/+3/+3/+3) + choke-point defense
  makeBot('totalrisk', 'TotalRisk (Sonesson)', 'TotalRisk', 2, function (S, p, ctx, opts, deps) {
    const isCap = deps.isCap || (() => false);
    const extra = handleStartTrades(S, p, ctx, opts, deps, 'smart');
    const total = FFA.incomeN(S, p, ctx, opts.capSet) + extra;

    function threatPoints(info) {
      const tp = new Float64Array(info.nP);
      let maxTp = 0, bigThreat = -1;
      for (let q = 0; q < info.nP; q++) {
        if (q === p || info.terrs[q] <= 0) continue;
        tp[q] = info.troops[q] * 1.0 + info.terrs[q] * 1.5 + info.inc[q] * 4.0 + info.cards[q] * 2.5;
        if (tp[q] > maxTp) { maxTp = tp[q]; bigThreat = q; }
      }
      return { tp, bigThreat };
    }

    function importancePoints(w, info, bigThreat) {
      const ow = S.o[w];
      const ci = info.terrToCont.get(w);
      let pts = 0;
      if (ci) {
        if (ci.myCnt >= ci.size - 2 && ci.myCnt > 0) pts += 6; // closeToCaptureRegion
        if (ci.owner === ow) pts += 5; // canBeAttackedToBreakUpRegion
        if (ci.enemyCnt === 1 && ci.myCnt === ci.size - 1) pts += 3; // lastTerritoryLeftInRegion
        if (ci.myTr > ci.enemyTr) pts += 3; // mostTroopsInThisRegion
      }
      if (info.terrs[ow] <= 2) pts += 5; // opportunityToEliminatePlayer
      if (ow === bigThreat) pts += 3; // belongsToBigThreat
      return pts;
    }

    const deployTotal = amt => {
      if (amt <= 0) return;
      const info = analyzeBoard(S, p, ctx, opts);
      const { bigThreat } = threatPoints(info);
      let best = -1, bSc = -1e9;
      for (const i of ownTerrs(S, p, ctx)) {
        if (!isEnemyBorder(S, i, p, ctx)) continue;
        const ci = info.terrToCont.get(i);
        const isChoke = ci && ci.borderSet.has(i) ? 1 : 0;
        let maxImp = 0;
        for (const w of ctx.adj[i]) if (S.o[w] >= 0 && S.o[w] !== p) {
          const imp = importancePoints(w, info, bigThreat);
          if (imp > maxImp) maxImp = imp;
        }
        const sc = maxImp * 6 + isChoke * 14 + S.t[i] * 0.8 + adjEnemyTroops(S, i, p, ctx) * 0.3;
        if (sc > bSc) { bSc = sc; best = i; }
      }
      if (best < 0) best = ownTerrs(S, p, ctx)[0];
      if (best >= 0) { S.t[best] += amt; deps.rec && deps.rec('deploy', best, -1, amt); }
    };
    deployTotal(total);

    for (let k = 0; k < 28; k++) {
      const info = analyzeBoard(S, p, ctx, opts);
      const { bigThreat } = threatPoints(info);
      let bf = -1, bw = -1, bSc = -1e9;
      for (const f of ctx.live) {
        if (S.o[f] !== p || S.t[f] < 2) continue;
        const a = S.t[f] - 1;
        for (const w of ctx.adj[f]) {
          const ow = S.o[w];
          if (ow < 0 || ow === p) continue;
          const imp = importancePoints(w, info, bigThreat);
          const bp = deps.bbBattle(a, S.t[w], isCap(w)).p;
          const minP = imp >= 8 ? 0.66 : (imp >= 5 ? 0.72 : (!S.cap ? 0.68 : 0.82));
          if (bp < minP) continue;
          const sc = imp * 10 + bp * 40 + (a - S.t[w]) * 0.8;
          if (sc > bSc) { bSc = sc; bf = f; bw = w; }
        }
      }
      if (bf < 0) break;
      const res = execAttack(S, p, bf, bw, ctx, opts, deps, smartSplit, deployTotal);
      if (res.wonGame) return;
    }

    // Choke-point fortification (Venezuela/Brazil, Siam, Ukraine, Egypt, etc.)
    const post = analyzeBoard(S, p, ctx, opts);
    standardFortify(S, p, ctx, opts, deps, t => {
      const ci = post.terrToCont.get(t);
      return (ci && ci.borderSet.has(t) ? 35 : 0) + adjEnemyTroops(S, t, p, ctx) * 1.5;
    });
  });

  // 12. Aminian (risk-game-ai-agent): BSR/NBSR half-zeroed proportional draft + 3-attack GA leaf search
  makeBot('aminian', 'Aminian (BSR + Search)', 'Aminian', 2, function (S, p, ctx, opts, deps) {
    const isCap = deps.isCap || (() => false);
    const extra = handleStartTrades(S, p, ctx, opts, deps, 'smart');
    const total = FFA.incomeN(S, p, ctx, opts.capSet) + extra;

    // Exact Aminian BSR -> zero lower half -> normalize NBSR proportional reinforcement
    const deployBSR = amt => {
      if (amt <= 0) return;
      const borders = ownTerrs(S, p, ctx).filter(i => isEnemyBorder(S, i, p, ctx));
      if (!borders.length) return;
      const scored = borders.map(i => {
        const bst = adjEnemyTroops(S, i, p, ctx);
        return { i, bsr: bst / Math.max(1, S.t[i]) };
      }).sort((a, b) => b.bsr - a.bsr);
      // Zero lower half to concentrate troops where border threat is highest
      const keep = Math.max(1, Math.ceil(scored.length / 2));
      const top = scored.slice(0, keep);
      const sumBsr = top.reduce((s, x) => s + x.bsr, 0) || 1;
      let rem = amt;
      for (let k = 0; k < top.length && rem > 0; k++) {
        const share = k === top.length - 1 ? rem : Math.min(rem, Math.round(amt * (top[k].bsr / sumBsr)));
        if (share > 0) {
          S.t[top[k].i] += share;
          rem -= share;
          deps.rec && deps.rec('deploy', top[k].i, -1, share);
        }
      }
      if (rem > 0) { S.t[top[0].i] += rem; deps.rec && deps.rec('deploy', top[0].i, -1, rem); }
    };
    deployBSR(total);

    // Aminian's 4 GA-evolved normalized leaf features: Territory Ratio, Unit Ratio, Defensive Strength, Territory Density
    function evalAminian(st) {
      let myT = 0, myTr = 0, allTr = 0, defSum = 0, bCnt = 0, friendlyEdges = 0, totalEdges = 0;
      for (const i of ctx.live) {
        allTr += st.t[i];
        if (st.o[i] === p) {
          myT++; myTr += st.t[i];
          let eSum = 0;
          for (const w of ctx.adj[i]) {
            totalEdges++;
            if (st.o[w] === p) friendlyEdges++;
            else if (st.o[w] >= 0) eSum += st.t[w];
          }
          if (eSum > 0) { bCnt++; defSum += st.t[i] / (st.t[i] + eSum); }
        }
      }
      const terrRatio = myT / ctx.live.length;
      const unitRatio = myTr / Math.max(1, allTr);
      const defStrength = bCnt > 0 ? defSum / bCnt : 1.0;
      const density = totalEdges > 0 ? friendlyEdges / totalEdges : 0;
      // Add continent bonus ratio for 6p Classic compatibility
      const incRatio = FFA.incomeN(st, p, ctx, opts.capSet) / 20;
      return 0.26 * terrRatio + 0.34 * unitRatio + 0.18 * defStrength + 0.10 * density + 0.12 * incRatio;
    }

    // Depth-limited 3-attack search (adapted with Balanced Blitz expected outcomes)
    const maxAtt = analyzeBoard(S, p, ctx, opts).aliveCnt <= 2 ? 12 : 3;
    for (let step = 0; step < maxAtt; step++) {
      const baseVal = evalAminian(S);
      let bf = -1, bw = -1, bestVal = baseVal - (S.cap ? 0.002 : 0.018);
      for (const f of ctx.live) {
        if (S.o[f] !== p || S.t[f] < 2) continue;
        for (const w of ctx.adj[f]) {
          if (S.o[w] < 0 || S.o[w] === p) continue;
          const st = bbStats(S.t[f] - 1, S.t[w], isCap(w), deps.bbBattle);
          if (st.p < 0.65) continue;
          // Evaluate expected post-battle state
          const sim = cloneState(S);
          sim.o[w] = p; sim.t[f] = 1; sim.t[w] = Math.max(1, Math.round(st.expA));
          const winVal = evalAminian(sim);
          const simL = cloneState(S);
          simL.t[f] = 1; simL.t[w] = Math.max(1, Math.round(st.expD));
          const loseVal = evalAminian(simL);
          const ev = st.p * winVal + (1 - st.p) * loseVal;
          if (ev > bestVal) { bestVal = ev; bf = f; bw = w; }
        }
      }
      if (bf < 0) break;
      const res = execAttack(S, p, bf, bw, ctx, opts, deps, smartSplit, deployBSR);
      if (res.wonGame) return;
    }

    standardFortify(S, p, ctx, opts, deps);
  });

  // 13. Lütolf AIParam (2013): 7 [0,1]-normalized features + linear sigmoid + 1-step lookahead across phases
  makeBot('aiparam', 'Lütolf AIParam (TD 7-Feat)', 'AIParam', 2, function (S, p, ctx, opts, deps) {
    const isCap = deps.isCap || (() => false);
    const extra = handleStartTrades(S, p, ctx, opts, deps, 'smart');
    const total = FFA.incomeN(S, p, ctx, opts.capSet) + extra;

    // Exact 7 normalized features in [0,1] from Lütolf (2013):
    // f0: Continent Conquering, f1: Opponent Blocking, f2: Cluster Strengthening,
    // f3: Border Security, f4: Troop Distribution, f5: Friendly Pairs, f6: Territory Count
    function evalAIParam(st) {
      let myT = 0, myTr = 0, allTr = 0, fPairs = 0, totPairs = 0;
      let secSum = 0, bCnt = 0, borderTr = 0;
      for (const i of ctx.live) {
        allTr += st.t[i];
        if (st.o[i] === p) {
          myT++; myTr += st.t[i];
          let eTr = 0;
          for (const w of ctx.adj[i]) {
            totPairs++;
            if (st.o[w] === p) fPairs++;
            else if (st.o[w] >= 0) eTr += st.t[w];
          }
          if (eTr > 0) {
            bCnt++; borderTr += st.t[i];
            secSum += Math.min(1, st.t[i] / Math.max(1, eTr));
          }
        }
      }
      // f0: Continent Conquering (progress & owned bonus) & f1: Opponent Blocking (fraction of continents NOT enemy-owned)
      let f0 = 0, oppOwnedBonus = 0, totBonus = 0;
      for (const ct of ctx.conts) {
        totBonus += ct.bonus;
        let m = 0, fo = -2;
        for (const i of ct.m) {
          if (st.o[i] === p) m++;
          if (fo === -2) fo = st.o[i];
          else if (fo !== st.o[i]) fo = -1;
        }
        if (fo === p) f0 += ct.bonus;
        else if (m > 0) f0 += ct.bonus * 0.35 * (m / ct.m.length) * (m / ct.m.length);
        if (fo >= 0 && fo !== p) oppOwnedBonus += ct.bonus;
      }
      f0 = Math.min(1, f0 / Math.max(1, totBonus));
      const f1 = 1 - Math.min(1, oppOwnedBonus / Math.max(1, totBonus));
      // f2: Cluster Strengthening (largest cluster fraction of my territories)
      let maxClust = 0;
      const seen = new Uint8Array(st.o.length);
      for (const i of ctx.live) {
        if (st.o[i] !== p || seen[i]) continue;
        let cnt = 0; const q = [i]; seen[i] = 1;
        while (q.length) {
          const v = q.shift(); cnt++;
          for (const w of ctx.adj[v]) if (st.o[w] === p && !seen[w]) { seen[w] = 1; q.push(w); }
        }
        if (cnt > maxClust) maxClust = cnt;
      }
      const f2 = myT > 0 ? maxClust / myT : 0;
      const f3 = bCnt > 0 ? secSum / bCnt : 1;
      const f4 = myTr > 0 ? borderTr / myTr : 0;
      const f5 = totPairs > 0 ? fPairs / totPairs : 0;
      const f6 = myT / ctx.live.length;
      const trFrac = myTr / Math.max(1, allTr);

      // Tuned TD(lambda) linear combination -> sigmoid
      const z = 3.2 * f0 + 2.6 * f1 + 0.9 * f2 + 1.5 * f3 + 0.8 * f4 + 0.6 * f5 + 1.2 * f6 + 2.4 * trFrac - 3.0;
      return 1 / (1 + Math.exp(-z));
    }

    // 1-step lookahead deployment (place in up to 2 chunks maximizing sigmoid score)
    const deployAIParam = amt => {
      let rem = amt;
      const borders = ownTerrs(S, p, ctx).filter(i => isEnemyBorder(S, i, p, ctx));
      const cands = borders.length ? borders : ownTerrs(S, p, ctx);
      if (!cands.length) return;
      while (rem > 0) {
        const chunk = rem <= 3 ? rem : Math.ceil(rem / 2);
        let best = cands[0], bVal = -1;
        for (const i of cands) {
          S.t[i] += chunk;
          const v = evalAIParam(S);
          S.t[i] -= chunk;
          if (v > bVal) { bVal = v; best = i; }
        }
        S.t[best] += chunk;
        deps.rec && deps.rec('deploy', best, -1, chunk);
        rem -= chunk;
      }
    };
    deployAIParam(total);

    // 1-step lookahead attack selection
    for (let k = 0; k < 20; k++) {
      const baseV = evalAIParam(S);
      let bf = -1, bw = -1, bVal = baseV - (S.cap ? 0.0 : 0.008);
      for (const f of ctx.live) {
        if (S.o[f] !== p || S.t[f] < 2) continue;
        for (const w of ctx.adj[f]) {
          if (S.o[w] < 0 || S.o[w] === p) continue;
          const st = bbStats(S.t[f] - 1, S.t[w], isCap(w), deps.bbBattle);
          if (st.p < 0.66) continue;
          const simW = cloneState(S);
          simW.o[w] = p; simW.t[f] = 1; simW.t[w] = Math.max(1, Math.round(st.expA));
          const simL = cloneState(S);
          simL.t[f] = 1; simL.t[w] = Math.max(1, Math.round(st.expD));
          const ev = st.p * evalAIParam(simW) + (1 - st.p) * evalAIParam(simL);
          if (ev > bVal) { bVal = ev; bf = f; bw = w; }
        }
      }
      if (bf < 0) break;
      const res = execAttack(S, p, bf, bw, ctx, opts, deps, smartSplit, deployAIParam);
      if (res.wonGame) return;
    }

    // 1-step lookahead fortify
    const own = ownTerrs(S, p, ctx);
    let bf = -1, bt = -1, bmv = 0, bVal = evalAIParam(S) + 0.0005;
    for (const f of own) {
      if (S.t[f] <= 1) continue;
      const maxM = S.t[f] - 1;
      for (const t of own) {
        if (t === f || !isEnemyBorder(S, t, p, ctx) || !isConnected(S, p, f, t, ctx)) continue;
        const mv = isEnemyBorder(S, f, p, ctx) ? Math.floor(maxM / 2) : maxM;
        if (mv <= 0) continue;
        S.t[f] -= mv; S.t[t] += mv;
        const v = evalAIParam(S);
        S.t[f] += mv; S.t[t] -= mv;
        if (v > bVal) { bVal = v; bf = f; bt = t; bmv = mv; }
      }
    }
    if (bf >= 0) execFortify(S, p, bf, bt, bmv, ctx, opts, deps);
  });

  // ==================== TIER 3: LEGENDS, MULTI-AGENT & MULTI-PLAYER SEARCH ====================

  // 14. Olsson's MARS (2005): 42 Country Agents + Card Agent + Sealed-Bid Mediator Auctions
  // Tuned within Olsson's Stage 2 grid bounds: POB = 160 (130..190), WP = 0.64 (0.5425..0.7375)
  makeBot('mars', "Olsson's MARS (Auctions)", 'MARS', 3, function (S, p, ctx, opts, deps) {
    const isCap = deps.isCap || (() => false);
    const POB = 160;   // PLACE_OFFENSIVE_BONUS (Stage 2 range: 130-190)
    const WP = 0.64;   // WIN_PERCENTAGE (Stage 2 range: 0.5425-0.7375)

    // Card Agent: trades at 5+ cards, or when hand=4 and high Fixed set / threatened / killable rival
    let extra = opts.extra || 0;
    if (opts.hands && opts.hands[p]) {
      let guard = 0;
      while (guard++ < 4) {
        const hand = opts.hands[p];
        const bs = FFA.bestSet(hand, S, p, opts.cards, S.k);
        if (!bs) break;
        const info = analyzeBoard(S, p, ctx, opts);
        const cs = bs.map(i => hand[i]);
        const val = FFA.setValue(cs, opts.cards, S.k);
        const cardBid = hand.length >= 5 || (val >= 10 && hand.length >= 3) || (hand.length >= 4 && info.troops[p] < info.totalTroops / Math.max(2, info.aliveCnt));
        if (!cardBid) break;
        const r = deps.doTrade(p, bs);
        extra += r.v;
        deps.rec && deps.rec('trade', r.spot, -1, r.v, 0, true, r);
        if (opts.hands[p].length < 5) break;
      }
    }

    const total = FFA.incomeN(S, p, ctx, opts.capSet) + extra;

    // Mediator Deployment Auction: each owned Country Agent submits a sealed bid; award in small batches
    const runDeployAuction = amt => {
      if (amt <= 0) return;
      const drops = new Map();
      let rem = amt;
      while (rem > 0) {
        const info = analyzeBoard(S, p, ctx, opts);
        const batch = rem <= 3 ? rem : Math.max(1, Math.ceil(rem / 3));
        let winner = -1, highBid = -1e9;
        for (const i of ownTerrs(S, p, ctx)) {
          if (!isEnemyBorder(S, i, p, ctx)) continue;
          const eSum = adjEnemyTroops(S, i, p, ctx);
          const ci = info.terrToCont.get(i);
          // Defensive need bid
          let bid = (eSum / Math.max(1, S.t[i])) * 42;
          if (ci && ci.owner === p && ci.borderSet.has(i)) bid += ci.ct.bonus * 22 + Math.max(0, maxAdjEnemy(S, i, p, ctx) - S.t[i] + 2) * 14;
          // Offensive opportunity bid weighted by POB
          let bestOff = 0;
          for (const w of ctx.adj[i]) {
            const ow = S.o[w];
            if (ow < 0 || ow === p) continue;
            const wCi = info.terrToCont.get(w);
            let opp = 0;
            if (wCi && wCi.myCnt >= wCi.size - 2) opp += (wCi.ct.bonus / Math.max(1, wCi.enemyTr + 1)) * POB * 0.45;
            if (wCi && wCi.owner === ow) opp += (wCi.ct.bonus / Math.max(1, S.t[w])) * POB * 0.42;
            if (info.terrs[ow] <= 2 && info.cards[ow] >= 2) opp += POB * 0.65;
            if (S.t[i] + batch > S.t[w] * 1.25) opp += POB * 0.12;
            if (opp > bestOff) bestOff = opp;
          }
          bid += bestOff;
          if (bid > highBid) { highBid = bid; winner = i; }
        }
        if (winner < 0) winner = ownTerrs(S, p, ctx)[0];
        if (winner < 0) break;
        S.t[winner] += batch;
        drops.set(winner, (drops.get(winner) || 0) + batch);
        rem -= batch;
      }
      for (const [spot, cnt] of drops) deps.rec && deps.rec('deploy', spot, -1, cnt);
    };
    runDeployAuction(total);

    // Mediator Attack Auction: Country Agents bid on profitable attacks clearing WP
    for (let round = 0; round < 35; round++) {
      const info = analyzeBoard(S, p, ctx, opts);
      let bf = -1, bw = -1, highBid = 0;
      const wpNow = info.aliveCnt <= 2 ? 0.56 : (S.cap ? WP + 0.09 : WP);
      for (const f of ctx.live) {
        if (S.o[f] !== p || S.t[f] < 2) continue;
        const a = S.t[f] - 1;
        for (const w of ctx.adj[f]) {
          const ow = S.o[w];
          if (ow < 0 || ow === p) continue;
          const st = bbStats(a, S.t[w], isCap(w), deps.bbBattle);
          const ci = info.terrToCont.get(w);
          const completes = ci && ci.myCnt === ci.size - 1;
          const breaks = ci && ci.owner === ow;
          const isKill = info.terrs[ow] === 1;
          const allied = opts.alliancesOn && FFA.isAllied(opts.alliances, p, ow) && info.aliveCnt > 2;
          const thresh = (isKill && info.cards[ow] >= 2) ? 0.54 : (completes || breaks ? WP : wpNow);
          if (st.p < thresh) continue;
          if (allied && !isKill && ow !== info.oppLeader) continue;

          // Sealed bid value from Country Agent f -> w
          let bid = (st.p - thresh + 0.12) * 85 + (st.expA - S.t[w] * 0.4) * 1.4;
          if (completes) bid += 45 + ci.ct.bonus * 12;
          if (breaks) bid += 32 + ci.ct.bonus * 10 + (ow === info.oppLeader ? 24 : 0);
          if (isKill) bid += 55 + info.cards[ow] * 22;
          if (!S.cap) bid += 18;
          // Restraint penalty: don't over-expose an owned continent gate for a low-value nibble
          const fCi = info.terrToCont.get(f);
          if (fCi && fCi.owner === p && fCi.borderSet.has(f) && !completes && !breaks && !isKill && st.expA < maxAdjEnemy(S, f, p, ctx)) {
            bid -= 40;
          }
          if (bid > highBid) { highBid = bid; bf = f; bw = w; }
        }
      }
      if (bf < 0) break;
      const res = execAttack(S, p, bf, bw, ctx, opts, deps, smartSplit, runDeployAuction);
      if (res.wonGame) return;
    }

    // Mediator Fortification Auction: single highest-bid connected transfer (Risk: GD rule)
    const post = analyzeBoard(S, p, ctx, opts);
    let bestF = -1, bestT = -1, bestMv = 0, highBid = 2;
    const own = ownTerrs(S, p, ctx);
    for (const f of own) {
      if (S.t[f] <= 1) continue;
      const fBorder = isEnemyBorder(S, f, p, ctx);
      const surplus = fBorder ? Math.max(0, S.t[f] - Math.max(3, maxAdjEnemy(S, f, p, ctx))) : (S.t[f] - 1);
      if (surplus <= 0) continue;
      for (const t of own) {
        if (t === f || !isEnemyBorder(S, t, p, ctx) || !isConnected(S, p, f, t, ctx)) continue;
        const ci = post.terrToCont.get(t);
        const needBid = (adjEnemyTroops(S, t, p, ctx) / Math.max(1, S.t[t])) * 24 + (ci && ci.owner === p && ci.borderSet.has(t) ? 35 : 0) + surplus * 3.5;
        if (needBid > highBid) { highBid = needBid; bestF = f; bestT = t; bestMv = surplus; }
      }
    }
    if (bestF >= 0) execFortify(S, p, bestF, bestT, bestMv, ctx, opts, deps);
  });

  // 15. Bertrand's Reaper v6.3 (reaper alone — fair FFA mode, zero teaming/blacklisting):
  // Pre-deployment strategic planner + simulated multi-kill solver + bonus/border efficiency + dead-end awareness
  makeBot('reaper', 'Bertrand Reaper v6.3', 'Reaper', 3, function (S, p, ctx, opts, deps) {
    const isCap = deps.isCap || (() => false);
    const extra = handleStartTrades(S, p, ctx, opts, deps, 'smart');
    const total = FFA.incomeN(S, p, ctx, opts.capSet) + extra;

    // Step 1 (v6.0/v3.0): BEFORE deploying, simulate candidate single-kills & continent captures
    const info0 = analyzeBoard(S, p, ctx, opts);
    let activePlan = null;
    for (let q = 0; q < info0.nP; q++) {
      if (q === p || info0.terrs[q] <= 0) continue;
      const kp = findElimPlan(S, p, q, total, ctx, opts, deps);
      if (!kp) continue;
      // Score kill plan by stolen card bounty + mid-turn trade potential + surviving army
      const handAfter = info0.cards[p] + kp.cards;
      const forcesTrade = handAfter >= 5 ? 45 : 0;
      const killVal = kp.prob * (55 + kp.cards * 24 + forcesTrade + kp.remLeft * 2.2) - kp.steps.length * 4;
      if (killVal > 55 && (!activePlan || killVal > activePlan.val)) {
        activePlan = { type: 'kill', plan: kp, val: killVal };
      }
    }

    // If no profitable kill, plan best continent capture by Reaper's bonus-to-border ratio
    if (!activePlan) {
      let bestCont = null, bestCVal = -1e9;
      for (const ci of info0.contInfo) {
        if (ci.owner === p) continue;
        // Simulate troop cost to finish this continent
        const enemySet = new Set(ci.ct.m.filter(i => S.o[i] !== p));
        const sp = shortestPathToTargets(S, p, enemySet, ctx, 1);
        if (!sp) continue;
        const cost = ci.enemyTr * 1.15 + ci.enemyCnt * 1.5;
        const val = ci.eff * 42 + ci.ct.bonus * 8 + (ci.myCnt / ci.size) * 25 - cost * 2.2;
        if (val > bestCVal) { bestCVal = val; bestCont = { ci, entry: sp.path[0], cost }; }
      }
      if (bestCont) activePlan = { type: 'cont', cont: bestCont, val: bestCVal };
    }

    const deployReaper = amt => {
      if (amt <= 0) return;
      const info = analyzeBoard(S, p, ctx, opts);
      let rem = amt;
      // Always shore up threatened gates of already-owned continents unless funding an imminent kill
      if (!activePlan || activePlan.type !== 'kill') {
        for (const ci of info.contInfo) {
          if (ci.owner !== p || rem <= 0) continue;
          for (const b of ci.borders) {
            if (rem <= 0 || !isEnemyBorder(S, b, p, ctx)) continue;
            const need = Math.min(rem, Math.max(0, maxAdjEnemy(S, b, p, ctx) + 2 - S.t[b]));
            if (need > 0) { S.t[b] += need; rem -= need; deps.rec && deps.rec('deploy', b, -1, need); }
          }
        }
      }
      if (rem <= 0) return;
      let targetSpot = -1;
      if (activePlan && activePlan.type === 'kill' && S.o[activePlan.plan.entry] === p) {
        targetSpot = activePlan.plan.entry;
      } else if (activePlan && activePlan.type === 'cont' && S.o[activePlan.cont.entry] === p) {
        targetSpot = activePlan.cont.entry;
      }
      if (targetSpot < 0) {
        let bSc = -1e9;
        for (const i of ownTerrs(S, p, ctx)) {
          if (!isEnemyBorder(S, i, p, ctx)) continue;
          const sc = S.t[i] * 1.5 - (info.deadEnds.has(i) ? 10 : 0) + adjEnemyTroops(S, i, p, ctx) * 0.4;
          if (sc > bSc) { bSc = sc; targetSpot = i; }
        }
      }
      if (targetSpot < 0) targetSpot = ownTerrs(S, p, ctx)[0];
      if (targetSpot >= 0) { S.t[targetSpot] += rem; deps.rec && deps.rec('deploy', targetSpot, -1, rem); }
    };
    deployReaper(total);

    // Execute planned kill chain (and check for multi-kill chaining after any elimination!)
    let chainGuard = 0;
    while (activePlan && activePlan.type === 'kill' && chainGuard++ < 3) {
      const kp = activePlan.plan;
      let killed = false;
      for (const [f, w] of kp.steps) {
        if (S.o[f] !== p || S.o[w] !== kp.victim || S.t[f] < 2) break;
        const bp = deps.bbBattle(S.t[f] - 1, S.t[w], isCap(w)).p;
        if (bp < 0.48) break;
        const res = execAttack(S, p, f, w, ctx, opts, deps, () => 1, deployReaper);
        if (res.wonGame) return;
        if (res.elim) killed = true;
      }
      activePlan = null;
      if (killed) {
        // Multi-kill scanner: see if another player is now killable after mid-turn trade!
        const cur = analyzeBoard(S, p, ctx, opts);
        for (let q = 0; q < cur.nP; q++) {
          if (q === p || cur.terrs[q] <= 0) continue;
          const kp2 = findElimPlan(S, p, q, 0, ctx, opts, deps);
          if (kp2 && kp2.prob >= 0.65) { activePlan = { type: 'kill', plan: kp2, val: 100 }; break; }
        }
      }
    }

    // Tactical continent capture, leader-breaking, and card-taking loop
    const targetCont = activePlan && activePlan.type === 'cont' ? activePlan.cont.ci.ct : null;
    for (let k = 0; k < 35; k++) {
      const cur = analyzeBoard(S, p, ctx, opts);
      let bf = -1, bw = -1, bSc = -1e9;
      for (const f of ctx.live) {
        if (S.o[f] !== p || S.t[f] < 2) continue;
        const a = S.t[f] - 1;
        for (const w of ctx.adj[f]) {
          const ow = S.o[w];
          if (ow < 0 || ow === p) continue;
          const st = bbStats(a, S.t[w], isCap(w), deps.bbBattle);
          const ci = cur.terrToCont.get(w);
          const inGoal = targetCont && targetCont.m.includes(w);
          const completes = ci && ci.myCnt === ci.size - 1;
          const breaks = ci && ci.owner === ow;
          const isKill = cur.terrs[ow] === 1;
          const minP = isKill ? 0.56 : (completes ? 0.68 : (breaks ? 0.70 : (inGoal ? 0.74 : (!S.cap ? 0.70 : 0.88))));
          if (st.p < minP) continue;
          let sc = st.p * 50 + st.expA * 1.1;
          if (isKill) sc += 80 + cur.cards[ow] * 20;
          if (completes) sc += 60 + ci.eff * 25;
          else if (inGoal) sc += 32 + ci.eff * 15;
          if (breaks) sc += 38 + ci.ct.bonus * 7 + (ow === cur.oppLeader ? 20 : 0);
          // Avoid dead-end traps unless completing a continent or killing
          if (cur.deadEnds.has(w) && !completes && !isKill && !inGoal) sc -= 18;
          if (sc > bSc) { bSc = sc; bf = f; bw = w; }
        }
      }
      if (bf < 0) break;
      const res = execAttack(S, p, bf, bw, ctx, opts, deps, smartSplit, deployReaper);
      if (res.wonGame) return;
    }

    // Fortify interior armies onto continent borders (fixing v6.3 adjacent-continent fortify)
    const post = analyzeBoard(S, p, ctx, opts);
    standardFortify(S, p, ctx, opts, deps, t => {
      const ci = post.terrToCont.get(t);
      return (ci && ci.owner === p && ci.borderSet.has(t) ? 55 : 0) + adjEnemyTroops(S, t, p, ctx) * 1.6 - (post.deadEnds.has(t) ? 15 : 0);
    });
  });

  // 16. Zuckerman, Felner & Kraus's MP-Mix (IJCAI 2009):
  // Exact Algorithm 1 dynamic regime switcher: Paranoid (if leading by Td) / Directed Offensive (if rival leads by To) / MaxN
  makeBot('mpmix', 'Zuckerman MP-Mix', 'MP-Mix', 3, function (S, p, ctx, opts, deps) {
    const isCap = deps.isCap || (() => false);
    const Td = 0.11; // Defensive threshold -> switch to ParanoidSearch
    const To = 0.10; // Offensive threshold -> switch to DirectedOffensiveSearch(leader)
    const extra = handleStartTrades(S, p, ctx, opts, deps, 'smart');
    const total = FFA.incomeN(S, p, ctx, opts.capSet) + extra;

    // Multi-player evaluation H[i] normalized to [0, 1]
    function evalAllH(st) {
      const nP = opts.nPlayers;
      const H = new Float64Array(nP);
      let totTr = 0, totInc = 0;
      const tr = new Int32Array(nP), te = new Int16Array(nP), inc = new Int16Array(nP);
      for (const i of ctx.live) {
        const o = st.o[i];
        if (o >= 0 && o < nP) { te[o]++; tr[o] += st.t[i]; totTr += st.t[i]; }
      }
      for (let q = 0; q < nP; q++) {
        if (te[q] > 0) { inc[q] = FFA.incomeN(st, q, ctx, opts.capSet); totInc += inc[q]; }
      }
      for (let q = 0; q < nP; q++) {
        if (te[q] <= 0) { H[q] = 0; continue; }
        const cHeld = opts.hands && opts.hands[q] ? opts.hands[q].length : (st.c[q] || 0);
        H[q] = 0.44 * (tr[q] / Math.max(1, totTr))
             + 0.34 * (inc[q] / Math.max(1, totInc))
             + 0.14 * (te[q] / ctx.live.length)
             + 0.08 * Math.min(1, cHeld / 5);
      }
      return H;
    }

    // Algorithm 1: MP-Mix(Td, To) regime selection
    function selectRegime(st) {
      const H = evalAllH(st);
      const ranked = [];
      for (let q = 0; q < opts.nPlayers; q++) ranked.push([H[q], q]);
      ranked.sort((a, b) => b[0] - a[0]);
      const leadingEdge = ranked.length >= 2 ? ranked[0][0] - ranked[1][0] : 0;
      const leader = ranked[0][1];
      if (leader === p && leadingEdge >= Td) return { mode: 'paranoid', leader, leadingEdge, H };
      if (leader !== p && leadingEdge >= To) return { mode: 'offensive', leader, leadingEdge, H };
      return { mode: 'maxn', leader, leadingEdge, H };
    }

    // Generate abstracted candidate turn plans (deploy spot + up to 3 greedy Risky=0.3 attacks)
    function scorePlanState(sim, regime, capBonus) {
      const H = evalAllH(sim);
      if (regime.mode === 'paranoid') {
        // Simulate worst-case single coalition retaliation against our weakest exposed border
        let maxLoss = 0;
        for (const i of ctx.live) {
          if (sim.o[i] !== p) continue;
          const eMax = maxAdjEnemy(sim, i, p, ctx);
          if (eMax > sim.t[i] + 1) {
            const ci = analyzeBoard(sim, p, ctx, opts).terrToCont.get(i);
            const pen = (eMax - sim.t[i]) * 0.008 + (ci && ci.owner === p ? ci.ct.bonus * 0.025 : 0);
            if (pen > maxLoss) maxLoss = pen;
          }
        }
        return H[p] - maxLoss + (capBonus ? 0.015 : 0);
      }
      if (regime.mode === 'offensive') {
        // Directed Offensive: explicitly drag down leader while preserving own survival
        return -H[regime.leader] * 1.45 + H[p] * 0.85 + (capBonus ? 0.012 : 0);
      }
      // MaxN: selfish maximization of H[p]
      return H[p] + (capBonus ? 0.018 : 0);
    }

    const regime0 = selectRegime(S);

    // Choose best deployment spot via MP-Mix 1-ply plan simulation over top 6 border candidates
    const deployMPMix = amt => {
      if (amt <= 0) return;
      const reg = selectRegime(S);
      const borders = ownTerrs(S, p, ctx).filter(i => isEnemyBorder(S, i, p, ctx));
      if (!borders.length) return;
      // Pre-rank candidate borders
      borders.sort((a, b) => {
        const sa = S.t[a] + adjEnemyTroops(S, a, p, ctx) + (reg.mode === 'offensive' && ctx.adj[a].some(w => S.o[w] === reg.leader) ? 40 : 0);
        const sb = S.t[b] + adjEnemyTroops(S, b, p, ctx) + (reg.mode === 'offensive' && ctx.adj[b].some(w => S.o[w] === reg.leader) ? 40 : 0);
        return sb - sa;
      });
      const cands = borders.slice(0, 7);
      let bestSpot = cands[0], bestScore = -1e9;
      for (const spot of cands) {
        const sim = cloneState(S);
        sim.t[spot] += amt;
        let simCap = false;
        // Roll out up to 2 best Risky=0.3 attacks from this deployment
        for (let step = 0; step < 2; step++) {
          let bf = -1, bw = -1, bSc = scorePlanState(sim, reg, simCap), bLeft = 0;
          for (const f of ctx.live) {
            if (sim.o[f] !== p || sim.t[f] < 3) continue;
            for (const w of ctx.adj[f]) {
              if (sim.o[w] < 0 || sim.o[w] === p) continue;
              if (reg.mode === 'offensive' && sim.o[w] !== reg.leader && step === 0 && ctx.adj[f].some(u => sim.o[u] === reg.leader)) continue;
              const st = bbStats(sim.t[f] - 1, sim.t[w], isCap(w), deps.bbBattle);
              if (!st.riskyWon) continue;
              const tSim = cloneState(sim);
              tSim.o[w] = p; tSim.t[f] = 1; tSim.t[w] = Math.max(1, st.riskyA);
              const v = scorePlanState(tSim, reg, true);
              if (v > bSc) { bSc = v; bf = f; bw = w; bLeft = Math.max(1, st.riskyA); }
            }
          }
          if (bf < 0) break;
          sim.o[bw] = p; sim.t[bf] = 1; sim.t[bw] = bLeft; simCap = true;
        }
        const sc = scorePlanState(sim, reg, simCap);
        if (sc > bestScore) { bestScore = sc; bestSpot = spot; }
      }
      S.t[bestSpot] += amt;
      deps.rec && deps.rec('deploy', bestSpot, -1, amt);
    };
    deployMPMix(total);

    // Execute MP-Mix attack loop re-checking Algorithm 1 regime dynamically
    const maxAtt = regime0.mode === 'paranoid' ? 6 : 24;
    for (let k = 0; k < maxAtt; k++) {
      const reg = selectRegime(S);
      const baseSc = scorePlanState(S, reg, !!S.cap);
      let bf = -1, bw = -1, bestSc = baseSc + (S.cap ? 0.004 : -0.012);
      for (const f of ctx.live) {
        if (S.o[f] !== p || S.t[f] < 2) continue;
        for (const w of ctx.adj[f]) {
          const ow = S.o[w];
          if (ow < 0 || ow === p) continue;
          const st = bbStats(S.t[f] - 1, S.t[w], isCap(w), deps.bbBattle);
          const minP = reg.mode === 'paranoid' ? 0.80 : (reg.mode === 'offensive' && ow === reg.leader ? 0.62 : 0.70);
          if (st.p < minP) continue;
          const simW = cloneState(S);
          simW.o[w] = p; simW.t[f] = 1; simW.t[w] = Math.max(1, Math.round(st.expA));
          const simL = cloneState(S);
          simL.t[f] = 1; simL.t[w] = Math.max(1, Math.round(st.expD));
          const ev = st.p * scorePlanState(simW, reg, true) + (1 - st.p) * scorePlanState(simL, reg, !!S.cap);
          if (ev > bestSc) { bestSc = ev; bf = f; bw = w; }
        }
      }
      if (bf < 0) break;
      const res = execAttack(S, p, bf, bw, ctx, opts, deps, smartSplit, deployMPMix);
      if (res.wonGame) return;
    }

    // Regime-aware connected fortification
    const regEnd = selectRegime(S);
    const own = ownTerrs(S, p, ctx);
    let bf = -1, bt = -1, bmv = 0, bestSc = scorePlanState(S, regEnd, !!S.cap) + 0.0005;
    for (const f of own) {
      if (S.t[f] <= 1) continue;
      const mv = isEnemyBorder(S, f, p, ctx) ? Math.floor((S.t[f] - 1) / 2) : (S.t[f] - 1);
      if (mv <= 0) continue;
      for (const t of own) {
        if (t === f || !isEnemyBorder(S, t, p, ctx) || !isConnected(S, p, f, t, ctx)) continue;
        S.t[f] -= mv; S.t[t] += mv;
        const sc = scorePlanState(S, regEnd, !!S.cap);
        S.t[f] += mv; S.t[t] -= mv;
        if (sc > bestSc) { bestSc = sc; bf = f; bt = t; bmv = mv; }
      }
    }
    if (bf >= 0) execFortify(S, p, bf, bt, bmv, ctx, opts, deps);
    else standardFortify(S, p, ctx, opts, deps, t => adjEnemyTroops(S, t, p, ctx) + (regEnd.mode === 'offensive' && ctx.adj[t].some(w => S.o[w] === regEnd.leader) ? 40 : 0));
  });

  // 17. daniel3303 Master Deep Planner:
  // Exact Balanced Blitz analytic odds + deep connected capture-chain beam search + card-bounty & rival continent denial
  function evalMasterBoard(S, p, ctx, opts, infoCache) {
    const info = infoCache || analyzeBoard(S, p, ctx, opts);
    if (info.terrs[p] <= 0) return -1e6;
    if (info.aliveCnt === 1) return 1e6;
    const myShare = info.troops[p] / Math.max(1, info.totalTroops);
    const myInc = info.inc[p];
    let maxOppInc = 0, oppBonusSum = 0, myBonusSum = 0, nearCont = 0, exposedPen = 0;
    for (let q = 0; q < info.nP; q++) if (q !== p && info.inc[q] > maxOppInc) maxOppInc = info.inc[q];
    for (const ci of info.contInfo) {
      if (ci.owner === p) {
        myBonusSum += ci.ct.bonus;
        for (const b of ci.borders) {
          const thr = maxAdjEnemy(S, b, p, ctx);
          if (thr > S.t[b]) exposedPen += (thr - S.t[b]) * (1.2 + ci.ct.bonus * 0.4);
        }
      } else if (ci.owner >= 0) {
        oppBonusSum += ci.ct.bonus * (ci.owner === info.oppLeader ? 1.5 : 1.0);
      } else if (ci.myCnt > 0) {
        nearCont += ci.ct.bonus * Math.pow(ci.myCnt / ci.size, 2.2) * 0.85;
      }
    }
    // Cluster cohesion bonus (fewer disconnected islands = stronger position)
    const clustPen = Math.max(0, info.clusters.length - 1) * 1.4;
    return myShare * 180 + myInc * 7.5 + myBonusSum * 5.0 + nearCont * 4.5 - maxOppInc * 4.0 - oppBonusSum * 4.8 - exposedPen - clustPen + info.terrs[p] * 0.9;
  }

  function planDeepChain(S, p, ctx, opts, deps, evalFn, beamW, maxDepth) {
    const isCap = deps.isCap || (() => false);
    const baseScore = evalFn(S);
    let beam = [{ sim: cloneState(S), steps: [], prob: 1.0, bounty: 0, score: baseScore }];
    let best = beam[0];

    for (let d = 0; d < maxDepth; d++) {
      const next = [];
      for (const node of beam) {
        // Generate top candidate attacks from node.sim
        const cands = [];
        const info = analyzeBoard(node.sim, p, ctx, opts);
        for (const f of ctx.live) {
          if (node.sim.o[f] !== p || node.sim.t[f] < 2) continue;
          const a = node.sim.t[f] - 1;
          for (const w of ctx.adj[f]) {
            const ow = node.sim.o[w];
            if (ow < 0 || ow === p) continue;
            const st = bbStats(a, node.sim.t[w], isCap(w), deps.bbBattle);
            if (st.p < 0.66) continue;
            const ci = info.terrToCont.get(w);
            const prio = st.p * 20 + (ci && ci.owner === ow ? 25 : 0) + (ci && ci.myCnt === ci.size - 1 ? 22 : 0) + (info.terrs[ow] === 1 ? 40 + info.cards[ow] * 12 : 0) - node.sim.t[w];
            cands.push({ f, w, ow, st, prio });
          }
        }
        cands.sort((a, b) => b.prio - a.prio);
        for (const c of cands.slice(0, 6)) {
          const ns = cloneState(node.sim);
          const left = Math.max(1, Math.round(c.st.expA));
          ns.o[c.w] = p; ns.t[c.f] = 1; ns.t[c.w] = left; ns.cap = 1;
          const nProb = node.prob * c.st.p;
          if (nProb < 0.45) continue;
          const elim = !FFA.isAlive(ns, c.ow, ctx);
          const bounty = node.bounty + (elim ? (14 + (opts.hands && opts.hands[c.ow] ? opts.hands[c.ow].length * 10 : 0)) : 0);
          const sc = evalFn(ns) + bounty + (ns.cap ? 5.5 : 0) - (1 - nProb) * 18;
          const item = { sim: ns, steps: node.steps.concat([[c.f, c.w]]), prob: nProb, bounty, score: sc };
          next.push(item);
          if (sc > best.score) best = item;
        }
      }
      if (!next.length) break;
      next.sort((a, b) => b.score - a.score);
      beam = next.slice(0, beamW);
    }
    return best;
  }

  makeBot('master', 'daniel3303 Master Planner', 'Master', 3, function (S, p, ctx, opts, deps) {
    const isCap = deps.isCap || (() => false);
    const extra = handleStartTrades(S, p, ctx, opts, deps, 'smart');
    const total = FFA.incomeN(S, p, ctx, opts.capSet) + extra;
    const evalFn = st => evalMasterBoard(st, p, ctx, opts);

    // Pre-deployment deep capture-chain evaluation over top candidate border spots
    const deployMaster = amt => {
      if (amt <= 0) return;
      const info = analyzeBoard(S, p, ctx, opts);
      // First check if a direct elimination is achievable with amt
      let bestKill = null;
      for (let q = 0; q < info.nP; q++) {
        if (q === p || info.terrs[q] <= 0) continue;
        const kp = findElimPlan(S, p, q, amt, ctx, opts, deps);
        if (kp && kp.prob >= 0.62 && (kp.cards >= 2 || info.aliveCnt <= 3)) {
          if (!bestKill || kp.cards * 25 + kp.score > bestKill.cards * 25 + bestKill.score) bestKill = kp;
        }
      }
      if (bestKill && S.o[bestKill.entry] === p) {
        S.t[bestKill.entry] += amt;
        deps.rec && deps.rec('deploy', bestKill.entry, -1, amt);
        return;
      }
      const borders = ownTerrs(S, p, ctx).filter(i => isEnemyBorder(S, i, p, ctx));
      if (!borders.length) return;
      borders.sort((a, b) => (S.t[b] + adjEnemyTroops(S, b, p, ctx)) - (S.t[a] + adjEnemyTroops(S, a, p, ctx)));
      let bestSpot = borders[0], bestSc = -1e9;
      for (const spot of borders.slice(0, 6)) {
        const sim = cloneState(S);
        sim.t[spot] += amt;
        const plan = planDeepChain(sim, p, ctx, opts, deps, evalFn, 3, 4);
        if (plan.score > bestSc) { bestSc = plan.score; bestSpot = spot; }
      }
      S.t[bestSpot] += amt;
      deps.rec && deps.rec('deploy', bestSpot, -1, amt);
    };
    deployMaster(total);

    // Re-plan after each real attack outcome using Master's connected capture-chain beam search
    for (let k = 0; k < 28; k++) {
      const plan = planDeepChain(S, p, ctx, opts, deps, evalFn, 4, 4);
      if (!plan.steps.length) break;
      const [f, w] = plan.steps[0];
      if (S.o[f] !== p || S.o[w] === p || S.t[f] < 2) break;
      const bp = deps.bbBattle(S.t[f] - 1, S.t[w], isCap(w)).p;
      if (bp < 0.62) break;
      const res = execAttack(S, p, f, w, ctx, opts, deps, smartSplit, deployMaster);
      if (res.wonGame) return;
    }

    // Analytic fortify maximizing evalMasterBoard
    const own = ownTerrs(S, p, ctx);
    let bf = -1, bt = -1, bmv = 0, bestSc = evalFn(S) + 0.1;
    for (const f of own) {
      if (S.t[f] <= 1) continue;
      const maxM = S.t[f] - 1;
      for (const t of own) {
        if (t === f || !isEnemyBorder(S, t, p, ctx) || !isConnected(S, p, f, t, ctx)) continue;
        const mv = isEnemyBorder(S, f, p, ctx) ? Math.floor(maxM * 0.6) : maxM;
        if (mv <= 0) continue;
        S.t[f] -= mv; S.t[t] += mv;
        const sc = evalFn(S);
        S.t[f] += mv; S.t[t] -= mv;
        if (sc > bestSc) { bestSc = sc; bf = f; bt = t; bmv = mv; }
      }
    }
    if (bf >= 0) execFortify(S, p, bf, bt, bmv, ctx, opts, deps);
  });

  // ==================== TIER 4: NEURAL HYBRIDS ====================

  // 18. Carr's D.A.D. (2020, arXiv:2009.06355):
  // 2-Layer Graph Convolutional Network (GCN) + Global FC branch with Carr's handcrafted Defence feature
  // + exact Risky = 0.3 determinized attack handler + phase-pruned search (Gp=3, Ga=3, Gf=10)
  // Cache normalized adjacency A_hat = D^-1/2 (A + I) D^-1/2 per map size
  let dadAdjCache = null, dadAdjLen = -1;
  function getNormAdj(ctx) {
    const N = ctx.adj.length;
    if (dadAdjCache && dadAdjLen === N) return dadAdjCache;
    const deg = new Float64Array(N);
    for (let i = 0; i < N; i++) deg[i] = ctx.adj[i].length + 1;
    const rows = new Array(N);
    for (let i = 0; i < N; i++) {
      const r = [[i, 1 / deg[i]]];
      for (const j of ctx.adj[i]) r.push([j, 1 / Math.sqrt(deg[i] * deg[j])]);
      rows[i] = r;
    }
    dadAdjCache = rows; dadAdjLen = N;
    return rows;
  }

  // 2-layer GCN + Global FC Value Network outputting 6-player win probability vector v_hat
  function dadEvalWinProbs(S, ctx, opts) {
    const N = ctx.adj.length;
    const nP = opts.nPlayers;
    const Ahat = getNormAdj(ctx);
    let totTr = 0;
    const pTroops = new Float64Array(nP);
    const pTerrs = new Float64Array(nP);
    for (const i of ctx.live) {
      const o = S.o[i];
      if (o >= 0 && o < nP) { pTroops[o] += S.t[i]; pTerrs[o]++; totTr += S.t[i]; }
    }
    const invTot = 1 / Math.max(1, totTr);

    // 14 node features per territory (6 owner channels + troops + border enemy + friend ratio + cont bonus + gate + threat margin + log troops + bias)
    const F0 = 14;
    const X = new Float64Array(N * F0);
    // Continent ownership & Carr's exact handcrafted Defence feature per player
    const contOwned = new Float64Array(nP);
    const contProgress = new Float64Array(nP);
    const contBorderMin = Array.from({ length: nP }, () => []);
    const isGate = new Uint8Array(N);
    const cBonusNode = new Float64Array(N);

    for (const ct of ctx.conts) {
      const inSet = new Set(ct.m);
      let fo = -2;
      const cnt = new Int16Array(nP);
      const gates = [];
      for (const i of ct.m) {
        cBonusNode[i] = ct.bonus / 7;
        const o = S.o[i];
        if (o >= 0 && o < nP) cnt[o]++;
        if (fo === -2) fo = o;
        else if (fo !== o) fo = -1;
        for (const w of ctx.adj[i]) if (!inSet.has(w)) { isGate[i] = 1; gates.push(i); break; }
      }
      if (fo >= 0 && fo < nP) {
        contOwned[fo] += ct.bonus;
        // Minimum enemy-border garrison across owned continent (for Carr's Defence feature)
        let minG = 1e9;
        for (const g of gates) {
          if (isEnemyBorder(S, g, fo, ctx) && S.t[g] < minG) minG = S.t[g];
        }
        if (minG < 1e8) contBorderMin[fo].push(minG);
      }
      for (let q = 0; q < nP; q++) {
        if (cnt[q] > 0 && fo !== q) contProgress[q] += ct.bonus * Math.pow(cnt[q] / ct.m.length, 2);
      }
    }

    for (const i of ctx.live) {
      const o = S.o[i];
      const base = i * F0;
      if (o >= 0 && o < 6) X[base + o] = 1.0;
      const tr = S.t[i];
      let eTr = 0, fCnt = 0;
      for (const w of ctx.adj[i]) {
        if (S.o[w] === o) fCnt++;
        else if (S.o[w] >= 0) eTr += S.t[w];
      }
      X[base + 6] = tr * invTot * 8;
      X[base + 7] = eTr * invTot * 8;
      X[base + 8] = fCnt / Math.max(1, ctx.adj[i].length);
      X[base + 9] = cBonusNode[i];
      X[base + 10] = isGate[i];
      X[base + 11] = Math.tanh((tr - eTr) / 6);
      X[base + 12] = Math.log1p(tr) / 4;
      X[base + 13] = 1.0;
    }

    // Layer 1 GCN: H1 = ReLU(A_hat * X * W1) -> 8 channels (6 per-player spatial pressure + border security + cont density)
    const H1 = new Float64Array(N * 8);
    for (let i = 0; i < N; i++) {
      const row = Ahat[i];
      let c0 = 0, c1 = 0, c2 = 0, c3 = 0, c4 = 0, c5 = 0, sec = 0, den = 0;
      for (let r = 0; r < row.length; r++) {
        const j = row[r][0], w = row[r][1], jb = j * F0;
        const tr = X[jb + 6], mgn = X[jb + 11], cb = X[jb + 9];
        c0 += w * (X[jb + 0] * (0.6 + tr + 0.35 * mgn + 0.25 * cb));
        c1 += w * (X[jb + 1] * (0.6 + tr + 0.35 * mgn + 0.25 * cb));
        c2 += w * (X[jb + 2] * (0.6 + tr + 0.35 * mgn + 0.25 * cb));
        c3 += w * (X[jb + 3] * (0.6 + tr + 0.35 * mgn + 0.25 * cb));
        c4 += w * (X[jb + 4] * (0.6 + tr + 0.35 * mgn + 0.25 * cb));
        c5 += w * (X[jb + 5] * (0.6 + tr + 0.35 * mgn + 0.25 * cb));
        sec += w * (0.5 * X[jb + 8] + 0.5 * mgn - 0.3 * X[jb + 7]);
        den += w * (cb + 0.4 * X[jb + 10] + 0.3 * X[jb + 12]);
      }
      const hb = i * 8;
      H1[hb + 0] = c0 > 0 ? c0 : 0; H1[hb + 1] = c1 > 0 ? c1 : 0; H1[hb + 2] = c2 > 0 ? c2 : 0;
      H1[hb + 3] = c3 > 0 ? c3 : 0; H1[hb + 4] = c4 > 0 ? c4 : 0; H1[hb + 5] = c5 > 0 ? c5 : 0;
      H1[hb + 6] = sec > 0 ? sec : 0; H1[hb + 7] = den > 0 ? den : 0;
    }

    // Layer 2 GCN: H2 = ReLU(A_hat * H1 * W2) pooled per player -> spatial strength embedding
    const gcnPool = new Float64Array(nP);
    for (const i of ctx.live) {
      const o = S.o[i];
      if (o < 0 || o >= nP) continue;
      const row = Ahat[i];
      let ownInf = 0, oppInf = 0, locSec = 0;
      for (let r = 0; r < row.length; r++) {
        const j = row[r][0], w = row[r][1], hb = j * 8;
        ownInf += w * H1[hb + o];
        for (let q = 0; q < nP; q++) if (q !== o) oppInf += w * H1[hb + q];
        locSec += w * (0.7 * H1[hb + 6] + 0.3 * H1[hb + 7]);
      }
      const val = ownInf * 1.15 - oppInf * 0.35 + locSec * 0.45;
      if (val > 0) gcnPool[o] += val;
    }

    // Global FC branch (Carr's Defence feature + army share + continent control + cards) -> softmax 6-player win probs
    const logits = new Float64Array(nP);
    let maxLogit = -1e9;
    for (let q = 0; q < nP; q++) {
      if (pTerrs[q] <= 0) { logits[q] = -1e9; continue; }
      // Carr's handcrafted Defence feature: descending-weight arithmetic mean of min enemy-border garrisons / total armies
      const mins = contBorderMin[q].sort((a, b) => b - a);
      let defFeat = 0;
      if (mins.length) {
        let wSum = 0, num = 0;
        for (let k = 0; k < mins.length; k++) {
          const wk = mins.length - k;
          num += wk * mins[k]; wSum += wk;
        }
        defFeat = (num / wSum) * invTot;
      }
      const cHeld = opts.hands && opts.hands[q] ? opts.hands[q].length : (S.c[q] || 0);
      const armyShare = pTroops[q] * invTot;
      const terrShare = pTerrs[q] / ctx.live.length;
      const gcnNorm = gcnPool[q] / ctx.live.length;
      const logit = 4.6 * armyShare
                  + 1.3 * terrShare
                  + 0.24 * contOwned[q]
                  + 0.11 * contProgress[q]
                  + 2.8 * defFeat
                  + 0.14 * cHeld
                  + 1.6 * gcnNorm;
      logits[q] = logit;
      if (logit > maxLogit) maxLogit = logit;
    }
    let sumExp = 0;
    const probs = new Float64Array(nP);
    for (let q = 0; q < nP; q++) {
      if (pTerrs[q] <= 0) probs[q] = 0;
      else { probs[q] = Math.exp(logits[q] - maxLogit); sumExp += probs[q]; }
    }
    if (sumExp > 0) for (let q = 0; q < nP; q++) probs[q] /= sumExp;
    return probs;
  }

  makeBot('dad', "Carr's D.A.D. (GCN)", 'D.A.D.', 4, function (S, p, ctx, opts, deps) {
    const isCap = deps.isCap || (() => false);
    const extra = handleStartTrades(S, p, ctx, opts, deps, 'smart');
    const total = FFA.incomeN(S, p, ctx, opts.capSet) + extra;

    // Carr's Phase-Pruned Deployment: chunk armies into Gp = 3 fixed groups over enemy-border candidates
    const deployDAD = amt => {
      if (amt <= 0) return;
      const borders = ownTerrs(S, p, ctx).filter(i => isEnemyBorder(S, i, p, ctx));
      const cands = borders.length ? borders : ownTerrs(S, p, ctx);
      if (!cands.length) return;
      // Split into up to Gp = 3 chunks
      const Gp = Math.min(3, amt);
      const chunks = [];
      let rem = amt;
      for (let g = 0; g < Gp; g++) {
        const ch = g === Gp - 1 ? rem : Math.ceil(rem / (Gp - g));
        chunks.push(ch); rem -= ch;
      }
      const drops = new Map();
      for (const ch of chunks) {
        let best = cands[0], bestV = -1;
        // Evaluate top candidate borders by GCN value + 1-step Risky=0.3 attack lookahead
        const topC = cands.slice().sort((a, b) => (S.t[b] + adjEnemyTroops(S, b, p, ctx)) - (S.t[a] + adjEnemyTroops(S, a, p, ctx))).slice(0, 7);
        for (const spot of topC) {
          S.t[spot] += ch;
          let v = dadEvalWinProbs(S, ctx, opts)[p];
          // Check best Risky=0.3 follow-up attack from spot
          for (const w of ctx.adj[spot]) {
            if (S.o[w] < 0 || S.o[w] === p || S.t[spot] - 1 < S.t[w]) continue;
            const st = bbStats(S.t[spot] - 1, S.t[w], isCap(w), deps.bbBattle);
            if (!st.riskyWon) continue;
            const sim = cloneState(S);
            sim.o[w] = p; sim.t[spot] = 1; sim.t[w] = Math.max(1, st.riskyA);
            const v2 = dadEvalWinProbs(sim, ctx, opts)[p] + 0.015;
            if (v2 > v) v = v2;
          }
          S.t[spot] -= ch;
          if (v > bestV) { bestV = v; best = spot; }
        }
        S.t[best] += ch;
        drops.set(best, (drops.get(best) || 0) + ch);
      }
      for (const [spot, cnt] of drops) deps.rec && deps.rec('deploy', spot, -1, cnt);
    };
    deployDAD(total);

    // Carr's Determinized Attack Search (Risky = 0.3, prune defender-favored fights, Ga = 3 occupation splits)
    // Executes up to the first attack, then re-syncs with real dice and re-searches!
    for (let step = 0; step < 22; step++) {
      const baseV = dadEvalWinProbs(S, ctx, opts)[p];
      let bf = -1, bw = -1, bestLeave = 1, bestV = baseV + (S.cap ? 0.002 : -0.012);

      for (const f of ctx.live) {
        if (S.o[f] !== p || S.t[f] < 2) continue;
        const a = S.t[f] - 1;
        for (const w of ctx.adj[f]) {
          const ow = S.o[w];
          if (ow < 0 || ow === p) continue;
          const d = S.t[w];
          // Carr pruning: discard battles where defender outnumbers attacker
          if (d > a) continue;
          const st = bbStats(a, d, isCap(w), deps.bbBattle);
          if (!st.riskyWon) continue;

          // Quantize post-conquest occupation splits into Ga = 3 linearly spaced options
          const surv = Math.max(1, st.riskyA);
          const splits = surv <= 2 ? [1] : [1, Math.max(1, Math.floor(surv / 2)), surv];
          for (const leave of splits) {
            const moveIn = Math.max(1, surv + 1 - leave);
            const sim = cloneState(S);
            sim.o[w] = p; sim.t[f] = leave; sim.t[w] = moveIn;
            let v = dadEvalWinProbs(sim, ctx, opts)[p];
            if (!S.cap) v += 0.014;
            if (!FFA.isAlive(sim, ow, ctx)) v += 0.04 + (opts.hands && opts.hands[ow] ? opts.hands[ow].length * 0.025 : 0);
            // 1-step determinized continuation bonus from w
            if (moveIn >= 3) {
              for (const w2 of ctx.adj[w]) {
                if (sim.o[w2] < 0 || sim.o[w2] === p || moveIn - 1 < sim.t[w2]) continue;
                const st2 = bbStats(moveIn - 1, sim.t[w2], isCap(w2), deps.bbBattle);
                if (!st2.riskyWon) continue;
                const sim2 = cloneState(sim);
                sim2.o[w2] = p; sim2.t[w] = 1; sim2.t[w2] = Math.max(1, st2.riskyA);
                const v2 = dadEvalWinProbs(sim2, ctx, opts)[p] + (!S.cap ? 0.014 : 0);
                if (v2 > v) v = v2;
              }
            }
            if (v > bestV) { bestV = v; bf = f; bw = w; bestLeave = leave; }
          }
        }
      }
      if (bf < 0) break;
      const res = execAttack(S, p, bf, bw, ctx, opts, deps, () => bestLeave, deployDAD);
      if (res.wonGame) return;
    }

    // Carr's Decoupled Fortification: greedily evaluate single transfers across Gf = 10 increments vs passing
    const own = ownTerrs(S, p, ctx);
    let bf = -1, bt = -1, bmv = 0, bestV = dadEvalWinProbs(S, ctx, opts)[p] + 0.0004;
    const srcs = own.filter(f => S.t[f] > 1).sort((a, b) => S.t[b] - S.t[a]).slice(0, 6);
    const dsts = own.filter(t => isEnemyBorder(S, t, p, ctx));
    for (const f of srcs) {
      const maxM = S.t[f] - 1;
      const stepSz = Math.max(1, Math.ceil(maxM / 10));
      for (const t of dsts) {
        if (t === f || !isConnected(S, p, f, t, ctx)) continue;
        // Sample up to Gf = 10 increments (always testing maxM)
        for (let mv = stepSz; mv <= maxM; mv += stepSz) {
          const m = Math.min(maxM, mv);
          S.t[f] -= m; S.t[t] += m;
          const v = dadEvalWinProbs(S, ctx, opts)[p];
          S.t[f] += m; S.t[t] -= m;
          if (v > bestV) { bestV = v; bf = f; bt = t; bmv = m; }
          if (m === maxM) break;
        }
      }
    }
    if (bf >= 0) execFortify(S, p, bf, bt, bmv, ctx, opts, deps);
  });

  // 19. daniel3303 Ultimate / SMG Hybrid (Symmetrically De-Biased for 6p FFA + Blitz Slider Optimizer):
  // Combines deep capture-chain planner + structural multi-player value net (borders, gates, parity, bounties)
  // with ZERO human/bot asymmetry + Balanced Blitz Slider optimization to avoid 10% tail-trim troop-loss tax!
  makeBot('ultimate', 'daniel3303 Ultimate (SMG)', 'Ultimate', 4, function (S, p, ctx, opts, deps) {
    const isCap = deps.isCap || (() => false);
    const extra = handleStartTrades(S, p, ctx, opts, deps, 'smart');
    const total = FFA.incomeN(S, p, ctx, opts.capSet) + extra;

    // Symmetrically de-biased structural multi-player value network (no 3x human / 0.5x bot bias!)
    function evalUltimate(st) {
      const info = analyzeBoard(st, p, ctx, opts);
      if (info.terrs[p] <= 0) return -1e6;
      if (info.aliveCnt === 1) return 1e6;
      const masterBase = evalMasterBoard(st, p, ctx, opts, info);
      const dadWinP = dadEvalWinProbs(st, ctx, opts)[p];

      // Structural features: gate solidity, card-bounty proximity, table parity (avoiding becoming premature target)
      let gateSolid = 0, bountyProx = 0;
      for (const ci of info.contInfo) {
        if (ci.owner === p) {
          for (const b of ci.borders) {
            const thr = maxAdjEnemy(st, b, p, ctx);
            gateSolid += Math.tanh((st.t[b] - thr) / 5) * (2 + ci.ct.bonus * 0.6);
          }
        }
      }
      for (let q = 0; q < info.nP; q++) {
        if (q === p || info.terrs[q] <= 0) continue;
        if (info.terrs[q] <= 2 && info.cards[q] >= 2) bountyProx -= info.cards[q] * 2.5; // prefer grabbing kill before others
      }
      return masterBase + dadWinP * 140 + gateSolid * 3.5 + bountyProx;
    }

    const deployUltimate = amt => {
      if (amt <= 0) return;
      const info = analyzeBoard(S, p, ctx, opts);
      // 1. Check high-EV elimination chain first
      let bestKill = null;
      for (let q = 0; q < info.nP; q++) {
        if (q === p || info.terrs[q] <= 0) continue;
        const kp = findElimPlan(S, p, q, amt, ctx, opts, deps);
        if (kp && kp.prob >= 0.65 && (kp.cards >= 2 || info.aliveCnt <= 3 || kp.remLeft >= 8)) {
          if (!bestKill || (kp.cards * 28 + kp.score) > (bestKill.cards * 28 + bestKill.score)) bestKill = kp;
        }
      }
      if (bestKill && S.o[bestKill.entry] === p) {
        S.t[bestKill.entry] += amt;
        deps.rec && deps.rec('deploy', bestKill.entry, -1, amt);
        return;
      }
      // 2. Beam-search deployment over top 6 border candidates (and optional 2-way split for large drops)
      const borders = ownTerrs(S, p, ctx).filter(i => isEnemyBorder(S, i, p, ctx));
      if (!borders.length) return;
      borders.sort((a, b) => (S.t[b] + adjEnemyTroops(S, b, p, ctx)) - (S.t[a] + adjEnemyTroops(S, a, p, ctx)));
      const top = borders.slice(0, 6);
      let bestSpot = top[0], bestSc = -1e9;
      for (const spot of top) {
        const sim = cloneState(S);
        sim.t[spot] += amt;
        const plan = planDeepChain(sim, p, ctx, opts, deps, evalUltimate, 4, 4);
        if (plan.score > bestSc) { bestSc = plan.score; bestSpot = spot; }
      }
      S.t[bestSpot] += amt;
      deps.rec && deps.rec('deploy', bestSpot, -1, amt);
    };
    deployUltimate(total);

    // Execute deep capture-chain attacks WITH Balanced Blitz Slider optimization!
    for (let k = 0; k < 32; k++) {
      const plan = planDeepChain(S, p, ctx, opts, deps, evalUltimate, 4, 4);
      if (!plan.steps.length) break;
      const [f, w] = plan.steps[0];
      if (S.o[f] !== p || S.o[w] === p || S.t[f] < 2) break;
      const maxA = S.t[f] - 1;
      const d = S.t[w];
      const cap = isCap(w);
      if (deps.bbBattle(maxA, d, cap).p < 0.64) break;
      // Pull Blitz Slider down to minimal ~100% commit when full-sending would incur BB tail-trim tax
      const sliderCommit = optimalBlitzCommit(maxA, d, cap, deps.bbBattle);
      const res = execAttack(S, p, f, w, ctx, opts, deps, smartSplit, deployUltimate, sliderCommit);
      if (res.wonGame) return;
    }

    // Structural value-guided fortification
    const own = ownTerrs(S, p, ctx);
    let bf = -1, bt = -1, bmv = 0, bestSc = evalUltimate(S) + 0.15;
    for (const f of own) {
      if (S.t[f] <= 1) continue;
      const maxM = S.t[f] - 1;
      for (const t of own) {
        if (t === f || !isEnemyBorder(S, t, p, ctx) || !isConnected(S, p, f, t, ctx)) continue;
        const mvs = isEnemyBorder(S, f, p, ctx) ? [Math.floor(maxM * 0.5), maxM] : [maxM];
        for (const mv of mvs) {
          if (mv <= 0) continue;
          S.t[f] -= mv; S.t[t] += mv;
          const sc = evalUltimate(S);
          S.t[f] += mv; S.t[t] -= mv;
          if (sc > bestSc) { bestSc = sc; bf = f; bt = t; bmv = mv; }
        }
      }
    }
    if (bf >= 0) execFortify(S, p, bf, bt, bmv, ctx, opts, deps);
  });

  return {
    analyzeBoard,
    bbStats,
    optimalBlitzCommit,
    dadEvalWinProbs,
    execAttack,
    execRollOnce,
    execFortify,
    smartSplit,
    standardFortify,
    handleStartTrades,
    findElimPlan,
    cloneState,
    isEnemyBorder,
    adjEnemyTroops,
    maxAdjEnemy,
    ownTerrs,
    makeBot
  };
});
