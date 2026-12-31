// ================= Diplomacy Benchmark Opponents (Step 6) =================
// Four strong, distinct FFA players built to make diplomacy measurable:
//   - grudge     (Level 1): goes after whoever hit it; escalates to full vendetta when badly wronged
//   - bully      (Predator): probes neighbors, farms whoever doesn't hit back, backs off from fighters
//   - table      (Level 2): rewards rivals who pull their weight / join coalitions, punishes free riders
//   - snowballer (Fortress): claims Americas/Australia, stacks border walls patiently, then sweeps
//
// Fair-play strict: reads ONLY public board state + shared public opts.ledger + own private hand.
// Works in both browser (window.DIP_BOTS) and Node.js.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./ffa.js'), require('./bots.js'));
  } else {
    root.DIP_BOTS = factory(root.FFA, root.BOTS);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (FFA, BOTS) {
  'use strict';

  const {
    bbStats,
    optimalBlitzCommit,
    execAttack,
    execRollOnce,
    execFortify,
    smartSplit,
    findElimPlan,
    isEnemyBorder,
    maxAdjEnemy
  } = BOTS;

  // Classic/general continent classification for Snowballer (prefers SA, NA, Aus, SA+NA combo)
  function isAmericasOrAus(ct) {
    const nm = (ct.name || '').toLowerCase();
    if (nm.includes('america') || nm.includes('australia')) return true;
    // Map-agnostic fallback: small 1-2 border or efficient <=9-node continents
    return ct.m.length <= 9 && ct.bonus >= 2;
  }

  function isSA(ct) { return (ct.name || '').toLowerCase().includes('south america'); }
  function isNA(ct) { return (ct.name || '').toLowerCase().includes('north america'); }
  function isAus(ct) { return (ct.name || '').toLowerCase().includes('australia'); }

  function getContStats(S, p, ctx) {
    const out = [];
    for (let ci = 0; ci < ctx.conts.length; ci++) {
      const ct = ctx.conts[ci];
      if (!ct.m.length || !ct.bonus) continue;
      const inSet = new Set(ct.m);
      let own = 0, enemyCnt = 0, enemyTr = 0, firstO = S.o[ct.m[0]], allSame = firstO >= 0;
      for (const u of ct.m) {
        if (S.o[u] === p) own++;
        else { enemyCnt++; enemyTr += S.t[u]; }
        if (S.o[u] !== firstO) allSame = false;
      }
      const owner = allSame ? firstO : -1;
      const gates = [];
      for (const u of ct.m) {
        if (ctx.adj[u].some(w => !inSet.has(w))) gates.push(u);
      }
      out.push({ ci, ct, inSet, own, enemyCnt, enemyTr, owner, gates });
    }
    return out;
  }

  function getBoardSummary(S, p, ctx, opts) {
    const nP = opts.nPlayers;
    const troops = new Int32Array(nP);
    const terrs = new Int16Array(nP);
    const inc = new Int16Array(nP);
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
    let leader = -1, leadScore = -1, secondScore = -1, totalInc = 0;
    for (const q of alive) {
      inc[q] = FFA.incomeN(S, q, ctx, opts.capSet);
      totalInc += inc[q];
      const sc = troops[q] + inc[q] * 2.5 + (opts.hands && opts.hands[q] ? opts.hands[q].length * 2.8 : 0);
      if (sc > leadScore) { secondScore = leadScore; leadScore = sc; leader = q; }
      else if (sc > secondScore) secondScore = sc;
    }
    const leadShare = leader >= 0 ? troops[leader] / Math.max(1, totalTroops) : 0;
    const avgOtherInc = alive.length > 1 ? (totalInc - (leader >= 0 ? inc[leader] : 0)) / (alive.length - 1) : 3;
    const runawayLeader = (alive.length >= 3 && leader >= 0 && (
      leadShare >= 0.36 ||
      (leadShare >= 0.28 && inc[leader] >= Math.max(8, avgOtherInc * 1.45)) ||
      (leadScore >= secondScore * 1.38 && troops[leader] >= 28)
    )) ? leader : -1;

    return { nP, troops, terrs, inc, alive, totalTroops, leader, leadScore, secondScore, leadShare, runawayLeader };
  }

  // Disciplined Fixed-card start trading (preserve wilds unless forced, 10-set, or behind)
  function tradeDisciplined(S, p, ctx, opts, deps, sum) {
    if (!opts.hands || !opts.hands[p] || opts.hands[p].length < 3) return 0;
    let gained = 0;
    const rec = deps.rec || null;
    while (opts.hands[p].length >= 3) {
      const hand = opts.hands[p];
      const bs = FFA.bestSet(hand, S, p, opts.cards, S.k);
      if (!bs) break;
      const cs = bs.map(i => hand[i]);
      const val = FFA.setValue(cs, opts.cards, S.k);
      const wilds = cs.filter(c => c.s === 3).length;
      const must = hand.length >= 5;
      const urgent = sum.alive.length <= 2 || sum.troops[p] < sum.totalTroops / Math.max(1, sum.alive.length) * 0.72 || sum.runawayLeader >= 0;
      const good = val >= 10 || (val >= 8 && wilds === 0 && (hand.length >= 4 || urgent)) || (urgent && val >= 6 && wilds === 0);
      if (!must && !good) break;
      const r = deps.doTrade(p, bs);
      gained += r.v;
      rec && rec('trade', r.spot, -1, r.v, 0, true, r);
    }
    return gained;
  }

  // Execute controlled slow rolls (up to maxRolls) from f -> w, respecting minKeep reserve
  function runSlowRolls(S, p, f, w, maxRolls, minKeep, ctx, opts, deps, deployMidFn) {
    let rolls = 0, won = false, wonGame = false;
    while (rolls < maxRolls && S.o[f] === p && S.o[w] >= 0 && S.o[w] !== p && S.t[f] >= Math.max(4, minKeep + 2)) {
      const res = execRollOnce(S, p, f, w, ctx, opts, deps, smartSplit, deployMidFn);
      rolls++;
      if (res.wonGame) return { rolls, won: true, wonGame: true };
      if (res.won) { won = true; break; }
    }
    return { rolls, won, wonGame };
  }

  // Find shortest enemy-only path from a friendly border to a target territory or set
  function shortestBreakStep(S, p, targetSet, ctx) {
    // 1-hop direct first
    let best = null, bestCost = 1e9;
    for (const f of ctx.live) {
      if (S.o[f] !== p || S.t[f] < 2) continue;
      for (const w of ctx.adj[f]) {
        if (targetSet.has(w) && S.o[w] !== p) {
          const cost = S.t[w] - (S.t[f] - 1) * 0.35;
          if (cost < bestCost) { bestCost = cost; best = { f, bridge: -1, w, defSum: S.t[w] }; }
        }
      }
    }
    if (best) return best;
    // 2-hop via a thin enemy bridge (<= 3 troops)
    for (const f of ctx.live) {
      if (S.o[f] !== p || S.t[f] < 2) continue;
      for (const b of ctx.adj[f]) {
        if (S.o[b] < 0 || S.o[b] === p || S.t[b] > 4) continue;
        for (const w of ctx.adj[b]) {
          if (targetSet.has(w) && S.o[w] !== p) {
            const defSum = S.t[b] + S.t[w] + 1;
            const cost = defSum - (S.t[f] - 1) * 0.30 + 2.0;
            if (cost < bestCost) { bestCost = cost; best = { f, bridge: b, w, defSum }; }
          }
        }
      }
    }
    return best;
  }

  // Compute diplomacy weights for each seat according to persona ('grudge' | 'bully' | 'table' | 'snowballer')
  function computePersonaWeights(role, S, p, sum, ctx, opts) {
    const nP = sum.nP;
    const L = opts.ledger || null;
    const wgt = new Float64Array(nP); // >0 = want to target/punish; <0 = want to leave alone/cooperate
    const vendetta = new Uint8Array(nP); // 1 = all-out revenge or hard coalition focus
    let primaryTarget = -1, primaryVal = 0.0;
    let coalitionTarget = -1;

    if (!L) return { wgt, vendetta, primaryTarget, coalitionTarget };

    if (role === 'grudge') {
      for (const q of sum.alive) {
        if (q === p) continue;
        const dRec = FFA.karmaDirectRecent(L, p, q);
        const dPerm = FFA.karmaDirectPerm(L, p, q);
        const hitMeLast = L.lastTurn[q * nP + p];
        const debt = 0.65 * dRec + 0.35 * dPerm + 0.35 * hitMeLast;
        if (debt > 0.022 || hitMeLast > 0.028) {
          wgt[q] = Math.min(3.5, debt * 14.0 + (L.recentBreaks[q * nP + p] >= 0.8 ? 1.2 : 0));
          if (debt > 0.12 || L.recentBreaks[q * nP + p] >= 0.9 || hitMeLast > 0.10) {
            vendetta[q] = 1;
          }
          if (wgt[q] > primaryVal) { primaryVal = wgt[q]; primaryTarget = q; }
        } else if (debt < -0.02) {
          // I hit them more than they hit me; don't poke further unless needed
          wgt[q] = Math.max(-0.8, debt * 4.0);
        }
      }
    } else if (role === 'bully') {
      // Pick on whoever DOESN'T hit back; back off from anyone who retaliates!
      let bestSoft = -1e9, bestMark = -1;
      for (const q of sum.alive) {
        if (q === p) continue;
        const myHitsOnQ = L.perm[p * nP + q];
        const qRetalOnMe = L.perm[q * nP + p];
        const qRecRetal = L.recent[q * nP + p];
        const qLastRetal = L.lastTurn[q * nP + p];
        const dRec = FFA.karmaDirectRecent(L, p, q);

        // Did q hit me back? If yes, back off!
        if (qLastRetal > 0.022 || qRecRetal > 0.032 || dRec > 0.022) {
          wgt[q] = -Math.min(2.5, (qRecRetal + qLastRetal) * 18.0 + 0.6);
          continue;
        }
        // Overall table softness: incoming hits vs outgoing hits
        let inQ = 0, outQ = 0;
        for (let r = 0; r < nP; r++) {
          if (r === q) continue;
          inQ += L.perm[r * nP + q];
          outQ += L.perm[q * nP + r];
        }
        const passiveRatio = Math.max(0, Math.min(1.5, (inQ + 0.04) / Math.max(0.05, outQ + 0.05) - 0.5));
        // Confirmed non-retaliator against Bully specifically!
        const unretaliated = Math.max(0, myHitsOnQ - qRetalOnMe * 2.2);
        const bonusTarget = sum.inc[q] >= 5 ? 0.45 : 0; // lucrative soft mark
        const soft = unretaliated * 16.0 + passiveRatio * 0.7 + bonusTarget + (sum.troops[q] < sum.troops[p] * 1.1 ? 0.25 : -0.15);
        if (soft > bestSoft) { bestSoft = soft; bestMark = q; }
        wgt[q] = Math.max(0, Math.min(2.5, soft));
      }
      if (bestMark >= 0 && bestSoft > 0.15) {
        primaryTarget = bestMark;
        wgt[bestMark] = Math.max(wgt[bestMark], 1.4);
        if (L.perm[p * nP + bestMark] > 0.03 && L.recent[bestMark * nP + p] < 0.012) {
          vendetta[bestMark] = 1; // confirmed mark: keep milking them!
        }
      }
    } else if (role === 'table') {
      // Level 2: direct karma + second-hand karma (reward rival-fighters, punish free riders & runaway leaders)
      const rl = sum.runawayLeader;
      for (const q of sum.alive) {
        if (q === p) continue;
        const dRec = FFA.karmaDirectRecent(L, p, q);
        const dPerm = FFA.karmaDirectPerm(L, p, q);
        const direct = 0.65 * dRec + 0.35 * dPerm;
        const shRec = FFA.karmaSecondHand(L, p, q, sum.alive, false);
        const shPerm = FFA.karmaSecondHand(L, p, q, sum.alive, true);
        const sh = 0.7 * shRec + 0.3 * shPerm;

        // Direct harm still matters, second-hand karma rewards workers & punishes free riders
        let sc = direct * 10.0 - sh * 11.0;

        // If a runaway leader exists, reward anyone hitting/slow-rolling the leader, punish the leader!
        if (rl >= 0 && rl !== p) {
          if (q === rl) {
            sc += 2.2;
            coalitionTarget = rl;
            // Check if anyone else already hit or slow-rolled rl recently
            let othersHelping = false;
            for (const r of sum.alive) {
              if (r !== p && r !== rl && (L.recent[r * nP + rl] > 0.025 || L.recentSlow[r * nP + rl] >= 0.8)) {
                othersHelping = true; break;
              }
            }
            if (othersHelping || sum.leadShare >= 0.40) vendetta[rl] = 1;
          } else {
            const helpLeader = L.recent[q * nP + rl] * 12.0 + L.recentSlow[q * nP + rl] * 0.45;
            sc -= Math.min(2.2, helpLeader);
            // Penalize free riders who sit idle while rl snowballs
            if (L.turnsActed[q] >= 3 && L.recent[q * nP + rl] < 0.01 && L.recentSlow[q * nP + rl] < 0.2 && sum.inc[q] >= 5) {
              sc += 0.65;
            }
          }
        } else if (sum.alive.length === 3) {
          // Balanced 3-way endgame: join whoever is hitting the 3rd player!
          const other = sum.alive.find(r => r !== p && r !== q);
          if (other !== undefined) {
            const qHitsOther = L.recent[q * nP + other] + 0.04 * L.recentSlow[q * nP + other];
            const otherHitsQ = L.recent[other * nP + q] + 0.04 * L.recentSlow[other * nP + q];
            if (qHitsOther > 0.025 && dRec <= 0.02) {
              sc -= Math.min(1.6, qHitsOther * 14.0); // like q
              coalitionTarget = other;                // pile onto other!
            } else if (otherHitsQ > 0.025 && FFA.karmaDirectRecent(L, p, other) <= 0.02) {
              sc += Math.min(1.6, otherHitsQ * 14.0);
            }
          }
        }

        wgt[q] = Math.max(-2.5, Math.min(3.5, sc));
        if (wgt[q] > primaryVal) { primaryVal = wgt[q]; primaryTarget = q; }
      }
      if (coalitionTarget >= 0 && wgt[coalitionTarget] < 0.6) {
        wgt[coalitionTarget] = Math.max(wgt[coalitionTarget], 1.2);
      }
    }

    return { wgt, vendetta, primaryTarget, coalitionTarget };
  }

  // Unified strong turn engine parameterized by persona role
  function playDiplomaticBot(role, S, p, ctx, opts, deps) {
    const isCap = deps.isCap || (() => false);
    const bb = deps.bbBattle;
    const rec = deps.rec || null;
    const sum = getBoardSummary(S, p, ctx, opts);
    if (sum.alive.length <= 1) return;

    // 1. Card trading
    const tradePool = tradeDisciplined(S, p, ctx, opts, deps, sum);
    let pool = FFA.incomeN(S, p, ctx, opts.capSet) + (opts.extra || 0) + tradePool;

    const myTerrs = [];
    const fronts = [];
    for (const i of ctx.live) {
      if (S.o[i] === p) {
        myTerrs.push(i);
        if (isEnemyBorder(S, i, p, ctx)) fronts.push(i);
      }
    }
    if (!myTerrs.length) return;
    const deployTargets = fronts.length ? fronts : myTerrs;

    const cstats = getContStats(S, p, ctx);
    const dip = computePersonaWeights(role, S, p, sum, ctx, opts);

    const deployMid = amt => {
      if (amt <= 0) return;
      let best = -1, bs = -1e9;
      for (const i of ctx.live) {
        if (S.o[i] !== p) continue;
        if (!isEnemyBorder(S, i, p, ctx)) continue;
        let sc = S.t[i] * 1.4;
        for (const w of ctx.adj[i]) {
          const ow = S.o[w];
          if (ow >= 0 && ow !== p) sc += (dip.wgt[ow] * 6) + (S.t[w] <= 3 ? 5 : 1);
        }
        if (sc > bs) { bs = sc; best = i; }
      }
      if (best < 0) best = myTerrs[0];
      S.t[best] += amt;
      rec && rec('deploy', best, -1, amt);
    };

    const is1v1 = sum.alive.length === 2;
    const myShare = sum.troops[p] / Math.max(1, sum.totalTroops);
    const snowballReady = role === 'snowballer' && (
      is1v1 || myShare >= 0.44 || (sum.alive.length === 3 && myShare >= 0.38)
    );

    // 2. Profitable elimination hunt (always take guaranteed profitable kills or game-ending kills!)
    let chosenElim = null;
    if (role !== 'snowballer' || snowballReady || sum.alive.length <= 3) {
      let bestESc = -1e9;
      for (const v of sum.alive) {
        if (v === p) continue;
        const vCards = opts.hands && opts.hands[v] ? opts.hands[v].length : 0;
        const vTr = sum.troops[v];
        if (!is1v1 && vCards < 3 && vTr > 10 && dip.wgt[v] < 1.2) continue;
        const plan = findElimPlan(S, p, v, pool, ctx, opts, deps);
        if (!plan || plan.prob < 0.70) continue;
        const cardVal = vCards * 3.1 + (vCards + (opts.hands ? opts.hands[p].length : 0) >= 5 ? 6 : 0);
        const estCost = Math.max(1, vTr * 0.95);
        const profit = cardVal - estCost * 0.75 + dip.wgt[v] * 8 + (is1v1 ? 100 : 0);
        if (profit > 0 && profit > bestESc) { bestESc = profit; chosenElim = { v, plan }; }
      }
    }

    if (chosenElim) {
      const { plan } = chosenElim;
      if (pool > 0) { S.t[plan.entry] += pool; rec && rec('deploy', plan.entry, -1, pool); pool = 0; }
      for (const [f, w] of plan.steps) {
        if (S.o[f] !== p || S.t[f] < 2 || S.o[w] === p) break;
        const commit = optimalBlitzCommit(S.t[f] - 1, S.t[w], isCap(w), bb);
        const res = execAttack(S, p, f, w, ctx, opts, deps, smartSplit, deployMid, commit);
        if (res.wonGame) return;
        if (!res.won) break;
      }
    }

    // 3. Snowballer specialized Fortress mode (before endgame sweep)
    if (role === 'snowballer' && !snowballReady) {
      const ownedConts = cstats.filter(c => c.owner === p);
      // Target priority: complete SA -> NA -> Aus (or NA+SA combo if already holding one!)
      const hasSA = ownedConts.some(c => isSA(c.ct));
      const hasNA = ownedConts.some(c => isNA(c.ct));

      let targetCont = null, bestCSc = -1e9;
      for (const cm of cstats) {
        if (cm.owner === p) continue;
        let pref = 0;
        if (hasSA && isNA(cm.ct)) pref = 28;
        else if (hasNA && isSA(cm.ct)) pref = 32;
        else if (isSA(cm.ct)) pref = 22;
        else if (isAus(cm.ct)) pref = 20;
        else if (isNA(cm.ct)) pref = 18;
        else if (cm.ct.bonus <= 3 && cm.enemyCnt <= 2) pref = 10;
        else continue;

        // Check reachability & affordable capture cost
        let entry = -1, entryT = -1;
        for (const f of deployTargets) {
          if (ctx.adj[f].some(w => cm.inSet.has(w) && S.o[w] !== p)) {
            if (S.t[f] > entryT) { entryT = S.t[f]; entry = f; }
          }
        }
        if (entry < 0) continue;
        const need = Math.ceil(cm.enemyTr * 1.2 + cm.enemyCnt + 2);
        const avail = entryT - 1 + pool;
        const affordable = avail >= need || (cm.own >= Math.ceil(cm.ct.m.length * 0.5) && cm.enemyTr <= pool + entryT + 4);
        if (!affordable) continue;
        // Avoid contesting another player's giant stack early
        if (cm.enemyTr > 14 && avail < need + 4) continue;
        const sc = pref + cm.own * 3 - cm.enemyTr * 1.4 - cm.enemyCnt * 1.5;
        if (sc > bestCSc) { bestCSc = sc; targetCont = { cm, entry, need }; }
      }

      if (targetCont && pool > 0) {
        const give = Math.min(pool, Math.max(2, targetCont.need - (S.t[targetCont.entry] - 1) + 2));
        S.t[targetCont.entry] += give; pool -= give;
        rec && rec('deploy', targetCont.entry, -1, give);
      }

      // Stack remaining troops onto our fortress exterior gates (balancing walls like a human GM!)
      if (pool > 0) {
        const myContTerr = new Set();
        for (const cm of ownedConts) for (const u of cm.ct.m) myContTerr.add(u);
        const myGates = [];
        for (const u of myContTerr) {
          if (ctx.adj[u].some(w => !myContTerr.has(w))) myGates.push(u);
        }
        if (myGates.length) {
          // Distribute pool to reinforce the most threatened / thinnest exterior gate(s)
          const alloc = new Map();
          while (pool > 0) {
            let pick = myGates[0], worstDef = -1e9;
            for (const g of myGates) {
              const thr = maxAdjEnemy(S, g, p, ctx);
              const cur = S.t[g] + (alloc.get(g) || 0);
              // Prioritize gates bordering big enemy stacks, keeping walls balanced (3 stacks of 30-40!)
              const needSc = (thr * 1.35 + 8) - cur;
              if (needSc > worstDef) { worstDef = needSc; pick = g; }
            }
            const chunk = Math.min(pool, Math.max(1, Math.ceil(pool / Math.max(1, myGates.length))));
            alloc.set(pick, (alloc.get(pick) || 0) + chunk);
            pool -= chunk;
          }
          for (const [g, amt] of alloc.entries()) {
            S.t[g] += amt;
            rec && rec('deploy', g, -1, amt);
          }
        } else {
          // No continent yet: consolidate onto best America/Aus or central stack
          let best = deployTargets[0], bs = -1e9;
          for (const f of deployTargets) {
            let sc = S.t[f] * 2;
            for (const cm of cstats) if (cm.inSet.has(f) && isAmericasOrAus(cm.ct)) sc += 8;
            if (sc > bs) { bs = sc; best = f; }
          }
          S.t[best] += pool; rec && rec('deploy', best, -1, pool); pool = 0;
        }
      }

      // Take target continent cleanly if planned
      if (targetCont) {
        const cm = targetCont.cm;
        for (let step = 0; step < 8; step++) {
          let bf = -1, bw = -1, bp = 0.78;
          for (const f of ctx.live) {
            if (S.o[f] !== p || S.t[f] < 3) continue;
            for (const w of ctx.adj[f]) {
              if (!cm.inSet.has(w) || S.o[w] === p) continue;
              const pWin = bbStats(S.t[f] - 1, S.t[w], isCap(w), bb).p;
              if (pWin > bp) { bp = pWin; bf = f; bw = w; }
            }
          }
          if (bf < 0) break;
          const commit = optimalBlitzCommit(S.t[bf] - 1, S.t[bw], isCap(bw), bb);
          const res = execAttack(S, p, bf, bw, ctx, opts, deps, smartSplit, deployMid, commit);
          if (res.wonGame) return;
          if (!res.won) break;
        }
      }

      // Otherwise take ONLY 1 cheap low-aggro card (prefer 1-2 troop non-bonus territory!)
      if (!S.cap) {
        let bf = -1, bw = -1, bs = -1e9;
        const ownedContSet = new Set();
        for (const cm of cstats) if (cm.owner >= 0 && cm.owner !== p) for (const u of cm.ct.m) ownedContSet.add(u);
        const myGateSet = new Set();
        for (const cm of getContStats(S, p, ctx)) if (cm.owner === p) for (const g of cm.gates) myGateSet.add(g);

        for (const f of ctx.live) {
          if (S.o[f] !== p || S.t[f] < 3) continue;
          const a = S.t[f] - 1;
          for (const w of ctx.adj[f]) {
            if (S.o[w] < 0 || S.o[w] === p || S.t[w] > 4) continue;
            const st = bbStats(a, S.t[w], isCap(w), bb);
            if (st.p < 0.85) continue;
            // Don't break others' continents (avoid drawing aggro!) & prefer keeping fortress gate intact
            const breaksOther = ownedContSet.has(w) ? -18 : 0;
            const leaveGate = myGateSet.has(f) ? (S.t[f] >= 8 ? -1 : -8) : 3;
            const sc = 15 - S.t[w] * 3 + breaksOther + leaveGate + st.p * 4;
            if (sc > bs) { bs = sc; bf = f; bw = w; }
          }
        }
        if (bf >= 0) {
          const commit = optimalBlitzCommit(S.t[bf] - 1, S.t[bw], isCap(bw), bb);
          const leaveMinSplit = (_S, _p, _f, _w, tot) => myGateSet.has(bf) ? tot : smartSplit(_S, _p, _f, _w, tot, ctx);
          const res = execAttack(S, p, bf, bw, ctx, opts, deps, leaveMinSplit, deployMid, commit);
          if (res.wonGame) return;
        }
      }

      // Fortify interior troops onto our weakest/most threatened fortress gate
      fortifySnowballer(S, p, ctx, opts, deps);
      return;
    }

    // 4. Tactical Planning for Grudge, Bully, Table (and Snowballer endgame closer!)
    // Decide top mission: (A) Break high-priority target's continent, (B) Claim easy continent, (C) Vendetta/Coalition slow-roll or push
    let plannedBreak = null;
    if (pool >= 0) {
      let bestBSc = 1.0;
      for (const cm of cstats) {
        if (cm.owner < 0 || cm.owner === p) continue;
        const owner = cm.owner;
        // Table & Grudge respect allies / non-aggressors (don't break friends' continents!)
        if (!is1v1 && dip.wgt[owner] <= -0.45 && owner !== sum.runawayLeader) continue;
        const step = shortestBreakStep(S, p, cm.inSet, ctx);
        if (!step) continue;
        const avail = S.t[step.f] - 1 + pool;
        const need = Math.ceil(step.defSum * 1.18 + (step.bridge >= 0 ? 2 : 1));
        if (avail < need && !dip.vendetta[owner]) continue;
        const canBlitz = avail >= need;
        const sc = cm.ct.bonus * 3.0 + dip.wgt[owner] * 14.0 + (owner === sum.runawayLeader ? 14 : 0)
          + (dip.vendetta[owner] ? 10 : 0) - step.defSum * 1.15 - (canBlitz ? 0 : 8);
        if (sc > bestBSc && canBlitz) {
          bestBSc = sc;
          plannedBreak = { cm, step, need: Math.max(0, need - (S.t[step.f] - 1)) };
        }
      }
    }

    // Check easy continent capture (only if not busy with urgent vendetta/coalition break)
    let plannedTake = null;
    if (!plannedBreak) {
      let bestTSc = 2.0;
      for (const cm of cstats) {
        if (cm.owner === p || cm.enemyCnt > 4) continue;
        // Don't pick a fight with a friend just to take a contested continent
        if (cm.owner >= 0 && dip.wgt[cm.owner] <= -0.4 && !is1v1) continue;
        let entry = -1, entryT = -1;
        for (const f of deployTargets) {
          if (ctx.adj[f].some(w => cm.inSet.has(w) && S.o[w] !== p)) {
            if (S.t[f] > entryT) { entryT = S.t[f]; entry = f; }
          }
        }
        if (entry < 0) continue;
        const need = Math.ceil(cm.enemyTr * 1.2 + cm.enemyCnt + 1);
        if (entryT - 1 + pool < need) continue;
        const sc = cm.ct.bonus * 4.2 - cm.enemyTr * 1.35 - cm.enemyCnt * 1.2 + (cm.owner >= 0 ? dip.wgt[cm.owner] * 5 : 0);
        if (sc > bestTSc) { bestTSc = sc; plannedTake = { cm, entry, need: Math.max(0, need - (entryT - 1)) }; }
      }
    }

    // Deploy for chosen mission
    if (plannedBreak && pool > 0) {
      const give = Math.min(pool, plannedBreak.need + 2);
      if (give > 0) { S.t[plannedBreak.step.f] += give; pool -= give; rec && rec('deploy', plannedBreak.step.f, -1, give); }
    } else if (plannedTake && pool > 0) {
      const give = Math.min(pool, plannedTake.need + 2);
      if (give > 0) { S.t[plannedTake.entry] += give; pool -= give; rec && rec('deploy', plannedTake.entry, -1, give); }
    }

    // Deploy remaining pool onto highest-leverage frontier border (biased toward primaryTarget / vendetta / threatened gate)
    if (pool > 0) {
      const myOwnedGates = new Set();
      for (const cm of cstats) if (cm.owner === p) for (const g of cm.gates) myOwnedGates.add(g);
      let bestSpot = deployTargets[0], bs = -1e9;
      for (const f of deployTargets) {
        let sc = S.t[f] * 0.9;
        if (myOwnedGates.has(f)) {
          const thr = maxAdjEnemy(S, f, p, ctx);
          if (thr > S.t[f] * 0.7) sc += 14 + (thr - S.t[f]) * 0.8;
        }
        for (const w of ctx.adj[f]) {
          const ow = S.o[w];
          if (ow < 0 || ow === p) continue;
          sc += dip.wgt[ow] * 10.0;
          if (dip.vendetta[ow]) sc += 18.0;
          if (ow === dip.coalitionTarget) sc += 14.0;
          if (S.t[w] <= 2) sc += 3.5;
          if (ow === sum.runawayLeader) sc += 6.0;
        }
        if (sc > bs) { bs = sc; bestSpot = f; }
      }
      S.t[bestSpot] += pool;
      rec && rec('deploy', bestSpot, -1, pool);
      pool = 0;
    }

    // Execute planned break
    if (plannedBreak) {
      const { step } = plannedBreak;
      if (step.bridge >= 0) {
        if (S.o[step.f] === p && S.t[step.f] >= 3 && S.o[step.bridge] !== p) {
          const c1 = optimalBlitzCommit(S.t[step.f] - 1, S.t[step.bridge], isCap(step.bridge), bb);
          const r1 = execAttack(S, p, step.f, step.bridge, ctx, opts, deps, smartSplit, deployMid, c1);
          if (r1.wonGame) return;
          if (r1.won && S.o[step.bridge] === p && S.t[step.bridge] >= 3 && S.o[step.w] !== p) {
            const c2 = optimalBlitzCommit(S.t[step.bridge] - 1, S.t[step.w], isCap(step.w), bb);
            const r2 = execAttack(S, p, step.bridge, step.w, ctx, opts, deps, smartSplit, deployMid, c2);
            if (r2.wonGame) return;
          }
        }
      } else if (S.o[step.f] === p && S.t[step.f] >= 3 && S.o[step.w] !== p) {
        const c1 = optimalBlitzCommit(S.t[step.f] - 1, S.t[step.w], isCap(step.w), bb);
        const r1 = execAttack(S, p, step.f, step.w, ctx, opts, deps, smartSplit, deployMid, c1);
        if (r1.wonGame) return;
      }
    }

    // Execute planned continent capture
    if (plannedTake) {
      const cm = plannedTake.cm;
      for (let step = 0; step < 8; step++) {
        let bf = -1, bw = -1, bp = 0.72;
        for (const f of ctx.live) {
          if (S.o[f] !== p || S.t[f] < 3) continue;
          for (const w of ctx.adj[f]) {
            if (!cm.inSet.has(w) || S.o[w] === p) continue;
            const pWin = bbStats(S.t[f] - 1, S.t[w], isCap(w), bb).p;
            if (pWin > bp) { bp = pWin; bf = f; bw = w; }
          }
        }
        if (bf < 0) break;
        const commit = optimalBlitzCommit(S.t[bf] - 1, S.t[bw], isCap(bw), bb);
        const res = execAttack(S, p, bf, bw, ctx, opts, deps, smartSplit, deployMid, commit);
        if (res.wonGame) return;
        if (!res.won) break;
      }
    }

    // 5. Diplomatic attacks & vendetta / bully milking / coalition slow-rolls
    const maxAtks = is1v1 ? 18 : (snowballReady ? 18 : (dip.primaryTarget >= 0 && dip.vendetta[dip.primaryTarget] ? 8 : 4));
    for (let step = 0; step < maxAtks; step++) {
      let bf = -1, bw = -1, bestSc = -1e9;
      for (const f of ctx.live) {
        if (S.o[f] !== p || S.t[f] < 3) continue;
        const a = S.t[f] - 1;
        for (const w of ctx.adj[f]) {
          const ow = S.o[w];
          if (ow < 0 || ow === p) continue;
          const d = S.t[w];
          const isVend = dip.vendetta[ow] === 1;
          // Respect friends unless 1v1 or desperate for a card
          if (!is1v1 && !snowballReady && dip.wgt[ow] <= -0.45 && S.cap) continue;
          const commit = optimalBlitzCommit(a, d, isCap(w), bb);
          const st = bbStats(commit, d, isCap(w), bb);
          const minP = (is1v1 || snowballReady) ? 0.65 : (isVend ? 0.62 : (S.cap ? 0.84 : 0.72));
          if (st.p < minP) continue;
          const expLoss = commit - st.expA;
          // Don't over-bleed unless vendetta, 1v1, or needed card
          if (!is1v1 && !snowballReady && S.cap && !isVend && expLoss > d * 0.85 + 0.6) continue;
          if (!is1v1 && !snowballReady && isVend && expLoss > d * 1.25 + 2.0) continue;

          let sc = (d - expLoss) * 2.2 + st.p * 8.0 + dip.wgt[ow] * 14.0 + (isVend ? 12.0 : 0);
          if (!S.cap && d <= 2) sc += 10.0;
          if (ow === sum.runawayLeader) sc += 6.0;
          // Avoid poking a bully-prickly or peaceful player if we already got our card
          if (S.cap && dip.wgt[ow] <= 0 && !is1v1 && !snowballReady) sc -= 8.0;
          if (sc > bestSc) { bestSc = sc; bf = f; bw = w; }
        }
      }
      if (bf < 0 || (S.cap && !is1v1 && !snowballReady && bestSc < 8.5)) break;
      const commit = optimalBlitzCommit(S.t[bf] - 1, S.t[bw], isCap(bw), bb);
      const res = execAttack(S, p, bf, bw, ctx, opts, deps, smartSplit, deployMid, commit);
      if (res.wonGame) return;
      if (!res.won) break;
    }

    // 6. Slow-roll chipping (Step 4 & Step 5): wear down an enormous wall of a vendetta/coalition/leader target!
    if ((role === 'table' || role === 'grudge' || role === 'bully') && !is1v1) {
      let srF = -1, srW = -1, srSc = 0;
      for (const f of ctx.live) {
        if (S.o[f] !== p || S.t[f] < 9) continue;
        for (const w of ctx.adj[f]) {
          const ow = S.o[w];
          if (ow < 0 || ow === p || S.t[w] < 8) continue;
          const isTarget = dip.vendetta[ow] === 1 || ow === dip.coalitionTarget || (role === 'table' && ow === sum.runawayLeader);
          if (!isTarget) continue;
          // Only slow roll when target stack is too big to blitz cleanly (>0.65 prob)
          if (bbStats(S.t[f] - 1, S.t[w], isCap(w), bb).p >= 0.72) continue;
          const sc = S.t[f] + S.t[w] * 0.5 + dip.wgt[ow] * 10 + (ow === sum.runawayLeader ? 15 : 0);
          if (sc > srSc) { srSc = sc; srF = f; srW = w; }
        }
      }
      if (srF >= 0) {
        const maxRolls = (dip.vendetta[S.o[srW]] || S.o[srW] === sum.runawayLeader) ? 5 : 3;
        const minKeep = Math.max(4, Math.floor(S.t[srF] * 0.55));
        const rr = runSlowRolls(S, p, srF, srW, maxRolls, minKeep, ctx, opts, deps, deployMid);
        if (rr.wonGame) return;
      }
    }

    // 7. Frontier consolidation fortify
    fortifyGeneral(S, p, dip, sum, ctx, opts, deps);
  }

  function fortifySnowballer(S, p, ctx, opts, deps) {
    const ownedConts = getContStats(S, p, ctx).filter(c => c.owner === p);
    const myContTerr = new Set();
    for (const cm of ownedConts) for (const u of cm.ct.m) myContTerr.add(u);
    const myGates = new Set();
    for (const u of myContTerr) if (ctx.adj[u].some(w => !myContTerr.has(w))) myGates.add(u);

    let bf = -1, bt = -1, bmv = 0, bestSc = 0;
    for (const f of ctx.live) {
      if (S.o[f] !== p || S.t[f] < 2) continue;
      const fGate = myGates.has(f);
      const fEnemy = isEnemyBorder(S, f, p, ctx);
      const mv = fGate ? Math.max(0, S.t[f] - Math.max(6, maxAdjEnemy(S, f, p, ctx))) : (S.t[f] - 1);
      if (mv <= 0) continue;
      // BFS over owned territories
      const seen = new Uint8Array(S.o.length);
      seen[f] = 1;
      const q = [f];
      for (let h = 0; h < q.length; h++) {
        const u = q[h];
        for (const v of ctx.adj[u]) {
          if (S.o[v] === p && !seen[v]) { seen[v] = 1; q.push(v); }
        }
      }
      for (let idx = 1; idx < q.length; idx++) {
        const t = q[idx];
        const tGate = myGates.has(t);
        const tEnemy = isEnemyBorder(S, t, p, ctx);
        if (!tGate && !tEnemy) continue;
        let sc = 0;
        if (!fEnemy && tGate) sc = mv * 5 + Math.max(0, maxAdjEnemy(S, t, p, ctx) - S.t[t]) * 1.5;
        else if (!fEnemy && tEnemy) sc = mv * 3.5 + S.t[t] * 0.4;
        else if (!fGate && tGate) sc = mv * 3.0 + Math.max(0, maxAdjEnemy(S, t, p, ctx) - S.t[t]);
        else if (fGate && tGate && S.t[f] > S.t[t] + 6 && maxAdjEnemy(S, t, p, ctx) > S.t[t]) sc = mv * 1.8;
        if (sc > bestSc) { bestSc = sc; bf = f; bt = t; bmv = mv; }
      }
    }
    if (bf >= 0 && bmv > 0) execFortify(S, p, bf, bt, bmv, ctx, opts, deps);
  }

  function fortifyGeneral(S, p, dip, sum, ctx, opts, deps) {
    let bf = -1, bt = -1, bmv = 0, bestSc = 0;
    const cstats = getContStats(S, p, ctx);
    const myGates = new Set();
    for (const cm of cstats) if (cm.owner === p) for (const g of cm.gates) myGates.add(g);

    for (const f of ctx.live) {
      if (S.o[f] !== p || S.t[f] < 2) continue;
      const fEnemy = isEnemyBorder(S, f, p, ctx);
      if (fEnemy && S.t[f] < 4 && !myGates.has(f)) continue;
      const mv = S.t[f] - 1;
      const seen = new Uint8Array(S.o.length);
      seen[f] = 1;
      const q = [f];
      for (let h = 0; h < q.length; h++) {
        const u = q[h];
        for (const v of ctx.adj[u]) {
          if (S.o[v] === p && !seen[v]) { seen[v] = 1; q.push(v); }
        }
      }
      for (let idx = 1; idx < q.length; idx++) {
        const t = q[idx];
        if (!isEnemyBorder(S, t, p, ctx)) continue;
        let tgtBonus = 0;
        for (const w of ctx.adj[t]) {
          const ow = S.o[w];
          if (ow >= 0 && ow !== p) {
            tgtBonus += dip.wgt[ow] * 3.0 + (ow === sum.runawayLeader ? 3.0 : 0);
          }
        }
        let sc = 0;
        if (!fEnemy) sc = mv * 4.5 + S.t[t] * 0.5 + (myGates.has(t) ? 8 : 0) + tgtBonus;
        else if (!myGates.has(f) && (S.t[t] > S.t[f] || myGates.has(t))) {
          sc = mv * 1.4 + (myGates.has(t) ? 6 : 0) + tgtBonus - maxAdjEnemy(S, f, p, ctx) * 0.4;
        }
        if (sc > bestSc) { bestSc = sc; bf = f; bt = t; bmv = mv; }
      }
    }
    if (bf >= 0 && bmv > 0) execFortify(S, p, bf, bt, bmv, ctx, opts, deps);
  }

  BOTS.makeBot('grudge', 'Grudge Bot (Level 1)', 'Grudge', 4, (S, p, ctx, opts, deps) => playDiplomaticBot('grudge', S, p, ctx, opts, deps));
  BOTS.makeBot('bully', 'Bully Bot (Predator)', 'Bully', 4, (S, p, ctx, opts, deps) => playDiplomaticBot('bully', S, p, ctx, opts, deps));
  BOTS.makeBot('table', 'Table Bot (Level 2)', 'Table', 4, (S, p, ctx, opts, deps) => playDiplomaticBot('table', S, p, ctx, opts, deps));
  BOTS.makeBot('snowballer', 'Snowballer (Fortress)', 'Snowball', 4, (S, p, ctx, opts, deps) => playDiplomaticBot('snowballer', S, p, ctx, opts, deps));

  return { playDiplomaticBot };
});
