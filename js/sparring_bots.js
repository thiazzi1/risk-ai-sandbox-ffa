// ================= Diverse High-Skill Sparring Bots for NN Training =================
// 5 genuinely distinct, independent bot architectures (zero dependency on Seer 1/2/3)
// built to provide a strong, behaviorally diverse training pool for neural-net training
// on Classic WC #8,035 (6p Fixed WD, Balanced Blitz, Single Connected Fortify, min-3):
//
//   1. nomad        — Nomad Shark: zero-continent roving hub super-stack + multi-kill bounty solver
//   2. fortress     — Iron Fortress: super-continent ROI payback + min-cut perimeter garrison walls
//   3. blitz        — Blitz Tempo: depth-4 beam-search expander + Dijkstra bonus breaker + fast tempo
//   4. mcts_rollout — Monte Carlo Tactician: stochastic 2-round UCB1 / Successive-Halving rollout search
//   5. coalition    — Vindictive Diplomat: karma-ledger threat matrix, war-vulture & slow-roll leader breaker
//
// Fair-play strict: reads ONLY public board state, shared public opts.ledger, and own private hand.
// Zero botKey checks, zero RNG peeking into authoritative game dice.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./ffa.js'), require('./bots.js'));
  } else {
    root.FFA_SPARRING = factory(root.FFA, root.FFA_BOTS);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (FFA, BOTS) {
  'use strict';

  const TIER = 'Training Sparring Pool';

  // ==================== SHARED MECHANICAL PRIMITIVES ====================

  // Classic 3-hop betweenness / strategic hub weights (works generically via graph degree fallback on other maps)
  const HUB_CACHE = new WeakMap();
  function getHubWeights(ctx) {
    let w = HUB_CACHE.get(ctx);
    if (w) return w;
    const n = ctx.adj.length;
    w = new Float64Array(n);
    const liveSet = new Set(ctx.live);
    for (const i of ctx.live) {
      // Exact 3-hop reach on graph -> Middle East / Ukraine / China / North Africa / India / Siam naturally top!
      const dist = new Int8Array(n).fill(-1);
      dist[i] = 0;
      const q = [i];
      let reach2 = 0, reach3 = 0;
      for (let qi = 0; qi < q.length; qi++) {
        const u = q[qi];
        if (dist[u] >= 3) continue;
        for (const v of ctx.adj[u]) {
          if (liveSet.has(v) && dist[v] < 0) {
            dist[v] = dist[u] + 1;
            if (dist[v] <= 2) reach2++;
            reach3++;
            q.push(v);
          }
        }
      }
      const deg = ctx.adj[i].filter(v => liveSet.has(v)).length;
      w[i] = reach3 / Math.max(1, ctx.live.length) + 0.5 * (reach2 / Math.max(1, ctx.live.length)) + 0.04 * deg;
    }
    HUB_CACHE.set(ctx, w);
    return w;
  }

  // Static continent metadata (borders, exterior gates, super-continent pairs)
  const CONT_CACHE = new WeakMap();
  function getContStatic(ctx) {
    let info = CONT_CACHE.get(ctx);
    if (info) return info;
    const liveSet = new Set(ctx.live);
    info = ctx.conts.map((ct, idx) => {
      const mSet = new Set(ct.m.filter(u => liveSet.has(u)));
      const members = Array.from(mSet);
      const borders = [];
      const extGates = new Set();
      for (const u of members) {
        let isB = false;
        for (const v of ctx.adj[u]) {
          if (liveSet.has(v) && !mSet.has(v)) { isB = true; extGates.add(v); }
        }
        if (isB) borders.push(u);
      }
      const nm = (ct.name || '').toLowerCase();
      return {
        idx, ct, name: nm, bonus: ct.bonus || 0, members, mSet,
        borders, extGates: Array.from(extGates),
        isAus: nm.includes('australia'),
        isSA: nm.includes('south america'),
        isNA: nm.includes('north america'),
        isEU: nm.includes('europe'),
        isAF: nm.includes('africa'),
        isAS: nm.includes('asia')
      };
    });
    CONT_CACHE.set(ctx, info);
    return info;
  }

  function boardSnap(S, p, ctx, opts) {
    const nP = opts.nPlayers;
    const troops = new Int32Array(nP);
    const terrs = new Int16Array(nP);
    const inc = new Int16Array(nP);
    const heldBon = new Int16Array(nP);
    const cards = new Int8Array(nP);
    const alive = [];
    let totalTroops = 0;

    for (const i of ctx.live) {
      const o = S.o[i];
      if (o >= 0 && o < nP) {
        if (terrs[o] === 0) alive.push(o);
        terrs[o]++;
        troops[o] += S.t[i];
        totalTroops += S.t[i];
      }
    }
    const cInfo = getContStatic(ctx);
    const contOwner = new Int8Array(cInfo.length).fill(-1);
    for (let ci = 0; ci < cInfo.length; ci++) {
      const c = cInfo[ci];
      if (!c.members.length || !c.bonus) continue;
      const o0 = S.o[c.members[0]];
      if (o0 >= 0 && o0 < nP && c.members.every(u => S.o[u] === o0)) {
        contOwner[ci] = o0;
        heldBon[o0] += c.bonus;
      }
    }

    let leader = -1, leadScore = -1, second = -1, secondScore = -1;
    let totalInc = 0;
    for (const q of alive) {
      inc[q] = FFA.incomeN(S, q, ctx, opts.capSet);
      totalInc += inc[q];
      cards[q] = opts.hands && opts.hands[q] ? opts.hands[q].length : (S.c[q] || 0);
      const sc = troops[q] + inc[q] * 2.6 + cards[q] * 2.8;
      if (sc > leadScore) { second = leader; secondScore = leadScore; leader = q; leadScore = sc; }
      else if (sc > secondScore) { second = q; secondScore = sc; }
    }
    const leadShare = leader >= 0 ? troops[leader] / Math.max(1, totalTroops) : 0;
    const myShare = troops[p] / Math.max(1, totalTroops);
    const avgOtherInc = alive.length > 1 ? (totalInc - (leader >= 0 ? inc[leader] : 0)) / (alive.length - 1) : 3;
    const runawayLeader = (alive.length >= 3 && leader >= 0 && (
      leadShare >= 0.35 ||
      (leadShare >= 0.28 && heldBon[leader] >= 5 && inc[leader] >= Math.max(8, avgOtherInc * 1.45)) ||
      (leadScore >= secondScore * 1.38 && troops[leader] >= 28 && heldBon[leader] >= 5)
    )) ? leader : -1;

    return { nP, troops, terrs, inc, heldBon, cards, alive, totalTroops, totalInc, leader, second, leadScore, secondScore, leadShare, myShare, runawayLeader, contOwner, cInfo };
  }

  // Exact minimal attacker commit to achieve >= targetP under Balanced Blitz
  function minAtkForOdds(def, cap, targetP, bbBattle) {
    if (def <= 0) return 1;
    let lo = 1, hi = Math.max(4, Math.ceil(def * 2.2) + 6);
    while (bbBattle(hi, def, cap).p < targetP && hi < 240) hi = Math.min(240, hi * 2);
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (bbBattle(mid, def, cap).p >= targetP) hi = mid;
      else lo = mid + 1;
    }
    return lo;
  }

  // Connected components of player p's territories
  function getComponents(S, p, ctx) {
    const n = S.o.length;
    const compId = new Int16Array(n).fill(-1);
    const comps = [];
    for (const i of ctx.live) {
      if (S.o[i] !== p || compId[i] >= 0) continue;
      const id = comps.length;
      const nodes = [];
      const q = [i];
      compId[i] = id;
      for (let qi = 0; qi < q.length; qi++) {
        const u = q[qi];
        nodes.push(u);
        for (const v of ctx.adj[u]) {
          if (S.o[v] === p && compId[v] < 0) { compId[v] = id; q.push(v); }
        }
      }
      comps.push(nodes);
    }
    return { compId, comps };
  }

  // Exact shortest enemy-subgraph path from any owned start territory to any territory in targetSet
  // Returns { from, path: [t1, t2, ...], enemyTroops, steps, cost, needAtk } or null
  function dijkstraToTargets(S, p, targetSet, ctx, opts, avoidOwnerSet) {
    const n = S.o.length;
    const liveSet = new Set(ctx.live);
    const dist = new Float64Array(n).fill(1e9);
    const prev = new Int16Array(n).fill(-1);
    const srcOwn = new Int16Array(n).fill(-1);
    const used = new Uint8Array(n);

    // Seed all enemy neighbors of p's territories; prefer starting from our larger stacks!
    const starts = [];
    for (const f of ctx.live) {
      if (S.o[f] !== p) continue;
      for (const w of ctx.adj[f]) {
        if (!liveSet.has(w) || S.o[w] === p || S.o[w] < 0) continue;
        const avoidPen = (avoidOwnerSet && avoidOwnerSet.has(S.o[w]) && !targetSet.has(w)) ? 8.0 : 0;
        const c = S.t[w] * 1.05 + 1.15 + avoidPen - Math.min(S.t[f] - 1, 25) * 0.08;
        if (c < dist[w]) {
          dist[w] = c;
          prev[w] = f;
          srcOwn[w] = f;
          starts.push(w);
        }
      }
    }

    // Standard O(V^2) Dijkstra (V <= 42 -> < 0.01ms!)
    let bestT = -1, bestCost = 1e9;
    for (let iter = 0; iter < n; iter++) {
      let u = -1, bd = 1e9;
      for (const i of ctx.live) {
        if (!used[i] && dist[i] < bd) { bd = dist[i]; u = i; }
      }
      if (u < 0 || bd >= bestCost) break;
      used[u] = 1;
      if (targetSet.has(u)) {
        bestT = u;
        bestCost = bd;
        break;
      }
      for (const v of ctx.adj[u]) {
        if (!liveSet.has(v) || used[v] || S.o[v] === p || S.o[v] < 0) continue;
        const avoidPen = (avoidOwnerSet && avoidOwnerSet.has(S.o[v]) && !targetSet.has(v)) ? 8.0 : 0;
        const nd = bd + S.t[v] * 1.05 + 1.15 + avoidPen;
        if (nd < dist[v]) {
          dist[v] = nd;
          prev[v] = u;
          srcOwn[v] = srcOwn[u];
        }
      }
    }
    if (bestT < 0) return null;

    const path = [];
    let cur = bestT;
    while (cur >= 0 && S.o[cur] !== p) {
      path.push(cur);
      cur = prev[cur];
    }
    path.reverse();
    const from = srcOwn[bestT];
    let enemyTroops = 0;
    for (const u of path) enemyTroops += S.t[u];
    // Approximate required starting attacking army (accounting for 0.86x attrition + 1 leave-behind per step)
    const needAtk = Math.ceil(enemyTroops * 1.08 + path.length * 1.5 + 2);
    return { from, path, enemyTroops, steps: path.length, cost: bestCost, needAtk };
  }

  // Disciplined Fixed/Progressive card trading respecting wildcards and tempo policy
  // policy: 'patient' | 'tempo' | 'adaptive'
  function tradeDisciplined(S, p, ctx, opts, deps, policy, urgent) {
    const mode = opts.cards || 'fixed';
    let gained = opts.extra || 0;
    if (!opts.hands || !opts.hands[p]) return gained;
    let guard = 0;
    while (guard++ < 4) {
      const hand = opts.hands[p];
      if (!hand || hand.length < 3) break;
      const idxArr = FFA.bestSet(hand, S, p, mode, S.k);
      if (!idxArr) break;
      const cs = idxArr.map(i => hand[i]);
      const val = FFA.setValue(cs, mode, S.k);
      let wilds = 0;
      for (const c of cs) if (c.s === 3) wilds++;
      const bestSet = { idxArr, val, wilds };

      const mustTrade = hand.length >= 5;
      let want = mustTrade || urgent || mode !== 'fixed';
      if (!want && mode === 'fixed') {
        if (policy === 'tempo') {
          want = bestSet.val >= 8 || (hand.length >= 4 && bestSet.val >= 6);
        } else if (policy === 'adaptive') {
          want = (bestSet.val >= 10 && bestSet.wilds === 0) || (hand.length >= 4 && bestSet.val >= 8);
        } else {
          // 'patient': preserve wilds and hold non-10 sets until 5 cards for max ~2.96 troops/card yield
          want = bestSet.val >= 10 && bestSet.wilds === 0;
        }
      }
      if (!want) break;
      const r = deps.doTrade(p, bestSet.idxArr);
      gained += r.v;
      deps.rec && deps.rec('trade', r.spot, -1, r.v, 0, true, r);
      if (opts.hands[p].length < 5 && policy !== 'tempo') break;
    }
    return gained;
  }

  // Fair Fixed/Prog expected marginal value of capturing vCards given myCards
  function expectedBountyValue(vCards, myCards, opts, k) {
    if (vCards <= 0) return 0;
    const mode = opts.cards || 'fixed';
    if (mode !== 'fixed') {
      const nxt = FFA.setValue([{ s: 0 }, { s: 1 }, { s: 2 }], mode, k);
      return vCards >= 3 ? nxt * 0.85 : vCards * (nxt / 4.2);
    }
    // Fixed: ~3.15 troops/card marginal, + mid-turn liquidity bonus if myCards + vCards >= 5
    let v = vCards * 3.15;
    if (myCards + vCards >= 5) v += 3.5;
    if (myCards + vCards >= 8) v += 4.0;
    return v;
  }

  // Execute a clean move-in split: returns wantLeave on `from` (1 = advance full stack; totalMovable = keep stack on `from` & move min-3)
  function makeMoveSplit(keepGateSet) {
    return function (S, p, from, to, totalMovable, ctx) {
      const fromEnemy = BOTS.isEnemyBorder(S, from, p, ctx);
      const toEnemy = BOTS.isEnemyBorder(S, to, p, ctx);
      if (keepGateSet && keepGateSet.has(from) && fromEnemy) {
        return totalMovable; // keep troops on fortress gate!
      }
      if (!toEnemy && fromEnemy) return totalMovable; // keep stack on enemy border
      return 1; // advance full stack onto `to`
    };
  }

  // Deploy troops cleanly via deps.rec
  function applyDeploy(S, p, t, n, deps) {
    if (n <= 0 || t < 0 || S.o[t] !== p) return;
    S.t[t] += n;
    deps.rec && deps.rec('deploy', t, -1, n);
  }

  // Shared late-game winning-table sweep closer (so strong bots actually finish won 1v1 / 50%+ boards!)
  function tryWinningSweep(S, p, pool, ctx, opts, deps, splitFn) {
    const snap = boardSnap(S, p, ctx, opts);
    if (snap.alive.length > 4) return { ran: false, pool };
    const enemyTroops = snap.totalTroops - snap.troops[p];
    const enemyTerrs = ctx.live.length - snap.terrs[p];
    const ratio = snap.alive.length <= 2 ? 1.28 : 1.38;
    if (snap.troops[p] + pool < enemyTroops * ratio + enemyTerrs * 1.15 + 3) return { ran: false, pool };

    const fronts = BOTS.ownTerrs(S, p, ctx).filter(u => BOTS.isEnemyBorder(S, u, p, ctx));
    if (!fronts.length) return { ran: false, pool };
    fronts.sort((a, b) => S.t[b] - S.t[a]);
    if (pool > 0) { applyDeploy(S, p, fronts[0], pool, deps); pool = 0; }

    const isCap = deps.isCap || (() => false);
    const onMidCash = (bonus) => {
      const f2 = BOTS.ownTerrs(S, p, ctx).filter(u => BOTS.isEnemyBorder(S, u, p, ctx));
      f2.sort((a, b) => S.t[b] - S.t[a]);
      if (f2.length) applyDeploy(S, p, f2[0], bonus, deps);
    };

    for (let step = 0; step < 50; step++) {
      let bf = -1, bw = -1, bestSc = -1e9;
      for (const f of ctx.live) {
        if (S.o[f] !== p || S.t[f] < 3) continue;
        const maxA = S.t[f] - 1;
        for (const w of ctx.adj[f]) {
          if (S.o[w] < 0 || S.o[w] === p) continue;
          const d = S.t[w];
          const pWin = deps.bbBattle(maxA, d, isCap(w)).p;
          if (pWin < 0.70) continue;
          let eDeg = 0;
          for (const z of ctx.adj[w]) if (S.o[z] >= 0 && S.o[z] !== p) eDeg++;
          const sc = pWin * 30 - d * 0.9 + (eDeg <= 1 ? 8 : 0) + S.t[f] * 0.25;
          if (sc > bestSc) { bestSc = sc; bf = f; bw = w; }
        }
      }
      if (bf < 0) break;
      const commit = BOTS.optimalBlitzCommit(S.t[bf] - 1, S.t[bw], isCap(bw), deps.bbBattle);
      const res = BOTS.execAttack(S, p, bf, bw, ctx, opts, deps, splitFn, onMidCash, commit);
      if (res.wonGame) return { ran: true, wonGame: true, pool: 0 };
      if (!res.won) break;
    }
    return { ran: true, wonGame: false, pool };
  }

  // Anti-stalemate decisive stack-collision / endgame breakout (fires when stacks swell or <=3 players remain)
  function tryEndgamePush(S, p, ctx, opts, deps, splitFn, onMidCash, preferTarget) {
    const snap = boardSnap(S, p, ctx, opts);
    const round = opts.roundIdx || 0;
    const isCap = deps.isCap || (() => false);
    const hubW = getHubWeights(ctx);
    const highDensity = snap.totalTroops >= 150 || round >= 28;
    if (snap.alive.length > 3 && !highDensity) return false;

    // 1. If we can cleanly smash an adjacent major enemy stack with >= 80% odds while staying healthy, DO IT!
    let smashed = false;
    for (let step = 0; step < 10; step++) {
      let bf = -1, bw = -1, bSc = -1e9;
      for (const f of ctx.live) {
        if (S.o[f] !== p || S.t[f] < 6) continue;
        const maxA = S.t[f] - 1;
        for (const w of ctx.adj[f]) {
          const ow = S.o[w];
          if (ow < 0 || ow === p) continue;
          const d = S.t[w];
          // Only smash stacks worth smashing (major rival stack or late-game cleanup)
          const minP = snap.alive.length <= 2 ? 0.72 : (d >= 10 ? 0.78 : 0.84);
          const st = BOTS.bbStats(maxA, d, isCap(w), deps.bbBattle);
          if (st.p < minP) continue;
          // In 3+ player games, require meaningful payoff (hitting big stack, preferred target, or breaking bonus)
          if (snap.alive.length >= 3 && d < 6 && ow !== preferTarget && snap.heldBon[ow] === 0 && snap.myShare < 0.36) continue;
          // Don't suicide into a third party in 3+ player games
          const remAfter = st.expA;
          if (snap.alive.length >= 3 && d >= 10 && remAfter < d * 0.45 && snap.troops[p] - (maxA - st.expA) < snap.troops[snap.second] * 0.55) continue;
          const bonusTarget = (ow === preferTarget ? 18 : 0) + (ow === snap.leader ? 10 : 0) + (d >= 10 ? d * 0.8 : 0);
          const sc = st.p * 25 + bonusTarget - (maxA - st.expA) * 0.65 + hubW[w] * 8;
          if (sc > bSc) { bSc = sc; bf = f; bw = w; }
        }
      }
      if (bf < 0) break;
      const commit = BOTS.optimalBlitzCommit(S.t[bf] - 1, S.t[bw], isCap(bw), deps.bbBattle);
      const res = BOTS.execAttack(S, p, bf, bw, ctx, opts, deps, splitFn, onMidCash, commit);
      if (res.wonGame) return true;
      if (!res.won) break;
      smashed = true;
      // After smashing a big stack in 3+p, check if we should keep sweeping or pause
      if (snap.alive.length >= 3 && step >= 3 && snap.myShare < 0.45) break;
    }
    return smashed;
  }

  // Execute a planned multi-step attack path (with Blitz Slider + mid-turn cash-in)
  function executePath(S, p, from, path, ctx, opts, deps, splitFn, onMidCash, minOdds) {
    const isCap = deps.isCap || (() => false);
    let cur = from;
    for (let idx = 0; idx < path.length; idx++) {
      const w = path[idx];
      if (S.o[cur] !== p || S.t[cur] < 2) return { ok: false, wonGame: false };
      if (S.o[w] === p) { cur = w; continue; }
      const maxA = S.t[cur] - 1;
      const pWin = deps.bbBattle(maxA, S.t[w], isCap(w)).p;
      if (pWin < (minOdds || 0.72)) return { ok: false, wonGame: false };
      const commit = BOTS.optimalBlitzCommit(maxA, S.t[w], isCap(w), deps.bbBattle);
      // Always push full stack along intermediate path hops (leave = 1)
      const hopSplit = (idx < path.length - 1) ? (() => 1) : splitFn;
      const res = BOTS.execAttack(S, p, cur, w, ctx, opts, deps, hopSplit, onMidCash, commit);
      if (res.wonGame) return { ok: true, wonGame: true };
      if (!res.won) return { ok: false, wonGame: false };
      cur = w;
    }
    return { ok: true, wonGame: false, endNode: cur };
  }

  // Best single-connected fortify optimizing an arbitrary target-node score function
  function smartFortify(S, p, ctx, opts, deps, targetScoreFn, keepMinFn) {
    const { comps } = getComponents(S, p, ctx);
    let bf = -1, bt = -1, bmv = 0, bestGain = 0.25;
    for (const nodes of comps) {
      if (nodes.length < 2) continue;
      // Score every node in this component
      const scores = new Map();
      let bestNode = -1, bestNodeSc = -1e9;
      for (const u of nodes) {
        const sc = targetScoreFn(u);
        scores.set(u, sc);
        if (sc > bestNodeSc) { bestNodeSc = sc; bestNode = u; }
      }
      if (bestNode < 0) continue;
      for (const f of nodes) {
        if (f === bestNode || S.t[f] <= 1) continue;
        const keep = Math.max(1, keepMinFn ? keepMinFn(f) : 1);
        const mv = S.t[f] - keep;
        if (mv <= 0) continue;
        const fSc = scores.get(f);
        const isInterior = !BOTS.isEnemyBorder(S, f, p, ctx);
        const gain = (bestNodeSc - fSc + (isInterior ? 20 : 0)) * Math.sqrt(mv);
        if (gain > bestGain) { bestGain = gain; bf = f; bt = bestNode; bmv = mv; }
      }
    }
    if (bf >= 0 && bmv > 0) BOTS.execFortify(S, p, bf, bt, bmv, ctx, opts, deps);
  }

  // Find cheapest safe 1-card capture (optionally avoiding specific owners or continent borders)
  function findCheapCard(S, p, pool, ctx, opts, deps, optsFilter) {
    const isCap = deps.isCap || (() => false);
    const maxDef = (optsFilter && optsFilter.maxDef) || 3;
    const minP = (optsFilter && optsFilter.minP) || 0.88;
    const avoidOwners = optsFilter && optsFilter.avoidOwners;
    const preferOwners = optsFilter && optsFilter.preferOwners;
    const keepGates = optsFilter && optsFilter.keepGates;
    const onlyFrom = optsFilter && optsFilter.onlyFrom;

    let best = null, bestSc = -1e9;
    for (const f of ctx.live) {
      if (S.o[f] !== p) continue;
      if (onlyFrom && !onlyFrom.has(f)) continue;
      const isGate = keepGates && keepGates.has(f);
      for (const w of ctx.adj[f]) {
        const ow = S.o[w];
        if (ow < 0 || ow === p || S.t[w] > maxDef) continue;
        const needAtk = minAtkForOdds(S.t[w], isCap(w), minP, deps.bbBattle);
        const needDep = Math.max(0, needAtk - (S.t[f] - 1));
        if (needDep > pool) continue;
        const commit = BOTS.optimalBlitzCommit(S.t[f] - 1 + needDep, S.t[w], isCap(w), deps.bbBattle);
        const st = BOTS.bbStats(commit, S.t[w], isCap(w), deps.bbBattle);
        const expLoss = commit - st.expA;
        if (expLoss > 2.6) continue;
        let sc = st.p * 20 - expLoss * 5.0 - needDep * 0.9 - S.t[w] * 1.4;
        if (isGate) sc -= 3.5;
        if (avoidOwners && avoidOwners.has(ow)) sc -= 12.0;
        if (preferOwners && preferOwners.has(ow)) sc += 6.5;
        if (sc > bestSc) { bestSc = sc; best = { f, w, ow, needDep, expLoss }; }
      }
    }
    return best;
  }

  // Evaluate multi-pocket elimination plan for victim v using BOTS.findElimPlan + cost/reward check
  function findBestKill(S, p, pool, ctx, opts, deps, aggression) {
    const snap = boardSnap(S, p, ctx, opts);
    if (snap.alive.length <= 2) return null;
    const myCards = snap.cards[p];
    let best = null, bestNet = -1e9;

    for (const v of snap.alive) {
      if (v === p) continue;
      const vCards = snap.cards[v];
      if (vCards < 2 && snap.troops[v] > 5 && snap.alive.length > 3) continue;
      const plan = BOTS.findElimPlan(S, p, v, pool, ctx, opts, deps);
      if (!plan || !plan.steps.length || plan.prob < 0.72) continue;
      const bounty = expectedBountyValue(vCards, myCards, opts, S.k);
      const estLoss = snap.troops[v] * 0.88 + plan.steps.length * 0.35;
      const needDeploy = Math.min(pool, Math.max(0, Math.ceil(snap.troops[v] * 1.15 + plan.steps.length * 1.4 + 2 - (S.t[plan.entry] - 1))));
      const remAfter = snap.troops[p] + pool - estLoss + (myCards + vCards >= 5 ? 8 : 0);
      if (snap.alive.length >= 4 && remAfter < snap.troops[snap.leader] * (0.48 - aggression * 0.08)) continue;
      const net = bounty - estLoss + (snap.alive.length === 3 ? 6 : 0) + (v === snap.leader ? 8 : 0);
      const minNet = -3.0 - aggression * 3.0;
      if (net >= minNet && net > bestNet) {
        bestNet = net;
        best = { v, plan: { from: plan.entry, steps: plan.steps, needDeploy, prob: plan.prob }, bounty, estLoss, net, vCards };
      }
    }
    return best;
  }

  // =========================================================================
  // 1. NOMAD SHARK (`nomad`)
  //    Zero-continent roving super-stack bounty hunter & hub opportunist.
  // =========================================================================
  BOTS.makeBot('nomad', 'Nomad Shark (Bounty Hub)', 'Nomad', TIER, function (S, p, ctx, opts, deps) {
    const isCap = deps.isCap || (() => false);
    const hubW = getHubWeights(ctx);
    const splitFull = makeMoveSplit(null);
    let snap = boardSnap(S, p, ctx, opts);

    // Urgent trade if 1v1, or we spot an affordable 4-5 card kill right now!
    const urgentKill = snap.alive.some(v => v !== p && snap.cards[v] >= 4 && snap.troops[v] <= snap.troops[p] * 0.55);
    let pool = FFA.incomeN(S, p, ctx, opts.capSet) + tradeDisciplined(S, p, ctx, opts, deps, 'patient', snap.alive.length <= 2 || urgentKill);

    // Check full-board winning sweep first
    const sw = tryWinningSweep(S, p, pool, ctx, opts, deps, splitFull);
    if (sw.wonGame) return;
    if (sw.ran) {
      smartFortify(S, p, ctx, opts, deps, u => (BOTS.isEnemyBorder(S, u, p, ctx) ? 20 : 0) + hubW[u] * 15 + S.t[u] * 0.4);
      return;
    }

    // Helper: pick our premier Nomad super-stack hub (central, open, already big!)
    const pickNomadHub = () => {
      const own = BOTS.ownTerrs(S, p, ctx);
      let best = own[0], bestSc = -1e9;
      for (const u of own) {
        const isFront = BOTS.isEnemyBorder(S, u, p, ctx);
        let adjOppCards = 0, adjOpen = 0;
        for (const w of ctx.adj[u]) {
          if (S.o[w] >= 0 && S.o[w] !== p) {
            adjOpen++;
            adjOppCards += snap.cards[S.o[w]];
          }
        }
        const sc = (isFront ? 28 : 0) + hubW[u] * 26 + Math.min(S.t[u], 45) * 0.85 + adjOpen * 2.2 + adjOppCards * 0.7;
        if (sc > bestSc) { bestSc = sc; best = u; }
      }
      return best;
    };

    const onMidCash = (bonus) => {
      snap = boardSnap(S, p, ctx, opts);
      const hub = pickNomadHub();
      if (hub >= 0) applyDeploy(S, p, hub, bonus, deps);
    };

    // Phase A: Multi-Kill Bounty Hunting Loop! (Nomad's signature win condition)
    for (let killIter = 0; killIter < 3; killIter++) {
      snap = boardSnap(S, p, ctx, opts);
      if (snap.alive.length <= 2) break;
      const kill = findBestKill(S, p, pool, ctx, opts, deps, 0.8);
      if (!kill) break;
      const dep = Math.min(pool, kill.plan.needDeploy);
      if (dep > 0) { applyDeploy(S, p, kill.plan.from, dep, deps); pool -= dep; }
      // Deploy leftover pool onto kill launchpad too if it's our main stack
      if (pool > 0 && S.t[kill.plan.from] >= snap.troops[p] * 0.35) {
        applyDeploy(S, p, kill.plan.from, pool, deps);
        pool = 0;
      }
      let ok = true;
      for (const [f, w] of kill.plan.steps) {
        if (S.o[f] !== p || S.o[w] === p || S.t[f] < 2) { ok = false; break; }
        const maxA = S.t[f] - 1;
        if (deps.bbBattle(maxA, S.t[w], isCap(w)).p < 0.65) { ok = false; break; }
        const commit = BOTS.optimalBlitzCommit(maxA, S.t[w], isCap(w), deps.bbBattle);
        const res = BOTS.execAttack(S, p, f, w, ctx, opts, deps, splitFull, onMidCash, commit);
        if (res.wonGame) return;
        if (!res.won) { ok = false; break; }
      }
      if (!ok) break;
    }

    // Phase B: Deploy remaining pool 100% into the roving Nomad Super-Stack!
    snap = boardSnap(S, p, ctx, opts);
    const hub = pickNomadHub();
    if (pool > 0 && hub >= 0) { applyDeploy(S, p, hub, pool, deps); pool = 0; }

    // Phase C: Late-game (<=3 alive) OR runaway-leader break OR ultra-cheap 1-card take
    if (snap.alive.length <= 2) {
      // 1v1 conversion: break opponent bonus + push past 21 territories!
      const opp = snap.alive.find(q => q !== p);
      if (opp !== undefined) {
        const oppConts = snap.cInfo.filter((c, ci) => snap.contOwner[ci] === opp).sort((a, b) => b.bonus - a.bonus);
        for (const oc of oppConts) {
          const path = dijkstraToTargets(S, p, oc.mSet, ctx, opts, null);
          if (path && S.t[path.from] - 1 >= path.needAtk) {
            const r = executePath(S, p, path.from, path.path, ctx, opts, deps, splitFull, onMidCash, 0.72);
            if (r.wonGame) return;
          }
        }
      }
      // Greedy clean 1v1 expansion with high odds
      for (let step = 0; step < 18; step++) {
        let bf = -1, bw = -1, bestSc = -1e9;
        for (const f of ctx.live) {
          if (S.o[f] !== p || S.t[f] < 4) continue;
          for (const w of ctx.adj[f]) {
            if (S.o[w] < 0 || S.o[w] === p) continue;
            const st = BOTS.bbStats(S.t[f] - 1, S.t[w], isCap(w), deps.bbBattle);
            if (st.p < 0.80) continue;
            const sc = st.p * 20 - S.t[w] * 1.4 + hubW[w] * 8;
            if (sc > bestSc) { bestSc = sc; bf = f; bw = w; }
          }
        }
        if (bf < 0) break;
        const commit = BOTS.optimalBlitzCommit(S.t[bf] - 1, S.t[bw], isCap(bw), deps.bbBattle);
        const res = BOTS.execAttack(S, p, bf, bw, ctx, opts, deps, splitFull, onMidCash, commit);
        if (res.wonGame) return;
        if (!res.won) break;
      }
    } else {
      // Mid-game Nomad: break a massive runaway leader ONLY if cheap, otherwise take 1 ultra-cheap card and STOP!
      if (snap.runawayLeader >= 0 && snap.runawayLeader !== p) {
        const rl = snap.runawayLeader;
        const rlConts = snap.cInfo.filter((c, ci) => snap.contOwner[ci] === rl && c.bonus >= 5).sort((a, b) => b.bonus - a.bonus);
        if (rlConts.length) {
          const path = dijkstraToTargets(S, p, rlConts[0].mSet, ctx, opts, null);
          if (path && path.enemyTroops <= 6 && S.t[path.from] - 1 >= path.needAtk + 6) {
            const r = executePath(S, p, path.from, path.path, ctx, opts, deps, splitFull, onMidCash, 0.82);
            if (r.wonGame) return;
          }
        }
      }
      // Anti-stalemate stack collision / 3p pressure when stacks swell or <= 3 players remain
      if (tryEndgamePush(S, p, ctx, opts, deps, splitFull, onMidCash, snap.leader !== p ? snap.leader : snap.second)) {
        if (deps.checkWin && deps.checkWin()) return;
      }
      // Take exactly 1 ultra-cheap card if we haven't captured yet!
      if (!S.cap) {
        let card = findCheapCard(S, p, 0, ctx, opts, deps, { maxDef: 2, minP: 0.90 });
        if (!card && (snap.totalTroops >= 140 || snap.alive.length <= 3)) {
          card = findCheapCard(S, p, 0, ctx, opts, deps, { maxDef: 5, minP: 0.84 });
        }
        if (card) {
          const commit = BOTS.optimalBlitzCommit(S.t[card.f] - 1, S.t[card.w], isCap(card.w), deps.bbBattle);
          const res = BOTS.execAttack(S, p, card.f, card.w, ctx, opts, deps, splitFull, onMidCash, commit);
          if (res.wonGame) return;
        }
      }
    }

    // Phase D: Consolidate into our highest-reach central Nomad hub!
    snap = boardSnap(S, p, ctx, opts);
    smartFortify(S, p, ctx, opts, deps, u => {
      const front = BOTS.isEnemyBorder(S, u, p, ctx);
      return (front ? 35 : 0) + hubW[u] * 35 + Math.min(S.t[u], 40) * 0.6;
    });
  });

  // =========================================================================
  // 2. IRON FORTRESS (`fortress`)
  //    Super-Continent ROI Optimizer & Min-Cut Perimeter Garrison Builder.
  // =========================================================================
  BOTS.makeBot('fortress', 'Iron Fortress (Super-Cont)', 'Fortress', TIER, function (S, p, ctx, opts, deps) {
    const isCap = deps.isCap || (() => false);
    const hubW = getHubWeights(ctx);
    let snap = boardSnap(S, p, ctx, opts);

    // Choose target continent / super-continent by ROI payback & border compression!
    function pickTargetContinent(sn) {
      const ownedSet = new Set();
      let ownedBonus = 0;
      for (let ci = 0; ci < sn.cInfo.length; ci++) {
        if (sn.contOwner[ci] === p) { ownedSet.add(ci); ownedBonus += sn.cInfo[ci].bonus; }
      }
      const bigRivals = sn.alive.filter(q => q !== p && sn.heldBon[q] >= 5).length;

      let best = null, bestSc = -1e9;
      for (let ci = 0; ci < sn.cInfo.length; ci++) {
        if (ownedSet.has(ci)) continue;
        const c = sn.cInfo[ci];
        if (!c.bonus || !c.members.length) continue;
        let myM = 0, myTr = 0, enM = 0, enTr = 0, canReach = false;
        for (const u of c.members) {
          if (S.o[u] === p) { myM++; myTr += S.t[u]; canReach = true; }
          else if (S.o[u] >= 0) {
            enM++; enTr += S.t[u];
            if (ctx.adj[u].some(v => S.o[v] === p)) canReach = true;
          }
        }
        if (!canReach || enM === 0) continue;
        // Super-continent synergy: NA+SA (+7 on 3 borders!), SA+AF, EU+AF
        let syn = 0;
        for (const oci of ownedSet) {
          const oc = sn.cInfo[oci];
          if ((oc.isSA && c.isNA) || (oc.isNA && c.isSA)) syn += 6.5;
          if ((oc.isSA && c.isAF) || (oc.isAF && c.isSA)) syn += 3.0;
          if ((oc.isEU && c.isAF) || (oc.isAF && c.isEU)) syn += 4.0;
        }
        if (c.isAS && sn.alive.length >= 3 && myM < 7) continue;
        const ausTrap = (c.isAus && bigRivals >= 2 && ownedBonus === 0) ? -2.5 : 0;
        const clearCost = enTr * 1.05 + enM * 1.05;
        const payback = clearCost / Math.max(1, c.bonus + syn * 0.45);
        const eff = c.bonus / Math.max(1, c.borders.length);
        const ownFrac = myM / c.members.length;
        const sc = eff * 5.0 + syn + ownFrac * 9.0 + ausTrap - payback * 1.9 - (enTr > myTr + 20 ? 5 : 0);
        if (sc > bestSc) { bestSc = sc; best = { ci, c, enTr, enM, clearCost, payback }; }
      }
      return best;
    }

    function getOwnedGates(sn) {
      const myTerrs = new Set();
      for (let ci = 0; ci < sn.cInfo.length; ci++) {
        if (sn.contOwner[ci] === p) for (const u of sn.cInfo[ci].members) myTerrs.add(u);
      }
      const gates = new Set();
      for (const u of myTerrs) {
        if (ctx.adj[u].some(v => !myTerrs.has(v))) gates.add(u);
      }
      return { myTerrs, gates };
    }

    const targ0 = pickTargetContinent(snap);
    const urgent = snap.alive.length <= 2 || (targ0 && targ0.payback <= 4.5 && targ0.enTr <= 18);
    let pool = FFA.incomeN(S, p, ctx, opts.capSet) + tradeDisciplined(S, p, ctx, opts, deps, 'adaptive', urgent);

    const { gates: initGates } = getOwnedGates(snap);
    const splitKeepGates = makeMoveSplit(initGates);

    // Winning sweep if dominant
    const sw = tryWinningSweep(S, p, pool, ctx, opts, deps, makeMoveSplit(null));
    if (sw.wonGame) return;
    if (sw.ran) {
      smartFortify(S, p, ctx, opts, deps, u => (BOTS.isEnemyBorder(S, u, p, ctx) ? 20 : 0) + BOTS.maxAdjEnemy(S, u, p, ctx));
      return;
    }

    // Helper: True Min-Cut Multi-Gate Perimeter Allocation (balances across ALL threatened continent gates!)
    function deployGarrison(remPool) {
      if (remPool <= 0) return;
      const sn = boardSnap(S, p, ctx, opts);
      const { gates } = getOwnedGates(sn);
      if (gates.size) {
        const targets = [];
        for (const g of gates) {
          const threat = BOTS.maxAdjEnemy(S, g, p, ctx);
          const totalThreat = BOTS.adjEnemyTroops(S, g, p, ctx);
          const desired = Math.max(3, Math.ceil(threat * 0.95 + 2));
          const deficit = Math.max(0, desired - S.t[g]);
          targets.push({ u: g, threat, totalThreat, deficit });
        }
        // Distribute across all gates that have a deficit first (true multi-gate fortress!)
        targets.sort((a, b) => b.deficit - a.deficit || b.threat - a.threat);
        for (const tg of targets) {
          if (remPool <= 0) break;
          if (tg.deficit > 0) {
            const put = Math.min(remPool, tg.deficit);
            applyDeploy(S, p, tg.u, put, deps);
            remPool -= put;
          }
        }
        // Split any surplus evenly across the top 2 highest-threat gates so no single gate is thin
        if (remPool > 0) {
          targets.sort((a, b) => b.totalThreat - a.totalThreat || hubW[b.u] - hubW[a.u]);
          if (targets.length >= 2 && remPool >= 4 && targets[1].threat >= 3) {
            const half = Math.ceil(remPool * 0.62);
            applyDeploy(S, p, targets[0].u, half, deps);
            applyDeploy(S, p, targets[1].u, remPool - half, deps);
          } else {
            applyDeploy(S, p, targets[0].u, remPool, deps);
          }
        }
        return;
      }
      // No owned continent yet: focus pool onto our best entry/interior stack for the target continent!
      const tg = pickTargetContinent(sn);
      const fronts = BOTS.ownTerrs(S, p, ctx).filter(u => BOTS.isEnemyBorder(S, u, p, ctx));
      if (!fronts.length) return;
      fronts.sort((a, b) => {
        const aIn = tg && (tg.c.mSet.has(a) || ctx.adj[a].some(v => tg.c.mSet.has(v))) ? 22 : 0;
        const bIn = tg && (tg.c.mSet.has(b) || ctx.adj[b].some(v => tg.c.mSet.has(v))) ? 22 : 0;
        return (bIn + S.t[b] * 0.8 + hubW[b] * 10) - (aIn + S.t[a] * 0.8 + hubW[a] * 10);
      });
      applyDeploy(S, p, fronts[0], remPool, deps);
    }

    const onMidCash = (bonus) => deployGarrison(bonus);

    // Phase A: Clean positive-EV elimination (especially 4-5 card targets or 3p endgame)
    const kill = findBestKill(S, p, pool, ctx, opts, deps, snap.alive.length <= 3 ? 0.6 : 0.25);
    if (kill && (kill.net >= 0.5 || snap.alive.length <= 3) && kill.estLoss <= (snap.troops[p] + pool) * 0.36) {
      const dep = Math.min(pool, kill.plan.needDeploy);
      if (dep > 0) { applyDeploy(S, p, kill.plan.from, dep, deps); pool -= dep; }
      for (const [f, w] of kill.plan.steps) {
        if (S.o[f] !== p || S.o[w] === p || S.t[f] < 2) break;
        if (deps.bbBattle(S.t[f] - 1, S.t[w], isCap(w)).p < 0.70) break;
        const commit = BOTS.optimalBlitzCommit(S.t[f] - 1, S.t[w], isCap(w), deps.bbBattle);
        const res = BOTS.execAttack(S, p, f, w, ctx, opts, deps, splitKeepGates, onMidCash, commit);
        if (res.wonGame) return;
        if (!res.won) break;
      }
    }

    // Phase B: Reliably Claim / Upgrade Super-Continent (deploy enough to actually take it cleanly!)
    snap = boardSnap(S, p, ctx, opts);
    const targ = pickTargetContinent(snap);
    if (targ && (targ.payback <= 5.0 || snap.alive.length <= 2)) {
      const cTargets = new Set(targ.c.members.filter(u => S.o[u] !== p && S.o[u] >= 0));
      const entry = dijkstraToTargets(S, p, cTargets, ctx, opts, null);
      if (entry) {
        const have = S.t[entry.from] - 1 + pool;
        const needTotal = Math.ceil(targ.clearCost * 1.10 + 3);
        if (have >= needTotal) {
          const dep = Math.min(pool, Math.max(0, needTotal - (S.t[entry.from] - 1)));
          if (dep > 0) { applyDeploy(S, p, entry.from, dep, deps); pool -= dep; }
          // Capture entire target continent (preferring dead-ends / interior nodes first!)
          for (let step = 0; step < 14; step++) {
            const rem = targ.c.members.filter(u => S.o[u] !== p && S.o[u] >= 0);
            if (!rem.length) break;
            let bf = -1, bw = -1, bSc = -1e9;
            for (const w of rem) {
              for (const f of ctx.adj[w]) {
                if (S.o[f] !== p || S.t[f] < 3) continue;
                const pWin = deps.bbBattle(S.t[f] - 1, S.t[w], isCap(w)).p;
                if (pWin < 0.74) continue;
                // Prefer capturing interior non-gate nodes first so stack finishes on exterior gate!
                const wIsExtGate = targ.c.borders.includes(w);
                const sc = pWin * 25 - S.t[w] * 1.1 + (wIsExtGate ? -3 : 4) + (initGates.has(f) ? -5 : 3) + S.t[f] * 0.35;
                if (sc > bSc) { bSc = sc; bf = f; bw = w; }
              }
            }
            if (bf < 0) break;
            const commit = BOTS.optimalBlitzCommit(S.t[bf] - 1, S.t[bw], isCap(bw), deps.bbBattle);
            const res = BOTS.execAttack(S, p, bf, bw, ctx, opts, deps, makeMoveSplit(initGates), onMidCash, commit);
            if (res.wonGame) return;
            if (!res.won) break;
          }
        }
      }
    }

    // Phase C: Break a rival holding a bigger or equal-threat continent (don't let Reaper/D.A.D. out-earn our fortress!)
    snap = boardSnap(S, p, ctx, opts);
    if (snap.leader >= 0 && snap.leader !== p && (snap.heldBon[snap.leader] >= Math.max(3, snap.heldBon[p]) || snap.alive.length <= 3)) {
      const leadConts = snap.cInfo.filter((c, ci) => snap.contOwner[ci] === snap.leader).sort((a, b) => b.bonus - a.bonus);
      if (leadConts.length) {
        const path = dijkstraToTargets(S, p, leadConts[0].mSet, ctx, opts, null);
        if (path && path.enemyTroops <= leadConts[0].bonus * 2.3 + 4 && S.t[path.from] - 1 + pool >= path.needAtk + 2) {
          const dep = Math.min(pool, Math.max(0, path.needAtk + 2 - (S.t[path.from] - 1)));
          if (dep > 0) { applyDeploy(S, p, path.from, dep, deps); pool -= dep; }
          const r = executePath(S, p, path.from, path.path, ctx, opts, deps, makeMoveSplit(initGates), onMidCash, 0.76);
          if (r.wonGame) return;
        }
      }
    }

    // Phase D: Deploy remaining pool via Min-Cut Multi-Gate Perimeter Garrisoning!
    deployGarrison(pool);
    pool = 0;

    // Phase E: Endgame 1v1 / Dominant Fortress Breakout OR Safe Exterior Card-Take!
    snap = boardSnap(S, p, ctx, opts);
    const { myTerrs, gates } = getOwnedGates(snap);
    if (snap.alive.length <= 2 || (snap.myShare >= 0.42 && snap.heldBon[p] >= 5)) {
      // Dominant Fortress Breakout: push outward cleanly to crush opponent income & cross 21 territories!
      for (let step = 0; step < 16; step++) {
        let bf = -1, bw = -1, bSc = -1e9;
        for (const f of ctx.live) {
          if (S.o[f] !== p || S.t[f] < 5) continue;
          const maxA = S.t[f] - 1;
          for (const w of ctx.adj[f]) {
            if (S.o[w] < 0 || S.o[w] === p) continue;
            const st = BOTS.bbStats(maxA, S.t[w], isCap(w), deps.bbBattle);
            if (st.p < (snap.alive.length <= 2 ? 0.78 : 0.88)) continue;
            const expLoss = maxA - st.expA;
            if (snap.alive.length > 2 && expLoss > 2.5) continue;
            const sc = st.p * 20 - S.t[w] * 1.4 + hubW[w] * 6 + S.t[f] * 0.25;
            if (sc > bSc) { bSc = sc; bf = f; bw = w; }
          }
        }
        if (bf < 0) break;
        const commit = BOTS.optimalBlitzCommit(S.t[bf] - 1, S.t[bw], isCap(bw), deps.bbBattle);
        const res = BOTS.execAttack(S, p, bf, bw, ctx, opts, deps, makeMoveSplit(null), onMidCash, commit);
        if (res.wonGame) return;
        if (!res.won) break;
      }
    } else {
      if (tryEndgamePush(S, p, ctx, opts, deps, makeMoveSplit(gates), onMidCash, snap.leader !== p ? snap.leader : snap.second)) {
        if (deps.checkWin && deps.checkWin()) return;
      }
      if (!S.cap) {
        const exterior = new Set(BOTS.ownTerrs(S, p, ctx).filter(u => !myTerrs.has(u)));
        let card = exterior.size ? findCheapCard(S, p, 0, ctx, opts, deps, { maxDef: 3, minP: 0.86, onlyFrom: exterior }) : null;
        if (!card) card = findCheapCard(S, p, 0, ctx, opts, deps, { maxDef: 2, minP: 0.88, keepGates: gates });
        if (!card && snap.totalTroops >= 140) card = findCheapCard(S, p, 0, ctx, opts, deps, { maxDef: 5, minP: 0.84, keepGates: gates });
        if (card) {
          const commit = BOTS.optimalBlitzCommit(S.t[card.f] - 1, S.t[card.w], isCap(card.w), deps.bbBattle);
          const res = BOTS.execAttack(S, p, card.f, card.w, ctx, opts, deps, makeMoveSplit(gates), onMidCash, commit);
          if (res.wonGame) return;
        }
      }
    }

    // Phase F: Perimeter-focused Fortify (pull interior continent troops directly to the most under-defended gate!)
    snap = boardSnap(S, p, ctx, opts);
    const { gates: finalGates } = getOwnedGates(snap);
    smartFortify(S, p, ctx, opts, deps, u => {
      if (finalGates.has(u)) {
        const thr = BOTS.maxAdjEnemy(S, u, p, ctx);
        return 60 + Math.max(0, thr - S.t[u]) * 3.0 + thr * 0.8;
      }
      if (!BOTS.isEnemyBorder(S, u, p, ctx)) return -10;
      return 15 + hubW[u] * 12 + BOTS.maxAdjEnemy(S, u, p, ctx) * 0.4;
    }, f => {
      if (finalGates.has(f)) return Math.max(2, Math.min(S.t[f], Math.ceil(BOTS.maxAdjEnemy(S, f, p, ctx) * 0.85)));
      return 1;
    });
  });

  // =========================================================================
  // 3. BLITZ TEMPO (`blitz`)
  //    High-Tempo Dijkstra Bonus-Breaker & Depth-4 Capture-Chain Beam Search.
  // =========================================================================
  BOTS.makeBot('blitz', 'Blitz Tempo (Beam+Breaker)', 'Blitz', TIER, function (S, p, ctx, opts, deps) {
    const isCap = deps.isCap || (() => false);
    const hubW = getHubWeights(ctx);
    const splitAggro = makeMoveSplit(null);
    let snap = boardSnap(S, p, ctx, opts);

    // High-tempo trading (cashes >=8 sets immediately at 3 cards!)
    let pool = FFA.incomeN(S, p, ctx, opts.capSet) + tradeDisciplined(S, p, ctx, opts, deps, 'tempo', snap.alive.length <= 2);

    const sw = tryWinningSweep(S, p, pool, ctx, opts, deps, splitAggro);
    if (sw.wonGame) return;
    if (sw.ran) {
      smartFortify(S, p, ctx, opts, deps, u => (BOTS.isEnemyBorder(S, u, p, ctx) ? 25 : 0) + hubW[u] * 15);
      return;
    }

    // Fast board value function for Depth-4 Tactical Beam Search
    // High-tempo & ruthless on bonuses/12-21 thresholds/rival breaks, while valuing troop conservation & spearhead cohesion!
    function evalBlitz(St) {
      const sn = boardSnap(St, p, ctx, opts);
      if (sn.alive.length === 1 && sn.alive[0] === p) return 1e6;
      if (sn.terrs[p] === 0) return -1e6;
      let topOpp = 0, oppBon = 0;
      for (const q of sn.alive) {
        if (q === p) continue;
        const e = sn.troops[q] + sn.heldBon[q] * 2.8 + sn.cards[q] * 2.6;
        if (e > topOpp) topOpp = e;
        oppBon += sn.heldBon[q];
      }
      const terrStep = (sn.terrs[p] >= 21 ? 6.5 : (sn.terrs[p] >= 12 ? 3.2 : 0));
      // Reward cohesive offensive spearhead + penalize exposed weak stacks & excessive enemy borders
      let maxSt = 0, borderCnt = 0, exposedPen = 0;
      for (const u of ctx.live) {
        if (St.o[u] === p) {
          if (St.t[u] > maxSt) maxSt = St.t[u];
          if (BOTS.isEnemyBorder(St, u, p, ctx)) {
            borderCnt++;
            const thr = BOTS.maxAdjEnemy(St, u, p, ctx);
            if (thr > St.t[u] * 1.35 && St.t[u] >= 3) exposedPen += Math.min(5, (thr - St.t[u]) * 0.28);
          }
        }
      }
      const concBonus = (maxSt / Math.max(1, sn.troops[p])) * 7.5;
      // Only pay for territory count via its real troop/3 value (~0.35), so random non-bonus bleed isn't rewarded!
      return sn.troops[p] * 1.65 + sn.heldBon[p] * 4.8 + sn.terrs[p] * 0.32 + terrStep + concBonus
           + (St.cap ? 3.2 : 0) - topOpp * 0.65 - oppBon * 1.75 - exposedPen - borderCnt * 0.35;
    }

    const onMidCash = (bonus) => {
      const f = BOTS.ownTerrs(S, p, ctx).filter(u => BOTS.isEnemyBorder(S, u, p, ctx));
      f.sort((a, b) => S.t[b] - S.t[a]);
      if (f.length) applyDeploy(S, p, f[0], bonus, deps);
    };

    // Phase A: Aggressive Kill-Hunt (takes profitable kills especially on 4-5 cards or 3p!)
    const kill = findBestKill(S, p, pool, ctx, opts, deps, 0.75);
    if (kill) {
      const dep = Math.min(pool, kill.plan.needDeploy);
      if (dep > 0) { applyDeploy(S, p, kill.plan.from, dep, deps); pool -= dep; }
      for (const [f, w] of kill.plan.steps) {
        if (S.o[f] !== p || S.o[w] === p || S.t[f] < 2) break;
        if (deps.bbBattle(S.t[f] - 1, S.t[w], isCap(w)).p < 0.68) break;
        const commit = BOTS.optimalBlitzCommit(S.t[f] - 1, S.t[w], isCap(w), deps.bbBattle);
        const res = BOTS.execAttack(S, p, f, w, ctx, opts, deps, splitAggro, onMidCash, commit);
        if (res.wonGame) return;
        if (!res.won) break;
      }
    }

    // Phase B: Dijkstra Rival-Bonus Denial! (Break rival continents when affordable without suiciding!)
    snap = boardSnap(S, p, ctx, opts);
    const rivalConts = [];
    for (let ci = 0; ci < snap.cInfo.length; ci++) {
      const ow = snap.contOwner[ci];
      if (ow >= 0 && ow !== p && snap.cInfo[ci].bonus >= 2) {
        rivalConts.push({ c: snap.cInfo[ci], ow, pri: Math.pow(snap.cInfo[ci].bonus, 1.4) + (ow === snap.leader ? 6 : 0) });
      }
    }
    rivalConts.sort((a, b) => b.pri - a.pri);
    for (const rc of rivalConts.slice(0, 2)) {
      const path = dijkstraToTargets(S, p, rc.c.mSet, ctx, opts, null);
      if (!path) continue;
      const maxCost = rc.c.bonus * 1.9 + 2.0 + (rc.ow === snap.leader ? 3 : 0);
      if (path.enemyTroops <= maxCost && S.t[path.from] - 1 + pool >= path.needAtk + 3) {
        const dep = Math.min(pool, Math.max(0, path.needAtk + 2 - (S.t[path.from] - 1)));
        if (dep > 0) { applyDeploy(S, p, path.from, dep, deps); pool -= dep; }
        const r = executePath(S, p, path.from, path.path, ctx, opts, deps, splitAggro, onMidCash, 0.78);
        if (r.wonGame) return;
      }
    }

    // Phase C: Deploy remaining pool onto our main offensive spearhead (near completable continent or weak targets!)
    if (pool > 0) {
      snap = boardSnap(S, p, ctx, opts);
      const fronts = BOTS.ownTerrs(S, p, ctx).filter(u => BOTS.isEnemyBorder(S, u, p, ctx));
      if (fronts.length) {
        fronts.sort((a, b) => {
          const scoreF = u => {
            let weakAdj = 0, contBonus = 0;
            for (const w of ctx.adj[u]) if (S.o[w] >= 0 && S.o[w] !== p && S.t[w] <= 2) weakAdj += (3 - S.t[w]);
            for (const c of snap.cInfo) {
              if (c.mSet.has(u) && c.bonus <= 5) {
                const mine = c.members.filter(x => S.o[x] === p).length;
                if (mine >= c.members.length * 0.45 && mine < c.members.length) contBonus += c.bonus * 3.5;
              }
            }
            return S.t[u] * 1.25 + weakAdj * 1.8 + contBonus + hubW[u] * 14;
          };
          return scoreF(b) - scoreF(a);
        });
        applyDeploy(S, p, fronts[0], pool, deps);
        pool = 0;
      }
    }

    // Phase D: Depth-4, Width-5 Tactical Beam Search for High-EV Tempo Chains!
    for (let chain = 0; chain < 5; chain++) {
      let beam = [{ S: BOTS.cloneState(S), steps: [], val: evalBlitz(S) }];
      let bestNode = beam[0];

      for (let d = 0; d < 4; d++) {
        const nextBeam = [];
        for (const node of beam) {
          const St = node.S;
          const moves = [];
          for (const f of ctx.live) {
            if (St.o[f] !== p || St.t[f] < 4) continue;
            const maxA = St.t[f] - 1;
            for (const w of ctx.adj[f]) {
              if (St.o[w] < 0 || St.o[w] === p) continue;
              const st = BOTS.bbStats(maxA, St.t[w], isCap(w), deps.bbBattle);
              if (st.p < 0.80) continue;
              moves.push({ f, w, st, quick: st.p * 14 - St.t[w] * 1.1 + (St.t[f] > 6 ? 2.5 : 0) });
            }
          }
          moves.sort((a, b) => b.quick - a.quick);
          for (const mv of moves.slice(0, 6)) {
            const ns = BOTS.cloneState(St);
            const commit = BOTS.optimalBlitzCommit(ns.t[mv.f] - 1, ns.t[mv.w], isCap(mv.w), deps.bbBattle);
            const st = BOTS.bbStats(commit, ns.t[mv.w], isCap(mv.w), deps.bbBattle);
            const surv = Math.max(1, Math.round(st.expA)) + (ns.t[mv.f] - 1 - commit);
            ns.o[mv.w] = p;
            ns.cap = 1;
            if (!BOTS.isEnemyBorder(ns, mv.w, p, ctx) && BOTS.isEnemyBorder(ns, mv.f, p, ctx)) {
              const mi = Math.min(3, Math.max(1, Math.round(st.expA)));
              ns.t[mv.w] = mi;
              ns.t[mv.f] = Math.max(1, surv + 1 - mi);
            } else {
              ns.t[mv.f] = 1;
              ns.t[mv.w] = Math.max(1, surv);
            }
            const val = evalBlitz(ns);
            const cand = { S: ns, steps: node.steps.concat([[mv.f, mv.w]]), val };
            nextBeam.push(cand);
            if (val > bestNode.val + 1.1) bestNode = cand;
          }
        }
        if (!nextBeam.length) break;
        nextBeam.sort((a, b) => b.val - a.val);
        beam = nextBeam.slice(0, 5);
      }

      if (!bestNode.steps.length) break;
      const [f, w] = bestNode.steps[0];
      if (S.o[f] !== p || S.o[w] === p || S.t[f] < 4) break;
      if (deps.bbBattle(S.t[f] - 1, S.t[w], isCap(w)).p < 0.78) break;
      const commit = BOTS.optimalBlitzCommit(S.t[f] - 1, S.t[w], isCap(w), deps.bbBattle);
      const res = BOTS.execAttack(S, p, f, w, ctx, opts, deps, splitAggro, onMidCash, commit);
      if (res.wonGame) return;
      if (!res.won) break;
    }

    // Anti-stalemate stack collision when giant stacks deadlock
    if (tryEndgamePush(S, p, ctx, opts, deps, splitAggro, onMidCash, snap.leader !== p ? snap.leader : snap.second)) {
      if (deps.checkWin && deps.checkWin()) return;
    }

    // Guarantee a card if still uncaptured and safe
    if (!S.cap) {
      let card = findCheapCard(S, p, 0, ctx, opts, deps, { maxDef: 3, minP: 0.86 });
      if (!card && snap.totalTroops >= 140) card = findCheapCard(S, p, 0, ctx, opts, deps, { maxDef: 6, minP: 0.82 });
      if (card) {
        const commit = BOTS.optimalBlitzCommit(S.t[card.f] - 1, S.t[card.w], isCap(card.w), deps.bbBattle);
        const res = BOTS.execAttack(S, p, card.f, card.w, ctx, opts, deps, splitAggro, onMidCash, commit);
        if (res.wonGame) return;
      }
    }

    // Forward cohesive spearhead fortify
    smartFortify(S, p, ctx, opts, deps, u => {
      if (!BOTS.isEnemyBorder(S, u, p, ctx)) return -10;
      let weak = 0;
      for (const w of ctx.adj[u]) if (S.o[w] >= 0 && S.o[w] !== p && S.t[w] <= 2) weak++;
      return 20 + weak * 4 + hubW[u] * 22 + S.t[u] * 0.7;
    });
  });

  // =========================================================================
  // 4. MONTE CARLO TACTICIAN (`mcts_rollout`)
  //    Stochastic 2-Round UCB1 / Successive-Halving Rollout Search Agent!
  //    Uses private deterministic PRNG (zero peeking at game RNG).
  // =========================================================================
  BOTS.makeBot('mcts_rollout', 'Monte Carlo Tactician (2R UCT)', 'MCTS-2R', TIER, function (S, p, ctx, opts, deps) {
    const isCap = deps.isCap || (() => false);
    const hubW = getHubWeights(ctx);
    const splitStd = makeMoveSplit(null);
    const snap0 = boardSnap(S, p, ctx, opts);

    let pool = FFA.incomeN(S, p, ctx, opts.capSet) + tradeDisciplined(S, p, ctx, opts, deps, 'adaptive', snap0.alive.length <= 2);

    const sw = tryWinningSweep(S, p, pool, ctx, opts, deps, splitStd);
    if (sw.wonGame) return;
    if (sw.ran) {
      smartFortify(S, p, ctx, opts, deps, u => (BOTS.isEnemyBorder(S, u, p, ctx) ? 25 : 0) + hubW[u] * 15);
      return;
    }

    // Private local PRNG seeded strictly from public board state (never touches authoritative RNG!)
    let rngState = ((opts.roundIdx || 1) * 2654435761 ^ (p * 374761393) ^ (snap0.totalTroops * 668265263) ^ (S.k * 2246822519)) >>> 0;
    const localRnd = () => {
      rngState = (rngState + 0x6D2B79F5) | 0;
      let t = Math.imul(rngState ^ (rngState >>> 15), 1 | rngState);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };

    // Sample one actual Balanced Blitz battle outcome from bbBattle distribution
    function sampleBB(commit, def, cap) {
      const r = deps.bbBattle(commit, def, cap);
      let u = localRnd();
      for (let i = commit; i >= 1; i--) {
        u -= (r.w[i] || 0);
        if (u <= 0) return { won: true, aLeft: i, dLeft: 0 };
      }
      for (let j = 1; j <= def; j++) {
        u -= (r.l[j] || 0);
        if (u <= 0) return { won: false, aLeft: 0, dLeft: j };
      }
      return { won: false, aLeft: 0, dLeft: Math.max(1, def) };
    }

    // Sampled stochastic attack on simulated board T (with exact min-3 move-in + elimination cash!)
    function simStochAttack(T, cardsArr, actor, f, w, keepFrom) {
      if (T.o[f] !== actor || T.o[w] === actor || T.o[w] < 0 || T.t[f] < 2) return false;
      const maxA = T.t[f] - 1;
      const d = T.t[w];
      if (deps.bbBattle(maxA, d, isCap(w)).p < 0.62) return false;
      const commit = BOTS.optimalBlitzCommit(maxA, d, isCap(w), deps.bbBattle);
      const res = maxA - commit;
      const out = sampleBB(commit, d, isCap(w));
      if (!out.won) {
        T.t[f] = 1 + res;
        T.t[w] = out.dLeft;
        return false;
      }
      const victim = T.o[w];
      T.o[w] = actor;
      T.cap = 1;
      const wHasEnemy = BOTS.isEnemyBorder(T, w, actor, ctx);
      const fHasEnemy = BOTS.isEnemyBorder(T, f, actor, ctx);
      if (keepFrom || (!wHasEnemy && fHasEnemy)) {
        const mi = Math.min(3, out.aLeft);
        T.t[w] = mi;
        T.t[f] = out.aLeft + res + 1 - mi;
      } else {
        T.t[f] = 1;
        T.t[w] = out.aLeft + res;
      }
      // Check elimination & mid-turn cash
      if (!FFA.isAlive(T, victim, ctx)) {
        cardsArr[actor] += cardsArr[victim];
        cardsArr[victim] = 0;
        while (cardsArr[actor] >= 5) {
          cardsArr[actor] -= 3;
          const bonus = opts.cards === 'fixed' ? 7 : FFA.setValue([{ s: 0 }, { s: 1 }, { s: 2 }], opts.cards || 'fixed', T.k);
          T.k++;
          // Drop bonus on largest enemy border
          let bf = -1, bt = -1;
          for (const u of ctx.live) if (T.o[u] === actor && BOTS.isEnemyBorder(T, u, actor, ctx) && T.t[u] > bt) { bt = T.t[u]; bf = u; }
          if (bf >= 0) T.t[bf] += bonus;
        }
      }
      return true;
    }

    // Fast O(1) analytic Balanced Blitz sampler for inner opponent rollout moves (~100x faster than bbBattle DP!)
    function fastOppWinProb(a, d) {
      if (a <= 0) return 0;
      if (d <= 0) return 1;
      if (d === 1) return a >= 4 ? 1.0 : (a === 3 ? 0.916 : (a === 2 ? 0.80 : 0.37));
      if (d === 2) return a >= 6 ? 1.0 : (a >= 5 ? 0.97 : (a === 4 ? 0.89 : (a === 3 ? 0.72 : 0.32)));
      const ratio = a / (d * 0.86 + 0.9);
      if (ratio >= 1.55) return 0.99;
      if (ratio <= 0.65) return 0.05;
      return 1 / (1 + Math.exp(-(ratio - 1.02) * 7.2));
    }

    function simFastOppAttack(T, cardsArr, actor, f, w) {
      if (T.o[f] !== actor || T.o[w] === actor || T.o[w] < 0 || T.t[f] < 3) return false;
      const a = T.t[f] - 1, d = T.t[w];
      const pWin = fastOppWinProb(a, d);
      if (pWin < 0.70) return false;
      if (localRnd() > pWin) {
        T.t[f] = 1;
        T.t[w] = Math.max(1, Math.round(d * (0.25 + 0.45 * localRnd())));
        return false;
      }
      const victim = T.o[w];
      const loss = Math.min(a - 1, Math.max(0, Math.round(d * (0.68 + 0.34 * localRnd()))));
      const aLeft = Math.max(1, a - loss);
      T.o[w] = actor;
      T.cap = 1;
      const wHasEnemy = BOTS.isEnemyBorder(T, w, actor, ctx);
      const fHasEnemy = BOTS.isEnemyBorder(T, f, actor, ctx);
      if (!wHasEnemy && fHasEnemy) {
        const mi = Math.min(3, aLeft);
        T.t[w] = mi;
        T.t[f] = aLeft + 1 - mi;
      } else {
        T.t[f] = 1;
        T.t[w] = aLeft;
      }
      if (!FFA.isAlive(T, victim, ctx)) {
        cardsArr[actor] += cardsArr[victim];
        cardsArr[victim] = 0;
        while (cardsArr[actor] >= 5) {
          cardsArr[actor] -= 3;
          const bonus = opts.cards === 'fixed' ? 7 : FFA.setValue([{ s: 0 }, { s: 1 }, { s: 2 }], opts.cards || 'fixed', T.k);
          T.k++;
          let bf = -1, bt = -1;
          for (const u of ctx.live) if (T.o[u] === actor && BOTS.isEnemyBorder(T, u, actor, ctx) && T.t[u] > bt) { bt = T.t[u]; bf = u; }
          if (bf >= 0) T.t[bf] += bonus;
        }
      }
      return true;
    }

    // Fast stochastic rollout turn for any player q inside the 2-round Monte Carlo tree
    function simFastStochTurn(T, cardsArr, q) {
      let qTerrs = 0;
      for (const u of ctx.live) if (T.o[u] === q) qTerrs++;
      if (qTerrs === 0) return;

      let inc = FFA.incomeN(T, q, ctx, opts.capSet);
      if (cardsArr[q] >= 5 || (cardsArr[q] >= 4 && localRnd() < 0.55)) {
        cardsArr[q] -= 3;
        inc += opts.cards === 'fixed' ? 7 : FFA.setValue([{ s: 0 }, { s: 1 }, { s: 2 }], opts.cards || 'fixed', T.k);
        T.k++;
      }

      let dep = -1, depSc = -1e9;
      for (const u of ctx.live) {
        if (T.o[u] !== q || !BOTS.isEnemyBorder(T, u, q, ctx)) continue;
        const sc = T.t[u] * 0.7 + hubW[u] * 10 + BOTS.maxAdjEnemy(T, u, q, ctx) * 0.35 + localRnd() * 2.5;
        if (sc > depSc) { depSc = sc; dep = u; }
      }
      if (dep >= 0) T.t[dep] += inc;

      T.cap = 0;
      for (let step = 0; step < 4; step++) {
        let bf = -1, bw = -1, bSc = 0;
        for (const f of ctx.live) {
          if (T.o[f] !== q || T.t[f] < 3) continue;
          const maxA = T.t[f] - 1;
          for (const w of ctx.adj[f]) {
            if (T.o[w] < 0 || T.o[w] === q) continue;
            const pWin = fastOppWinProb(maxA, T.t[w]);
            if (pWin < (T.cap ? 0.80 : 0.74)) continue;
            const sc = pWin * 14 - T.t[w] * 1.3 + (T.cap ? 0 : 4.0) + localRnd() * 1.5;
            if (sc > bSc) { bSc = sc; bf = f; bw = w; }
          }
        }
        if (bf < 0) break;
        if (!simFastOppAttack(T, cardsArr, q, bf, bw)) break;
      }
      if (T.cap) cardsArr[q]++;

      let bigInt = -1, bigTr = 1, bestFr = -1, bestFrSc = -1e9;
      for (const u of ctx.live) {
        if (T.o[u] !== q) continue;
        if (BOTS.isEnemyBorder(T, u, q, ctx)) {
          const sc = T.t[u] * 0.5 + hubW[u] * 8;
          if (sc > bestFrSc) { bestFrSc = sc; bestFr = u; }
        } else if (T.t[u] > bigTr) {
          bigTr = T.t[u]; bigInt = u;
        }
      }
      if (bigInt >= 0 && bestFr >= 0) {
        T.t[bestFr] += T.t[bigInt] - 1;
        T.t[bigInt] = 1;
      }
    }

    // Nonlinear Power-Share (G=2) terminal evaluator after 2 stochastic rounds
    function evalTerminal(T, cardsArr) {
      const sn = boardSnap(T, p, ctx, opts);
      if (sn.terrs[p] === 0) return 0;
      if (sn.alive.length === 1 && sn.alive[0] === p) return 100;
      const myEff = sn.troops[p] + sn.inc[p] * 1.2 + sn.heldBon[p] * 2.0 + cardsArr[p] * 2.9;
      let powSum = myEff * myEff;
      for (const q of sn.alive) {
        if (q === p) continue;
        const oe = sn.troops[q] + sn.inc[q] * 0.8 + sn.heldBon[q] * 2.0 + cardsArr[q] * 2.9;
        powSum += oe * oe;
      }
      return 100 * (myEff * myEff) / Math.max(1e-6, powSum);
    }

    // Generate 8-12 genuinely diverse macro-turn candidate plans
    const cands = [];
    const fronts = BOTS.ownTerrs(S, p, ctx).filter(u => BOTS.isEnemyBorder(S, u, p, ctx));
    if (!fronts.length) return;
    fronts.sort((a, b) => (S.t[b] + hubW[b] * 12) - (S.t[a] + hubW[a] * 12));
    const mainFront = fronts[0];
    const defFront = fronts.slice().sort((a, b) => (BOTS.maxAdjEnemy(S, b, p, ctx) - S.t[b]) - (BOTS.maxAdjEnemy(S, a, p, ctx) - S.t[a]))[0];

    // 1. Pass & consolidate on main hub or threatened defense
    cands.push({ tag: 'PASS_MAIN', deploys: pool > 0 ? [[mainFront, pool]] : [], attacks: [] });
    if (defFront !== mainFront && pool > 0) {
      cands.push({ tag: 'PASS_DEF', deploys: [[defFront, pool]], attacks: [] });
      if (pool >= 4) {
        const h1 = Math.floor(pool / 2);
        cands.push({ tag: 'PASS_SPLIT', deploys: [[mainFront, h1], [defFront, pool - h1]], attacks: [] });
      }
    }

    // 2. Cheap safe card-takes (up to 2 distinct targets)
    const card1 = findCheapCard(S, p, pool, ctx, opts, deps, { maxDef: 3, minP: 0.86 });
    if (card1) {
      const deps1 = [];
      if (card1.needDep > 0) deps1.push([card1.f, card1.needDep]);
      const rem = pool - card1.needDep;
      if (rem > 0) deps1.push([defFront, rem]);
      cands.push({ tag: 'CARD_1', deploys: deps1, attacks: [[card1.f, card1.w, false]] });

      const avoid1 = new Set([card1.ow]);
      const card2 = findCheapCard(S, p, pool, ctx, opts, deps, { maxDef: 3, minP: 0.85, avoidOwners: avoid1 });
      if (card2 && card2.ow !== card1.ow) {
        const deps2 = [];
        if (card2.needDep > 0) deps2.push([card2.f, card2.needDep]);
        const rem2 = pool - card2.needDep;
        if (rem2 > 0) deps2.push([mainFront, rem2]);
        cands.push({ tag: 'CARD_2', deploys: deps2, attacks: [[card2.f, card2.w, false]] });
      }
    }

    // 3. Continent capture plan (best affordable unheld continent)
    for (let ci = 0; ci < snap0.cInfo.length; ci++) {
      if (snap0.contOwner[ci] === p) continue;
      const c = snap0.cInfo[ci];
      if (!c.bonus || (c.isAS && snap0.alive.length >= 3)) continue;
      const rem = c.members.filter(u => S.o[u] !== p && S.o[u] >= 0);
      if (!rem.length || rem.length > 5) continue;
      const enTr = rem.reduce((a, u) => a + S.t[u], 0);
      const entry = dijkstraToTargets(S, p, new Set(rem), ctx, opts, null);
      if (!entry || S.t[entry.from] - 1 + pool < enTr * 1.15 + rem.length + 2) continue;
      // Order continent targets greedily from entry.from
      const atkSteps = [];
      const simT = BOTS.cloneState(S);
      let cur = entry.from;
      const remSet = new Set(rem);
      while (remSet.size) {
        let nxt = -1, nd = 1e9;
        for (const w of ctx.adj[cur]) if (remSet.has(w) && simT.t[w] < nd) { nd = simT.t[w]; nxt = w; }
        if (nxt < 0) break;
        atkSteps.push([cur, nxt, false]);
        remSet.delete(nxt);
        cur = nxt;
      }
      if (atkSteps.length === rem.length) {
        cands.push({ tag: 'CONT_' + ci, deploys: pool > 0 ? [[entry.from, pool]] : [], attacks: atkSteps });
      }
    }

    // 4. Break top rival continent(s) via Dijkstra
    for (let ci = 0; ci < snap0.cInfo.length; ci++) {
      const ow = snap0.contOwner[ci];
      if (ow < 0 || ow === p || snap0.cInfo[ci].bonus < 2) continue;
      const path = dijkstraToTargets(S, p, snap0.cInfo[ci].mSet, ctx, opts, null);
      if (!path || S.t[path.from] - 1 + pool < path.needAtk) continue;
      const atkSteps = [];
      let cur = path.from;
      for (const nxt of path.path) { atkSteps.push([cur, nxt, false]); cur = nxt; }
      const dep = Math.min(pool, Math.max(0, path.needAtk + 2 - (S.t[path.from] - 1)));
      const depsB = [];
      if (dep > 0) depsB.push([path.from, dep]);
      if (pool - dep > 0) depsB.push([defFront, pool - dep]);
      cands.push({ tag: 'BREAK_' + ow, deploys: depsB, attacks: atkSteps });
    }

    // 5. Elimination plan (if available)
    const kill = findBestKill(S, p, pool, ctx, opts, deps, 0.5);
    if (kill) {
      const dep = Math.min(pool, kill.plan.needDeploy);
      const depsK = [];
      if (dep > 0) depsK.push([kill.plan.from, dep]);
      if (pool - dep > 0) depsK.push([kill.plan.from, pool - dep]);
      cands.push({ tag: 'ELIM_' + kill.v, deploys: depsK, attacks: kill.plan.steps.map(([f, w]) => [f, w, false]) });
    }

    // 6. Aggressive 3-step expansion push from mainFront
    {
      const atkSteps = [];
      const visited = new Set();
      let cur = mainFront, estTr = S.t[mainFront] + pool;
      for (let k = 0; k < 3; k++) {
        let bw = -1, bd = 1e9;
        for (const w of ctx.adj[cur]) {
          if (S.o[w] >= 0 && S.o[w] !== p && !visited.has(w) && S.t[w] < bd) { bd = S.t[w]; bw = w; }
        }
        if (bw < 0 || estTr < bd * 1.4 + 3) break;
        atkSteps.push([cur, bw, false]);
        visited.add(bw);
        estTr -= Math.ceil(bd * 0.9 + 1);
        cur = bw;
      }
      if (atkSteps.length >= 2) {
        cands.push({ tag: 'EXPAND_3', deploys: pool > 0 ? [[mainFront, pool]] : [], attacks: atkSteps });
      }
    }

    // 7. Big-stack collision candidate (so MCTS can actively smash rival stacks instead of stalling!)
    {
      let bf = -1, bw = -1, bSc = -1e9;
      for (const f of fronts) {
        const maxA = S.t[f] - 1 + pool;
        if (maxA < 8) continue;
        for (const w of ctx.adj[f]) {
          const ow = S.o[w];
          if (ow < 0 || ow === p || S.t[w] < 5) continue;
          const pW = deps.bbBattle(maxA, S.t[w], isCap(w)).p;
          if (pW < 0.78) continue;
          const sc = pW * 20 + S.t[w] * 1.1 + (ow === snap0.leader ? 10 : 0);
          if (sc > bSc) { bSc = sc; bf = f; bw = w; }
        }
      }
      if (bf >= 0) {
        cands.push({ tag: 'SLAM_BIG', deploys: pool > 0 ? [[bf, pool]] : [], attacks: [[bf, bw, false]] });
      }
    }

    // Run 1 stochastic 2-round rollout for a candidate plan!
    const baseCards = new Int8Array(snap0.nP);
    for (let q = 0; q < snap0.nP; q++) baseCards[q] = snap0.cards[q];

    function rolloutCandidate(cand, horizonRounds) {
      const T = BOTS.cloneState(S);
      const cArr = Int8Array.from(baseCards);
      T.cap = 0;
      for (const [u, n] of cand.deploys) if (u >= 0 && T.o[u] === p) T.t[u] += n;
      for (const [f, w, keepF] of cand.attacks) {
        if (!simStochAttack(T, cArr, p, f, w, keepF)) break;
      }
      if (T.cap) cArr[p]++;

      // Quick fortify for ego before opponents act
      let bigInt = -1, bigTr = 1, bestFr = -1, bestFrSc = -1e9;
      for (const u of ctx.live) {
        if (T.o[u] !== p) continue;
        if (BOTS.isEnemyBorder(T, u, p, ctx)) {
          const sc = T.t[u] * 0.5 + hubW[u] * 10;
          if (sc > bestFrSc) { bestFrSc = sc; bestFr = u; }
        } else if (T.t[u] > bigTr) { bigTr = T.t[u]; bigInt = u; }
      }
      if (bigInt >= 0 && bestFr >= 0) { T.t[bestFr] += T.t[bigInt] - 1; T.t[bigInt] = 1; }

      // Simulate remaining players for Round 1, then all players for Round 2!
      const nP = snap0.nP;
      for (let r = 0; r < horizonRounds; r++) {
        for (let step = 1; step <= nP; step++) {
          const q = (p + step) % nP;
          if (r === 0 && q === p) continue; // p already moved in round 0
          simFastStochTurn(T, cArr, q);
          // Early exit if game ended
          if (!FFA.isAlive(T, p, ctx)) return 0;
          let oppAlive = false;
          for (let o = 0; o < nP; o++) if (o !== p && FFA.isAlive(T, o, ctx)) { oppAlive = true; break; }
          if (!oppAlive) return 100;
        }
      }
      return evalTerminal(T, cArr);
    }

    // Successive Halving / UCB1 Rollout Allocation (fast: ~50-75 total rollouts -> ~4-8ms/turn!)
    const stats = cands.slice(0, 10).map(c => ({ c, sum: 0, n: 0 }));
    const horizon = snap0.alive.length <= 3 ? 2 : 2;
    const runSamples = (list, count) => {
      for (const it of list) {
        for (let k = 0; k < count; k++) { it.sum += rolloutCandidate(it.c, horizon); it.n++; }
      }
      list.sort((a, b) => (b.sum / b.n) - (a.sum / a.n));
    };

    runSamples(stats, 3);                      // Stage 1: 3 rollouts each (~30)
    const top4 = stats.slice(0, Math.min(4, stats.length));
    runSamples(top4, 5);                       // Stage 2: +5 rollouts on top 4 (~20)
    const top2 = top4.slice(0, Math.min(2, top4.length));
    runSamples(top2, 8);                       // Stage 3: +8 rollouts on top 2 (~16)

    const chosen = top2[0].c;

    // Execute chosen macro-plan on real board!
    const onMidCash = (bonus) => {
      const f = BOTS.ownTerrs(S, p, ctx).filter(u => BOTS.isEnemyBorder(S, u, p, ctx));
      f.sort((a, b) => S.t[b] - S.t[a]);
      if (f.length) applyDeploy(S, p, f[0], bonus, deps);
    };

    let deployed = 0;
    for (const [u, n] of chosen.deploys) {
      const put = Math.min(pool - deployed, n);
      if (put > 0 && S.o[u] === p) { applyDeploy(S, p, u, put, deps); deployed += put; }
    }
    if (pool - deployed > 0) applyDeploy(S, p, mainFront, pool - deployed, deps);

    for (const [f, w] of chosen.attacks) {
      if (S.o[f] !== p || S.o[w] === p || S.t[f] < 2) break;
      if (deps.bbBattle(S.t[f] - 1, S.t[w], isCap(w)).p < 0.65) break;
      const commit = BOTS.optimalBlitzCommit(S.t[f] - 1, S.t[w], isCap(w), deps.bbBattle);
      const res = BOTS.execAttack(S, p, f, w, ctx, opts, deps, splitStd, onMidCash, commit);
      if (res.wonGame) return;
      if (!res.won) break;
    }

    // Smart hub/threat connected fortify
    smartFortify(S, p, ctx, opts, deps, u => {
      if (!BOTS.isEnemyBorder(S, u, p, ctx)) return -10;
      return 25 + hubW[u] * 20 + BOTS.maxAdjEnemy(S, u, p, ctx) * 0.5 + S.t[u] * 0.4;
    });
  });

  // =========================================================================
  // 5. VINDICTIVE DIPLOMAT (`coalition`)
  //    Independent Non-Seer Ledger-Driven Threat-Matrix, War-Vulture,
  //    Calibrated Grudge Enforcer & Slow-Roll Leader Breaker!
  // =========================================================================
  BOTS.makeBot('coalition', 'Vindictive Diplomat (Ledger+Slow)', 'Vindict', TIER, function (S, p, ctx, opts, deps) {
    const isCap = deps.isCap || (() => false);
    const hubW = getHubWeights(ctx);
    const L = opts.ledger || null;
    const splitStd = makeMoveSplit(null);
    let snap = boardSnap(S, p, ctx, opts);
    const nP = snap.nP;

    // 1. Build 6x6 Diplomatic Threat, Grudge, War-Vulture & Coalition Matrix from public opts.ledger
    const debt = new Float64Array(nP);        // >0 means q hurt me more than I hurt q
    const isFightingWar = new Uint8Array(nP); // 1 if q is locked in a war with another non-leader!
    const isCoalAlly = new Uint8Array(nP);    // 1 if q recently hit/slow-rolled the runaway leader
    const avoidSet = new Set();               // peaceful / allied / war-locked non-leaders we spare!
    const targetSet = new Set();              // aggressors or runaway leader!

    let topGrudge = -1, topDebt = 0.035;
    if (L && snap.alive.length >= 3) {
      // Detect mutual rival wars (war-vulture non-interference!)
      for (let i = 0; i < snap.alive.length; i++) {
        const a = snap.alive[i];
        if (a === p) continue;
        for (let j = i + 1; j < snap.alive.length; j++) {
          const b = snap.alive[j];
          if (b === p) continue;
          const heat = L.recent[a * nP + b] + L.recent[b * nP + a];
          if (heat >= 0.08 && a !== snap.runawayLeader && b !== snap.runawayLeader) {
            isFightingWar[a] = 1;
            isFightingWar[b] = 1;
          }
        }
      }

      for (const q of snap.alive) {
        if (q === p) continue;
        const dRec = FFA.karmaDirectRecent(L, p, q);
        const dPerm = FFA.karmaDirectPerm(L, p, q);
        const hitLast = L.lastTurn[q * nP + p];
        debt[q] = 0.60 * dRec + 0.30 * dPerm + 0.35 * hitLast;
        if (debt[q] > topDebt) { topDebt = debt[q]; topGrudge = q; }

        if (snap.runawayLeader >= 0 && q !== snap.runawayLeader) {
          const hitRL = L.recent[q * nP + snap.runawayLeader] >= 0.02 || L.recentSlow[q * nP + snap.runawayLeader] >= 0.8;
          if (hitRL && debt[q] <= 0.02) isCoalAlly[q] = 1;
        }

        if (q === snap.runawayLeader || debt[q] > 0.04) targetSet.add(q);
        else if (isCoalAlly[q] || isFightingWar[q] || (debt[q] <= 0.01 && snap.heldBon[q] <= 3)) avoidSet.add(q);
      }
    }

    const urgent = snap.alive.length <= 2 || topDebt >= 0.09 || (snap.runawayLeader >= 0 && snap.runawayLeader !== p);
    let pool = FFA.incomeN(S, p, ctx, opts.capSet) + tradeDisciplined(S, p, ctx, opts, deps, 'patient', urgent);

    const sw = tryWinningSweep(S, p, pool, ctx, opts, deps, splitStd);
    if (sw.wonGame) return;
    if (sw.ran) {
      smartFortify(S, p, ctx, opts, deps, u => (BOTS.isEnemyBorder(S, u, p, ctx) ? 25 : 0) + hubW[u] * 15);
      return;
    }

    const onMidCash = (bonus) => {
      const f = BOTS.ownTerrs(S, p, ctx).filter(u => BOTS.isEnemyBorder(S, u, p, ctx));
      f.sort((a, b) => S.t[b] - S.t[a]);
      if (f.length) applyDeploy(S, p, f[0], bonus, deps);
    };

    // Phase A: Opportunistic War-Vulture Kill (especially weakened 4-5 card war survivor or aggressor!)
    const kill = findBestKill(S, p, pool, ctx, opts, deps, 0.55);
    if (kill && (!isCoalAlly[kill.v] || kill.net >= 5)) {
      const dep = Math.min(pool, kill.plan.needDeploy);
      if (dep > 0) { applyDeploy(S, p, kill.plan.from, dep, deps); pool -= dep; }
      for (const [f, w] of kill.plan.steps) {
        if (S.o[f] !== p || S.o[w] === p || S.t[f] < 2) break;
        if (deps.bbBattle(S.t[f] - 1, S.t[w], isCap(w)).p < 0.66) break;
        const commit = BOTS.optimalBlitzCommit(S.t[f] - 1, S.t[w], isCap(w), deps.bbBattle);
        const res = BOTS.execAttack(S, p, f, w, ctx, opts, deps, splitStd, onMidCash, commit);
        if (res.wonGame) return;
        if (!res.won) break;
      }
    }

    // Phase B: Calibrated Retaliation ("Bloody Nose") against topGrudge OR Runaway-Leader Containment!
    snap = boardSnap(S, p, ctx, opts);
    const primaryTarget = (snap.runawayLeader >= 0 && snap.runawayLeader !== p && topDebt < 0.11)
      ? snap.runawayLeader
      : topGrudge;

    if (primaryTarget >= 0 && snap.terrs[primaryTarget] > 0 && snap.alive.length >= 3) {
      // B1: Try breaking primaryTarget's biggest continent cleanly!
      const tConts = snap.cInfo.filter((c, ci) => snap.contOwner[ci] === primaryTarget).sort((a, b) => b.bonus - a.bonus);
      let brokeTarget = false;
      if (tConts.length) {
        const path = dijkstraToTargets(S, p, tConts[0].mSet, ctx, opts, avoidSet);
        if (path && path.enemyTroops <= tConts[0].bonus * 2.4 + 4 && S.t[path.from] - 1 + pool >= path.needAtk) {
          const dep = Math.min(pool, Math.max(0, path.needAtk + 1 - (S.t[path.from] - 1)));
          if (dep > 0) { applyDeploy(S, p, path.from, dep, deps); pool -= dep; }
          const r = executePath(S, p, path.from, path.path, ctx, opts, deps, splitStd, onMidCash, 0.74);
          if (r.wonGame) return;
          if (r.ok) brokeTarget = true;
        }
      }

      // B2: Anti-Leader / Vendetta Slow-Roll Chipping (`execRollOnce`) when facing a fortress stack we can't blitz!
      if (!brokeTarget && deps.rollOnce && (primaryTarget === snap.runawayLeader || topDebt >= 0.08)) {
        let bf = -1, bw = -1, bScore = -1e9;
        for (const f of ctx.live) {
          if (S.o[f] !== p || S.t[f] + pool < 8) continue;
          for (const w of ctx.adj[f]) {
            if (S.o[w] !== primaryTarget || S.t[w] < 6) continue;
            // Only slow-roll if stack is too thick to cleanly blitz (< 72% win odds)
            if (deps.bbBattle(S.t[f] - 1 + pool, S.t[w], isCap(w)).p >= 0.72) continue;
            const sc = S.t[f] * 0.8 + S.t[w] * 0.6;
            if (sc > bScore) { bScore = sc; bf = f; bw = w; }
          }
        }
        if (bf >= 0) {
          if (pool > 0) { applyDeploy(S, p, bf, pool, deps); pool = 0; }
          const maxRolls = topDebt >= 0.12 ? 5 : 3;
          const minKeep = Math.max(5, Math.floor(S.t[bf] * 0.58));
          for (let r = 0; r < maxRolls; r++) {
            if (S.o[bf] !== p || S.o[bw] !== primaryTarget || S.t[bf] <= minKeep || S.t[bf] < 4) break;
            const res = BOTS.execRollOnce(S, p, bf, bw, ctx, opts, deps, splitStd, onMidCash);
            if (res.wonGame) return;
            if (res.won) break;
          }
        }
      }
    }

    // Phase C: Quietly claim a cheap uncontested continent (only avoiding peaceful/coalition neighbors!)
    snap = boardSnap(S, p, ctx, opts);
    for (let ci = 0; ci < snap.cInfo.length; ci++) {
      if (snap.contOwner[ci] === p) continue;
      const c = snap.cInfo[ci];
      if (!c.bonus || (c.isAS && snap.alive.length >= 3)) continue;
      const rem = c.members.filter(u => S.o[u] !== p && S.o[u] >= 0);
      if (!rem.length || rem.length > 4) continue;
      // Don't break a coalition ally's completed continent!
      if (snap.contOwner[ci] >= 0 && isCoalAlly[snap.contOwner[ci]]) continue;
      const enTr = rem.reduce((a, u) => a + S.t[u], 0);
      if (enTr > c.bonus * 2.1 + 2) continue;
      const entry = dijkstraToTargets(S, p, new Set(rem), ctx, opts, avoidSet);
      if (entry && S.t[entry.from] - 1 + pool >= enTr * 1.2 + rem.length + 2) {
        const dep = Math.min(pool, Math.max(0, Math.ceil(enTr * 1.25 + rem.length + 2 - (S.t[entry.from] - 1))));
        if (dep > 0) { applyDeploy(S, p, entry.from, dep, deps); pool -= dep; }
        for (let step = 0; step < 6; step++) {
          const left = c.members.filter(u => S.o[u] !== p && S.o[u] >= 0);
          if (!left.length) break;
          let bf = -1, bw = -1, bp = 0;
          for (const w of left) for (const f of ctx.adj[w]) {
            if (S.o[f] !== p || S.t[f] < 3) continue;
            const pW = deps.bbBattle(S.t[f] - 1, S.t[w], isCap(w)).p;
            if (pW >= 0.78 && pW > bp) { bp = pW; bf = f; bw = w; }
          }
          if (bf < 0) break;
          const commit = BOTS.optimalBlitzCommit(S.t[bf] - 1, S.t[bw], isCap(bw), deps.bbBattle);
          const res = BOTS.execAttack(S, p, bf, bw, ctx, opts, deps, splitStd, onMidCash, commit);
          if (res.wonGame) return;
          if (!res.won) break;
        }
        break;
      }
    }

    // Phase D: Deploy remaining pool to a central retaliation stack facing aggressors/leader!
    if (pool > 0) {
      snap = boardSnap(S, p, ctx, opts);
      const fronts = BOTS.ownTerrs(S, p, ctx).filter(u => BOTS.isEnemyBorder(S, u, p, ctx));
      if (fronts.length) {
        fronts.sort((a, b) => {
          const scF = u => {
            let facingTarget = 0;
            for (const w of ctx.adj[u]) if (targetSet.has(S.o[w])) facingTarget += 12;
            return facingTarget + hubW[u] * 18 + S.t[u] * 0.7 + BOTS.maxAdjEnemy(S, u, p, ctx) * 0.4;
          };
          return scF(b) - scF(a);
        });
        applyDeploy(S, p, fronts[0], pool, deps);
        pool = 0;
      }
    }

    // Phase E: 1v1 closing OR polite card-take (strictly preferring aggressors/leader over peaceful neighbors!)
    snap = boardSnap(S, p, ctx, opts);
    if (snap.alive.length <= 2) {
      for (let step = 0; step < 15; step++) {
        let bf = -1, bw = -1, bSc = -1e9;
        for (const f of ctx.live) {
          if (S.o[f] !== p || S.t[f] < 4) continue;
          for (const w of ctx.adj[f]) {
            if (S.o[w] < 0 || S.o[w] === p) continue;
            const st = BOTS.bbStats(S.t[f] - 1, S.t[w], isCap(w), deps.bbBattle);
            if (st.p < 0.78) continue;
            const sc = st.p * 20 - S.t[w] * 1.3 + hubW[w] * 8;
            if (sc > bSc) { bSc = sc; bf = f; bw = w; }
          }
        }
        if (bf < 0) break;
        const commit = BOTS.optimalBlitzCommit(S.t[bf] - 1, S.t[bw], isCap(bw), deps.bbBattle);
        const res = BOTS.execAttack(S, p, bf, bw, ctx, opts, deps, splitStd, onMidCash, commit);
        if (res.wonGame) return;
        if (!res.won) break;
      }
    } else {
      // Anti-stalemate: if stacks are huge (high-density standoff), chip biggest non-allied stack via slow rolls or push!
      const round = opts.roundIdx || 0;
      if (deps.rollOnce && !S.cap && (snap.totalTroops >= 140 || round >= 24)) {
        let sf = -1, sw2 = -1, sSc = -1e9;
        for (const f of ctx.live) {
          if (S.o[f] !== p || S.t[f] < 10) continue;
          for (const w of ctx.adj[f]) {
            const ow = S.o[w];
            if (ow < 0 || ow === p || isCoalAlly[ow] || S.t[w] < 8) continue;
            if (deps.bbBattle(S.t[f] - 1, S.t[w], isCap(w)).p >= 0.78) continue;
            const sc = S.t[w] + (ow === snap.leader ? 25 : 0) + (debt[ow] > 0.02 ? 15 : 0);
            if (sc > sSc) { sSc = sc; sf = f; sw2 = w; }
          }
        }
        if (sf >= 0) {
          const minKeep = Math.max(6, Math.floor(S.t[sf] * 0.65));
          for (let r = 0; r < 4; r++) {
            if (S.o[sf] !== p || S.o[sw2] === p || S.t[sf] <= minKeep || S.t[sf] < 4) break;
            const res = BOTS.execRollOnce(S, p, sf, sw2, ctx, opts, deps, splitStd, onMidCash);
            if (res.wonGame) return;
            if (res.won) break;
          }
        }
      }
      if (tryEndgamePush(S, p, ctx, opts, deps, splitStd, onMidCash, primaryTarget >= 0 ? primaryTarget : snap.leader)) {
        if (deps.checkWin && deps.checkWin()) return;
      }
      if (!S.cap) {
        let card = findCheapCard(S, p, 0, ctx, opts, deps, {
          maxDef: 3, minP: 0.87, avoidOwners: avoidSet, preferOwners: targetSet
        });
        if (!card && snap.totalTroops >= 140) {
          card = findCheapCard(S, p, 0, ctx, opts, deps, { maxDef: 6, minP: 0.83, preferOwners: targetSet });
        }
        if (card) {
          const commit = BOTS.optimalBlitzCommit(S.t[card.f] - 1, S.t[card.w], isCap(card.w), deps.bbBattle);
          const res = BOTS.execAttack(S, p, card.f, card.w, ctx, opts, deps, splitStd, onMidCash, commit);
          if (res.wonGame) return;
        }
      }
    }

    // Phase F: Fortify into central retaliation hub facing aggressors/leader (soft borders vs peacefuls!)
    smartFortify(S, p, ctx, opts, deps, u => {
      if (!BOTS.isEnemyBorder(S, u, p, ctx)) return -10;
      let faceT = 0;
      for (const w of ctx.adj[u]) if (targetSet.has(S.o[w])) faceT += 14;
      return 20 + faceT + hubW[u] * 22 + S.t[u] * 0.45;
    });
  });

  return {
    KEYS: ['nomad', 'fortress', 'blitz', 'mcts_rollout', 'coalition']
  };
});
