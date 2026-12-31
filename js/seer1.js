// ================= Seer 1: 1-Turn-Ahead FFA Lookahead Bot =================
// FFA counterpart to Seer 6 Lite (1v1).
//
// Core principles:
//   1. Objective: maximize 1-turn-ahead effective troop share of the board after
//      all remaining alive opponents take their projected turns in turn order
//      (winning = 100% troop share; eliminated = 0%; cards valued fairly in troops).
//   2. Pre-optimized curated macro-moves (pruned BEFORE lookahead):
//      - 100% Win / Table-Sweep Elimination Optimizer (exact order + mid-turn trade)
//      - Take a card & pass (safest/cheapest capture + best frontier deploy)
//      - Cheap expansion / continent setup (cross 3k territory threshold or prep bonus)
//      - Take bonus(es) (optimal minimum-cost capture path & border finish per continent)
//      - Break bonus(es) (optimal minimum-cost route per 1-, 2-, or 3-bonus subset)
//      - Eliminate a player for cards / multi-kill chain (1-2 hop bridge + dead-end ordering)
//      - Positive-EV stack strike / leader pressure (endgame & exposed stacks)
//   3. Frontier-only discipline: only considers deploying and fortifying onto
//      territories adjacent to opponents (never blocked behind own troops).
//   4. Live execution with Blitz Slider (optimalBlitzCommit), smart occupation
//      splits, and real-dice re-sync (mid-turn trades & unexpected roll recovery).
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./ffa.js'), require('./bots.js'));
  } else {
    root.SEER1 = factory(root.FFA, root.FFA_BOTS);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (FFA, BOTS) {
  'use strict';

  const {
    bbStats,
    optimalBlitzCommit,
    execAttack,
    execFortify,
    isEnemyBorder,
    adjEnemyTroops,
    maxAdjEnemy,
    ownTerrs
  } = BOTS;

  // Tunable hyperparameters (validated empirically on WC #8,035 Classic 6p FFA)
  const CFG = {
    BONUS_PERSIST: 2.2,   // extra turns of credit for continents surviving 1 full round
    WIN_SWEEP_P: 0.94,    // auto-execute table sweep above this cumulative BB win prob
    SWEEP_EV_MIN_P: 0.72, // minimum P(win) to consider sweep via Seer-6 EV comparison
    CARD_FIXED_BASE: 2.5, // fair troop value per card in Fixed (avg set ~7.5-8 + owned bonus)
    MIN_PLAN_PROB: 0.58,  // prune macro-plans whose cumulative BB success prob is below this
    MAX_BREAK_SUBSETS: 7, // max pre-optimized 1/2/3-bonus break subsets sent to lookahead
    FORTIFY_TOP_K: 10     // max frontier fortify options evaluated by 1-turn lookahead
  };

  // ==================== FAST STATE & GRAPH HELPERS ====================

  function cloneS(S) {
    return {
      o: Int8Array.from(S.o),
      t: Int16Array.from(S.t),
      c: Int8Array.from(S.c),
      k: S.k,
      cap: S.cap,
      mv: S.mv
    };
  }

  function frontierTerrs(S, p, ctx) {
    const out = [];
    for (const i of ctx.live) {
      if (S.o[i] === p && isEnemyBorder(S, i, p, ctx)) out.push(i);
    }
    return out;
  }

  // All frontier territories of player p reachable via friendly territories from src
  function reachableFrontiers(S, src, p, ctx) {
    const N = S.o.length;
    const seen = new Uint8Array(N);
    seen[src] = 1;
    const q = [src];
    const out = [];
    for (let qi = 0; qi < q.length; qi++) {
      const v = q[qi];
      for (const w of ctx.adj[v]) {
        if (seen[w] || S.o[w] !== p) continue;
        seen[w] = 1;
        q.push(w);
        if (isEnemyBorder(S, w, p, ctx)) out.push(w);
      }
    }
    return out;
  }

  // Precompute continent metadata for a board state (fast O(V))
  function getContMeta(S, p, ctx) {
    const out = [];
    for (let ci = 0; ci < ctx.conts.length; ci++) {
      const ct = ctx.conts[ci];
      if (!ct.m.length || !ct.bonus) continue;
      let owner = -2, mine = 0, enemyCnt = 0, enemyTr = 0, myTr = 0;
      const inSet = new Set(ct.m);
      const gates = [];
      for (const i of ct.m) {
        const o = S.o[i];
        if (o === p) { mine++; myTr += S.t[i]; }
        else if (o >= 0) { enemyCnt++; enemyTr += S.t[i]; }
        if (owner === -2) owner = o;
        else if (owner !== o) owner = -1;
        for (const w of ctx.adj[i]) {
          if (!inSet.has(w)) { gates.push(i); break; }
        }
      }
      out.push({
        idx: ci,
        ct,
        inSet,
        gates,
        gateSet: new Set(gates),
        owner,
        mine,
        enemyCnt,
        enemyTr,
        myTr,
        eff: ct.bonus / Math.max(1, gates.length)
      });
    }
    return out;
  }

  // Set of threatened entrances of continents currently owned by player p
  function ownedThreatGates(S, p, ctx) {
    const gates = new Set();
    for (const ct of ctx.conts) {
      if (!ct.m.length || !ct.bonus) continue;
      let all = true;
      for (const i of ct.m) if (S.o[i] !== p) { all = false; break; }
      if (!all) continue;
      const inSet = new Set(ct.m);
      for (const i of ct.m) {
        if (ctx.adj[i].some(w => !inSet.has(w)) && isEnemyBorder(S, i, p, ctx)) {
          gates.add(i);
        }
      }
    }
    return gates;
  }

  // ==================== FAIR CARD VALUATION & LEAF SCORE ====================

  // Expected next trade value for cards mode
  function expectedTradeVal(cardMode, k) {
    if (cardMode === 'fixed') return 8.0; // smart Fixed player averages ~7.5-8.5 (+2 own bonus)
    if (cardMode === 'expo') return FFA.expoTradeVal(k);
    return FFA.progTradeVal(k);
  }

  // Fair troop-equivalent valuation of a player's cards.
  // For Seer 1 (knownHand provided), inspects the exact hand for ready sets & owned +2 bonus.
  // For opponents (imperfect info, only count known), uses fair expected value.
  function fairCardValue(cardCount, knownHand, S, q, opts, pendingCap) {
    const mode = opts.cards || 'fixed';
    const extraCard = pendingCap ? 1 : 0;

    if (mode === 'fixed') {
      if (knownHand) {
        const n = knownHand.length;
        const bs = FFA.bestSet(knownHand, S, q, 'fixed', S.k);
        let baseVal = 0;
        if (bs) {
          const cs = bs.map(i => knownHand[i]);
          const sv = FFA.setValue(cs, 'fixed', S.k);
          const ownBon = FFA.bonusSpot(cs, S, q) >= 0 ? 2 : 0;
          // If holding only a 4-6 set at 3 cards, still worth ~6.8 in expectation by holding for 4th card
          const setWorth = (n === 3 && sv < 8) ? Math.max(sv + ownBon, 6.8) : (sv + ownBon);
          baseVal = setWorth + (n - 3) * CFG.CARD_FIXED_BASE;
        } else {
          if (n === 0) baseVal = 0;
          else if (n === 1) baseVal = 2.4;
          else if (n === 2) {
            const hasWild = knownHand[0].s === 3 || knownHand[1].s === 3;
            const diffSym = knownHand[0].s !== knownHand[1].s;
            baseVal = hasWild ? 6.0 : (diffSym ? 5.3 : 4.8);
          } else {
            // 3 cards with 2+1 split (no set yet; 4th card almost always makes 8-10)
            baseVal = 7.4;
          }
        }
        return baseVal + extraCard * CFG.CARD_FIXED_BASE;
      }
      // Imperfect-info opponent (or post-steal unknown cards) card count
      const tot = cardCount + extraCard;
      const tbl = [0, 2.4, 5.1, 7.6, 9.8, 12.2];
      return tot < tbl.length ? tbl[tot] : tbl[tbl.length - 1] + (tot - (tbl.length - 1)) * CFG.CARD_FIXED_BASE;
    }

    // Progressive / Exponential cards
    const tv = expectedTradeVal(mode, S.k);
    const tot = cardCount + extraCard;
    if (tot <= 0) return 0;
    if (knownHand) {
      const bs = FFA.bestSet(knownHand, S, q, mode, S.k);
      if (bs) {
        const cs = bs.map(i => knownHand[i]);
        const ownBon = FFA.bonusSpot(cs, S, q) >= 0 ? 2 : 0;
        return tv + ownBon + (knownHand.length - 3 + extraCard) * (tv / 3);
      }
    }
    if (tot >= 4) return tv * 0.95 + (tot - 3) * (tv / 3);
    return tot * (tv / 3);
  }

  // Evaluate Seer 1's effective troop share (0..100) at the start of Seer 1's next turn.
  // Winning = 100, dead = 0.
  function evalTroopShare(S, p, simCards, myKnownHand, earnedCardForKnownHand, ctx, opts) {
    const nP = opts.nPlayers;
    const terrs = new Int16Array(nP);
    const troops = new Int32Array(nP);
    let aliveCnt = 0;
    for (const i of ctx.live) {
      const o = S.o[i];
      if (o >= 0 && o < nP) {
        if (terrs[o] === 0) aliveCnt++;
        terrs[o]++;
        troops[o] += S.t[i];
      }
    }

    if (terrs[p] <= 0) return 0.0;
    if (aliveCnt === 1) return 100.0;
    if (opts.mode === 'dom70') {
      const target = opts.target70 || FFA.dom70Target(ctx.live.length);
      if (terrs[p] >= target) return 100.0;
      for (let q = 0; q < nP; q++) if (q !== p && terrs[q] >= target) return 0.0;
    }
    if (opts.mode === 'caps' && opts.capSet && opts.capSet.size > 0 && (opts.roundIdx || 0) >= 3) {
      let ownAll = true, oppAll = -2;
      for (const k of opts.capSet) {
        if (S.o[k] !== p) ownAll = false;
        if (oppAll === -2) oppAll = S.o[k];
        else if (S.o[k] !== oppAll) oppAll = -1;
      }
      if (ownAll) return 100.0;
      if (oppAll >= 0 && oppAll !== p) return 0.0;
    }

    // Held continent bonuses that survived the entire simulated round
    const heldBon = new Int16Array(nP);
    for (const ct of ctx.conts) {
      if (!ct.m.length || !ct.bonus) continue;
      const first = S.o[ct.m[0]];
      if (first < 0 || first >= nP) continue;
      let all = true;
      for (let j = 1; j < ct.m.length; j++) {
        if (S.o[ct.m[j]] !== first) { all = false; break; }
      }
      if (all) heldBon[first] += ct.bonus;
    }

    const myNextInc = FFA.incomeN(S, p, ctx, opts.capSet);
    const myCardTr = fairCardValue(simCards[p], myKnownHand, S, p, opts, !!myKnownHand && earnedCardForKnownHand);
    const myEff = troops[p] + myNextInc + myCardTr + CFG.BONUS_PERSIST * heldBon[p];

    let totalEff = myEff;
    for (let q = 0; q < nP; q++) {
      if (q === p || terrs[q] <= 0) continue;
      const qCardTr = fairCardValue(simCards[q], null, S, q, opts, false);
      totalEff += troops[q] + qCardTr + CFG.BONUS_PERSIST * heldBon[q];
    }

    return 100.0 * myEff / Math.max(1.0, totalEff);
  }

  // ==================== EXPECTED-OUTCOME SIMULATION PRIMITIVES ====================

  // Apply expected Balanced Blitz attack (using Blitz Slider commit) on simulated state S.
  // Returns { won, prob, lossA, survA }.
  function simExpAttack(S, p, f, w, ctx, isCap, bbBattle, leaveMin) {
    if (S.o[f] !== p || S.t[f] < 2 || S.o[w] === p || S.o[w] < 0) {
      return { won: false, prob: 0, lossA: 0, survA: 0 };
    }
    const maxA = S.t[f] - 1;
    const d = S.t[w];
    const cap = isCap(w);
    const commit = optimalBlitzCommit(maxA, d, cap, bbBattle);
    const reserve = maxA - commit;
    const st = bbStats(commit, d, cap, bbBattle);
    if (st.p >= 0.5) {
      const survCommit = Math.max(1, Math.round(st.expA));
      const totalSurv = survCommit + reserve;
      S.o[w] = p;
      S.cap = 1;
      const fEnemy = isEnemyBorder(S, f, p, ctx);
      const wEnemy = isEnemyBorder(S, w, p, ctx);
      if (leaveMin || (!wEnemy && fEnemy)) {
        // Keep troops on enemy-border f; move only 1 into interior/dead-end w
        S.t[w] = 1;
        S.t[f] = totalSurv;
      } else {
        S.t[f] = 1;
        S.t[w] = totalSurv;
      }
      return { won: true, prob: st.p, lossA: commit - survCommit, survA: totalSurv };
    } else {
      const survD = Math.max(1, Math.round(st.expD));
      S.t[f] = 1 + reserve;
      S.t[w] = survD;
      return { won: false, prob: st.p, lossA: commit, survA: 0 };
    }
  }

  // Apply a failed-roll outcome for risk blending (Seer 6 style P*win + (1-P)*fail)
  function simFailAttack(S, p, f, w, isCap, bbBattle) {
    if (S.o[f] !== p || S.t[f] < 2 || S.o[w] === p || S.o[w] < 0) return;
    const maxA = S.t[f] - 1;
    const d = S.t[w];
    const cap = isCap(w);
    const commit = optimalBlitzCommit(maxA, d, cap, bbBattle);
    const reserve = maxA - commit;
    const st = bbStats(commit, d, cap, bbBattle);
    S.t[f] = 1 + reserve;
    S.t[w] = Math.max(1, Math.round(st.expD || Math.max(1, d * 0.45)));
  }

  // Minimum troops needed on territory f to beat defender d with BB prob >= targetP
  function minDeployForOdds(curTroops, d, cap, targetP, maxDeploy, bbBattle) {
    const baseA = curTroops - 1;
    if (baseA >= 1 && bbStats(baseA, d, cap, bbBattle).p >= targetP) return 0;
    if (baseA + maxDeploy < 1) return 1e9;
    if (bbStats(baseA + maxDeploy, d, cap, bbBattle).p < targetP) return 1e9;
    let lo = 1, hi = maxDeploy;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (bbStats(baseA + mid, d, cap, bbBattle).p >= targetP) hi = mid;
      else lo = mid + 1;
    }
    return lo;
  }

  // Fast frontier fortify applied inside lookahead simulations (opponent turns & quick candidate eval)
  function fastFrontierFortify(S, p, ctx) {
    const gates = ownedThreatGates(S, p, ctx);
    // 1. Unblock largest interior stack >= 2 to best reachable frontier (preferring threatened gates)
    let bigInt = -1, bigT = 1;
    for (const i of ctx.live) {
      if (S.o[i] === p && S.t[i] > bigT && !isEnemyBorder(S, i, p, ctx)) {
        bigT = S.t[i];
        bigInt = i;
      }
    }
    if (bigInt >= 0) {
      const front = reachableFrontiers(S, bigInt, p, ctx);
      if (front.length) {
        let best = front[0], bs = -1e9;
        for (const d of front) {
          let sc = adjEnemyTroops(S, d, p, ctx) * 1.4 - S.t[d] * 0.3;
          if (gates.has(d)) sc += 30 + maxAdjEnemy(S, d, p, ctx) * 2.0;
          if (sc > bs) { bs = sc; best = d; }
        }
        S.t[best] += S.t[bigInt] - 1;
        S.t[bigInt] = 1;
        return [bigInt, best, S.t[best]];
      }
    }
    // 2. If a threatened owned-continent gate is under-defended, pull from a safe non-gate border
    if (gates.size) {
      let bestGate = -1, worstDeficit = 0;
      for (const g of gates) {
        const deficit = maxAdjEnemy(S, g, p, ctx) + 4 - S.t[g];
        if (deficit > worstDeficit) { worstDeficit = deficit; bestGate = g; }
      }
      if (bestGate >= 0) {
        let src = -1, bestMv = 1;
        for (const f of ctx.live) {
          if (S.o[f] !== p || f === bestGate || S.t[f] <= bestMv || gates.has(f)) continue;
          if (FFA.connectedN(S, f, bestGate, p, ctx)) {
            bestMv = S.t[f];
            src = f;
          }
        }
        if (src >= 0 && S.t[src] > 1) {
          const mv = S.t[src] - 1;
          S.t[bestGate] += mv;
          S.t[src] = 1;
          return [src, bestGate, mv];
        }
      }
    }
    return null;
  }

  // ==================== 1-TURN-AHEAD PROJECTED OPPONENT SIMULATOR ====================

  // Fast, realistic FFA opponent turn model for player q inside 1-turn-ahead lookahead.
  // Models what top FFA bots (Reaper, Killbot, D.A.D., Ultimate, AIParam) actually do:
  //   1. Trade cards (forced at 5+, smart at 4 or high-value Prog).
  //   2. Snipe weak eliminations with cards (including Seer 1 if exposed!).
  //   3. Break exposed opponent bonuses (especially Seer 1's or the board leader's!).
  //   4. Complete an easy continent if close & affordable.
  //   5. Otherwise reinforce main frontier/gate, take 1-2 safe attacks for a card, fortify frontier.
  function simOpponentTurn(T, q, simCards, ctx, opts, isCap, bbBattle) {
    const nP = opts.nPlayers;
    let pool = FFA.incomeN(T, q, ctx, opts.capSet);
    // Card trade
    const mode = opts.cards || 'fixed';
    if (simCards[q] >= 5 || simCards[q] >= 4) {
      const tv = expectedTradeVal(mode, T.k);
      pool += Math.round(tv);
      simCards[q] -= 3;
      T.k++;
    }

    const fronts = frontierTerrs(T, q, ctx);
    if (!fronts.length) return;

    // Count players & continents quickly
    const terrs = new Int16Array(nP);
    const troops = new Int32Array(nP);
    let leader = -1, leadScore = -1, aliveCnt = 0;
    for (const i of ctx.live) {
      const o = T.o[i];
      if (o >= 0 && o < nP) {
        if (terrs[o] === 0) aliveCnt++;
        terrs[o]++;
        troops[o] += T.t[i];
      }
    }
    if (aliveCnt <= 1) return;
    for (let u = 0; u < nP; u++) {
      if (terrs[u] <= 0) continue;
      const sc = troops[u] + terrs[u] * 1.5;
      if (sc > leadScore) { leadScore = sc; leader = u; }
    }

    // Priority A: Opportunistic elimination of a weak player with cards (or last opponent)
    let elimDone = false;
    let bestVictim = -1, bestEntry = -1, bestVScore = -1e9;
    for (let v = 0; v < nP; v++) {
      if (v === q || terrs[v] <= 0 || terrs[v] > 5) continue;
      if (aliveCnt > 2 && simCards[v] < 2 && troops[v] > 5) continue;
      let entry = -1, maxAdjT = -1;
      for (const f of fronts) {
        for (const w of ctx.adj[f]) {
          if (T.o[w] === v && T.t[f] > maxAdjT) { maxAdjT = T.t[f]; entry = f; }
        }
      }
      if (entry < 0) continue;
      const avail = T.t[entry] - 1 + pool;
      const need = troops[v] * 1.18 + terrs[v] + 1;
      if (avail >= need) {
        const sc = simCards[v] * 12 + (aliveCnt === 2 ? 100 : 0) - troops[v];
        if (sc > bestVScore) { bestVScore = sc; bestVictim = v; bestEntry = entry; }
      }
    }

    let deployed = false;
    let gotCard = false;

    if (bestVictim >= 0) {
      T.t[bestEntry] += pool;
      pool = 0;
      deployed = true;
      for (let step = 0; step < 8; step++) {
        let bf = -1, bw = -1, bp = 0.55;
        for (const i of ctx.live) {
          if (T.o[i] !== q || T.t[i] < 2) continue;
          for (const w of ctx.adj[i]) {
            if (T.o[w] !== bestVictim) continue;
            const pWin = bbStats(T.t[i] - 1, T.t[w], isCap(w), bbBattle).p;
            if (pWin > bp) { bp = pWin; bf = i; bw = w; }
          }
        }
        if (bf < 0) break;
        const r = simExpAttack(T, q, bf, bw, ctx, isCap, bbBattle, false);
        if (r.won) gotCard = true;
        else break;
      }
      let stillAlive = false;
      for (const i of ctx.live) if (T.o[i] === bestVictim) { stillAlive = true; break; }
      if (!stillAlive) {
        elimDone = true;
        simCards[q] += simCards[bestVictim];
        simCards[bestVictim] = 0;
        if (simCards[q] >= 5) {
          const tv = Math.round(expectedTradeVal(mode, T.k));
          simCards[q] -= 3;
          T.k++;
          let bf = -1, bt = -1;
          for (const i of ctx.live) if (T.o[i] === q && isEnemyBorder(T, i, q, ctx) && T.t[i] > bt) { bt = T.t[i]; bf = i; }
          if (bf >= 0) T.t[bf] += tv;
        }
      }
    }

    // Priority B: Break an exposed rival-held continent (critical so Seer 1 learns to defend its own bonuses!)
    if (!deployed) {
      const cmeta = getContMeta(T, q, ctx);
      let bestBreak = null, bestBSc = 0;
      for (const cm of cmeta) {
        if (cm.owner < 0 || cm.owner === q) continue;
        for (const f of fronts) {
          for (const w of ctx.adj[f]) {
            if (!cm.inSet.has(w)) continue;
            const need = minDeployForOdds(T.t[f], T.t[w], isCap(w), 0.78, pool, bbBattle);
            if (need <= pool) {
              const commit = T.t[f] - 1 + need;
              const st = bbStats(commit, T.t[w], isCap(w), bbBattle);
              const expLoss = commit - st.expA;
              const val = cm.ct.bonus * (cm.owner === leader ? 3.5 : 2.6) - expLoss * 1.15 - need * 0.15;
              if (val > bestBSc) { bestBSc = val; bestBreak = { f, w, need }; }
            }
          }
        }
      }
      if (bestBreak) {
        const useAmt = Math.min(pool, bestBreak.need + 2);
        T.t[bestBreak.f] += useAmt;
        pool -= useAmt;
        if (pool > 0) {
          const gates = ownedThreatGates(T, q, ctx);
          let dst = bestBreak.f;
          if (gates.size) {
            let maxT = -1;
            for (const g of gates) {
              const thr = maxAdjEnemy(T, g, q, ctx) - T.t[g];
              if (thr > maxT) { maxT = thr; dst = g; }
            }
          }
          T.t[dst] += pool;
          pool = 0;
        }
        deployed = true;
        const r = simExpAttack(T, q, bestBreak.f, bestBreak.w, ctx, isCap, bbBattle, true);
        if (r.won) gotCard = true;
      }
    }

    // Priority C: Complete an easy unowned continent (1-3 territories missing & clearly affordable)
    if (!deployed) {
      const cmeta = getContMeta(T, q, ctx);
      let bestCont = null, bestCSc = -1e9;
      for (const cm of cmeta) {
        if (cm.owner === q || cm.enemyCnt > 3) continue;
        let entry = -1, entryT = -1;
        for (const f of fronts) {
          if (ctx.adj[f].some(w => cm.inSet.has(w) && T.o[w] !== q)) {
            if (T.t[f] > entryT) { entryT = T.t[f]; entry = f; }
          }
        }
        if (entry < 0) continue;
        if (entryT - 1 + pool >= cm.enemyTr * 1.25 + cm.enemyCnt + 2) {
          const sc = cm.ct.bonus * 4 - cm.enemyTr * 1.3;
          if (sc > bestCSc) { bestCSc = sc; bestCont = { cm, entry }; }
        }
      }
      if (bestCont) {
        T.t[bestCont.entry] += pool;
        pool = 0;
        deployed = true;
        for (let step = 0; step < 5; step++) {
          let bf = -1, bw = -1, bp = 0.72;
          for (const i of ctx.live) {
            if (T.o[i] !== q || T.t[i] < 2) continue;
            for (const w of ctx.adj[i]) {
              if (!bestCont.cm.inSet.has(w) || T.o[w] === q) continue;
              const pWin = bbStats(T.t[i] - 1, T.t[w], isCap(w), bbBattle).p;
              if (pWin > bp) { bp = pWin; bf = i; bw = w; }
            }
          }
          if (bf < 0) break;
          const r = simExpAttack(T, q, bf, bw, ctx, isCap, bbBattle, false);
          if (r.won) gotCard = true;
          else break;
        }
      }
    }

    // Priority D: Standard frontier deploy (guard threatened gate or strengthen best attack frontier)
    if (!deployed && pool > 0) {
      const gates = ownedThreatGates(T, q, ctx);
      let bestSpot = fronts[0], bestSc = -1e9;
      for (const f of fronts) {
        let sc = T.t[f] * 0.5;
        if (gates.has(f)) sc += 20 + Math.max(0, maxAdjEnemy(T, f, q, ctx) - T.t[f]) * 2.5;
        for (const w of ctx.adj[f]) {
          if (T.o[w] >= 0 && T.o[w] !== q) {
            if (T.t[w] <= 2) sc += 4;
            if (T.o[w] === leader) sc += 2;
          }
        }
        if (sc > bestSc) { bestSc = sc; bestSpot = f; }
      }
      T.t[bestSpot] += pool;
      pool = 0;
    }

    // Take a safe card (or multi-attack push in 2-3p endgames so Seer 1 sees true heads-up pressure!)
    const maxExtra = aliveCnt === 2 ? 10 : (aliveCnt === 3 ? 4 : (elimDone ? 1 : 2));
    for (let step = 0; step < maxExtra; step++) {
      let bf = -1, bw = -1, bestSc = -1e9;
      for (const f of ctx.live) {
        if (T.o[f] !== q || T.t[f] < 3) continue;
        const a = T.t[f] - 1;
        for (const w of ctx.adj[f]) {
          if (T.o[w] < 0 || T.o[w] === q) continue;
          const d = T.t[w];
          const st = bbStats(a, d, isCap(w), bbBattle);
          const minP = aliveCnt === 2 ? 0.68 : (gotCard ? 0.85 : 0.72);
          if (st.p < minP) continue;
          const expLoss = a - st.expA;
          if (gotCard && aliveCnt > 2 && expLoss > d * 0.85 + 0.5) continue;
          if (aliveCnt === 2 && expLoss > d * 1.15 + 1.0) continue;
          const sc = (d - expLoss) * 2.5 + st.p * 10 - d * 0.4 + (T.o[w] === leader ? 2 : 0) + (aliveCnt === 2 && d >= 3 ? d * 0.8 : 0);
          if (sc > bestSc) { bestSc = sc; bf = f; bw = w; }
        }
      }
      if (bf < 0) break;
      const r = simExpAttack(T, q, bf, bw, ctx, isCap, bbBattle, gotCard && aliveCnt > 2);
      if (r.won) gotCard = true;
      else break;
    }

    if (gotCard) simCards[q] = Math.min(9, simCards[q] + 1);
    fastFrontierFortify(T, q, ctx);
  }

  // Simulate 1 full round ahead (every alive opponent in turn order) and return Seer 1's
  // 1-turn-ahead effective troop share (0..100).
  function evaluateOneTurnAhead(S_afterMyTurn, p, myKnownHandAfter, simCardsOverride, ctx, opts, deps) {
    const isCap = deps.isCap || (() => false);
    const bbBattle = deps.bbBattle;
    const nP = opts.nPlayers;

    // Immediate terminal check before opponents move
    const winNow = FFA.checkWinner(S_afterMyTurn, nP, ctx, opts);
    if (winNow) return winNow.winner === p ? 100.0 : 0.0;

    const T = cloneS(S_afterMyTurn);
    const simCards = new Int8Array(nP);
    if (simCardsOverride) {
      for (let q = 0; q < nP; q++) simCards[q] = simCardsOverride[q];
    } else {
      for (let q = 0; q < nP; q++) {
        simCards[q] = opts.hands && opts.hands[q] ? opts.hands[q].length : (T.c[q] || 0);
      }
      if (myKnownHandAfter) simCards[p] = myKnownHandAfter.length;
    }
    const earnedCap = !!T.cap;
    if (earnedCap) simCards[p] = Math.min(9, simCards[p] + 1);
    T.cap = 0;

    for (let step = 1; step < nP; step++) {
      const q = (p + step) % nP;
      if (!FFA.isAlive(T, q, ctx)) continue;
      simOpponentTurn(T, q, simCards, ctx, opts, isCap, bbBattle);
      if (!FFA.isAlive(T, p, ctx)) return 0.0;
      const wq = FFA.checkWinner(T, nP, ctx, opts);
      if (wq) return wq.winner === p ? 100.0 : 0.0;
    }

    return evalTroopShare(T, p, simCards, myKnownHandAfter, earnedCap, ctx, opts);
  }

  // ==================== MATHEMATICAL SUB-OPTIMIZERS (PRUNE BEFORE LOOKAHEAD) ====================

  // Choose the single best frontier territory to absorb leftover deploy troops
  function bestLeftoverFrontier(S, p, ctx, preferSet) {
    const fronts = frontierTerrs(S, p, ctx);
    if (!fronts.length) return ownTerrs(S, p, ctx)[0] ?? -1;
    const gates = ownedThreatGates(S, p, ctx);
    let best = fronts[0], bs = -1e9;
    for (const f of fronts) {
      let sc = Math.min(S.t[f], 25) * 0.4;
      if (gates.has(f)) sc += 35 + Math.max(0, maxAdjEnemy(S, f, p, ctx) + 3 - S.t[f]) * 3.0;
      if (preferSet && preferSet.has(f)) sc += 15;
      for (const w of ctx.adj[f]) if (S.o[w] >= 0 && S.o[w] !== p && S.t[w] <= 2) sc += 2;
      if (sc > bs) { bs = sc; best = f; }
    }
    return best;
  }

  // 1. Optimal Break-Single-Continent Solver (Dijkstra shortest troop-cost path up to 4 hops)
  function optimizeBreakSingle(S, p, cm, pool, ctx, isCap, bbBattle) {
    const N = S.o.length;
    const bestCost = new Float64Array(N).fill(1e9);
    const parent = new Int16Array(N).fill(-1);
    const hops = new Int8Array(N).fill(99);
    const pq = [];

    for (const f of ctx.live) {
      if (S.o[f] === p && isEnemyBorder(S, f, p, ctx)) {
        bestCost[f] = 0;
        hops[f] = 0;
        pq.push(f);
      }
    }

    while (pq.length) {
      let bi = 0;
      for (let i = 1; i < pq.length; i++) if (bestCost[pq[i]] < bestCost[pq[bi]]) bi = i;
      const v = pq[bi];
      pq[bi] = pq[pq.length - 1];
      pq.pop();

      if (hops[v] >= 4) continue;
      if (cm.inSet.has(v) && S.o[v] !== p) continue;

      for (const w of ctx.adj[v]) {
        if (S.o[w] < 0 || S.o[w] === p) continue;
        const stepCost = S.t[w] * 1.15 + 1.2 + (isCap(w) ? S.t[w] * 0.6 : 0);
        const nc = bestCost[v] + stepCost;
        if (nc < bestCost[w]) {
          bestCost[w] = nc;
          parent[w] = v;
          hops[w] = hops[v] + 1;
          pq.push(w);
        }
      }
    }

    let bestPlan = null;
    for (const target of cm.ct.m) {
      if (S.o[target] === p || bestCost[target] >= 1e8) continue;
      const path = [];
      let cur = target;
      while (cur >= 0) { path.push(cur); cur = parent[cur]; }
      path.reverse();
      const entry = path[0];
      if (S.o[entry] !== p) continue;

      const simPath = dep => {
        let curT = S.t[entry] + dep;
        let prob = 1.0, loss = 0;
        for (let k = 1; k < path.length; k++) {
          const w = path[k];
          const a = curT - 1;
          if (a < 1) return { ok: false, prob: 0, loss: 1e9 };
          const d = S.t[w];
          const commit = optimalBlitzCommit(a, d, isCap(w), bbBattle);
          const st = bbStats(commit, d, isCap(w), bbBattle);
          prob *= st.p;
          if (prob < 0.76) return { ok: false, prob, loss: 1e9 };
          const surv = Math.max(1, Math.round(st.expA)) + (a - commit);
          loss += commit - Math.max(1, Math.round(st.expA));
          curT = surv;
        }
        return { ok: true, prob, loss, endT: curT };
      };

      const maxCheck = simPath(pool);
      if (!maxCheck.ok) continue;
      let lo = 0, hi = pool;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (simPath(mid).ok) hi = mid;
        else lo = mid + 1;
      }
      const res = simPath(lo);
      const totalScore = -(lo * 0.4 + res.loss * 1.4 + path.length * 0.3) + res.prob * 4;
      if (!bestPlan || totalScore > bestPlan.optScore) {
        bestPlan = {
          contIdx: cm.idx,
          contBonus: cm.ct.bonus,
          owner: cm.owner,
          entry,
          path,
          minDeploy: lo,
          expLoss: res.loss,
          prob: res.prob,
          optScore: totalScore
        };
      }
    }
    return bestPlan;
  }

  // 2. Optimal Take-Single-Continent Solver (orders captures so stack finishes on an external gate,
  //    and protects existing owned continent gates when leftover deploy is available!)
  function optimizeTakeContinent(S, p, cm, pool, existingGates, ctx, isCap, bbBattle) {
    if (cm.owner === p || cm.enemyCnt === 0 || cm.enemyCnt > 9) return null;

    const entries = [];
    for (const i of ctx.live) {
      if (S.o[i] !== p) continue;
      if (ctx.adj[i].some(w => cm.inSet.has(w) && S.o[w] !== p)) entries.push(i);
    }
    if (!entries.length) return null;

    let maxAvail = pool;
    for (const e of entries) maxAvail += Math.max(0, S.t[e] - 1);
    if (maxAvail < cm.enemyTr * 0.95 + cm.enemyCnt) return null;

    const runOrder = deploys => {
      const T = cloneS(S);
      for (const [spot, amt] of deploys) T.t[spot] += amt;
      const attacks = [];
      let prob = 1.0;
      let totalLoss = 0;

      for (let step = 0; step < cm.enemyCnt + 2; step++) {
        let rem = 0;
        for (const u of cm.ct.m) if (T.o[u] !== p) rem++;
        if (rem === 0) break;

        let bf = -1, bw = -1, bSc = -1e9, bMin = false;
        for (const f of ctx.live) {
          if (T.o[f] !== p || T.t[f] < 2) continue;
          const a = T.t[f] - 1;
          for (const w of ctx.adj[f]) {
            if (!cm.inSet.has(w) || T.o[w] === p) continue;
            const d = T.t[w];
            const st = bbStats(a, d, isCap(w), bbBattle);
            if (st.p < 0.65) continue;
            let unownedDeg = 0;
            for (const z of ctx.adj[w]) if (cm.inSet.has(z) && T.o[z] !== p) unownedDeg++;
            const isGate = cm.gateSet.has(w);
            let fHasOtherCm = false;
            for (const z of ctx.adj[f]) if (z !== w && cm.inSet.has(z) && T.o[z] !== p) { fHasOtherCm = true; break; }
            const wantLeaveMin = (unownedDeg === 0 && fHasOtherCm);
            let sc = st.p * 40 + (a - d) * 0.5;
            if (rem > 1 && isGate && unownedDeg > 0) sc -= 8;
            if (unownedDeg === 0 && rem > 1) sc += 14;
            if (rem === 1 && isGate) sc += 15;
            if (sc > bSc) { bSc = sc; bf = f; bw = w; bMin = wantLeaveMin; }
          }
        }
        if (bf < 0) return null;
        const r = simExpAttack(T, p, bf, bw, ctx, isCap, bbBattle, bMin);
        if (!r.won) return null;
        prob *= r.prob;
        if (prob < CFG.MIN_PLAN_PROB) return null;
        totalLoss += r.lossA;
        attacks.push([bf, bw, bMin]);
      }

      for (const u of cm.ct.m) if (T.o[u] !== p) return null;
      let minGateGuard = 999;
      for (const g of cm.gates) {
        if (isEnemyBorder(T, g, p, ctx)) {
          const margin = T.t[g] - maxAdjEnemy(T, g, p, ctx);
          if (margin < minGateGuard) minGateGuard = margin;
        }
      }
      if (minGateGuard === 999) minGateGuard = 10;
      return { T, attacks, prob, totalLoss, minGateGuard };
    };

    const rankedEntries = entries.slice().sort((a, b) => S.t[b] - S.t[a]).slice(0, 3);
    let bestPlan = null;

    // Identify most threatened existing owned-continent gate outside cm (if any)
    let urgentOtherGate = -1, urgentDeficit = 0;
    if (existingGates && existingGates.size) {
      for (const g of existingGates) {
        if (cm.inSet.has(g)) continue;
        const def = maxAdjEnemy(S, g, p, ctx) + 3 - S.t[g];
        if (def > urgentDeficit) { urgentDeficit = def; urgentOtherGate = g; }
      }
    }

    for (const entry of rankedEntries) {
      const fullRes = runOrder([[entry, pool]]);
      if (!fullRes) continue;
      let lo = 0, hi = pool;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        const r = runOrder([[entry, mid]]);
        if (r && r.prob >= 0.80) hi = mid;
        else lo = mid + 1;
      }
      const minDeploy = lo;

      // Option A: all pool on entry (leaves big stack on new continent's gate)
      let chosenDeploys = pool > 0 ? [[entry, pool]] : [];
      let chosenRes = fullRes;
      let score = fullRes.prob * 20 - fullRes.totalLoss * 1.3 + Math.min(fullRes.minGateGuard, 15) * 0.8;

      // Option B: if we have an urgent threatened existing continent gate & spare pool, split deploy to guard it!
      if (urgentOtherGate >= 0 && urgentOtherGate !== entry && pool - minDeploy >= 3) {
        const giveGate = Math.min(pool - minDeploy, Math.max(2, Math.ceil(urgentDeficit)));
        const giveEntry = pool - giveGate;
        const splitDeps = [[entry, giveEntry], [urgentOtherGate, giveGate]].filter(x => x[1] > 0);
        const splitRes = runOrder(splitDeps);
        if (splitRes && splitRes.prob >= 0.80) {
          const splitSc = splitRes.prob * 20 - splitRes.totalLoss * 1.3 + Math.min(splitRes.minGateGuard, 15) * 0.8 + giveGate * 0.9;
          if (splitSc > score) {
            score = splitSc;
            chosenDeploys = splitDeps;
            chosenRes = splitRes;
          }
        }
      }

      if (!bestPlan || score > bestPlan.optScore) {
        bestPlan = {
          tag: 'TAKE_' + cm.ct.name,
          contIdx: cm.idx,
          contBonus: cm.ct.bonus,
          deploys: chosenDeploys,
          minDeploy,
          entry,
          attacks: chosenRes.attacks,
          prob: chosenRes.prob,
          expLoss: chosenRes.totalLoss,
          optScore: score
        };
      }
    }

    // Also try a 2-entry split if continent was unreachable from 1 entry (e.g. 2 disconnected pockets in Africa/NA)
    if (!bestPlan && rankedEntries.length >= 2 && pool >= 4) {
      const e1 = rankedEntries[0], e2 = rankedEntries[1];
      const half = Math.ceil(pool * 0.5);
      const splitDeps = [[e1, half], [e2, pool - half]];
      const res = runOrder(splitDeps);
      if (res) {
        bestPlan = {
          tag: 'TAKE2_' + cm.ct.name,
          contIdx: cm.idx,
          contBonus: cm.ct.bonus,
          deploys: splitDeps,
          minDeploy: pool,
          entry: e1,
          attacks: res.attacks,
          prob: res.prob,
          expLoss: res.totalLoss,
          optScore: res.prob * 20 - res.totalLoss * 1.3
        };
      }
    }

    return bestPlan;
  }

  // 3. Optimal Single-Player Elimination Solver (handles disconnected pockets + up to 2-hop Dijkstra bridges + dead-end ordering!)
  function optimizeElimPlayer(S, p, victim, pool, ctx, opts, isCap, bbBattle) {
    const vNodes = [];
    let vTroops = 0;
    for (const i of ctx.live) {
      if (S.o[i] === victim) { vNodes.push(i); vTroops += S.t[i]; }
    }
    if (!vNodes.length || vNodes.length > 12) return null;

    const vCards = opts.hands && opts.hands[victim] ? opts.hands[victim].length : (S.c[victim] || 0);

    // Find connected components (pockets) of victim's territories
    const pockets = [];
    const seen = new Uint8Array(S.o.length);
    for (const u of vNodes) {
      if (seen[u]) continue;
      const nodes = [];
      let tr = 0;
      const q = [u];
      seen[u] = 1;
      for (let qi = 0; qi < q.length; qi++) {
        const v = q[qi];
        nodes.push(v);
        tr += S.t[v];
        for (const w of ctx.adj[v]) {
          if (!seen[w] && S.o[w] === victim) { seen[w] = 1; q.push(w); }
        }
      }
      pockets.push({ nodes, set: new Set(nodes), troops: tr });
    }

    // For each pocket, find cheapest path (0, 1, or 2 bridge hops!) from any of our frontiers
    const N = S.o.length;
    const pocketEntries = [];
    for (const pk of pockets) {
      const dist = new Float64Array(N).fill(1e9);
      const parent = new Int16Array(N).fill(-1);
      const hops = new Int8Array(N).fill(99);
      const pq = [];
      for (const f of ctx.live) {
        if (S.o[f] === p && isEnemyBorder(S, f, p, ctx)) {
          dist[f] = -Math.min(S.t[f] - 1, 15) * 0.5; // slight preference for starting from existing stacks
          hops[f] = 0;
          pq.push(f);
        }
      }
      while (pq.length) {
        let bi = 0;
        for (let i = 1; i < pq.length; i++) if (dist[pq[i]] < dist[pq[bi]]) bi = i;
        const v = pq[bi];
        pq[bi] = pq[pq.length - 1];
        pq.pop();
        if (hops[v] >= 3) continue; // at most 2 bridge hops + 1 entry hop into pocket
        if (pk.set.has(v)) continue;
        for (const w of ctx.adj[v]) {
          if (S.o[w] < 0 || S.o[w] === p) continue;
          const stepC = pk.set.has(w) ? 0.1 : (S.t[w] * 1.25 + 1.5);
          const nc = dist[v] + stepC;
          if (nc < dist[w]) {
            dist[w] = nc;
            parent[w] = v;
            hops[w] = hops[v] + 1;
            pq.push(w);
          }
        }
      }

      let bestTarget = -1, bestBridgeCost = 1e9, bestBridges = [], bestEntry = -1;
      for (const u of pk.nodes) {
        if (dist[u] >= 1e8) continue;
        const path = [];
        let cur = u;
        while (cur >= 0) { path.push(cur); cur = parent[cur]; }
        path.reverse();
        const entry = path[0];
        if (S.o[entry] !== p) continue;
        const bridges = path.slice(1, path.length - 1);
        let bridgeTr = 0;
        for (const b of bridges) bridgeTr += S.t[b] + 1;
        const need = Math.max(0, (bridgeTr + pk.troops) * 1.22 + pk.nodes.length + bridges.length + 1 - (S.t[entry] - 1));
        if (need < bestBridgeCost) {
          bestBridgeCost = need;
          bestTarget = u;
          bestEntry = entry;
          bestBridges = bridges;
        }
      }
      if (bestTarget < 0) return null; // unreachable pocket
      pocketEntries.push({ pk, entry: bestEntry, bridges: bestBridges, estNeed: Math.ceil(bestBridgeCost) });
    }

    let sumNeed = 0;
    for (const pe of pocketEntries) sumNeed += pe.estNeed;
    if (sumNeed > pool + 5) return null;

    // Distribute deploy across pocket entries, putting surplus on biggest-need entry
    const sortedPE = pocketEntries.slice().sort((a, b) => b.estNeed - a.estNeed);
    const alloc = new Map();
    let remPool = pool;
    for (const pe of sortedPE) {
      const give = Math.min(remPool, pe.estNeed);
      if (give > 0) {
        alloc.set(pe.entry, (alloc.get(pe.entry) || 0) + give);
        remPool -= give;
      }
    }
    if (remPool > 0) {
      const mainE = sortedPE[0].entry;
      alloc.set(mainE, (alloc.get(mainE) || 0) + remPool);
    }
    const deploys = [];
    for (const [spot, amt] of alloc.entries()) if (amt > 0) deploys.push([spot, amt]);

    // Simulate bridges + clearing all victim pockets
    const T = cloneS(S);
    for (const [spot, amt] of deploys) T.t[spot] += amt;
    const attacks = [];
    let prob = 1.0, totalLoss = 0;

    for (const pe of pocketEntries) {
      let prev = pe.entry;
      for (const b of pe.bridges) {
        if (T.o[b] !== p) {
          const r = simExpAttack(T, p, prev, b, ctx, isCap, bbBattle, false);
          if (!r.won) return null;
          prob *= r.prob;
          if (prob < CFG.MIN_PLAN_PROB) return null;
          totalLoss += r.lossA;
          attacks.push([prev, b, false]);
        }
        prev = b;
      }
    }

    for (let step = 0; step < vNodes.length + 3; step++) {
      let rem = 0;
      for (const u of vNodes) if (T.o[u] === victim) rem++;
      if (rem === 0) break;

      let bf = -1, bw = -1, bSc = -1e9, bMin = false;
      for (const f of ctx.live) {
        if (T.o[f] !== p || T.t[f] < 2) continue;
        const a = T.t[f] - 1;
        for (const w of ctx.adj[f]) {
          if (T.o[w] !== victim) continue;
          const d = T.t[w];
          const st = bbStats(a, d, isCap(w), bbBattle);
          if (st.p < 0.60) continue;
          let vDeg = 0;
          for (const z of ctx.adj[w]) if (T.o[z] === victim) vDeg++;
          let fHasOtherV = false;
          for (const z of ctx.adj[f]) if (z !== w && T.o[z] === victim) { fHasOtherV = true; break; }
          const wantMin = (vDeg === 0 && fHasOtherV);
          const sc = st.p * 50 + (a - d) * 0.6 + (vDeg === 0 ? 18 : -vDeg * 2);
          if (sc > bSc) { bSc = sc; bf = f; bw = w; bMin = wantMin; }
        }
      }
      if (bf < 0) return null;
      const r = simExpAttack(T, p, bf, bw, ctx, isCap, bbBattle, bMin);
      if (!r.won) return null;
      prob *= r.prob;
      if (prob < CFG.MIN_PLAN_PROB) return null;
      totalLoss += r.lossA;
      attacks.push([bf, bw, bMin]);
    }

    for (const u of vNodes) if (T.o[u] === victim) return null;

    return {
      tag: 'ELIM_P' + victim,
      victim,
      vCards,
      deploys,
      attacks,
      prob,
      expLoss: totalLoss
    };
  }

  // ==================== 100% WIN / TABLE-SWEEP ELIMINATION OPTIMIZER ====================

  function findWinningSweep(S, p, pool, ctx, opts, deps) {
    const isCap = deps.isCap || (() => false);
    const bbBattle = deps.bbBattle;
    const nP = opts.nPlayers;

    let myTr = 0, enTr = 0, myTerr = 0, enTerr = 0;
    const aliveOpps = [];
    const oppTerr = new Int16Array(nP);
    const oppTr = new Int32Array(nP);
    for (const i of ctx.live) {
      const o = S.o[i];
      if (o === p) { myTr += S.t[i]; myTerr++; }
      else if (o >= 0) {
        if (oppTerr[o] === 0) aliveOpps.push(o);
        oppTerr[o]++;
        oppTr[o] += S.t[i];
        enTr += S.t[i];
        enTerr++;
      }
    }
    if (!aliveOpps.length) return null;

    const myCards = opts.hands && opts.hands[p] ? opts.hands[p].length : (S.c[p] || 0);
    let totalOppCards = 0;
    for (const q of aliveOpps) totalOppCards += opts.hands && opts.hands[q] ? opts.hands[q].length : (S.c[q] || 0);
    const maxPotentialTrade = Math.floor((myCards + totalOppCards) / 3) * expectedTradeVal(opts.cards || 'fixed', S.k);
    const myMovable = myTr - myTerr + pool + maxPotentialTrade;

    if (opts.mode === 'dom70') {
      const needTerr = Math.max(0, (opts.target70 || FFA.dom70Target(ctx.live.length)) - myTerr);
      if (myMovable < needTerr * 1.4) return null;
    } else {
      if (myMovable < enTr * 0.92 + enTerr * 0.65) return null;
    }

    const orders = [
      aliveOpps.slice().sort((a, b) => {
        const ca = opts.hands && opts.hands[a] ? opts.hands[a].length : (S.c[a] || 0);
        const cb = opts.hands && opts.hands[b] ? opts.hands[b].length : (S.c[b] || 0);
        return (cb * 6 - oppTr[b]) - (ca * 6 - oppTr[a]);
      }),
      aliveOpps.slice().sort((a, b) => oppTr[a] - oppTr[b]),
      null
    ];
    if (aliveOpps.length <= 3 && aliveOpps.length >= 2) {
      orders.push(aliveOpps.slice().sort((a, b) => oppTr[b] - oppTr[a]));
    }

    const fronts = frontierTerrs(S, p, ctx);
    if (!fronts.length) return null;
    const topFronts = fronts.slice().sort((a, b) => {
      const sa = S.t[a] * 2 + ctx.adj[a].length;
      const sb = S.t[b] * 2 + ctx.adj[b].length;
      return sb - sa;
    }).slice(0, 4);

    const trySweep = (order, primarySpot) => {
      const T = cloneS(S);
      const simCards = new Int8Array(nP);
      for (let q = 0; q < nP; q++) simCards[q] = opts.hands && opts.hands[q] ? opts.hands[q].length : (T.c[q] || 0);

      const deploys = [[primarySpot, pool]];
      T.t[primarySpot] += pool;

      const attacks = [];
      let cumProb = 1.0;
      let orderIdx = 0;

      for (let step = 0; step < 65; step++) {
        const win = FFA.checkWinner(T, nP, ctx, opts);
        if (win && win.winner === p) {
          return { won: true, cumProb, deploys, attacks, simAfter: T };
        }

        while (order && orderIdx < order.length && !FFA.isAlive(T, order[orderIdx], ctx)) orderIdx++;
        const focusVictim = (order && orderIdx < order.length) ? order[orderIdx] : -1;

        let bf = -1, bw = -1, bSc = -1e9, bMin = false;
        for (const f of ctx.live) {
          if (T.o[f] !== p || T.t[f] < 2) continue;
          const a = T.t[f] - 1;
          for (const w of ctx.adj[f]) {
            const ow = T.o[w];
            if (ow < 0 || ow === p) continue;
            const d = T.t[w];
            const commit = optimalBlitzCommit(a, d, isCap(w), bbBattle);
            const st = bbStats(commit, d, isCap(w), bbBattle);
            if (st.p < 0.60) continue;

            let wEnemyDeg = 0, fOtherEnemy = 0;
            for (const z of ctx.adj[w]) if (T.o[z] >= 0 && T.o[z] !== p) wEnemyDeg++;
            for (const z of ctx.adj[f]) if (z !== w && T.o[z] >= 0 && T.o[z] !== p) fOtherEnemy++;
            const wantMin = (wEnemyDeg === 0 && fOtherEnemy > 0);

            let sc = st.p * 60 + (a - d) * 0.4;
            if (ow === focusVictim) sc += 35;
            if (wEnemyDeg === 0) sc += 22;
            else if (wEnemyDeg === 1) sc += 6;
            if (opts.mode === 'dom70') sc -= d * 2.5;
            if (sc > bSc) { bSc = sc; bf = f; bw = w; bMin = wantMin; }
          }
        }
        if (bf < 0) break;

        const targetOwner = T.o[bw];
        const maxA = T.t[bf] - 1;
        const d = T.t[bw];
        const commit = optimalBlitzCommit(maxA, d, isCap(bw), bbBattle);
        const reserve = maxA - commit;
        const st = bbStats(commit, d, isCap(bw), bbBattle);
        cumProb *= st.p;
        if (cumProb < CFG.SWEEP_EV_MIN_P) return null;

        const consSurv = Math.max(1, Math.floor(st.expA * 0.65 + (st.riskyWon ? st.riskyA : st.expA * 0.75) * 0.35));
        const totalSurv = consSurv + reserve;
        T.o[bw] = p;
        T.cap = 1;
        if (bMin) {
          T.t[bw] = 1;
          T.t[bf] = totalSurv;
        } else {
          T.t[bf] = 1;
          T.t[bw] = totalSurv;
        }
        attacks.push([bf, bw, bMin]);

        if (!FFA.isAlive(T, targetOwner, ctx)) {
          simCards[p] += simCards[targetOwner];
          simCards[targetOwner] = 0;
          while (simCards[p] >= 5) {
            const tv = Math.round(expectedTradeVal(opts.cards || 'fixed', T.k));
            simCards[p] -= 3;
            T.k++;
            let drop = bw;
            if (!isEnemyBorder(T, drop, p, ctx)) {
              let bestT = -1;
              for (const i of ctx.live) if (T.o[i] === p && isEnemyBorder(T, i, p, ctx) && T.t[i] > bestT) { bestT = T.t[i]; drop = i; }
            }
            T.t[drop] += tv;
          }
        }
      }
      return null;
    };

    let bestSweep = null;
    for (const spot of topFronts) {
      for (const ord of orders) {
        const res = trySweep(ord, spot);
        if (res && res.won) {
          if (!bestSweep || res.cumProb > bestSweep.cumProb || (res.cumProb === bestSweep.cumProb && res.attacks.length < bestSweep.attacks.length)) {
            bestSweep = res;
          }
          if (bestSweep.cumProb >= 0.995) return bestSweep;
        }
      }
    }
    return bestSweep;
  }

  // ==================== CURATED MACRO-MOVE GENERATOR (PRUNED BEFORE LOOKAHEAD) ====================

  // Simulate executing a curated plan on a clone of S -> returns { simWin, simFail, prob, handAfter, simCardsAfter }
  function simulatePlan(S, p, plan, ctx, opts, isCap, bbBattle, myHand) {
    const T = cloneS(S);
    for (const [spot, amt] of plan.deploys) {
      if (spot >= 0 && amt > 0 && T.o[spot] === p) T.t[spot] += amt;
    }

    let prob = 1.0;
    let worstStepIdx = -1, worstStepP = 2.0;
    const stepStates = [];

    const simCards = new Int8Array(opts.nPlayers);
    for (let q = 0; q < opts.nPlayers; q++) {
      simCards[q] = opts.hands && opts.hands[q] ? opts.hands[q].length : (T.c[q] || 0);
    }
    if (myHand) simCards[p] = myHand.length;
    let myExtraStolenCards = 0;

    for (let idx = 0; idx < plan.attacks.length; idx++) {
      const [f, w, leaveMin] = plan.attacks[idx];
      if (T.o[f] !== p || T.t[f] < 2 || T.o[w] < 0 || T.o[w] === p) break;
      const beforeFail = cloneS(T);
      const targetOwner = T.o[w];
      const r = simExpAttack(T, p, f, w, ctx, isCap, bbBattle, leaveMin);
      if (r.prob < worstStepP) {
        worstStepP = r.prob;
        worstStepIdx = idx;
      }
      stepStates.push({ before: beforeFail, f, w, prob: r.prob });
      prob *= r.prob;
      if (!r.won) break;

      // Handle elimination, card theft, and immediate mid-turn forced trade (5+ cards)!
      if (targetOwner >= 0 && !FFA.isAlive(T, targetOwner, ctx)) {
        const stolen = simCards[targetOwner];
        simCards[p] += stolen;
        myExtraStolenCards += stolen;
        simCards[targetOwner] = 0;
        let midTraded = false;
        while (simCards[p] >= 5) {
          const tv = Math.round(expectedTradeVal(opts.cards || 'fixed', T.k));
          simCards[p] -= 3;
          myExtraStolenCards -= 3;
          T.k++;
          midTraded = true;
          const drop = bestLeftoverFrontier(T, p, ctx, null);
          if (drop >= 0) T.t[drop] += tv;
        }
        // If a mid-turn trade dropped fresh troops, greedily simulate up to 2 high-odds follow-ups
        // (e.g., finishing a 2nd weak victim or popping a rival bonus) so Seer 1 values trade cascades!
        if (midTraded) {
          for (let fstep = 0; fstep < 2; fstep++) {
            let bf = -1, bw = -1, bSw = 0.5;
            for (const u of ctx.live) {
              if (T.o[u] !== p || T.t[u] < 4) continue;
              const a = T.t[u] - 1;
              for (const z of ctx.adj[u]) {
                if (T.o[z] < 0 || T.o[z] === p) continue;
                const d = T.t[z];
                const commit = optimalBlitzCommit(a, d, isCap(z), bbBattle);
                const st = bbStats(commit, d, isCap(z), bbBattle);
                if (st.p < 0.85) continue;
                const sw = d - (commit - st.expA);
                if (sw > bSw) { bSw = sw; bf = u; bw = z; }
              }
            }
            if (bf < 0) break;
            const tOwn2 = T.o[bw];
            const r2 = simExpAttack(T, p, bf, bw, ctx, isCap, bbBattle, false);
            if (!r2.won) break;
            if (tOwn2 >= 0 && !FFA.isAlive(T, tOwn2, ctx)) {
              simCards[p] += simCards[tOwn2];
              myExtraStolenCards += simCards[tOwn2];
              simCards[tOwn2] = 0;
            }
          }
        }
      }
    }

    fastFrontierFortify(T, p, ctx);

    let Tfail = null;
    if (prob < 0.96 && worstStepIdx >= 0) {
      const st = stepStates[worstStepIdx];
      Tfail = st.before;
      simFailAttack(Tfail, p, st.f, st.w, isCap, bbBattle);
      fastFrontierFortify(Tfail, p, ctx);
    }

    // If cards changed via steals/trades, knownHand no longer matches simCards[p], so pass null to use exact simCards[p]
    const handAfter = (myHand && myExtraStolenCards === 0) ? myHand : null;
    return { simWin: T, simFail: Tfail, prob, handAfter, simCardsAfter: simCards };
  }

  // Generate the curated, pre-optimized list of FFA macro-moves before running lookahead
  function generateCuratedPlans(S, p, pool, ctx, opts, deps) {
    const isCap = deps.isCap || (() => false);
    const bbBattle = deps.bbBattle;
    const fronts = frontierTerrs(S, p, ctx);
    if (!fronts.length) return [];

    const cmeta = getContMeta(S, p, ctx);
    const gates = ownedThreatGates(S, p, ctx);
    const plans = [];

    let aliveCnt = 0;
    for (let q = 0; q < opts.nPlayers; q++) if (FFA.isAlive(S, q, ctx)) aliveCnt++;

    const defSpot = bestLeftoverFrontier(S, p, ctx, gates);

    let offSpot = fronts[0], offSc = -1e9;
    for (const f of fronts) {
      let sc = S.t[f] * 1.4;
      for (const w of ctx.adj[f]) {
        if (S.o[w] >= 0 && S.o[w] !== p) sc += (S.t[w] <= 2 ? 4 : 1);
      }
      if (sc > offSc) { offSc = sc; offSpot = f; }
    }

    // ---- MACRO 1: PASS_DEFEND ----
    plans.push({
      tag: 'PASS_DEFEND',
      deploys: pool > 0 ? [[defSpot, pool]] : [],
      attacks: []
    });

    // ---- MACRO 2: TAKE_CARD_AND_PASS (pre-optimized cheapest/safest single capture!) ----
    let bestCardAtk = null, bestCardSc = -1e9;
    let bestCardFromOff = null, bestOffSc = -1e9;
    for (const f of fronts) {
      const fIsGate = gates.has(f);
      for (const w of ctx.adj[f]) {
        if (S.o[w] < 0 || S.o[w] === p) continue;
        const d = S.t[w];
        const need = minDeployForOdds(S.t[f], d, isCap(w), 0.92, pool, bbBattle);
        if (need > pool) continue;
        const a = S.t[f] - 1 + need;
        const commit = optimalBlitzCommit(a, d, isCap(w), bbBattle);
        const st = bbStats(commit, d, isCap(w), bbBattle);
        const expLoss = commit - st.expA;
        const wEnemyAfter = ctx.adj[w].some(z => z !== f && S.o[z] >= 0 && S.o[z] !== p);
        const leaveMin = fIsGate || !wEnemyAfter;
        let bonusProgress = 0;
        for (const cm of cmeta) {
          if (cm.inSet.has(w)) {
            if (cm.mine > 0 && cm.enemyCnt <= 3) bonusProgress += 2.0;
            if (cm.owner >= 0 && cm.owner !== p) bonusProgress += 1.5;
          }
        }
        const sc = st.p * 20 - expLoss * 3.5 - need * 0.4 - (fIsGate && !leaveMin ? 5 : 0) + bonusProgress;
        if (sc > bestCardSc) {
          bestCardSc = sc;
          bestCardAtk = { f, w, need, leaveMin };
        }
        if (f === offSpot && sc > bestOffSc) {
          bestOffSc = sc;
          bestCardFromOff = { f, w, need, leaveMin };
        }
      }
    }

    if (bestCardAtk) {
      const depsA = [];
      if (bestCardAtk.need > 0) depsA.push([bestCardAtk.f, bestCardAtk.need]);
      const rem = pool - bestCardAtk.need;
      if (rem > 0) {
        if (defSpot === bestCardAtk.f && depsA.length) depsA[0][1] += rem;
        else depsA.push([defSpot, rem]);
      }
      plans.push({
        tag: 'CARD_PASS_DEF',
        deploys: depsA,
        attacks: [[bestCardAtk.f, bestCardAtk.w, bestCardAtk.leaveMin]]
      });

      if (offSpot !== defSpot && pool > 0) {
        const atk = bestCardFromOff || bestCardAtk;
        const depsB = [];
        if (atk.f === offSpot) {
          depsB.push([offSpot, pool]);
        } else if (atk.need <= pool) {
          if (atk.need > 0) depsB.push([atk.f, atk.need]);
          if (pool - atk.need > 0) depsB.push([offSpot, pool - atk.need]);
        }
        if (depsB.length) {
          plans.push({
            tag: 'CARD_PASS_OFF',
            deploys: depsB,
            attacks: [[atk.f, atk.w, atk.leaveMin]]
          });
        }
      }
    }

    // ---- MACRO 2B: CHEAP EXPANSION / TERRITORY THRESHOLD / CONTINENT PREP (2-4 ultra-safe hits) ----
    // Captures 2-4 very weak (d <= 2, p >= 0.90) territories from our best offensive stack
    // to cross a 3k territory income threshold or prep a continent for next turn!
    {
      const T = cloneS(S);
      if (pool > 0) T.t[offSpot] += pool;
      const atks = [];
      let curStack = offSpot;
      for (let step = 0; step < 4; step++) {
        let bf = -1, bw = -1, bSc = -1e9, bMin = false;
        // Consider attacking from curStack (or any strong non-gate frontier) into weak 1-2 troop targets
        for (const f of ctx.live) {
          if (T.o[f] !== p || T.t[f] < 4) continue;
          if (f !== curStack && gates.has(f)) continue;
          const a = T.t[f] - 1;
          for (const w of ctx.adj[f]) {
            if (T.o[w] < 0 || T.o[w] === p) continue;
            const d = T.t[w];
            if (d > 2) continue;
            const commit = optimalBlitzCommit(a, d, isCap(w), bbBattle);
            const st = bbStats(commit, d, isCap(w), bbBattle);
            if (st.p < 0.90) continue;
            const expLoss = commit - st.expA;
            if (expLoss > 1.35) continue;
            const wEn = ctx.adj[w].some(z => z !== f && T.o[z] >= 0 && T.o[z] !== p);
            const lm = gates.has(f) || !wEn;
            let contPref = 0;
            for (const cm of cmeta) {
              if (cm.inSet.has(w) && cm.owner !== p && cm.mine > 0) contPref += cm.ct.bonus * 0.8;
            }
            const sc = (f === curStack ? 4 : 0) - expLoss * 4 + contPref - d;
            if (sc > bSc) { bSc = sc; bf = f; bw = w; bMin = lm; }
          }
        }
        if (bf < 0) break;
        const r = simExpAttack(T, p, bf, bw, ctx, isCap, bbBattle, bMin);
        if (!r.won) break;
        atks.push([bf, bw, bMin]);
        if (!bMin) curStack = bw;
      }
      if (atks.length >= 2) {
        plans.push({
          tag: 'EXPAND_CHEAP',
          deploys: pool > 0 ? [[offSpot, pool]] : [],
          attacks: atks
        });
      }
    }

    // ---- MACRO 3: TAKE_BONUS(ES) (pre-optimized best route per reachable continent + best pair) ----
    const takePlans = [];
    for (const cm of cmeta) {
      if (cm.owner === p) continue;
      const tp = optimizeTakeContinent(S, p, cm, pool, gates, ctx, isCap, bbBattle);
      if (tp) {
        takePlans.push(tp);
        plans.push({
          tag: tp.tag,
          deploys: tp.deploys,
          attacks: tp.attacks
        });
      }
    }

    if (takePlans.length >= 2) {
      let bestPair = null, bestPairVal = 0;
      for (let i = 0; i < takePlans.length; i++) {
        for (let j = i + 1; j < takePlans.length; j++) {
          const a = takePlans[i], b = takePlans[j];
          if (a.entry === b.entry) continue;
          if (a.minDeploy + b.minDeploy <= pool) {
            const val = (a.contBonus + b.contBonus) * 3 - (a.expLoss + b.expLoss);
            if (val > bestPairVal) {
              bestPairVal = val;
              const rem = pool - a.minDeploy - b.minDeploy;
              const da = a.minDeploy + Math.ceil(rem * 0.5);
              const db = b.minDeploy + Math.floor(rem * 0.5);
              bestPair = {
                tag: 'TAKE_PAIR',
                deploys: [[a.entry, da], [b.entry, db]].filter(x => x[1] > 0),
                attacks: a.attacks.concat(b.attacks)
              };
            }
          }
        }
      }
      if (bestPair) plans.push(bestPair);
    }

    // ---- MACRO 4: BREAK_BONUS(ES) (pre-optimized best route per 1-, 2-, and 3-bonus subset!) ----
    const singleBreaks = [];
    for (const cm of cmeta) {
      if (cm.owner < 0 || cm.owner === p) continue;
      const bp = optimizeBreakSingle(S, p, cm, pool, ctx, isCap, bbBattle);
      if (bp) singleBreaks.push(bp);
    }
    singleBreaks.sort((a, b) => (b.contBonus * 2 - b.expLoss) - (a.contBonus * 2 - a.expLoss));

    const breakSubsets = [];
    for (const b of singleBreaks) {
      const deps1 = [];
      const use = Math.min(pool, b.minDeploy + (b.path.length > 1 ? 1 : 0));
      if (use > 0) deps1.push([b.entry, use]);
      const rem = pool - use;
      if (rem > 0) {
        if (defSpot === b.entry && deps1.length) deps1[0][1] += rem;
        else deps1.push([defSpot, rem]);
      }
      const atks = [];
      for (let k = 1; k < b.path.length; k++) {
        atks.push([b.path[k - 1], b.path[k], k === b.path.length - 1]);
      }
      breakSubsets.push({
        priority: b.contBonus * 3 - b.expLoss,
        plan: { tag: 'BREAK_1_' + b.contIdx, deploys: deps1, attacks: atks }
      });
    }

    for (let i = 0; i < singleBreaks.length; i++) {
      for (let j = i + 1; j < singleBreaks.length; j++) {
        const b1 = singleBreaks[i], b2 = singleBreaks[j];
        const needSum = b1.minDeploy + b2.minDeploy + (b1.entry === b2.entry ? 2 : 0);
        if (needSum > pool) continue;
        const alloc = new Map();
        const addD = (spot, n) => { if (n > 0) alloc.set(spot, (alloc.get(spot) || 0) + n); };
        addD(b1.entry, b1.minDeploy + 1);
        addD(b2.entry, b2.minDeploy + 1);
        let used = 0;
        for (const v of alloc.values()) used += v;
        if (used > pool) {
          alloc.clear();
          addD(b1.entry, b1.minDeploy);
          addD(b2.entry, b2.minDeploy);
          used = b1.minDeploy + b2.minDeploy;
        }
        if (pool > used) addD(defSpot, pool - used);
        const atks = [];
        for (let k = 1; k < b1.path.length; k++) atks.push([b1.path[k - 1], b1.path[k], b1.entry === b2.entry ? true : (k === b1.path.length - 1)]);
        for (let k = 1; k < b2.path.length; k++) atks.push([b2.path[k - 1], b2.path[k], k === b2.path.length - 1]);
        breakSubsets.push({
          priority: (b1.contBonus + b2.contBonus) * 3 - (b1.expLoss + b2.expLoss),
          plan: { tag: 'BREAK_2', deploys: [...alloc.entries()], attacks: atks }
        });
      }
    }

    if (singleBreaks.length >= 3) {
      for (let i = 0; i < singleBreaks.length; i++) {
        for (let j = i + 1; j < singleBreaks.length; j++) {
          for (let k = j + 1; k < singleBreaks.length; k++) {
            const bs = [singleBreaks[i], singleBreaks[j], singleBreaks[k]];
            const needSum = bs[0].minDeploy + bs[1].minDeploy + bs[2].minDeploy;
            if (needSum > pool) continue;
            const alloc = new Map();
            let used = 0;
            for (const b of bs) {
              if (b.minDeploy > 0) { alloc.set(b.entry, (alloc.get(b.entry) || 0) + b.minDeploy); used += b.minDeploy; }
            }
            if (pool > used) alloc.set(defSpot, (alloc.get(defSpot) || 0) + (pool - used));
            const atks = [];
            for (const b of bs) {
              for (let m = 1; m < b.path.length; m++) atks.push([b.path[m - 1], b.path[m], m === b.path.length - 1]);
            }
            breakSubsets.push({
              priority: (bs[0].contBonus + bs[1].contBonus + bs[2].contBonus) * 3 - (bs[0].expLoss + bs[1].expLoss + bs[2].expLoss),
              plan: { tag: 'BREAK_3', deploys: [...alloc.entries()], attacks: atks }
            });
          }
        }
      }
    }

    breakSubsets.sort((a, b) => b.priority - a.priority);
    for (const bs of breakSubsets.slice(0, CFG.MAX_BREAK_SUBSETS)) {
      plans.push(bs.plan);
    }

    // Combo: Take best own bonus + Break top rival bonus if both fit cleanly
    if (takePlans.length && singleBreaks.length) {
      const tp = takePlans[0], bp = singleBreaks[0];
      if (tp.entry !== bp.entry && tp.minDeploy + bp.minDeploy <= pool) {
        const rem = pool - tp.minDeploy - bp.minDeploy;
        const depsC = [[tp.entry, tp.minDeploy + rem], [bp.entry, bp.minDeploy]].filter(x => x[1] > 0);
        const atksC = tp.attacks.slice();
        for (let m = 1; m < bp.path.length; m++) atksC.push([bp.path[m - 1], bp.path[m], m === bp.path.length - 1]);
        plans.push({ tag: 'TAKE_AND_BREAK', deploys: depsC, attacks: atksC });
      }
    }

    // ---- MACRO 5: ELIMINATE A PLAYER FOR CARDS (pre-optimized per feasible victim!) ----
    for (let v = 0; v < opts.nPlayers; v++) {
      if (v === p || !FFA.isAlive(S, v, ctx)) continue;
      const ep = optimizeElimPlayer(S, p, v, pool, ctx, opts, isCap, bbBattle);
      if (ep) {
        plans.push({
          tag: ep.tag,
          deploys: ep.deploys,
          attacks: ep.attacks
        });
      }
    }

    // ---- MACRO 6: POSITIVE-EV STACK STRIKE / ENDGAME PRESSURE ----
    let bestStrike = null, bestStrikeSc = 0.8;
    const minTargetD = aliveCnt <= 3 ? 2 : 3;
    for (const f of fronts) {
      const a = S.t[f] - 1 + pool;
      if (a < 4) continue;
      for (const w of ctx.adj[f]) {
        if (S.o[w] < 0 || S.o[w] === p) continue;
        const d = S.t[w];
        if (d < minTargetD) continue;
        const commit = optimalBlitzCommit(a, d, isCap(w), bbBattle);
        const st = bbStats(commit, d, isCap(w), bbBattle);
        if (st.p < 0.80) continue;
        const swing = d - (commit - st.expA);
        if (swing > bestStrikeSc) {
          bestStrikeSc = swing;
          bestStrike = { f, w };
        }
      }
    }
    if (bestStrike) {
      const T = cloneS(S);
      T.t[bestStrike.f] += pool;
      const atks = [[bestStrike.f, bestStrike.w, false]];
      const r0 = simExpAttack(T, p, bestStrike.f, bestStrike.w, ctx, isCap, bbBattle, false);
      if (r0.won) {
        plans.push({
          tag: 'STRIKE_SINGLE',
          deploys: pool > 0 ? [[bestStrike.f, pool]] : [],
          attacks: [[bestStrike.f, bestStrike.w, false]]
        });
        let curF = bestStrike.w;
        for (let step = 0; step < (aliveCnt <= 3 ? 5 : 3); step++) {
          if (T.o[curF] !== p || T.t[curF] < 4) break;
          let bw = -1, bSw = 0.1;
          for (const w of ctx.adj[curF]) {
            if (T.o[w] < 0 || T.o[w] === p) continue;
            const a = T.t[curF] - 1, d = T.t[w];
            const commit = optimalBlitzCommit(a, d, isCap(w), bbBattle);
            const st = bbStats(commit, d, isCap(w), bbBattle);
            if (st.p < 0.82) continue;
            const sw = d - (commit - st.expA);
            if (sw > bSw) { bSw = sw; bw = w; }
          }
          if (bw < 0) break;
          const r = simExpAttack(T, p, curF, bw, ctx, isCap, bbBattle, false);
          if (!r.won) break;
          atks.push([curF, bw, false]);
          curF = bw;
        }
        if (atks.length > 1) {
          plans.push({
            tag: 'STRIKE_CHAIN',
            deploys: pool > 0 ? [[bestStrike.f, pool]] : [],
            attacks: atks
          });
        }
      }
    }

    // ---- MACRO 7: HEADS-UP / 3-PLAYER MULTI-STACK OFFENSIVE PUSH (Seer 6 Lite endgame) ----
    // In 1v1 or 3p endgames, single-stack 3-5 hit chains leave huge tempo on the table.
    // Pre-optimize full multi-stack turn pushes from the top 3 frontier deploy spots!
    if (aliveCnt <= 3) {
      const topDep = fronts.slice().sort((a, b) => {
        const sa = S.t[a] * 2 + adjEnemyTroops(S, a, p, ctx) * 0.6;
        const sb = S.t[b] * 2 + adjEnemyTroops(S, b, p, ctx) * 0.6;
        return sb - sa;
      }).slice(0, 3);

      for (let ti = 0; ti < topDep.length; ti++) {
        const depSpot = topDep[ti];
        const T = cloneS(S);
        if (pool > 0) T.t[depSpot] += pool;
        const atks = [];
        const maxSteps = aliveCnt === 2 ? 22 : 10;

        for (let step = 0; step < maxSteps; step++) {
          // Track rival continent ownership dynamically as we break them
          const oppBonusTerr = new Set();
          for (const ct of ctx.conts) {
            if (!ct.m.length || !ct.bonus) continue;
            const o0 = T.o[ct.m[0]];
            if (o0 >= 0 && o0 !== p && ct.m.every(x => T.o[x] === o0)) {
              for (const x of ct.m) oppBonusTerr.add(x);
            }
          }
          // Find enemy's biggest stack (huge priority in 1v1 like Seer 6 Lite!)
          let eb = -1, ebT = 0;
          for (const i of ctx.live) if (T.o[i] >= 0 && T.o[i] !== p && T.t[i] > ebT) { ebT = T.t[i]; eb = i; }

          let bf = -1, bw = -1, bSc = -1e9, bMin = false;
          for (const f of ctx.live) {
            if (T.o[f] !== p || T.t[f] < 3) continue;
            const a = T.t[f] - 1;
            for (const w of ctx.adj[f]) {
              if (T.o[w] < 0 || T.o[w] === p) continue;
              const d = T.t[w];
              const commit = optimalBlitzCommit(a, d, isCap(w), bbBattle);
              const st = bbStats(commit, d, isCap(w), bbBattle);
              const minP = oppBonusTerr.has(w) ? 0.72 : (w === eb ? 0.74 : 0.78);
              if (st.p < minP) continue;
              const expLoss = commit - st.expA;
              const swing = d - expLoss;
              // Require positive net troop/strategic value
              const isBreak = oppBonusTerr.has(w);
              const isBig = (w === eb && d >= 4);
              if (!isBreak && !isBig && swing < (aliveCnt === 2 ? -0.35 : 0.15)) continue;
              let wEn = 0, fOth = 0;
              for (const z of ctx.adj[w]) if (T.o[z] >= 0 && T.o[z] !== p) wEn++;
              for (const z of ctx.adj[f]) if (z !== w && T.o[z] >= 0 && T.o[z] !== p) fOth++;
              const lm = (wEn === 0 && fOth > 0);
              const sc = swing * 2.5 + (isBreak ? 14 : 0) + (isBig ? d * 1.4 : 0) + (wEn === 0 ? 5 : 0) + st.p * 8;
              if (sc > bSc) { bSc = sc; bf = f; bw = w; bMin = lm; }
            }
          }
          if (bf < 0) break;
          const r = simExpAttack(T, p, bf, bw, ctx, isCap, bbBattle, bMin);
          if (!r.won) break;
          atks.push([bf, bw, bMin]);
        }

        if (atks.length >= 2) {
          plans.push({
            tag: 'ENDGAME_PUSH_' + ti,
            deploys: pool > 0 ? [[depSpot, pool]] : [],
            attacks: atks
          });
        }
      }
    }

    // Deduplicate identical (deploys + attacks) plans to avoid redundant lookahead
    const uniq = [];
    const seenSig = new Set();
    for (const pl of plans) {
      const sig = pl.deploys.map(x => x[0] + ':' + x[1]).join(',') + '|' + pl.attacks.map(x => x[0] + '>' + x[1] + (x[2] ? 'm' : '')).join(';');
      if (!seenSig.has(sig)) {
        seenSig.add(sig);
        uniq.push(pl);
      }
    }
    return uniq;
  }

  // Pick the highest 1-turn-ahead troop-share plan among curated plans
  function chooseBestPlan(S, p, pool, myHand, ctx, opts, deps) {
    const isCap = deps.isCap || (() => false);
    const bbBattle = deps.bbBattle;
    const cands = generateCuratedPlans(S, p, pool, ctx, opts, deps);
    if (!cands.length) return null;

    let best = null, bestVal = -1e9;
    for (const pl of cands) {
      const sim = simulatePlan(S, p, pl, ctx, opts, isCap, bbBattle, myHand);
      const vWin = evaluateOneTurnAhead(sim.simWin, p, sim.handAfter, sim.simCardsAfter, ctx, opts, deps);
      let val = vWin;
      if (sim.simFail && sim.prob < 0.96) {
        const vFail = evaluateOneTurnAhead(sim.simFail, p, myHand, null, ctx, opts, deps);
        val = sim.prob * vWin + (1.0 - sim.prob) * vFail;
      }
      if (val > bestVal) {
        bestVal = val;
        best = { plan: pl, val, sim };
      }
    }
    return best;
  }

  // ==================== OPTIMAL FRONTIER FORTIFICATION (1-TURN LOOKAHEAD) ====================

  function chooseBestFortify(S, p, ctx, opts, deps) {
    const fronts = frontierTerrs(S, p, ctx);
    if (!fronts.length) return null;
    const gates = ownedThreatGates(S, p, ctx);
    const myHand = opts.hands && opts.hands[p] ? opts.hands[p] : null;

    const blocked = [];
    for (const i of ctx.live) {
      if (S.o[i] === p && S.t[i] >= 2 && !isEnemyBorder(S, i, p, ctx)) blocked.push(i);
    }
    blocked.sort((a, b) => S.t[b] - S.t[a]);

    const cands = [];
    const seen = new Set();
    const addCand = (f, t, amt, pre) => {
      if (f === t || amt <= 0 || amt >= S.t[f]) return;
      const key = f + '>' + t + ':' + amt;
      if (seen.has(key)) return;
      seen.add(key);
      cands.push([f, t, amt, pre]);
    };

    for (const s of blocked.slice(0, 2)) {
      const mv = S.t[s] - 1;
      for (const d of reachableFrontiers(S, s, p, ctx)) {
        const pre = mv * 5 + (gates.has(d) ? 40 : 0) + adjEnemyTroops(S, d, p, ctx);
        addCand(s, d, mv, pre);
      }
    }

    const borderStacks = fronts.filter(i => S.t[i] >= 3).sort((a, b) => S.t[b] - S.t[a]).slice(0, 4);
    for (const f of borderStacks) {
      const maxM = S.t[f] - 1;
      const fIsGate = gates.has(f);
      for (const t of reachableFrontiers(S, f, p, ctx)) {
        const pre = (gates.has(t) ? 35 : 5) + maxAdjEnemy(S, t, p, ctx) - S.t[t] * 0.3;
        if (!fIsGate) addCand(f, t, maxM, pre + 4);
        if (maxM >= 4) {
          const half = Math.floor(maxM * 0.5);
          addCand(f, t, half, pre);
        }
      }
    }

    if (!cands.length) return null;

    cands.sort((a, b) => b[3] - a[3]);
    const top = cands.slice(0, CFG.FORTIFY_TOP_K);

    let bestMove = null;
    let bestVal = evaluateOneTurnAhead(S, p, myHand, null, ctx, opts, deps);

    for (const [f, t, amt] of top) {
      S.t[f] -= amt;
      S.t[t] += amt;
      const v = evaluateOneTurnAhead(S, p, myHand, null, ctx, opts, deps);
      S.t[f] += amt;
      S.t[t] -= amt;
      if (v > bestVal + 0.02) {
        bestVal = v;
        bestMove = [f, t, amt];
      }
    }
    return bestMove;
  }

  // ==================== MAIN TURN ORCHESTRATOR ====================

  function seer1PlayTurn(S, p, ctx, opts, deps) {
    const isCap = deps.isCap || (() => false);
    const bbBattle = deps.bbBattle;
    const rec = deps.rec || null;
    const nP = opts.nPlayers;

    // --- PHASE 1: CARD TRADE DECISION (forced at 5+; optional judged by 1-turn lookahead!) ---
    let extra = opts.extra || 0;
    const baseInc = FFA.incomeN(S, p, ctx, opts.capSet);

    if (opts.hands && opts.hands[p]) {
      let guard = 0;
      while (opts.hands[p].length >= 5 && guard++ < 4) {
        const bs = FFA.bestSet(opts.hands[p], S, p, opts.cards, S.k);
        if (!bs) break;
        const r = deps.doTrade(p, bs);
        extra += r.v;
        rec && rec('trade', r.spot, -1, r.v, 0, true, r);
      }

      const bs = FFA.bestSet(opts.hands[p], S, p, opts.cards, S.k);
      if (bs) {
        const hand = opts.hands[p];
        const cs = bs.map(i => hand[i]);
        const tv = FFA.setValue(cs, opts.cards, S.k);
        const ownSpot = FFA.bonusSpot(cs, S, p);
        const handAfterTrade = hand.filter((_, i) => !bs.includes(i));

        let wantTrade = false;
        // At 4 cards, NOT trading forces a 5-card hand next turn and paints a huge bounty target!
        // Always cash an 8/10 Fixed set (or any Progressive/Exponential set) at 4 cards.
        if (hand.length >= 4 && (opts.cards !== 'fixed' || tv >= 8)) {
          wantTrade = true;
        } else if (opts.cards === 'fixed' && tv >= 10) {
          // 10 is the maximum possible Fixed trade — cash it immediately for board tempo!
          wantTrade = true;
        } else {
          const Ttrade = cloneS(S);
          Ttrade.k++;
          if (ownSpot >= 0) Ttrade.t[ownSpot] += 2;
          const poolWith = baseInc + extra + tv;
          const poolWithout = baseInc + extra;

          const swWith = findWinningSweep(Ttrade, p, poolWith, ctx, opts, deps);
          const swWithout = findWinningSweep(S, p, poolWithout, ctx, opts, deps);

          if (swWith && swWith.cumProb >= CFG.WIN_SWEEP_P && (!swWithout || swWithout.cumProb < swWith.cumProb - 0.05)) {
            wantTrade = true;
          } else {
            const resWith = chooseBestPlan(Ttrade, p, poolWith, handAfterTrade, ctx, opts, deps);
            const resWithout = chooseBestPlan(S, p, poolWithout, hand, ctx, opts, deps);
            const vWith = resWith ? resWith.val : 0;
            const vWithout = resWithout ? resWithout.val : 0;
            // At 4 cards (6-set in Fixed), slight preference to trade and avoid sitting on 5 cards;
            // at 3 cards with a weak 4-6 Fixed set, require a small margin to cash early.
            const margin = hand.length >= 4 ? -0.5 : ((opts.cards === 'fixed' && tv < 8) ? 0.5 : 0.0);
            wantTrade = vWith > vWithout + margin;
          }
        }

        if (wantTrade) {
          const r = deps.doTrade(p, bs);
          extra += r.v;
          rec && rec('trade', r.spot, -1, r.v, 0, true, r);
        }
      }
    }

    const totalPool = FFA.incomeN(S, p, ctx, opts.capSet) + extra;
    const myHandNow = opts.hands && opts.hands[p] ? opts.hands[p] : null;

    // --- PHASE 2: CHECK 100% WIN / TABLE-SWEEP ELIMINATION OPTIMIZER ---
    const sweep = findWinningSweep(S, p, totalPool, ctx, opts, deps);
    let chosenPlan = null;

    if (sweep && sweep.cumProb >= CFG.WIN_SWEEP_P) {
      chosenPlan = { tag: 'WIN_SWEEP', deploys: sweep.deploys, attacks: sweep.attacks, isSweep: true };
    } else {
      const normalBest = chooseBestPlan(S, p, totalPool, myHandNow, ctx, opts, deps);
      if (sweep && sweep.cumProb >= CFG.SWEEP_EV_MIN_P) {
        const sweepEV = sweep.cumProb * 100.0 + (1.0 - sweep.cumProb) * 18.0;
        if (!normalBest || sweepEV > normalBest.val) {
          chosenPlan = { tag: 'EV_SWEEP', deploys: sweep.deploys, attacks: sweep.attacks, isSweep: true };
        } else {
          chosenPlan = normalBest.plan;
        }
      } else if (normalBest) {
        chosenPlan = normalBest.plan;
      }
    }

    if (!chosenPlan) {
      const f = bestLeftoverFrontier(S, p, ctx, null);
      chosenPlan = { tag: 'FALLBACK', deploys: (f >= 0 && totalPool > 0) ? [[f, totalPool]] : [], attacks: [] };
    }

    // --- PHASE 3: EXECUTE FRONTIER DEPLOYMENTS ---
    let deployedTotal = 0;
    for (const [spot, amt] of chosenPlan.deploys) {
      if (spot >= 0 && amt > 0 && S.o[spot] === p && deployedTotal < totalPool) {
        const give = Math.min(amt, totalPool - deployedTotal);
        S.t[spot] += give;
        deployedTotal += give;
        rec && rec('deploy', spot, -1, give);
      }
    }
    if (deployedTotal < totalPool) {
      const rem = totalPool - deployedTotal;
      const spot = bestLeftoverFrontier(S, p, ctx, null);
      if (spot >= 0) {
        S.t[spot] += rem;
        rec && rec('deploy', spot, -1, rem);
      }
    }

    let midTurnTraded = false;
    const deployMidTurn = amt => {
      if (amt <= 0) return;
      midTurnTraded = true;
      const fronts = frontierTerrs(S, p, ctx);
      if (!fronts.length) return;
      let best = fronts[0], bs = -1e9;
      for (const f of fronts) {
        let sc = S.t[f] * 2;
        for (const w of ctx.adj[f]) if (S.o[w] >= 0 && S.o[w] !== p) sc += (S.t[w] <= 3 ? 5 : 1);
        if (sc > bs) { bs = sc; best = f; }
      }
      S.t[best] += amt;
      rec && rec('deploy', best, -1, amt);
    };

    const makeSplitFn = leaveMin => (stS, sp, f, w, totalMovable) => {
      if (leaveMin) return totalMovable;
      const fEnemy = isEnemyBorder(stS, f, sp, ctx);
      const wEnemy = isEnemyBorder(stS, w, sp, ctx);
      if (!fEnemy) return 1;
      if (!wEnemy) return totalMovable;
      const g = ownedThreatGates(stS, sp, ctx);
      if (g.has(f) && totalMovable >= 8) {
        return Math.min(totalMovable - 3, Math.max(2, Math.min(maxAdjEnemy(stS, f, sp, ctx), Math.floor(totalMovable * 0.4))));
      }
      return 1;
    };

    // --- PHASE 4: EXECUTE PLANNED ATTACKS WITH BLITZ SLIDER & LIVE RE-SYNC ---
    let planBroken = false;
    for (let i = 0; i < chosenPlan.attacks.length; i++) {
      const [f, w, leaveMin] = chosenPlan.attacks[i];
      if (S.o[f] !== p || S.t[f] < 2 || S.o[w] < 0 || S.o[w] === p) {
        planBroken = true;
        break;
      }
      const maxA = S.t[f] - 1;
      const d = S.t[w];
      const cap = isCap(w);
      const pNow = bbStats(maxA, d, cap, bbBattle).p;
      if (pNow < (chosenPlan.isSweep ? 0.55 : 0.62)) {
        planBroken = true;
        break;
      }
      const commit = optimalBlitzCommit(maxA, d, cap, bbBattle);
      const res = execAttack(S, p, f, w, ctx, opts, deps, makeSplitFn(leaveMin), deployMidTurn, commit);
      if (res.wonGame) return;
      if (!res.won) {
        planBroken = true;
        break;
      }
      if (midTurnTraded) {
        midTurnTraded = false;
        const sw2 = findWinningSweep(S, p, 0, ctx, opts, deps);
        if (sw2 && sw2.cumProb >= 0.85) {
          chosenPlan = { tag: 'MID_SWEEP', deploys: [], attacks: sw2.attacks, isSweep: true };
          i = -1;
          continue;
        }
        const rePlan = chooseBestPlan(S, p, 0, opts.hands ? opts.hands[p] : null, ctx, opts, deps);
        if (rePlan && rePlan.plan.attacks.length) {
          chosenPlan = rePlan.plan;
          i = -1;
          continue;
        }
        break;
      }
    }

    // --- PHASE 4B: POST-DICE RE-SYNC & OPPORTUNISTIC FOLLOW-UP ---
    for (let extraStep = 0; extraStep < 6; extraStep++) {
      const winNow = deps.checkWin ? deps.checkWin() : FFA.checkWinner(S, nP, ctx, opts);
      if (winNow) return;

      if (extraStep === 0) {
        const swLive = findWinningSweep(S, p, 0, ctx, opts, deps);
        if (swLive && swLive.cumProb >= CFG.WIN_SWEEP_P) {
          for (const [f, w, lm] of swLive.attacks) {
            if (S.o[f] !== p || S.t[f] < 2 || S.o[w] < 0 || S.o[w] === p) break;
            const commit = optimalBlitzCommit(S.t[f] - 1, S.t[w], isCap(w), bbBattle);
            const res = execAttack(S, p, f, w, ctx, opts, deps, makeSplitFn(lm), deployMidTurn, commit);
            if (res.wonGame) return;
            if (!res.won) break;
          }
          continue;
        }
      }

      if (planBroken && !S.cap && extraStep === 0) {
        const recov = chooseBestPlan(S, p, 0, opts.hands ? opts.hands[p] : null, ctx, opts, deps);
        if (recov && recov.plan.attacks.length) {
          for (const [f, w, lm] of recov.plan.attacks) {
            if (S.o[f] !== p || S.t[f] < 2 || S.o[w] < 0 || S.o[w] === p) break;
            const maxA = S.t[f] - 1;
            if (bbStats(maxA, S.t[w], isCap(w), bbBattle).p < 0.65) break;
            const commit = optimalBlitzCommit(maxA, S.t[w], isCap(w), bbBattle);
            const res = execAttack(S, p, f, w, ctx, opts, deps, makeSplitFn(lm), deployMidTurn, commit);
            if (res.wonGame) return;
            if (!res.won) break;
          }
        }
        break;
      }

      if (extraStep === 0 && !planBroken) {
        const curHand = opts.hands && opts.hands[p] ? opts.hands[p] : null;
        const stopT = cloneS(S);
        fastFrontierFortify(stopT, p, ctx);
        const stopVal = evaluateOneTurnAhead(stopT, p, curHand, null, ctx, opts, deps);

        let bestAtk = null, bestV = stopVal + 0.35;
        const quick = [];
        for (const f of ctx.live) {
          if (S.o[f] !== p || S.t[f] < 3) continue;
          const a = S.t[f] - 1;
          for (const w of ctx.adj[f]) {
            if (S.o[w] < 0 || S.o[w] === p) continue;
            const d = S.t[w];
            const commit = optimalBlitzCommit(a, d, isCap(w), bbBattle);
            const st = bbStats(commit, d, isCap(w), bbBattle);
            if (st.p < 0.80) continue;
            const sw = d - (commit - st.expA) + (!S.cap ? 2.5 : 0);
            if (sw > -0.5) quick.push([sw, f, w]);
          }
        }
        quick.sort((a, b) => b[0] - a[0]);
        for (const [, f, w] of quick.slice(0, 4)) {
          const U = cloneS(S);
          const r = simExpAttack(U, p, f, w, ctx, isCap, bbBattle, false);
          if (!r.won) continue;
          fastFrontierFortify(U, p, ctx);
          const v = evaluateOneTurnAhead(U, p, curHand, null, ctx, opts, deps);
          if (v > bestV) { bestV = v; bestAtk = [f, w]; }
        }
        if (bestAtk) {
          const [f, w] = bestAtk;
          const commit = optimalBlitzCommit(S.t[f] - 1, S.t[w], isCap(w), bbBattle);
          const res = execAttack(S, p, f, w, ctx, opts, deps, makeSplitFn(false), deployMidTurn, commit);
          if (res.wonGame) return;
          if (res.won) continue;
        }
      }
      break;
    }

    // --- PHASE 5: OPTIMAL FRONTIER FORTIFICATION VIA 1-TURN-AHEAD LOOKAHEAD ---
    const winBeforeFort = deps.checkWin ? deps.checkWin() : FFA.checkWinner(S, nP, ctx, opts);
    if (winBeforeFort) return;

    const fort = chooseBestFortify(S, p, ctx, opts, deps);
    if (fort) {
      execFortify(S, p, fort[0], fort[1], fort[2], ctx, opts, deps);
    }
  }

  // Register Seer 1 on the global FFA bot registry
  BOTS.makeBot('seer1', 'Seer 1 (FFA Lookahead)', 'Seer 1', 5, seer1PlayTurn);

  return {
    CFG,
    seer1PlayTurn,
    evaluateOneTurnAhead,
    fairCardValue,
    findWinningSweep,
    generateCuratedPlans
  };
});
