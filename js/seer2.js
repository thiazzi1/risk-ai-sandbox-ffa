// ================= Seer 2: Grandmaster-Enhanced 1-Turn-Ahead FFA Bot =================
// Built on Seer 1's 1-turn-ahead troop-share lookahead + pre-optimized macro-moves,
// instrumented with toggleable Grandmaster Classic Fixed FFA strategy modules (H1-H8)
// for empirical A/B ablation testing against Seer 1 and the 20-bot FFA roster.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./ffa.js'), require('./bots.js'));
  } else {
    root.SEER2 = factory(root.FFA, root.FFA_BOTS);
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

  // Empirically validated champion flags (F2 + wildcard/chain-kill preservation from 3,000+ paired ablation games)
  const FLAGS = {
    H1_CARD_OPT: false,       // Backfired in 3v3 when holding 3-card wild sets too long
    H2_GM_OPENING: false,     // Hard R1-3 continent ban conceded tempo to Seer 1 in 3v3
    H3_HUB_RETAL: true,       // WINNER (#1): Mobile single-stack retaliation hub centrality (3-hop reach) & anti-trap
    H4_CARD_SKIP_VULT: false, // Hard card-skip >2.6 hurt card tempo vs disciplined Seer 1
    H5_PARK_CHIP: false,      // Slider-chipping component diluted Passive Parking gains
    H6_GM_ENDGAME: false,     // 52% behind-collision lowered Apex consistency
    H7_OPP_MODEL_V2: false,   // Paranoid 2-hop/coalition opponent model caused over-cautious bonus abandonment
    H8_INCOME_SURV: false,    // Double-counted bonuses & caused reckless over-extension
    H9_GOOD_NEIGHBOR: false,  // Wall-count penalty hurt holding 2-continent multi-gate positions in Apex
    H10_SUPER_CONT: false,    // Mildly positive solo, slightly beaten by clean F2 in 192g shootout
    H11_CHAIN_KILL: true,     // WINNER: Pure wildcard preservation + 2-victim mid-turn chain-kill solver
    H12_TACTICAL_PLUS: false, // Extra low-margin follow-ups slightly hurt Apex
    H13_MERGE_CLUSTERS: false,// Forced cluster-bridge attacks opened flanks in 6p Apex
    H5_PARK_ONLY: true,       // WINNER (#2): Kylted passive parking denial inside rival +3/+5 continents
    H3_IN_1V1: true,          // WINNER (#3): Keep mobile hub/anti-trap discipline active in 1v1 endgames
    V21_PASSIVE_OBS: true,    // WINNER (#4): Strict inert (Neutral) & single-stack turtle (Shaft) detection in simOpponentTurn
    V21_LEADER_SHARE: false,  // Unconditional/lead-ratio blend caused kingmaking in balanced Apex tables
    V21_PASSIVE_LEADER: false,// Activate head-to-head leader check ONLY when >=1 passive/inert seat is present at table!
    V21_HUB_SOFT: false,      // Cap concentration term at 0.72
    MIN3_SIM: true,           // WINNER (Round 5): Simulate real min(3, survCommit) capture move-in inside simExpAttack & trySweep
    LOOP_FIX: false,          // Superseded by LOOP_FIX_ALL
    LOOP_FIX_ALL: true        // WINNER (Round 5): Allow Phase 4B opportunistic follow-up loop up to 6 steps (+0.35 margin)
  };

  const CFG = {
    BONUS_PERSIST: 2.2,
    WIN_SWEEP_P: 0.94,
    SWEEP_EV_MIN_P: 0.72,
    CARD_FIXED_BASE: 2.5,
    MIN_PLAN_PROB: 0.58,
    MAX_BREAK_SUBSETS: 7,
    FORTIFY_TOP_K: 10,
    INCOME_BLEND: 0.25,
    HUB_MOBILITY_W: 1.25,     // Peak from 0.35 -> 0.75 -> 1.25 -> 2.00 sweep (essential alongside Power Share)
    SURV_RISK_W: 3.0,
    LEADER_BASE: 0.0,
    LEADER_BLEND: 0.14,       // Head-to-head leader blend when >=1 passive/inert seat is observed at table
    LEADER_TRIG: 1.25,
    POWER_G: 2.0,             // WINNER (Round 5): Power Share exponent (82.9% held-out Top-5, +8.8 ± 5.3pp vs G=1)
    DICE_SAMPLES: 0,          // Deterministic Monte Carlo battle sampling on top-3 plans (0=off; ~50% slower for no net lift)
    DANGER_W: 0.0             // Imminent elimination avoidance penalty weight (0=off; hurt Apex -5pp)
  };

  // ==================== GRAPH CENTRALITY & OPPONENT MEMORY ====================

  const TOPO_CACHE = new WeakMap();
  function getTopology(ctx) {
    let topo = TOPO_CACHE.get(ctx);
    if (topo) return topo;
    const N = ctx.adj.length;
    const reach3 = new Float64Array(N);
    const maxLive = Math.max(1, ctx.live.length - 1);
    for (const s of ctx.live) {
      const dist = new Int8Array(N).fill(-1);
      dist[s] = 0;
      const q = [s];
      let cnt = 0;
      for (let qi = 0; qi < q.length; qi++) {
        const v = q[qi];
        if (dist[v] >= 3) continue;
        for (const w of ctx.adj[v]) {
          if (dist[w] < 0) {
            dist[w] = dist[v] + 1;
            cnt++;
            q.push(w);
          }
        }
      }
      reach3[s] = cnt / maxLive; // 0..1 fraction of map reachable in 3 hops
    }
    const maxBC = ctx.bc ? Math.max(1e-6, ...ctx.live.map(i => ctx.bc[i] || 0)) : 1;
    const bcNorm = new Float64Array(N);
    for (const i of ctx.live) bcNorm[i] = ctx.bc ? (ctx.bc[i] || 0) / maxBC : 0.5;

    // Identify dead-end territories (degree 1) and continent choke hubs
    const hubScore = new Float64Array(N);
    for (const i of ctx.live) {
      hubScore[i] = reach3[i] * 0.65 + bcNorm[i] * 0.35;
    }

    topo = { reach3, bcNorm, hubScore };
    TOPO_CACHE.set(ctx, topo);
    return topo;
  }

  // Lightweight per-game behavioral memory (keyed by ctx object, auto-GC'd when game ends)
  const MEM_CACHE = new WeakMap();
  function updateMemory(S, p, ctx, opts) {
    const nP = opts.nPlayers;
    let mem = MEM_CACHE.get(ctx);
    const round = opts.roundIdx || 0;
    if (!mem || round < mem.lastRound) {
      mem = {
        lastRound: -1,
        prevTroops: new Int32Array(nP),
        prevTerrs: new Int16Array(nP),
        aggScore: new Float64Array(nP).fill(1.0),    // rolling expansion/brawl index
        turtleScore: new Float64Array(nP).fill(0.0), // 0..1 fraction of turns turtling
        inertScore: new Float64Array(nP).fill(0.0),  // 0..1 fraction of turns deploying 0 & not attacking (Neutral)
        passiveScore: new Float64Array(nP).fill(0.0),// 0..1 fraction of turns making <=1 terr change & no big push
        spreadScore: new Float64Array(nP).fill(0.0), // 0..1 fraction of turns equalizing flat stacks (Communist)
        warDrop: new Float64Array(nP).fill(0.0),     // recent heavy troop bleed (war victim/brawler)
        turnsSeen: new Int16Array(nP)
      };
      MEM_CACHE.set(ctx, mem);
    }

    const curTroops = new Int32Array(nP);
    const curTerrs = new Int16Array(nP);
    const maxStack = new Int32Array(nP);
    for (const i of ctx.live) {
      const o = S.o[i];
      if (o >= 0 && o < nP) {
        curTroops[o] += S.t[i];
        curTerrs[o]++;
        if (S.t[i] > maxStack[o]) maxStack[o] = S.t[i];
      }
    }

    if (mem.lastRound >= 0 && round > mem.lastRound) {
      for (let q = 0; q < nP; q++) {
        if (curTerrs[q] <= 0) continue;
        mem.turnsSeen[q]++;
        const dTerr = Math.abs(curTerrs[q] - mem.prevTerrs[q]);
        const dTroop = curTroops[q] - mem.prevTroops[q];
        const expectedMinTroops = mem.prevTroops[q] + 3;
        const troopBleed = Math.max(0, expectedMinTroops - curTroops[q]);
        // Update rolling metrics (EMA)
        const aNow = dTerr + troopBleed * 0.25;
        mem.aggScore[q] = mem.aggScore[q] * 0.72 + aNow * 0.28;
        mem.warDrop[q] = mem.warDrop[q] * 0.55 + troopBleed * 0.45;
        const isTurtleNow = (dTerr <= 1 && maxStack[q] >= curTroops[q] * 0.58 && curTerrs[q] <= 7) ? 1.0 : 0.0;
        mem.turtleScore[q] = mem.turtleScore[q] * 0.75 + isTurtleNow * 0.25;
        const isInertNow = (dTerr === 0 && dTroop <= 0) ? 1.0 : 0.0;
        mem.inertScore[q] = mem.inertScore[q] * 0.60 + isInertNow * 0.40;
        const isPassiveNow = (dTerr <= 1 && dTroop >= 2) ? 1.0 : (isInertNow ? 1.0 : 0.0);
        mem.passiveScore[q] = mem.passiveScore[q] * 0.68 + isPassiveNow * 0.32;
        const isSpreadNow = (curTroops[q] >= 18 && curTerrs[q] >= 6 && maxStack[q] <= curTroops[q] * 0.24 && dTerr <= 1) ? 1.0 : 0.0;
        mem.spreadScore[q] = mem.spreadScore[q] * 0.65 + isSpreadNow * 0.35;
      }
    }

    mem.prevTroops.set(curTroops);
    mem.prevTerrs.set(curTerrs);
    mem.lastRound = round;
    return mem;
  }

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

  function getContMeta(S, p, ctx) {
    const out = [];
    for (let ci = 0; ci < ctx.conts.length; ci++) {
      const ct = ctx.conts[ci];
      if (!ct.m.length || !ct.bonus) continue;
      let owner = -2, mine = 0, enemyCnt = 0, enemyTr = 0, myTr = 0;
      const inSet = new Set(ct.m);
      const gates = [];
      const oppCounts = {};
      for (const i of ct.m) {
        const o = S.o[i];
        if (o === p) { mine++; myTr += S.t[i]; }
        else if (o >= 0) {
          enemyCnt++; enemyTr += S.t[i];
          oppCounts[o] = (oppCounts[o] || 0) + 1;
        }
        if (owner === -2) owner = o;
        else if (owner !== o) owner = -1;
        for (const w of ctx.adj[i]) {
          if (!inSet.has(w)) { gates.push(i); break; }
        }
      }
      // Dominant opponent inside this continent (for Passive Parking & courteous evacuation)
      let domOpp = -1, domOppCnt = 0;
      for (const k in oppCounts) {
        if (oppCounts[k] > domOppCnt) { domOppCnt = oppCounts[k]; domOpp = Number(k); }
      }
      out.push({
        idx: ci, ct, inSet, gates, gateSet: new Set(gates),
        owner, mine, enemyCnt, enemyTr, myTr,
        domOpp, domOppCnt,
        eff: ct.bonus / Math.max(1, gates.length)
      });
    }
    return out;
  }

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

  // ==================== H1: WILDCARD-PRESERVING SET PICKER & EXACT FIXED CARD VALUE ====================

  function pickBestSet(hand, S, p, cardMode, tradeCount) {
    if (!FLAGS.H1_CARD_OPT && !FLAGS.H11_CHAIN_KILL) return FFA.bestSet(hand, S, p, cardMode, tradeCount);
    // H1: Strongly avoid burning a Wildcard when a natural set of equal (or near-equal) value exists!
    let best = null, bs = -1e9;
    const n = hand.length;
    for (let a = 0; a < n; a++) {
      for (let b = a + 1; b < n; b++) {
        for (let c = b + 1; c < n; c++) {
          const cs = [hand[a], hand[b], hand[c]];
          if (!FFA.isSet(cs)) continue;
          const v = FFA.setValue(cs, cardMode, tradeCount);
          const ownBon = FFA.bonusSpot(cs, S, p) >= 0 ? 2 : 0;
          const wilds = (cs[0].s === 3 ? 1 : 0) + (cs[1].s === 3 ? 1 : 0) + (cs[2].s === 3 ? 1 : 0);
          // Wildcard carries ~2.5-3.0 extra future value in Fixed (raises next 3-card set odds by ~20pp!)
          const wildPen = (cardMode === 'fixed') ? wilds * 2.6 : wilds * 1.5;
          const sc = (v + ownBon) * 10 - wildPen * 10;
          if (sc > bs) { bs = sc; best = [a, b, c]; }
        }
      }
    }
    return best;
  }

  function expectedTradeVal(cardMode, k, terrCount) {
    if (cardMode === 'fixed') {
      if (!FLAGS.H1_CARD_OPT) return 8.0;
      // Exact Fixed optimal yield (~8.8 per set) + expected +2 owned territory match
      const pMatch = 1 - Math.pow(Math.max(0, 42 - (terrCount || 7)) / 42, 3);
      return 8.8 + 2.0 * pMatch;
    }
    if (cardMode === 'expo') return FFA.expoTradeVal(k);
    return FFA.progTradeVal(k);
  }

  function fairCardValue(cardCount, knownHand, S, q, terrCount, opts, pendingCap) {
    const mode = opts.cards || 'fixed';
    const extraCard = pendingCap ? 1 : 0;

    if (mode === 'fixed') {
      const pMatch = FLAGS.H1_CARD_OPT ? (1 - Math.pow(Math.max(0, 42 - (terrCount || 7)) / 42, 3)) : 0;
      const perCard = FLAGS.H1_CARD_OPT ? (2.93 + 0.67 * pMatch) : CFG.CARD_FIXED_BASE;

      if (knownHand) {
        const n = knownHand.length;
        const bs = pickBestSet(knownHand, S, q, 'fixed', S.k);
        let baseVal = 0;
        if (bs) {
          const cs = bs.map(i => knownHand[i]);
          const sv = FFA.setValue(cs, 'fixed', S.k);
          const ownBon = FFA.bonusSpot(cs, S, q) >= 0 ? 2 : 0;
          const setWorth = (n === 3 && sv < 8)
            ? Math.max(sv + ownBon, FLAGS.H1_CARD_OPT ? 8.2 : 6.8)
            : (sv + ownBon);
          baseVal = setWorth + (n - 3) * perCard;
        } else {
          if (n === 0) baseVal = 0;
          else if (n === 1) baseVal = FLAGS.H1_CARD_OPT ? (knownHand[0].s === 3 ? 4.5 : perCard * 0.95) : 2.4;
          else if (n === 2) {
            const hasWild = knownHand[0].s === 3 || knownHand[1].s === 3;
            const diffSym = knownHand[0].s !== knownHand[1].s;
            baseVal = FLAGS.H1_CARD_OPT
              ? (hasWild ? 7.2 : (diffSym ? 6.1 : 5.5))
              : (hasWild ? 6.0 : (diffSym ? 5.3 : 4.8));
          } else {
            baseVal = FLAGS.H1_CARD_OPT ? 8.5 : 7.4;
          }
        }
        return baseVal + extraCard * perCard;
      }
      const tot = cardCount + extraCard;
      if (FLAGS.H1_CARD_OPT) {
        // Exact combinatorial Fixed expected card value scaling with territory-match odds
        const scale = perCard / 3.0;
        const tbl = [0, 2.8, 5.9, 8.9, 11.4, 13.8];
        const raw = tot < tbl.length ? tbl[tot] : tbl[tbl.length - 1] + (tot - 5) * 2.95;
        return raw * scale;
      }
      const tbl = [0, 2.4, 5.1, 7.6, 9.8, 12.2];
      return tot < tbl.length ? tbl[tot] : tbl[tbl.length - 1] + (tot - (tbl.length - 1)) * CFG.CARD_FIXED_BASE;
    }

    const tv = expectedTradeVal(mode, S.k, terrCount);
    const tot = cardCount + extraCard;
    if (tot <= 0) return 0;
    if (knownHand) {
      const bs = pickBestSet(knownHand, S, q, mode, S.k);
      if (bs) {
        const cs = bs.map(i => knownHand[i]);
        const ownBon = FFA.bonusSpot(cs, S, q) >= 0 ? 2 : 0;
        return tv + ownBon + (knownHand.length - 3 + extraCard) * (tv / 3);
      }
    }
    if (tot >= 4) return tv * 0.95 + (tot - 3) * (tv / 3);
    return tot * (tv / 3);
  }

  // ==================== LEAF EVALUATION ====================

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
    const myCardTr = fairCardValue(simCards[p], myKnownHand, S, p, terrs[p], opts, !!myKnownHand && earnedCardForKnownHand);
    const myEff = troops[p] + myNextInc + myCardTr + CFG.BONUS_PERSIST * heldBon[p];

    let totalEff = myEff;
    let totalInc = myNextInc;
    let maxOppEff = 0;
    const G = CFG.POWER_G;
    let powSum = G !== 1.0 ? Math.pow(Math.max(1e-6, myEff), G) : 0;
    for (let q = 0; q < nP; q++) {
      if (q === p || terrs[q] <= 0) continue;
      const qCardTr = fairCardValue(simCards[q], null, S, q, terrs[q], opts, false);
      const qEff = troops[q] + qCardTr + CFG.BONUS_PERSIST * heldBon[q];
      totalEff += qEff;
      if (G !== 1.0) powSum += Math.pow(Math.max(1e-6, qEff), G);
      if (qEff > maxOppEff) maxOppEff = qEff;
      if (FLAGS.H8_INCOME_SURV) totalInc += FFA.incomeN(S, q, ctx, opts.capSet);
    }

    let score = G !== 1.0
      ? Math.min(99.5, 100.0 * Math.pow(Math.max(1e-6, myEff), G) / Math.max(1e-9, powSum))
      : (100.0 * myEff / Math.max(1.0, totalEff));

    // V21_PASSIVE_LEADER: activate head-to-head leader check ONLY when >=1 strictly inert (Neutral)
    // or single-stack turtle (Shaft) seat is alive at the table (zero false positives in Apex/Top-5!).
    if (FLAGS.V21_PASSIVE_LEADER && aliveCnt >= 3 && maxOppEff > 0) {
      const memCur = MEM_CACHE.get(ctx);
      let passiveSeats = 0;
      if (memCur) {
        for (let q = 0; q < nP; q++) {
          if (q === p || terrs[q] <= 0) continue;
          if ((memCur.turnsSeen[q] >= 2 && memCur.inertScore[q] >= 0.65) || (memCur.turnsSeen[q] >= 3 && memCur.turtleScore[q] >= 0.72)) {
            passiveSeats++;
          }
        }
      }
      if (passiveSeats >= 1) {
        const alpha = CFG.LEADER_BLEND;
        const h2h = 100.0 * myEff / (myEff + maxOppEff);
        score = (1.0 - alpha) * score + alpha * h2h;
      }
    }

    // V21_LEADER_SHARE: runaway-gated head-to-head share against #1 rival!
    // Stays near 0 on balanced tables (no kingmaking vs Seer 1/Top-5), ramps smoothly when one rival
    // starts snowballing off feeders in mixed lobbies!
    if (FLAGS.V21_LEADER_SHARE && aliveCnt >= 3 && maxOppEff > 0) {
      const avgOppEff = (totalEff - myEff) / Math.max(1, aliveCnt - 1);
      const leadRatio = maxOppEff / Math.max(1.0, avgOppEff);
      const excess = maxOppEff >= myEff * 0.85
        ? Math.max(0.0, Math.min(1.0, (leadRatio - CFG.LEADER_TRIG) / 0.65))
        : 0.0;
      const alpha = CFG.LEADER_BASE + CFG.LEADER_BLEND * excess;
      if (alpha > 1e-4) {
        const h2h = 100.0 * myEff / (myEff + maxOppEff);
        score = (1.0 - alpha) * score + alpha * h2h;
      }
    }

    // H3: Single-stack mobile retaliation hub geometry bonus
    if (FLAGS.H3_HUB_RETAL && (aliveCnt >= 3 || FLAGS.H3_IN_1V1)) {
      const topo = getTopology(ctx);
      let maxS = 0, maxI = -1, trapped = 0;
      for (const i of ctx.live) {
        if (S.o[i] !== p) continue;
        if (S.t[i] > maxS) { maxS = S.t[i]; maxI = i; }
        if (S.t[i] >= 3 && !isEnemyBorder(S, i, p, ctx)) trapped += S.t[i] - 1;
      }
      if (maxI >= 0 && troops[p] > 0) {
        const rawConc = maxS / troops[p];
        const conc = FLAGS.V21_HUB_SOFT ? Math.min(0.72, rawConc) : rawConc;
        const mob = isEnemyBorder(S, maxI, p, ctx) ? topo.hubScore[maxI] : 0;
        const trapRatio = trapped / troops[p];
        score += CFG.HUB_MOBILITY_W * (conc * (1.2 + mob * 2.0) - trapRatio * 2.5);
      }
    }

    // H9: Good-Neighbor anti-fragmentation (penalize spreading army into multiple small static border walls)
    if (FLAGS.H9_GOOD_NEIGHBOR && aliveCnt >= 3 && troops[p] >= 12) {
      let splitWalls = 0, maxS = 0;
      for (const i of ctx.live) {
        if (S.o[i] !== p) continue;
        if (S.t[i] > maxS) maxS = S.t[i];
        if (S.t[i] >= 4) splitWalls++;
      }
      // Prefer 1 unified retaliation stack (or 2 max) over 3+ fragmented guard stacks
      if (splitWalls > 2) score -= (splitWalls - 2) * 0.45;
      if (maxS >= troops[p] * 0.55) score += 0.35;
    }

    // H10: Super-continent border compression efficiency (NA+SA=2.33, EU+AF=1.60 vs isolated +2 Aus ceiling)
    if (FLAGS.H10_SUPER_CONT && aliveCnt >= 3 && heldBon[p] > 0) {
      // Count distinct exterior enemy-touching gates across all continents we own
      const myContTerr = new Set();
      for (const ct of ctx.conts) {
        if (!ct.m.length || !ct.bonus) continue;
        if (ct.m.every(x => S.o[x] === p)) for (const x of ct.m) myContTerr.add(x);
      }
      let extGates = 0;
      for (const x of myContTerr) {
        if (ctx.adj[x].some(w => !myContTerr.has(w))) extGates++;
      }
      const eff = heldBon[p] / Math.max(1, extGates);
      score += (heldBon[p] >= 5 ? eff * 0.55 : eff * 0.20);
    }

    // H6: In 1v1, explicit reward for crossing the 21-territory production threshold & keeping enemy main stack locked!
    if (FLAGS.H6_GM_ENDGAME && aliveCnt === 2) {
      if (terrs[p] >= 21) score += 2.2;
      else if (terrs[p] >= 18) score += 0.9;
      // Check if opponent's biggest stack is trapped behind their own territories (huge 1v1 tempo win!)
      let eBig = -1, eBigT = 0;
      for (const i of ctx.live) if (S.o[i] >= 0 && S.o[i] !== p && S.t[i] > eBigT) { eBigT = S.t[i]; eBig = i; }
      if (eBig >= 0 && eBigT >= 6 && !isEnemyBorder(S, eBig, S.o[eBig], ctx)) score += 3.5;
    }

    // H8: Income-share blend + survival bounty-risk penalty (avoiding 5th/6th busts!)
    if (FLAGS.H8_INCOME_SURV) {
      const incShare = 100.0 * myNextInc / Math.max(1.0, totalInc);
      score = (1.0 - CFG.INCOME_BLEND) * score + CFG.INCOME_BLEND * incShare;
      // Penalize being in kill-bounty danger zone (low territories/troops while holding 3-5 cards!)
      const myCardsEnd = simCards[p];
      if (aliveCnt >= 3 && terrs[p] <= 5 && myCardsEnd >= 3) {
        const maxOppTr = Math.max(...Array.from({ length: nP }, (_, q) => q === p ? 0 : troops[q]));
        if (troops[p] < maxOppTr * 0.55) {
          score -= CFG.SURV_RISK_W * (myCardsEnd - 2) * (6 - terrs[p]) * 0.35;
        }
      }
    }

    // Imminent elimination avoidance (Claude/Sterling danger penalty)
    if (CFG.DANGER_W > 0 && aliveCnt >= 3) {
      const best = new Int32Array(nP);
      for (const i of ctx.live) {
        if (S.o[i] !== p) continue;
        for (const w of ctx.adj[i]) {
          const o = S.o[w];
          if (o >= 0 && o !== p && S.t[w] > best[o]) best[o] = S.t[w];
        }
      }
      const cost = troops[p] * 1.18 + terrs[p] + 1;
      let dg = 0;
      for (let q = 0; q < nP; q++) if (best[q]) {
        const force = best[q] - 1 + FFA.incomeN(S, q, ctx, opts.capSet) + (simCards[q] >= 3 ? 7 : 0);
        dg = Math.max(dg, Math.min(1, Math.max(0, (force / cost - 0.4) / 0.6)));
      }
      score *= 1 - CFG.DANGER_W * dg * Math.min(1, 0.5 + 0.1 * simCards[p]);
    }

    return Math.min(99.5, score);
  }

  // ==================== EXPECTED-OUTCOME SIMULATION PRIMITIVES ====================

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
        const mi = FLAGS.MIN3_SIM ? Math.min(3, survCommit) : 1;
        S.t[w] = mi;
        S.t[f] = totalSurv + 1 - mi;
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

  // Check if capturing territory w would unlock a large trapped enemy stack (H6 No-Unlock Mask!)
  function wouldUnlockEnemyStack(S, p, w, ctx) {
    for (const z of ctx.adj[w]) {
      const oz = S.o[z];
      if (oz < 0 || oz === p) continue;
      if (S.t[z] >= 5 && !isEnemyBorder(S, z, oz, ctx)) return true;
    }
    return false;
  }

  function fastFrontierFortify(S, p, ctx) {
    const gates = ownedThreatGates(S, p, ctx);
    const topo = FLAGS.H3_HUB_RETAL ? getTopology(ctx) : null;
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
          if (topo) sc += topo.hubScore[d] * 14 + S.t[d] * 0.6; // unify on high-reach hub!
          if (sc > bs) { bs = sc; best = d; }
        }
        S.t[best] += S.t[bigInt] - 1;
        S.t[bigInt] = 1;
        return [bigInt, best, S.t[best]];
      }
    }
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

  function simOpponentTurn(T, q, me, simCards, mem, ctx, opts, isCap, bbBattle) {
    // V21_PASSIVE_OBS: If opponent q has been totally inert (0 deploy, 0 attacks for >=2 rounds, e.g. Neutral),
    // skip simulating them deploying/breaking bonuses!
    if (FLAGS.V21_PASSIVE_OBS && mem && mem.turnsSeen[q] >= 2 && mem.inertScore[q] >= 0.65) {
      return;
    }

    const nP = opts.nPlayers;
    let pool = FFA.incomeN(T, q, ctx, opts.capSet);
    const mode = opts.cards || 'fixed';
    if (simCards[q] >= 4) {
      const tv = expectedTradeVal(mode, T.k, 7);
      pool += Math.round(tv);
      simCards[q] -= 3;
      T.k++;
    }

    const fronts = frontierTerrs(T, q, ctx);
    if (!fronts.length) return;

    const terrs = new Int16Array(nP);
    const troops = new Int32Array(nP);
    let leader = -1, leadScore = -1, aliveCnt = 0;
    let secondScore = -1;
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
      const sc = troops[u] + terrs[u] * 1.5 + FFA.incomeN(T, u, ctx, opts.capSet) * 2.0;
      if (sc > leadScore) { secondScore = leadScore; leadScore = sc; leader = u; }
      else if (sc > secondScore) secondScore = sc;
    }

    // H7 / V21_PASSIVE_OBS: model ONLY truly inert (Neutral) or strict single-stack turtles (Shaft)
    // as non-breakers — never falsely flagging active card-takers like Seer 1 or AIParam!
    const meIsRunaway = FLAGS.H7_OPP_MODEL_V2 && (leader === me) && (leadScore > secondScore * 1.22);
    const qIsPassive = (FLAGS.H7_OPP_MODEL_V2 && mem && mem.turnsSeen[q] >= 3 && mem.turtleScore[q] > 0.65)
      || (FLAGS.V21_PASSIVE_OBS && mem && mem.turnsSeen[q] >= 3 && mem.turtleScore[q] >= 0.72);

    // Priority A: Opportunistic elimination of a weak player with cards (or last opponent)
    let elimDone = false;
    let bestVictim = -1, bestEntry = -1, bestVScore = -1e9;
    if (!qIsPassive) {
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
          const sc = simCards[v] * 12 + (aliveCnt === 2 ? 100 : 0) + (v === me && meIsRunaway ? 15 : 0) - troops[v];
          if (sc > bestVScore) { bestVScore = sc; bestVictim = v; bestEntry = entry; }
        }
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
          const tv = Math.round(expectedTradeVal(mode, T.k, terrs[q]));
          simCards[q] -= 3;
          T.k++;
          let bf = -1, bt = -1;
          for (const i of ctx.live) if (T.o[i] === q && isEnemyBorder(T, i, q, ctx) && T.t[i] > bt) { bt = T.t[i]; bf = i; }
          if (bf >= 0) T.t[bf] += tv;
        }
      }
    }

    // Priority B: Break an exposed rival-held continent (with H7: 2-hop break threat + MP-MIX leader focus!)
    if (!deployed && !qIsPassive) {
      const cmeta = getContMeta(T, q, ctx);
      let bestBreak = null, bestBSc = 0;
      for (const cm of cmeta) {
        if (cm.owner < 0 || cm.owner === q) continue;
        const focusMult = (cm.owner === leader ? (meIsRunaway && cm.owner === me ? 4.4 : 3.5) : 2.6);
        for (const f of fronts) {
          for (const w of ctx.adj[f]) {
            if (cm.inSet.has(w)) {
              const need = minDeployForOdds(T.t[f], T.t[w], isCap(w), 0.78, pool, bbBattle);
              if (need <= pool) {
                const commit = T.t[f] - 1 + need;
                const st = bbStats(commit, T.t[w], isCap(w), bbBattle);
                const expLoss = commit - st.expA;
                const val = cm.ct.bonus * focusMult - expLoss * 1.15 - need * 0.15;
                if (val > bestBSc) { bestBSc = val; bestBreak = { f, bridge: -1, w, need }; }
              }
            } else if (FLAGS.H7_OPP_MODEL_V2 && T.o[w] >= 0 && T.o[w] !== q && T.t[w] <= 2) {
              // H7: Check 2-hop break through a 1-2 troop buffer (strong bots like Seer 1 & Reaper do this!)
              for (const z of ctx.adj[w]) {
                if (!cm.inSet.has(z)) continue;
                const totalD = T.t[w] + T.t[z] + 1;
                const need = minDeployForOdds(T.t[f], totalD, isCap(z), 0.78, pool, bbBattle);
                if (need <= pool) {
                  const val = cm.ct.bonus * focusMult - totalD * 1.1 - need * 0.2 - 1.5;
                  if (val > bestBSc) { bestBSc = val; bestBreak = { f, bridge: w, w: z, need }; }
                }
              }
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
        if (bestBreak.bridge >= 0) {
          const r1 = simExpAttack(T, q, bestBreak.f, bestBreak.bridge, ctx, isCap, bbBattle, false);
          if (r1.won) {
            gotCard = true;
            simExpAttack(T, q, bestBreak.bridge, bestBreak.w, ctx, isCap, bbBattle, true);
          }
        } else {
          const r = simExpAttack(T, q, bestBreak.f, bestBreak.w, ctx, isCap, bbBattle, true);
          if (r.won) gotCard = true;
        }
      }
    }

    // Priority C: Complete an easy unowned continent
    if (!deployed && !qIsPassive) {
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

    // Priority D: Standard frontier deploy
    if (!deployed && pool > 0) {
      const gates = ownedThreatGates(T, q, ctx);
      let bestSpot = fronts[0], bestSc = -1e9;
      for (const f of fronts) {
        let sc = T.t[f] * 0.5;
        if (gates.has(f)) sc += 20 + Math.max(0, maxAdjEnemy(T, f, q, ctx) - T.t[f]) * 2.5;
        for (const w of ctx.adj[f]) {
          if (T.o[w] >= 0 && T.o[w] !== q) {
            if (T.t[w] <= 2) sc += 4;
            if (T.o[w] === leader) sc += (meIsRunaway && T.o[w] === me) ? 4 : 2;
          }
        }
        if (sc > bestSc) { bestSc = sc; bestSpot = f; }
      }
      T.t[bestSpot] += pool;
      pool = 0;
    }

    // Safe card / endgame push
    const maxExtra = qIsPassive ? 1 : (aliveCnt === 2 ? 10 : (aliveCnt === 3 ? 4 : (elimDone ? 1 : 2)));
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

  function evaluateOneTurnAhead(S_afterMyTurn, p, myKnownHandAfter, simCardsOverride, mem, ctx, opts, deps) {
    const isCap = deps.isCap || (() => false);
    const bbBattle = deps.bbBattle;
    const nP = opts.nPlayers;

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
      simOpponentTurn(T, q, p, simCards, mem, ctx, opts, isCap, bbBattle);
      if (!FFA.isAlive(T, p, ctx)) return 0.0;
      const wq = FFA.checkWinner(T, nP, ctx, opts);
      if (wq) return wq.winner === p ? 100.0 : 0.0;
    }

    return evalTroopShare(T, p, simCards, myKnownHandAfter, earnedCap, ctx, opts);
  }

  // ==================== MATHEMATICAL SUB-OPTIMIZERS ====================

  function bestLeftoverFrontier(S, p, ctx, preferSet) {
    const fronts = frontierTerrs(S, p, ctx);
    if (!fronts.length) return ownTerrs(S, p, ctx)[0] ?? -1;
    const gates = ownedThreatGates(S, p, ctx);
    const topo = FLAGS.H3_HUB_RETAL ? getTopology(ctx) : null;
    let best = fronts[0], bs = -1e9;
    for (const f of fronts) {
      let sc = Math.min(S.t[f], 25) * 0.4;
      if (gates.has(f)) sc += 35 + Math.max(0, maxAdjEnemy(S, f, p, ctx) + 3 - S.t[f]) * 3.0;
      if (preferSet && preferSet.has(f)) sc += 15;
      if (topo) sc += topo.hubScore[f] * 12;
      for (const w of ctx.adj[f]) if (S.o[w] >= 0 && S.o[w] !== p && S.t[w] <= 2) sc += 2;
      if (sc > bs) { bs = sc; best = f; }
    }
    return best;
  }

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
          contIdx: cm.idx, contBonus: cm.ct.bonus, owner: cm.owner,
          entry, path, minDeploy: lo, expLoss: res.loss, prob: res.prob, optScore: totalScore
        };
      }
    }
    return bestPlan;
  }

  function optimizeTakeContinent(S, p, cm, pool, existingGates, ctx, opts, isCap, bbBattle) {
    if (cm.owner === p || cm.enemyCnt === 0 || cm.enemyCnt > 9) return null;

    // H2: Grandmaster Rounds 1-3 payback filter & Australia early-brawl trap guard
    const round = opts.roundIdx || 0;
    if (FLAGS.H2_GM_OPENING && round <= 2) {
      const estLoss = cm.enemyTr * 0.85 + cm.enemyCnt * 0.35;
      const isAus = (cm.ct.bonus === 2 && cm.gates.length === 1);
      const payback = estLoss / Math.max(1, cm.ct.bonus) + (isAus && cm.enemyTr >= 4 ? 1.5 : 0);
      const maxPayback = (p >= 3) ? 3.0 : 3.5;
      if (payback > maxPayback) return null;
    }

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
      let prob = 1.0, totalLoss = 0;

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

      let chosenDeploys = pool > 0 ? [[entry, pool]] : [];
      let chosenRes = fullRes;
      let score = fullRes.prob * 20 - fullRes.totalLoss * 1.3 + Math.min(fullRes.minGateGuard, 15) * 0.8;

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
          contIdx: cm.idx, contBonus: cm.ct.bonus,
          deploys: chosenDeploys, minDeploy, entry,
          attacks: chosenRes.attacks, prob: chosenRes.prob,
          expLoss: chosenRes.totalLoss, optScore: score
        };
      }
    }

    if (!bestPlan && rankedEntries.length >= 2 && pool >= 4) {
      const e1 = rankedEntries[0], e2 = rankedEntries[1];
      const half = Math.ceil(pool * 0.5);
      const splitDeps = [[e1, half], [e2, pool - half]];
      const res = runOrder(splitDeps);
      if (res) {
        bestPlan = {
          tag: 'TAKE2_' + cm.ct.name,
          contIdx: cm.idx, contBonus: cm.ct.bonus,
          deploys: splitDeps, minDeploy: pool, entry: e1,
          attacks: res.attacks, prob: res.prob, expLoss: res.totalLoss,
          optScore: res.prob * 20 - res.totalLoss * 1.3
        };
      }
    }

    return bestPlan;
  }

  function optimizeElimPlayer(S, p, victim, pool, ctx, opts, isCap, bbBattle) {
    const vNodes = [];
    let vTroops = 0;
    for (const i of ctx.live) {
      if (S.o[i] === victim) { vNodes.push(i); vTroops += S.t[i]; }
    }
    if (!vNodes.length || vNodes.length > 12) return null;

    const vCards = opts.hands && opts.hands[victim] ? opts.hands[victim].length : (S.c[victim] || 0);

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

    const N = S.o.length;
    const pocketEntries = [];
    for (const pk of pockets) {
      const dist = new Float64Array(N).fill(1e9);
      const parent = new Int16Array(N).fill(-1);
      const hops = new Int8Array(N).fill(99);
      const pq = [];
      for (const f of ctx.live) {
        if (S.o[f] === p && isEnemyBorder(S, f, p, ctx)) {
          dist[f] = -Math.min(S.t[f] - 1, 15) * 0.5;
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
        if (hops[v] >= 3) continue;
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
      if (bestTarget < 0) return null;
      pocketEntries.push({ pk, entry: bestEntry, bridges: bestBridges, estNeed: Math.ceil(bestBridgeCost) });
    }

    let sumNeed = 0;
    for (const pe of pocketEntries) sumNeed += pe.estNeed;
    if (sumNeed > pool + 5) return null;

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

    return { tag: 'ELIM_P' + victim, victim, vCards, deploys, attacks, prob, expLoss: totalLoss };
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
    const maxPotentialTrade = Math.floor((myCards + totalOppCards) / 3) * expectedTradeVal(opts.cards || 'fixed', S.k, myTerr);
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
          const mi = FLAGS.MIN3_SIM ? Math.min(3, consSurv) : 1;
          T.t[bw] = mi;
          T.t[bf] = totalSurv + 1 - mi;
        } else {
          T.t[bf] = 1;
          T.t[bw] = totalSurv;
        }
        attacks.push([bf, bw, bMin]);

        if (!FFA.isAlive(T, targetOwner, ctx)) {
          simCards[p] += simCards[targetOwner];
          simCards[targetOwner] = 0;
          while (simCards[p] >= 5) {
            const tv = Math.round(expectedTradeVal(opts.cards || 'fixed', T.k, myTerr));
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

  // ==================== PLAN SIMULATION & CURATED MACRO-MOVES ====================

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
      const [f, w, leaveMin, sliderCap] = plan.attacks[idx];
      if (T.o[f] !== p || T.t[f] < 2 || T.o[w] < 0 || T.o[w] === p) break;
      const beforeFail = cloneS(T);
      const targetOwner = T.o[w];

      // Support bounded slider-chip attack (H5) inside simulation
      let r;
      if (sliderCap && sliderCap < T.t[f] - 1) {
        const save = (T.t[f] - 1) - sliderCap;
        T.t[f] -= save;
        r = simExpAttack(T, p, f, w, ctx, isCap, bbBattle, leaveMin);
        T.t[f] += save;
      } else {
        r = simExpAttack(T, p, f, w, ctx, isCap, bbBattle, leaveMin);
      }

      if (r.prob < worstStepP) { worstStepP = r.prob; worstStepIdx = idx; }
      stepStates.push({ before: beforeFail, f, w, prob: r.prob });
      prob *= r.prob;
      if (!r.won) break;

      if (targetOwner >= 0 && !FFA.isAlive(T, targetOwner, ctx)) {
        const stolen = simCards[targetOwner];
        simCards[p] += stolen;
        myExtraStolenCards += stolen;
        simCards[targetOwner] = 0;
        let midTraded = 0;
        while (simCards[p] >= 5) {
          const myT = ownTerrs(T, p, ctx).length;
          const tv = Math.round(expectedTradeVal(opts.cards || 'fixed', T.k, myT));
          simCards[p] -= 3;
          myExtraStolenCards -= 3;
          T.k++;
          midTraded++;
          const drop = bestLeftoverFrontier(T, p, ctx, null);
          if (drop >= 0) T.t[drop] += tv;
        }
        // Simulate follow-up attacks from mid-turn trade cascade (up to 4 on H1 double-cash!)
        if (midTraded > 0) {
          const maxF = (FLAGS.H1_CARD_OPT && midTraded >= 2) ? 4 : 2;
          for (let fstep = 0; fstep < maxF; fstep++) {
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

    const handAfter = (myHand && myExtraStolenCards === 0) ? myHand : null;
    return { simWin: T, simFail: Tfail, prob, handAfter, simCardsAfter: simCards };
  }

  function generateCuratedPlans(S, p, pool, mem, ctx, opts, deps) {
    const isCap = deps.isCap || (() => false);
    const bbBattle = deps.bbBattle;
    const fronts = frontierTerrs(S, p, ctx);
    if (!fronts.length) return [];

    const cmeta = getContMeta(S, p, ctx);
    const gates = ownedThreatGates(S, p, ctx);
    const topo = (FLAGS.H2_GM_OPENING || FLAGS.H3_HUB_RETAL) ? getTopology(ctx) : null;
    const round = opts.roundIdx || 0;
    const plans = [];

    let aliveCnt = 0;
    const pTroops = new Int32Array(opts.nPlayers);
    for (const i of ctx.live) {
      const o = S.o[i];
      if (o >= 0 && o < opts.nPlayers) {
        if (pTroops[o] === 0) aliveCnt++;
        pTroops[o] += S.t[i];
      }
    }

    const defSpot = bestLeftoverFrontier(S, p, ctx, gates);

    let offSpot = fronts[0], offSc = -1e9;
    for (const f of fronts) {
      let sc = S.t[f] * 1.4 + (topo ? topo.hubScore[f] * 8 : 0);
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

    // H2/H3: Central Hub Consolidation / Asia Nomad Pivot (deploy on highest-reach frontier hub)
    if ((FLAGS.H2_GM_OPENING && round <= 4) || FLAGS.H3_HUB_RETAL) {
      let hubSpot = fronts[0], bestHub = -1e9;
      for (const f of fronts) {
        const sc = topo.hubScore[f] * 25 + Math.min(S.t[f], 20) * 0.9;
        if (sc > bestHub) { bestHub = sc; hubSpot = f; }
      }
      // Best cheap 1-troop card capture (or courteous evacuation out of a rival's obvious continent!)
      let evacAtk = null, evacSc = -1e9;
      for (const f of fronts) {
        let inRivalCont = false;
        if (FLAGS.H2_GM_OPENING) {
          for (const cm of cmeta) {
            if (cm.inSet.has(f) && cm.mine === 1 && cm.domOpp >= 0 && cm.domOppCnt >= cm.ct.m.length - 2) {
              inRivalCont = true; break;
            }
          }
        }
        for (const w of ctx.adj[f]) {
          if (S.o[w] < 0 || S.o[w] === p) continue;
          const d = S.t[w];
          if (d > 2) continue;
          const need = minDeployForOdds(S.t[f], d, isCap(w), 0.90, pool, bbBattle);
          if (need > pool) continue;
          const sc = (inRivalCont ? 12 : 0) + (f === hubSpot ? 8 : 0) - d * 3 - need * 0.5;
          if (sc > evacSc) { evacSc = sc; evacAtk = { f, w, need }; }
        }
      }
      if (evacAtk && pool > 0) {
        const depsH = [];
        if (evacAtk.f === hubSpot) depsH.push([hubSpot, pool]);
        else {
          if (evacAtk.need > 0) depsH.push([evacAtk.f, evacAtk.need]);
          if (pool - evacAtk.need > 0) depsH.push([hubSpot, pool - evacAtk.need]);
        }
        plans.push({
          tag: 'HUB_CONSOL',
          deploys: depsH,
          attacks: [[evacAtk.f, evacAtk.w, false]]
        });
      } else if (hubSpot !== defSpot && pool > 0) {
        plans.push({
          tag: 'HUB_PASS',
          deploys: [[hubSpot, pool]],
          attacks: []
        });
      }
    }

    // ---- MACRO 2: TAKE_CARD_AND_PASS ----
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
        // H4 Arco Selective Card-Skip Gate: skip card takes costing >2.6 expected troops in crowded midgame!
        if (FLAGS.H4_CARD_SKIP_VULT && aliveCnt >= 4 && expLoss > 2.6) continue;
        const wEnemyAfter = ctx.adj[w].some(z => z !== f && S.o[z] >= 0 && S.o[z] !== p);
        const leaveMin = fIsGate || !wEnemyAfter;
        let bonusProgress = 0;
        for (const cm of cmeta) {
          if (cm.inSet.has(w)) {
            if (cm.mine > 0 && cm.enemyCnt <= 3) bonusProgress += 2.0;
            if (cm.owner >= 0 && cm.owner !== p) bonusProgress += 1.5;
          }
        }
        // H4 Cresquin War Non-Interference: avoid poking a non-bleeding peaceful giant when weak targets exist
        let diploAdj = 0;
        if (FLAGS.H4_CARD_SKIP_VULT && mem && aliveCnt >= 4) {
          const ow = S.o[w];
          if (mem.warDrop[ow] >= 4.0) diploAdj -= 2.5; // don't interrupt a rival war prematurely unless killing!
          if (mem.turtleScore[ow] > 0.6) diploAdj += 1.0; // free safe card off a passive turtle
        }
        const sc = st.p * 20 - expLoss * 3.5 - need * 0.4 - (fIsGate && !leaveMin ? 5 : 0) + bonusProgress + diploAdj;
        if (sc > bestCardSc) { bestCardSc = sc; bestCardAtk = { f, w, need, leaveMin }; }
        if (f === offSpot && sc > bestOffSc) { bestOffSc = sc; bestCardFromOff = { f, w, need, leaveMin }; }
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
        if (atk.f === offSpot) depsB.push([offSpot, pool]);
        else if (atk.need <= pool) {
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

    // ---- MACRO 2B: CHEAP EXPANSION / TERRITORY THRESHOLD ----
    {
      const T = cloneS(S);
      if (pool > 0) T.t[offSpot] += pool;
      const atks = [];
      let curStack = offSpot;
      for (let step = 0; step < 4; step++) {
        let bf = -1, bw = -1, bSc = -1e9, bMin = false;
        for (const f of ctx.live) {
          if (T.o[f] !== p || T.t[f] < 4) continue;
          if (f !== curStack && gates.has(f)) continue;
          const a = T.t[f] - 1;
          for (const w of ctx.adj[f]) {
            if (T.o[w] < 0 || T.o[w] === p) continue;
            const d = T.t[w];
            if (d > 2) continue;
            if (FLAGS.H6_GM_ENDGAME && aliveCnt <= 3 && wouldUnlockEnemyStack(T, p, w, ctx)) continue;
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

    // ---- H13: CLUSTER-BRIDGE & MERGE (connect two separated friendly stacks through a 1-2 troop enemy!) ----
    if (FLAGS.H13_MERGE_CLUSTERS && aliveCnt >= 3) {
      const comp = new Int16Array(S.o.length).fill(-1);
      const compTr = [];
      let nComp = 0;
      for (const i of ctx.live) {
        if (S.o[i] !== p || comp[i] >= 0) continue;
        let tr = 0;
        const q = [i];
        comp[i] = nComp;
        for (let qi = 0; qi < q.length; qi++) {
          const v = q[qi];
          tr += S.t[v];
          for (const w of ctx.adj[v]) if (S.o[w] === p && comp[w] < 0) { comp[w] = nComp; q.push(w); }
        }
        compTr.push(tr);
        nComp++;
      }
      if (nComp >= 2) {
        let bestBridge = null, bestBSc = 0;
        for (const w of ctx.live) {
          if (S.o[w] < 0 || S.o[w] === p || S.t[w] > 2) continue;
          // Find distinct friendly components touching w
          const touchComps = new Set();
          let bestFrom = -1, bestFromT = -1;
          for (const f of ctx.adj[w]) {
            if (S.o[f] !== p) continue;
            touchComps.add(comp[f]);
            if (S.t[f] > bestFromT) { bestFromT = S.t[f]; bestFrom = f; }
          }
          if (touchComps.size < 2 || bestFrom < 0) continue;
          const need = minDeployForOdds(S.t[bestFrom], S.t[w], isCap(w), 0.90, pool, bbBattle);
          if (need > pool) continue;
          let sumJoined = 0;
          for (const c of touchComps) sumJoined += compTr[c];
          const sc = sumJoined * 2.0 - S.t[w] * 3.0 - need * 0.5 + (topo ? topo.hubScore[w] * 8 : 0);
          if (sc > bestBSc) { bestBSc = sc; bestBridge = { f: bestFrom, w, need }; }
        }
        if (bestBridge) {
          const depsM = [];
          const use = Math.min(pool, bestBridge.need + 1);
          if (use > 0) depsM.push([bestBridge.f, use]);
          const rem = pool - use;
          if (rem > 0) {
            if (defSpot === bestBridge.f && depsM.length) depsM[0][1] += rem;
            else depsM.push([defSpot, rem]);
          }
          plans.push({
            tag: 'MERGE_CLUSTERS',
            deploys: depsM,
            attacks: [[bestBridge.f, bestBridge.w, false]]
          });
        }
      }
    }

    // ---- H5: PASSIVE PARKING DENIAL & ANTI-TURTLE SLIDER-CHIPPING ----
    if ((FLAGS.H5_PARK_CHIP || FLAGS.H5_PARK_ONLY) && aliveCnt >= 3 && pool > 0) {
      let bestPark = -1, bestParkVal = 0;
      for (const cm of cmeta) {
        if (cm.ct.bonus < 3 || cm.owner >= 0 || cm.mine === 0 || cm.mine > 2) continue;
        if (cm.domOpp < 0 || cm.domOppCnt < Math.ceil(cm.ct.m.length * 0.65)) continue;
        for (const i of cm.ct.m) {
          if (S.o[i] === p && isEnemyBorder(S, i, p, ctx)) {
            const val = cm.ct.bonus * 3 + S.t[i] * 0.5;
            if (val > bestParkVal) { bestParkVal = val; bestPark = i; }
          }
        }
      }
      if (bestPark >= 0) {
        const depsP = [[bestPark, pool]];
        const atksP = [];
        if (bestCardAtk && bestCardAtk.need === 0 && bestCardAtk.f !== bestPark) {
          atksP.push([bestCardAtk.f, bestCardAtk.w, bestCardAtk.leaveMin]);
        }
        plans.push({ tag: 'PASSIVE_PARK', deploys: depsP, attacks: atksP });
      }

      // Bounded Slider-Chipping against a passive turtle outer buffer (only under full H5_PARK_CHIP)
      if (FLAGS.H5_PARK_CHIP && mem && aliveCnt <= 4) {
        let bestChip = null, bestChipSc = 0;
        for (const f of fronts) {
          if (S.t[f] < 8) continue;
          for (const w of ctx.adj[f]) {
            const ow = S.o[w];
            if (ow < 0 || ow === p) continue;
            if (mem.turtleScore[ow] < 0.55) continue;
            if (S.t[w] < 4 || S.t[w] > 14) continue;
            if (wouldUnlockEnemyStack(S, p, w, ctx)) continue;
            // Bounded 5-8 troop slider blitz to chip with 3v2 attacker advantage without risking full stack!
            const capAmt = Math.min(8, Math.max(4, S.t[f] - 6));
            if (capAmt >= 4 && capAmt < S.t[f] - 1) {
              const sc = S.t[w] + mem.turtleScore[ow] * 10;
              if (sc > bestChipSc) { bestChipSc = sc; bestChip = { f, w, capAmt }; }
            }
          }
        }
        if (bestChip) {
          plans.push({
            tag: 'SLIDER_CHIP',
            deploys: [[bestChip.f, pool]],
            attacks: [[bestChip.f, bestChip.w, true, bestChip.capAmt]]
          });
        }
      }
    }

    // ---- MACRO 3: TAKE_BONUS(ES) ----
    const takePlans = [];
    for (const cm of cmeta) {
      if (cm.owner === p) continue;
      const tp = optimizeTakeContinent(S, p, cm, pool, gates, ctx, opts, isCap, bbBattle);
      if (tp) {
        takePlans.push(tp);
        plans.push({ tag: tp.tag, deploys: tp.deploys, attacks: tp.attacks });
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

    // ---- MACRO 4: BREAK_BONUS(ES) (1-, 2-, and 3-bonus subsets) ----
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
      for (let k = 1; k < b.path.length; k++) atks.push([b.path[k - 1], b.path[k], k === b.path.length - 1]);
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
            for (const b of bs) for (let m = 1; m < b.path.length; m++) atks.push([b.path[m - 1], b.path[m], m === b.path.length - 1]);
            breakSubsets.push({
              priority: (bs[0].contBonus + bs[1].contBonus + bs[2].contBonus) * 3 - (bs[0].expLoss + bs[1].expLoss + bs[2].expLoss),
              plan: { tag: 'BREAK_3', deploys: [...alloc.entries()], attacks: atks }
            });
          }
        }
      }
    }

    breakSubsets.sort((a, b) => b.priority - a.priority);
    for (const bs of breakSubsets.slice(0, CFG.MAX_BREAK_SUBSETS)) plans.push(bs.plan);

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

    // ---- MACRO 5: ELIMINATE A PLAYER FOR CARDS (+ H11 2-victim mid-turn chain-kill solver!) ----
    const myCardsCur = opts.hands && opts.hands[p] ? opts.hands[p].length : (S.c[p] || 0);
    for (let v = 0; v < opts.nPlayers; v++) {
      if (v === p || !FFA.isAlive(S, v, ctx)) continue;
      const ep = optimizeElimPlayer(S, p, v, pool, ctx, opts, isCap, bbBattle);
      if (!ep) continue;
      plans.push({ tag: ep.tag, deploys: ep.deploys, attacks: ep.attacks });

      // H11: If eliminating v triggers a mid-turn forced trade (5+ cards), check if a 2nd victim v2 is killable!
      if (FLAGS.H11_CHAIN_KILL && myCardsCur + ep.vCards >= 5) {
        const Tmid = cloneS(S);
        for (const [spot, amt] of ep.deploys) Tmid.t[spot] += amt;
        let ok1 = true;
        for (const [f, w, lm] of ep.attacks) {
          const r = simExpAttack(Tmid, p, f, w, ctx, isCap, bbBattle, lm);
          if (!r.won) { ok1 = false; break; }
        }
        if (ok1 && !FFA.isAlive(Tmid, v, ctx)) {
          const midPool = Math.round(expectedTradeVal(opts.cards || 'fixed', Tmid.k, ownTerrs(Tmid, p, ctx).length));
          let bestChain = null;
          for (let v2 = 0; v2 < opts.nPlayers; v2++) {
            if (v2 === p || v2 === v || !FFA.isAlive(Tmid, v2, ctx)) continue;
            const ep2 = optimizeElimPlayer(Tmid, p, v2, midPool, ctx, opts, isCap, bbBattle);
            if (ep2 && (!bestChain || ep2.vCards > bestChain.vCards)) bestChain = ep2;
          }
          if (bestChain) {
            plans.push({
              tag: 'ELIM_CHAIN_' + v + '_' + bestChain.victim,
              deploys: ep.deploys,
              attacks: ep.attacks.concat(bestChain.attacks)
            });
          }
        }
      }
    }

    // ---- MACRO 6: POSITIVE-EV STACK STRIKE ----
    let bestStrike = null, bestStrikeSc = 0.8;
    const minTargetD = aliveCnt <= 3 ? 2 : 3;
    for (const f of fronts) {
      const a = S.t[f] - 1 + pool;
      if (a < 4) continue;
      for (const w of ctx.adj[f]) {
        if (S.o[w] < 0 || S.o[w] === p) continue;
        const d = S.t[w];
        if (d < minTargetD) continue;
        if (FLAGS.H6_GM_ENDGAME && aliveCnt <= 3 && wouldUnlockEnemyStack(S, p, w, ctx)) continue;
        const commit = optimalBlitzCommit(a, d, isCap(w), bbBattle);
        const st = bbStats(commit, d, isCap(w), bbBattle);
        if (st.p < 0.80) continue;
        const swing = d - (commit - st.expA);
        if (swing > bestStrikeSc) { bestStrikeSc = swing; bestStrike = { f, w }; }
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
            if (FLAGS.H6_GM_ENDGAME && aliveCnt <= 3 && wouldUnlockEnemyStack(T, p, w, ctx)) continue;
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

    // ---- MACRO 7: HEADS-UP / 3-PLAYER MULTI-STACK OFFENSIVE PUSH (enhanced by H6!) ----
    if (aliveCnt <= 3) {
      const topDep = fronts.slice().sort((a, b) => {
        const sa = S.t[a] * 2 + adjEnemyTroops(S, a, p, ctx) * 0.6;
        const sb = S.t[b] * 2 + adjEnemyTroops(S, b, p, ctx) * 0.6;
        return sb - sa;
      }).slice(0, 3);

      // H6: Check if we are behind in 1v1 and should consider a >52% first-strike collision on enemy's main stack!
      let oppMaxTr = 0;
      for (let q = 0; q < opts.nPlayers; q++) if (q !== p && pTroops[q] > oppMaxTr) oppMaxTr = pTroops[q];
      const behind1v1 = FLAGS.H6_GM_ENDGAME && aliveCnt === 2 && (pTroops[p] + pool < oppMaxTr * 0.95);

      for (let ti = 0; ti < topDep.length; ti++) {
        const depSpot = topDep[ti];
        const T = cloneS(S);
        if (pool > 0) T.t[depSpot] += pool;
        const atks = [];
        const maxSteps = aliveCnt === 2 ? 24 : 10;

        for (let step = 0; step < maxSteps; step++) {
          const oppBonusTerr = new Set();
          for (const ct of ctx.conts) {
            if (!ct.m.length || !ct.bonus) continue;
            const o0 = T.o[ct.m[0]];
            if (o0 >= 0 && o0 !== p && ct.m.every(x => T.o[x] === o0)) {
              for (const x of ct.m) oppBonusTerr.add(x);
            }
          }
          let eb = -1, ebT = 0, myTerrCnt = 0;
          for (const i of ctx.live) {
            if (T.o[i] === p) myTerrCnt++;
            else if (T.o[i] >= 0 && T.t[i] > ebT) { ebT = T.t[i]; eb = i; }
          }

          let bf = -1, bw = -1, bSc = -1e9, bMin = false;
          for (const f of ctx.live) {
            if (T.o[f] !== p || T.t[f] < 3) continue;
            const a = T.t[f] - 1;
            for (const w of ctx.adj[f]) {
              if (T.o[w] < 0 || T.o[w] === p) continue;
              // H6 No-Unlock Mask: NEVER conquer a territory that unlocks a trapped enemy interior stack!
              if (FLAGS.H6_GM_ENDGAME && wouldUnlockEnemyStack(T, p, w, ctx) && w !== eb) continue;
              const d = T.t[w];
              const commit = optimalBlitzCommit(a, d, isCap(w), bbBattle);
              const st = bbStats(commit, d, isCap(w), bbBattle);
              const isBig = (w === eb && d >= 4);
              const isBreak = oppBonusTerr.has(w);
              const minP = (isBig && behind1v1) ? 0.52 : (isBreak ? 0.72 : (isBig ? 0.74 : 0.78));
              if (st.p < minP) continue;
              const expLoss = commit - st.expA;
              const swing = d - expLoss;
              // H6: Pushing to 21 territories in 1v1 justifies hitting cheap 1-2 stacks aggressively!
              const need21 = FLAGS.H6_GM_ENDGAME && aliveCnt === 2 && myTerrCnt < 21 && d <= 2;
              if (!isBreak && !isBig && !need21 && swing < (aliveCnt === 2 ? -0.35 : 0.15)) continue;
              let wEn = 0, fOth = 0;
              for (const z of ctx.adj[w]) if (T.o[z] >= 0 && T.o[z] !== p) wEn++;
              for (const z of ctx.adj[f]) if (z !== w && T.o[z] >= 0 && T.o[z] !== p) fOth++;
              const lm = (wEn === 0 && fOth > 0);
              const sc = swing * 2.5 + (isBreak ? 18 : 0) + (isBig ? d * 1.5 : 0) + (need21 ? 7 : 0) + (wEn === 0 ? 5 : 0) + st.p * 8;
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

    // Deduplicate
    const uniq = [];
    const seenSig = new Set();
    for (const pl of plans) {
      const sig = pl.deploys.map(x => x[0] + ':' + x[1]).join(',') + '|' + pl.attacks.map(x => x[0] + '>' + x[1] + (x[2] ? 'm' : '') + (x[3] ? 'c' + x[3] : '')).join(';');
      if (!seenSig.has(sig)) { seenSig.add(sig); uniq.push(pl); }
    }
    return uniq;
  }

  function sampleOutcome(S, p, plan, mem, ctx, opts, deps, myHand, rnd) {
    const isCap = deps.isCap || (() => false);
    const bb = deps.bbBattle;
    const T = cloneS(S);
    const nP = opts.nPlayers;
    for (const [q, n] of plan.deploys) if (q >= 0 && T.o[q] === p) T.t[q] += n;
    const sc = new Int8Array(nP);
    for (let q = 0; q < nP; q++) sc[q] = opts.hands && opts.hands[q] ? opts.hands[q].length : 0;
    if (myHand) sc[p] = myHand.length;
    let changed = false;
    for (const atk of plan.attacks) {
      const f = atk[0], w = atk[1], lm = atk[2], sliderCap = atk[3];
      if (T.o[f] !== p || T.t[f] < 2 || T.o[w] < 0 || T.o[w] === p) break;
      const maxA = T.t[f] - 1, d = T.t[w];
      if (!sliderCap && bbStats(maxA, d, isCap(w), bb).p < 0.62) break;
      const c = sliderCap ? Math.min(maxA, sliderCap) : optimalBlitzCommit(maxA, d, isCap(w), bb);
      const res = maxA - c;
      const r = bb(c, d, isCap(w));
      let u = rnd(), won = false, k = 0;
      for (let i = c; i >= 1; i--) { u -= r.w[i] || 0; if (u <= 0) { won = true; k = i; break; } }
      if (!won) {
        k = d;
        for (let j = 1; j <= d; j++) { u -= r.l[j] || 0; if (u <= 0) { k = j; break; } }
        T.t[f] = 1 + res;
        T.t[w] = k;
        if (!sliderCap) break;
        continue;
      }
      const ow = T.o[w];
      T.o[w] = p;
      T.cap = 1;
      if (lm || (!isEnemyBorder(T, w, p, ctx) && isEnemyBorder(T, f, p, ctx))) {
        const mi = FLAGS.MIN3_SIM ? Math.min(3, k) : 1;
        T.t[w] = mi;
        T.t[f] = k + res + 1 - mi;
      } else {
        T.t[f] = 1;
        T.t[w] = k + res;
      }
      if (ow >= 0 && !FFA.isAlive(T, ow, ctx)) {
        if (sc[ow]) changed = true;
        sc[p] += sc[ow];
        sc[ow] = 0;
        while (sc[p] >= 5) {
          const myT = ownTerrs(T, p, ctx).length;
          sc[p] -= 3;
          const g = bestLeftoverFrontier(T, p, ctx, null);
          if (g >= 0) T.t[g] += Math.round(expectedTradeVal(opts.cards || 'fixed', T.k, myT));
          T.k++;
        }
      }
    }
    fastFrontierFortify(T, p, ctx);
    return evaluateOneTurnAhead(T, p, changed ? null : myHand, sc, mem, ctx, opts, deps);
  }

  function chooseBestPlan(S, p, pool, myHand, mem, ctx, opts, deps) {
    const isCap = deps.isCap || (() => false);
    const bbBattle = deps.bbBattle;
    const cands = generateCuratedPlans(S, p, pool, mem, ctx, opts, deps);
    if (!cands.length) return null;

    let best = null, bestVal = -1e9;
    const all = CFG.DICE_SAMPLES > 0 ? [] : null;
    for (const pl of cands) {
      const sim = simulatePlan(S, p, pl, ctx, opts, isCap, bbBattle, myHand);
      const vWin = evaluateOneTurnAhead(sim.simWin, p, sim.handAfter, sim.simCardsAfter, mem, ctx, opts, deps);
      let val = vWin;
      if (sim.simFail && sim.prob < 0.96) {
        const vFail = evaluateOneTurnAhead(sim.simFail, p, myHand, null, mem, ctx, opts, deps);
        val = sim.prob * vWin + (1.0 - sim.prob) * vFail;
      }
      const entry = { plan: pl, val, sim };
      if (all) all.push(entry);
      if (val > bestVal) { bestVal = val; best = entry; }
    }
    if (all && all.length >= 2) {
      all.sort((a, b) => b.val - a.val);
      const top = all.slice(0, 3);
      if (top[0].val >= 99.9) return top[0];
      let hasAtk = false;
      for (const c of top) if (c.plan.attacks.length) { hasAtk = true; break; }
      if (!hasAtk) return top[0];
      best = null; bestVal = -1e9;
      for (const c of top) {
        let seed = 12345, sum = 0;
        const NS = c.plan.attacks.length ? CFG.DICE_SAMPLES : 1;
        const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
        for (let n = 0; n < NS; n++) sum += sampleOutcome(S, p, c.plan, mem, ctx, opts, deps, myHand, rnd);
        c.val = sum / NS;
        if (c.val > bestVal) { bestVal = c.val; best = c; }
      }
    }
    return best;
  }

  // ==================== OPTIMAL FRONTIER FORTIFICATION ====================

  function chooseBestFortify(S, p, mem, ctx, opts, deps) {
    const fronts = frontierTerrs(S, p, ctx);
    if (!fronts.length) return null;
    const gates = ownedThreatGates(S, p, ctx);
    const topo = FLAGS.H3_HUB_RETAL ? getTopology(ctx) : null;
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
        const pre = mv * 5 + (gates.has(d) ? 40 : 0) + adjEnemyTroops(S, d, p, ctx) + (topo ? topo.hubScore[d] * 18 : 0);
        addCand(s, d, mv, pre);
      }
    }

    const borderStacks = fronts.filter(i => S.t[i] >= 3).sort((a, b) => S.t[b] - S.t[a]).slice(0, 4);
    for (const f of borderStacks) {
      const maxM = S.t[f] - 1;
      const fIsGate = gates.has(f);
      for (const t of reachableFrontiers(S, f, p, ctx)) {
        const pre = (gates.has(t) ? 35 : 5) + maxAdjEnemy(S, t, p, ctx) - S.t[t] * 0.3 + (topo ? topo.hubScore[t] * 16 + S.t[t] * 0.5 : 0);
        if (!fIsGate) addCand(f, t, maxM, pre + 4);
        if (maxM >= 4) addCand(f, t, Math.floor(maxM * 0.5), pre);
      }
    }

    if (!cands.length) return null;

    cands.sort((a, b) => b[3] - a[3]);
    const top = cands.slice(0, CFG.FORTIFY_TOP_K);

    let bestMove = null;
    let bestVal = evaluateOneTurnAhead(S, p, myHand, null, mem, ctx, opts, deps);

    for (const [f, t, amt] of top) {
      S.t[f] -= amt;
      S.t[t] += amt;
      const v = evaluateOneTurnAhead(S, p, myHand, null, mem, ctx, opts, deps);
      S.t[f] += amt;
      S.t[t] -= amt;
      if (v > bestVal + 0.02) { bestVal = v; bestMove = [f, t, amt]; }
    }
    return bestMove;
  }

  // ==================== MAIN TURN ORCHESTRATOR ====================

  function seer2PlayTurn(S, p, ctx, opts, deps) {
    const isCap = deps.isCap || (() => false);
    const bbBattle = deps.bbBattle;
    const rec = deps.rec || null;
    const nP = opts.nPlayers;
    const mem = updateMemory(S, p, ctx, opts);

    // --- PHASE 1: CARD TRADE DECISION ---
    let extra = opts.extra || 0;
    const baseInc = FFA.incomeN(S, p, ctx, opts.capSet);

    if (opts.hands && opts.hands[p]) {
      let guard = 0;
      while (opts.hands[p].length >= 5 && guard++ < 4) {
        const bs = pickBestSet(opts.hands[p], S, p, opts.cards, S.k);
        if (!bs) break;
        const r = deps.doTrade(p, bs);
        extra += r.v;
        rec && rec('trade', r.spot, -1, r.v, 0, true, r);
      }

      const bs = pickBestSet(opts.hands[p], S, p, opts.cards, S.k);
      if (bs) {
        const hand = opts.hands[p];
        const cs = bs.map(i => hand[i]);
        const tv = FFA.setValue(cs, opts.cards, S.k);
        const ownSpot = FFA.bonusSpot(cs, S, p);
        const handAfterTrade = hand.filter((_, i) => !bs.includes(i));
        const usesWild = cs.some(c => c.s === 3);

        let wantTrade = false;
        if (hand.length >= 4 && (opts.cards !== 'fixed' || tv >= 8)) {
          wantTrade = true;
        } else if (opts.cards === 'fixed' && tv >= 10 && (!FLAGS.H1_CARD_OPT || !usesWild || hand.length >= 4)) {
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
            const resWith = chooseBestPlan(Ttrade, p, poolWith, handAfterTrade, mem, ctx, opts, deps);
            const resWithout = chooseBestPlan(S, p, poolWithout, hand, mem, ctx, opts, deps);
            const vWith = resWith ? resWith.val : 0;
            const vWithout = resWithout ? resWithout.val : 0;
            const wildHold = (FLAGS.H1_CARD_OPT && usesWild && hand.length === 3) ? 0.8 : 0.0;
            const margin = (hand.length >= 4 ? -0.5 : ((opts.cards === 'fixed' && tv < 8) ? 0.5 : 0.0)) + wildHold;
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

    // --- PHASE 2: WINNING SWEEP OR BEST CURATED PLAN ---
    const sweep = findWinningSweep(S, p, totalPool, ctx, opts, deps);
    let chosenPlan = null;

    if (sweep && sweep.cumProb >= CFG.WIN_SWEEP_P) {
      chosenPlan = { tag: 'WIN_SWEEP', deploys: sweep.deploys, attacks: sweep.attacks, isSweep: true };
    } else {
      const normalBest = chooseBestPlan(S, p, totalPool, myHandNow, mem, ctx, opts, deps);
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
        // H9: Keep stack unified unless f actually faces a serious adjacent threat!
        const fThr = maxAdjEnemy(stS, f, sp, ctx);
        if (FLAGS.H9_GOOD_NEIGHBOR && fThr <= 3) return 1;
        return Math.min(totalMovable - 3, Math.max(2, Math.min(fThr, Math.floor(totalMovable * 0.4))));
      }
      return 1;
    };

    // --- PHASE 4: EXECUTE PLANNED ATTACKS WITH BLITZ SLIDER & LIVE RE-SYNC ---
    let planBroken = false;
    for (let i = 0; i < chosenPlan.attacks.length; i++) {
      const [f, w, leaveMin, sliderCap] = chosenPlan.attacks[i];
      if (S.o[f] !== p || S.t[f] < 2 || S.o[w] < 0 || S.o[w] === p) {
        planBroken = true;
        break;
      }
      const maxA = S.t[f] - 1;
      const d = S.t[w];
      const cap = isCap(w);
      const commit = sliderCap ? Math.min(maxA, sliderCap) : optimalBlitzCommit(maxA, d, cap, bbBattle);
      const pNow = bbStats(commit, d, cap, bbBattle).p;
      if (!sliderCap && pNow < (chosenPlan.isSweep ? 0.55 : (FLAGS.H6_GM_ENDGAME ? 0.50 : 0.62))) {
        planBroken = true;
        break;
      }
      const res = execAttack(S, p, f, w, ctx, opts, deps, makeSplitFn(leaveMin), deployMidTurn, commit);
      if (res.wonGame) return;
      if (!res.won && !sliderCap) {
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
        const rePlan = chooseBestPlan(S, p, 0, opts.hands ? opts.hands[p] : null, mem, ctx, opts, deps);
        if (rePlan && rePlan.plan.attacks.length) {
          chosenPlan = rePlan.plan;
          i = -1;
          continue;
        }
        break;
      }
    }

    // --- PHASE 4B: POST-DICE RE-SYNC & OPPORTUNISTIC FOLLOW-UP ---
    const maxFollowSteps = (FLAGS.LOOP_FIX || FLAGS.LOOP_FIX_ALL) ? 6 : (FLAGS.H12_TACTICAL_PLUS ? 3 : 1);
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
        const recov = chooseBestPlan(S, p, 0, opts.hands ? opts.hands[p] : null, mem, ctx, opts, deps);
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

      if (FLAGS.LOOP_FIX_ALL || (extraStep < maxFollowSteps && !planBroken)) {
        const curHand = opts.hands && opts.hands[p] ? opts.hands[p] : null;
        const stopT = cloneS(S);
        fastFrontierFortify(stopT, p, ctx);
        const stopVal = evaluateOneTurnAhead(stopT, p, curHand, null, mem, ctx, opts, deps);

        let bestAtk = null, bestV = stopVal + (FLAGS.H12_TACTICAL_PLUS ? 0.25 : 0.35);
        const quick = [];
        for (const f of ctx.live) {
          if (S.o[f] !== p || S.t[f] < 3) continue;
          const a = S.t[f] - 1;
          for (const w of ctx.adj[f]) {
            if (S.o[w] < 0 || S.o[w] === p) continue;
            if (FLAGS.H12_TACTICAL_PLUS && wouldUnlockEnemyStack(S, p, w, ctx)) continue;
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
          const v = evaluateOneTurnAhead(U, p, curHand, null, mem, ctx, opts, deps);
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

    // --- PHASE 5: OPTIMAL FRONTIER FORTIFICATION ---
    const winBeforeFort = deps.checkWin ? deps.checkWin() : FFA.checkWinner(S, nP, ctx, opts);
    if (winBeforeFort) return;

    const fort = chooseBestFortify(S, p, mem, ctx, opts, deps);
    if (fort) {
      execFortify(S, p, fort[0], fort[1], fort[2], ctx, opts, deps);
    }
  }

  BOTS.makeBot('seer2', 'Seer 2 (GM Lookahead)', 'Seer 2', 5, seer2PlayTurn);

  return {
    FLAGS,
    CFG,
    seer2PlayTurn,
    evaluateOneTurnAhead,
    fairCardValue,
    findWinningSweep,
    generateCuratedPlans
  };
});
