// ================= Seer 3: Exact Graph/DP + DeepSets-PL + Game-Theoretic FFA Bot =================
// Built on Seer 1's 1-turn-ahead troop-share lookahead + pre-optimized macro-moves,
// instrumented with toggleable Grandmaster Classic Fixed FFA strategy modules (H1-H8)
// for empirical A/B ablation testing against Seer 1 and the 20-bot FFA roster.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./ffa.js'), require('./bots.js'));
  } else {
    root.SEER3 = factory(root.FFA, root.FFA_BOTS);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (FFA, BOTS) {
  'use strict';

  const {
    bbStats,
    optimalBlitzCommit,
    execAttack,
    execRollOnce,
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
    LOOP_FIX_ALL: true,       // WINNER (Round 5): Allow Phase 4B opportunistic follow-up loop up to 6 steps (+0.35 margin)
    // --- SEER 3 STAGE 1: Exact Combat & Graph Core ---
    S3_DP1D_CHAIN: true,      // Exact 1D Banded Balanced Blitz DP convolution (with minIn=3 off-trunk branches)
    S3_HELD_KARP: true,       // Exact Held-Karp bitmask DP zero-branch Hamiltonian continent/pocket pathing (k<=12)
    S3_NWST_ELIM: true,       // Exact Node-Weighted Dreyfus-Wagner multi-pocket elimination Steiner tree router
    S3_SWEEP_BB: true,        // Warnsdorff + minIn=3 leaf-tax admissible winning sweep + 1D DP verification
    // --- SEER 3 STAGE 2: DeepSets-PL Value Core ---
    S3_DEEPSETS: true,        // WINNER (Stage 2): 5,505-param DeepSets-PL + 384-op Exact Expected-FoR (+13.3pp Apex vs Seer 2!)
    // --- SEER 3 STAGE 3: Regime-Switching HMM & Game-Theoretic Endgame Engine ---
    S3_HMM_OPP: true,         // WINNER (Stage 3A): 4-archetype Regime-Switching HMM + SES safe exploitation (89.3% Top-5!)
    S3_ENDGAME_GT: false      // Off by default (3-reply 1v1 rollout lacked hub geometry; DeepSets+HMM covers endgames cleanly)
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
    DANGER_W: 0.0,            // Imminent elimination avoidance penalty weight (0=off; hurt Apex -5pp)
    // --- SEER 3 STAGE 2/3 CONFIG ---
    NN_BLEND: 0.35,           // Empirically optimal sweet spot (between 0.30 Apex peak 60.7% and 0.45 Random-5 peak 80.7%)
    FOR_WEIGHTS: [12, 10, 8, 6, 4, 2], // Configurable 6-element FoR placement vector (default WC #8,035)
    HMM_N0: 2.0,              // Empirical-Bayes prior damping strength
    SES_ALPHA_MAX: 0.65,      // Safe Exploitation Search max archetype weight (keeps >=35% rational baseline)
    MPMIX_TD: 0.16,           // MP-MIX Paranoid activation lead threshold when ego == leader
    AQRE_BETA: 1.6            // Logit-AQRE rationality precision for endgame opponent softmax
  };

  // ==================== SEER 3 STAGE 2/3: REGIME-SWITCHING 4-ARCHETYPE HMM ====================
  // Archetypes: 0=TURTLE, 1=FEEDER_BRAWLER, 2=BONUS_RUSHER, 3=DISCIPLINED_SHARK
  const HMM_PRIOR = new Float64Array([0.16, 0.22, 0.24, 0.38]);
  // 4x4 Markov transition matrix T[from*4 + to] capturing mid-game BONUS_RUSHER -> TURTLE/SHARK shifts
  const HMM_TRANS = new Float64Array([
    0.94, 0.02, 0.01, 0.03, // from TURTLE
    0.03, 0.88, 0.04, 0.05, // from FEEDER_BRAWLER
    0.06, 0.04, 0.84, 0.06, // from BONUS_RUSHER (6%/rd shift to TURTLE or SHARK!)
    0.03, 0.02, 0.03, 0.92  // from DISCIPLINED_SHARK
  ]);
  // Emission tables (with >=0.02 floor) for 5 discrete public observables:
  // O1: attack_intensity {0=pass/0, 1=single card, 2=targeted 2-3, 3=binge 4+}
  const EM_INT = [
    [0.52, 0.38, 0.08, 0.02], // TURTLE
    [0.04, 0.14, 0.34, 0.48], // FEEDER_BRAWLER
    [0.08, 0.24, 0.44, 0.24], // BONUS_RUSHER
    [0.12, 0.42, 0.34, 0.12]  // DISCIPLINED_SHARK
  ];
  // O2: broke_or_contested_bonus {0, 1}
  const EM_BRK = [[0.94, 0.06], [0.42, 0.58], [0.68, 0.32], [0.74, 0.26]];
  // O3: bad_odds_or_overextend {0, 1}
  const EM_EXT = [[0.92, 0.08], [0.35, 0.65], [0.58, 0.42], [0.88, 0.12]];
  // O4: stack_posture {0=hub>=65%, 1=balanced 2-stack, 2=fragmented}
  const EM_POS = [
    [0.74, 0.18, 0.08], // TURTLE
    [0.18, 0.34, 0.48], // FEEDER_BRAWLER
    [0.36, 0.42, 0.22], // BONUS_RUSHER
    [0.58, 0.32, 0.10]  // DISCIPLINED_SHARK
  ];
  // O5: early_cont_rush (R1-4) {0, 1}
  const EM_RUSH = [[0.86, 0.14], [0.58, 0.42], [0.24, 0.76], [0.68, 0.32]];

  const HMM_CACHE = new WeakMap();

  function getHMM(ctx, seat) {
    const bySeat = HMM_CACHE.get(ctx);
    return bySeat ? bySeat[seat] || null : null;
  }

  function updateHMM(S, p, ctx, opts) {
    const nP = opts.nPlayers;
    const round = opts.roundIdx || 0;
    let bySeat = HMM_CACHE.get(ctx);
    if (!bySeat) { bySeat = new Array(6); HMM_CACHE.set(ctx, bySeat); }
    let h = bySeat[p];
    if (!h || round < h.lastRound) {
      h = {
        lastRound: -1,
        post: new Float64Array(6 * 4),     // raw HMM posterior per seat
        damped: new Float64Array(6 * 4),   // Empirical-Bayes damped posterior
        sesAlpha: new Float64Array(6),     // SES entropy-scaled exploitation weight [0, 0.65]
        obsCount: new Int16Array(6),
        enmity: new Float64Array(6),       // exponentially decayed hits/breaks exchanged (personal to seat p)
        prevOwnedMask: new Int8Array(42).fill(-1),
        prevContOwner: new Int8Array(12).fill(-1),
        prevTroops: new Int32Array(6),
        prevTerrs: new Int16Array(6),
        staleTurns: 0,
        prevTotalTerrChanges: 0
      };
      for (let q = 0; q < 6; q++) {
        for (let a = 0; a < 4; a++) {
          h.post[q * 4 + a] = HMM_PRIOR[a];
          h.damped[q * 4 + a] = HMM_PRIOR[a];
        }
      }
      bySeat[p] = h;
    }

    const curTr = new Int32Array(nP);
    const curTe = new Int16Array(nP);
    const maxS = new Int32Array(nP);
    const thinBorders = new Int16Array(nP);
    const gainedTerr = new Int16Array(nP);
    const lostTerr = new Int16Array(nP);
    const brokeCont = new Uint8Array(nP);
    let totalChanges = 0;

    for (const i of ctx.live) {
      const o = S.o[i];
      if (o >= 0 && o < nP) {
        curTr[o] += S.t[i];
        curTe[o]++;
        if (S.t[i] > maxS[o]) maxS[o] = S.t[i];
        if (S.t[i] <= 2 && isEnemyBorder(S, i, o, ctx)) thinBorders[o]++;
      }
      if (h.lastRound >= 0 && h.prevOwnedMask[i] >= 0 && h.prevOwnedMask[i] !== o) {
        totalChanges++;
        if (o >= 0 && o < nP) gainedTerr[o]++;
        if (h.prevOwnedMask[i] < nP) lostTerr[h.prevOwnedMask[i]]++;
        // Track enmity toward ego p if someone captured ego's territory
        if (h.prevOwnedMask[i] === p && o >= 0 && o < nP && o !== p) {
          h.enmity[o] = Math.min(1.0, h.enmity[o] + 0.35);
        }
      }
    }

    // Track continent breaks & continent ownership
    const curContOwner = new Int8Array(ctx.conts.length).fill(-1);
    for (let ci = 0; ci < ctx.conts.length; ci++) {
      const ct = ctx.conts[ci];
      if (!ct.m.length || !ct.bonus) continue;
      const o0 = S.o[ct.m[0]];
      let all = o0 >= 0;
      if (all) for (let j = 1; j < ct.m.length; j++) if (S.o[ct.m[j]] !== o0) { all = false; break; }
      curContOwner[ci] = all ? o0 : -1;
      if (h.lastRound >= 0 && h.prevContOwner[ci] >= 0 && curContOwner[ci] !== h.prevContOwner[ci]) {
        const prevO = h.prevContOwner[ci];
        for (const u of ct.m) {
          if (S.o[u] !== prevO && S.o[u] >= 0 && S.o[u] < nP) {
            brokeCont[S.o[u]] = 1;
            if (prevO === p) h.enmity[S.o[u]] = Math.min(1.0, h.enmity[S.o[u]] + 0.50);
          }
        }
      }
    }

    if (h.lastRound >= 0 && round > h.lastRound) {
      if (totalChanges <= 2) h.staleTurns++;
      else h.staleTurns = Math.max(0, h.staleTurns - 2);
      h.prevTotalTerrChanges = totalChanges;

      const pred = new Float64Array(4);
      const ln4 = Math.log(4);
      for (let q = 0; q < nP; q++) {
        h.enmity[q] *= 0.85;
        if (curTe[q] <= 0 || q === p) continue;
        h.obsCount[q]++;
        const n = h.obsCount[q];

        // 5 Discrete Public Observables
        const g = gainedTerr[q];
        const oInt = g === 0 ? 0 : (g === 1 ? 1 : (g <= 3 ? 2 : 3));
        const oBrk = brokeCont[q] ? 1 : 0;
        const troopBleed = Math.max(0, (h.prevTroops[q] + 3) - curTr[q]);
        const oExt = (troopBleed >= 5 || (thinBorders[q] >= 3 && maxS[q] < curTr[q] * 0.45)) ? 1 : 0;
        const conc = maxS[q] / Math.max(1, curTr[q]);
        const oPos = conc >= 0.65 ? 0 : (conc >= 0.38 ? 1 : 2);
        // Early continent rush indicator (Rounds 1-4): owns a continent or >=60% of a non-Asia continent
        let oRush = 0;
        if (round <= 4) {
          for (let ci = 0; ci < ctx.conts.length; ci++) {
            const ct = ctx.conts[ci];
            if (!ct.m.length || ct.m.length > 9) continue;
            let own = 0;
            for (const u of ct.m) if (S.o[u] === q) own++;
            if (own >= Math.max(3, ct.m.length - 1)) { oRush = 1; break; }
          }
        }

        // HMM Forward Predict: pred[a'] = sum_a post[a] * T[a -> a']
        const off = q * 4;
        for (let b = 0; b < 4; b++) {
          let s = 0;
          for (let a = 0; a < 4; a++) s += h.post[off + a] * HMM_TRANS[a * 4 + b];
          pred[b] = s;
        }
        // Likelihood Update with emission floor
        let norm = 0;
        for (let b = 0; b < 4; b++) {
          let lik = EM_INT[b][oInt] * EM_BRK[b][oBrk] * EM_EXT[b][oExt] * EM_POS[b][oPos];
          if (round <= 4) lik *= EM_RUSH[b][oRush];
          pred[b] *= Math.max(1e-6, lik);
          norm += pred[b];
        }
        if (norm > 1e-12) {
          for (let b = 0; b < 4; b++) h.post[off + b] = pred[b] / norm;
        }

        // Empirical-Bayes Damping: shrink early posteriors toward neutral lobby prior (n0 = 2.0)
        const lam = n / (n + CFG.HMM_N0);
        let H = 0;
        for (let b = 0; b < 4; b++) {
          const dp = (1.0 - lam) * HMM_PRIOR[b] + lam * h.post[off + b];
          h.damped[off + b] = dp;
          if (dp > 1e-9) H -= dp * Math.log(dp);
        }
        // Safe Exploitation Search (SES) cap: scale inversely with entropy, capped at 0.65
        h.sesAlpha[q] = CFG.SES_ALPHA_MAX * Math.max(0.0, 1.0 - H / ln4);
      }
    }

    for (const i of ctx.live) h.prevOwnedMask[i] = S.o[i];
    for (let ci = 0; ci < ctx.conts.length; ci++) h.prevContOwner[ci] = curContOwner[ci];
    for (let q = 0; q < nP; q++) { h.prevTroops[q] = curTr[q]; h.prevTerrs[q] = curTe[q]; }
    h.lastRound = round;
    return h;
  }

  // ==================== SEER 3 STAGE 2: ZERO-ALLOCATION FEATURE EXTRACTOR & 5,505-PARAM DEEPSETS-PL ====================

  const DS_D_SEAT = 28;
  const DS_D_GLOB = 12;
  const DS_H = 32;
  const DS_D_DEC = DS_H * 3 + DS_D_GLOB; // 32 + 32 + 32 + 12 = 108
  const DS_TOTAL_PARAMS = (DS_H * DS_D_SEAT + DS_H) + (DS_H * DS_H + DS_H) + (DS_H * DS_D_DEC + DS_H) + (DS_H + 1); // 5,505

  // Pre-allocated zero-GC typed buffers for feature extraction, DeepSets forward, and 384-op PL DP
  const FEAT_SEAT = new Float32Array(6 * DS_D_SEAT);
  const FEAT_GLOB = new Float32Array(DS_D_GLOB);
  const DS_H1 = new Float32Array(6 * DS_H);
  const DS_EMB = new Float32Array(6 * DS_H);
  const DS_MEAN = new Float32Array(DS_H);
  const DS_MAX = new Float32Array(DS_H);
  const DS_DEC_IN = new Float32Array(DS_D_DEC);
  const DS_DEC_H = new Float32Array(DS_H);
  const DS_LOGITS = new Float64Array(6);
  const DS_WIN_P = new Float64Array(6);
  const DS_EXP_FOR = new Float64Array(6);

  // Scratch arrays for O(42) feature extraction (zero per-leaf allocation!)
  const FX_TR = new Int32Array(6);
  const FX_TE = new Int16Array(6);
  const FX_MAXS = new Int32Array(6);
  const FX_LOCK = new Int32Array(6);
  const FX_HUB = new Float64Array(6);
  const FX_EXTS = new Int32Array(6);
  const FX_MIN_ATK = new Int32Array(6);
  const FX_BON = new Int16Array(6);
  const FX_GATES = new Int16Array(6);
  const FX_GMIN = new Int32Array(6);
  const FX_GTHR = new Int32Array(6);
  const FX_PROX = new Float64Array(6);
  const FX_INC = new Int32Array(6);
  const FX_EFF = new Float64Array(6);
  const FX_CLUST = new Int16Array(6);
  const FX_BFS_VIS = new Uint8Array(64);
  const FX_BFS_Q = new Int16Array(64);
  const FX_OWN_CONT = new Uint8Array(64); // bitmask of held continents per territory

  // Exact 384-op PL DP scratch buffers (up to 6 alive seats => 64 masks)
  const PL_EXPS = new Float64Array(6);
  const PL_SEAT_OF = new Int8Array(6);
  const PL_REMSUM = new Float64Array(64);
  const PL_DP = new Float64Array(64);
  const PL_POP = new Uint8Array(64);
  for (let m = 0; m < 64; m++) {
    let c = 0, x = m;
    while (x) { x &= x - 1; c++; }
    PL_POP[m] = c;
  }

  // Loaded DeepSets float32 weights (5,505 params); null until loaded
  const DEFAULT_DS_WEIGHTS_B64 = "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";
  let DS_W = null; // Float32Array(5505)
  let DS_W1_OFF = 0;
  let DS_B1_OFF = DS_H * DS_D_SEAT;                           // 896
  let DS_W2_OFF = DS_B1_OFF + DS_H;                           // 928
  let DS_B2_OFF = DS_W2_OFF + DS_H * DS_H;                    // 1952
  let DS_W3_OFF = DS_B2_OFF + DS_H;                           // 1984
  let DS_B3_OFF = DS_W3_OFF + DS_H * DS_D_DEC;                // 5440
  let DS_W4_OFF = DS_B3_OFF + DS_H;                           // 5472
  let DS_B4_OFF = DS_W4_OFF + DS_H;                           // 5504

  function loadDeepSetsWeights(arrOrB64) {
    if (!arrOrB64) { DS_W = null; return false; }
    let f32;
    if (typeof arrOrB64 === 'string') {
      let bytes;
      if (typeof Buffer !== 'undefined') {
        bytes = Buffer.from(arrOrB64, 'base64');
        f32 = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength >> 2);
      } else {
        const bin = atob(arrOrB64);
        const u8 = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
        f32 = new Float32Array(u8.buffer);
      }
    } else {
      f32 = arrOrB64 instanceof Float32Array ? arrOrB64 : new Float32Array(arrOrB64);
    }
    if (f32.length !== DS_TOTAL_PARAMS) return false;
    DS_W = new Float32Array(f32);
    return true;
  }

  // Exact 44-card Fixed P(set now) lookup for 0..5+ cards
  const P_SET_FIXED = [0.0, 0.0, 0.0, 0.4228, 0.8170, 1.0];

  // Zero-allocation O(42) extractor writing 6*28 per-seat + 12 global features into outSeat/outGlob.
  // Returns bitmask of alive seats (bits 0..nP-1).
  function extractFeatures(S, actorP, simCards, myKnownHand, ctx, opts, outSeat, outGlob) {
    const nP = Math.min(6, opts.nPlayers || 6);
    const topo = getTopology(ctx);
    const hmm = getHMM(ctx, actorP);
    const live = ctx.live;
    const nLive = live.length;

    for (let q = 0; q < 6; q++) {
      FX_TR[q] = 0; FX_TE[q] = 0; FX_MAXS[q] = 0; FX_LOCK[q] = 0;
      FX_HUB[q] = 0; FX_EXTS[q] = 0; FX_MIN_ATK[q] = 999;
      FX_BON[q] = 0; FX_GATES[q] = 0; FX_GMIN[q] = 999; FX_GTHR[q] = 0;
      FX_PROX[q] = 0; FX_INC[q] = 0; FX_EFF[q] = 0; FX_CLUST[q] = 0;
    }
    for (let i = 0; i < nLive; i++) FX_OWN_CONT[live[i]] = 0;

    // Pass 1: Continent ownership, proximity, gates, Aus trap detection
    let totalHeldBon = 0;
    let highBonHolders = 0; // seats holding >= +5 bonus
    const hasAusOnly = new Uint8Array(6);
    const hasBigBon = new Uint8Array(6);
    const conts = ctx.conts;
    for (let ci = 0; ci < conts.length; ci++) {
      const ct = conts[ci];
      const m = ct.m;
      const ml = m.length;
      if (!ml || !ct.bonus) continue;
      // Count territories owned per seat in this continent
      let o0 = S.o[m[0]], allSame = (o0 >= 0 && o0 < nP);
      for (let j = 0; j < ml; j++) {
        const u = m[j];
        if (S.o[u] !== o0) allSame = false;
      }
      if (allSame) {
        FX_BON[o0] += ct.bonus;
        totalHeldBon += ct.bonus;
        for (let j = 0; j < ml; j++) FX_OWN_CONT[m[j]] = 1;
        if (ct.bonus >= 5) hasBigBon[o0] = 1;
        if (ct.bonus === 2 && ml === 4 && ct.name && ct.name.indexOf('Aust') === 0) hasAusOnly[o0] = 1;
        // Border gates & defense min & threat
        for (let j = 0; j < ml; j++) {
          const u = m[j];
          let isExtGate = false, adjEnMax = 0;
          const adjU = ctx.adj[u];
          for (let a = 0; a < adjU.length; a++) {
            const w = adjU[a];
            if (S.o[w] >= 0 && S.o[w] !== o0) {
              isExtGate = true;
              if (S.t[w] > adjEnMax) adjEnMax = S.t[w];
            }
          }
          if (isExtGate) {
            FX_GATES[o0]++;
            if (S.t[u] < FX_GMIN[o0]) FX_GMIN[o0] = S.t[u];
            if (adjEnMax >= S.t[u] + 2) FX_GTHR[o0] += adjEnMax;
          }
        }
      } else {
        // Compute unheld continent completion proximity per seat
        for (let q = 0; q < nP; q++) {
          let ownTr = 0, totTr = 0;
          for (let j = 0; j < ml; j++) {
            const u = m[j];
            totTr += S.t[u];
            if (S.o[u] === q) ownTr += S.t[u];
          }
          const pr = totTr > 0 ? ownTr / totTr : 0;
          if (pr > FX_PROX[q]) FX_PROX[q] = pr;
        }
      }
    }
    for (let q = 0; q < nP; q++) if (hasBigBon[q]) highBonHolders++;

    // Pass 2: Single O(42) territory pass for troops, maxStack, locked, hub, exterior stack, card-block pressure
    let totalTroops = 0;
    for (let li = 0; li < nLive; li++) {
      const i = live[li];
      const o = S.o[i];
      if (o < 0 || o >= nP) continue;
      const t = S.t[i];
      totalTroops += t;
      FX_TR[o] += t;
      FX_TE[o]++;
      if (t > FX_MAXS[o]) FX_MAXS[o] = t;
      const adjI = ctx.adj[i];
      let hasEn = false, minAdjEn = 999;
      for (let a = 0; a < adjI.length; a++) {
        const w = adjI[a];
        if (S.o[w] >= 0 && S.o[w] !== o) {
          hasEn = true;
          if (S.t[w] < minAdjEn) minAdjEn = S.t[w];
        }
      }
      if (!hasEn) {
        FX_LOCK[o] += t;
      } else {
        FX_HUB[o] += t * topo.hubScore[i];
        if (minAdjEn < FX_MIN_ATK[o]) FX_MIN_ATK[o] = minAdjEn;
      }
      if (!FX_OWN_CONT[i] && t > FX_EXTS[o]) FX_EXTS[o] = t;
    }

    // Active connected cluster count (territories with >= 2 troops or enemy border) via lightweight BFS
    for (let li = 0; li < nLive; li++) FX_BFS_VIS[live[li]] = 0;
    for (let li = 0; li < nLive; li++) {
      const s = live[li];
      const o = S.o[s];
      if (o < 0 || o >= nP || FX_BFS_VIS[s]) continue;
      FX_BFS_VIS[s] = 1;
      let qh = 0, qt = 0, compTr = 0;
      FX_BFS_Q[qt++] = s;
      while (qh < qt) {
        const u = FX_BFS_Q[qh++];
        compTr += S.t[u];
        const adjU = ctx.adj[u];
        for (let a = 0; a < adjU.length; a++) {
          const w = adjU[a];
          if (!FX_BFS_VIS[w] && S.o[w] === o) {
            FX_BFS_VIS[w] = 1;
            FX_BFS_Q[qt++] = w;
          }
        }
      }
      if (compTr >= 2) FX_CLUST[o]++;
    }

    // Aggregates across alive seats
    let aliveMask = 0, aliveCnt = 0;
    let totalInc = 0, totalEff = 0, totalCards = 0;
    let topTr = 0, secTr = 0, topInc = 0, secInc = 0;
    const cardsArr = new Int8Array(6);

    for (let q = 0; q < nP; q++) {
      if (FX_TE[q] <= 0) continue;
      aliveMask |= (1 << q);
      aliveCnt++;
      const c = simCards ? simCards[q] : (opts.hands && opts.hands[q] ? opts.hands[q].length : (S.c[q] || 0));
      cardsArr[q] = c;
      totalCards += c;
      const baseD = Math.max(3, (FX_TE[q] / 3) | 0);
      const inc = baseD + FX_BON[q];
      FX_INC[q] = inc;
      totalInc += inc;
      const eff = FX_TR[q] + c * (2.93 + 0.35 * Math.min(2.2, FX_TE[q] / 10.0)) + 2.2 * FX_BON[q];
      FX_EFF[q] = eff;
      totalEff += eff;
      if (FX_TR[q] >= topTr) { secTr = topTr; topTr = FX_TR[q]; }
      else if (FX_TR[q] > secTr) secTr = FX_TR[q];
      if (inc >= topInc) { secInc = topInc; topInc = inc; }
      else if (inc > secInc) secInc = inc;
    }

    const invTotTr = 1.0 / Math.max(1, totalTroops);
    const invTotInc = 1.0 / Math.max(1, totalInc);
    const invTotEff = 1.0 / Math.max(1, totalEff);

    // Compute troop Gini & max kill feasibility
    let giniNum = 0, maxKillFeas = 0;
    for (let q = 0; q < nP; q++) {
      if (!(aliveMask & (1 << q))) continue;
      for (let r = q + 1; r < nP; r++) {
        if (aliveMask & (1 << r)) giniNum += Math.abs(FX_TR[q] - FX_TR[r]);
      }
    }
    const troopGini = aliveCnt > 1 ? giniNum / (aliveCnt * Math.max(1, totalTroops)) : 0.0;

    // Fill 28 per-seat normalized features
    for (let q = 0; q < 6; q++) {
      const off = q * DS_D_SEAT;
      if (!(aliveMask & (1 << q))) {
        for (let k = 0; k < DS_D_SEAT; k++) outSeat[off + k] = 0.0;
        continue;
      }
      const tr = FX_TR[q], te = FX_TE[q], inc = FX_INC[q], c = cardsArr[q];
      const trShare = tr * invTotTr;
      const topShare = topTr * invTotTr;
      const secShare = secTr * invTotTr;
      const incShare = inc * invTotInc;
      const topIncShare = topInc * invTotInc;

      // (1..7) Material & Economy
      outSeat[off + 0] = trShare;
      outSeat[off + 1] = trShare - topShare;
      outSeat[off + 2] = trShare - secShare;
      outSeat[off + 3] = incShare;
      outSeat[off + 4] = incShare - topIncShare;
      outSeat[off + 5] = te / 42.0;
      outSeat[off + 6] = (te >= 21 ? 0.5 : 0.0) + 0.5 * Math.min(1.0, te / 12.0);

      // (8..12) Card Liquidity & Kill Bounty
      let pSetNow = P_SET_FIXED[Math.min(5, c)];
      if (q === actorP && myKnownHand && myKnownHand.length >= 3) {
        pSetNow = pickBestSet(myKnownHand, S, q, opts.cards || 'fixed', S.k) ? 1.0 : 0.0;
      }
      const killCost = tr * 1.15 + te + 1.0;
      const bountyRatio = Math.min(2.0, (15.0 * (c / 5.0)) / Math.max(1.0, killCost));
      if (bountyRatio > maxKillFeas) maxKillFeas = bountyRatio;
      let forcedBait = 0.0;
      for (let r = 0; r < nP; r++) {
        if (r !== q && (aliveMask & (1 << r)) && cardsArr[r] + c >= 5 && FX_MAXS[r] > killCost * 0.75) {
          forcedBait = 1.0; break;
        }
      }
      outSeat[off + 7] = Math.min(1.2, c / 5.0);
      outSeat[off + 8] = pSetNow;
      outSeat[off + 9] = FX_EFF[q] * invTotEff;
      outSeat[off + 10] = bountyRatio * 0.5;
      outSeat[off + 11] = forcedBait;

      // (13..19) Stack Mobility & Topology
      const invTr = 1.0 / Math.max(1, tr);
      outSeat[off + 12] = FX_MAXS[q] * invTr;
      outSeat[off + 13] = FX_LOCK[q] * invTr;
      outSeat[off + 14] = FX_HUB[q] * invTr;
      outSeat[off + 15] = Math.min(1.0, FX_CLUST[q] / 6.0);
      outSeat[off + 16] = FX_GMIN[q] < 999 ? Math.min(1.0, FX_GMIN[q] * invTotTr * 4.0) : 0.0;
      outSeat[off + 17] = FX_EXTS[q] * invTr;
      outSeat[off + 18] = FX_MIN_ATK[q] < 999 ? Math.min(1.0, FX_MIN_ATK[q] / 10.0) : 1.0;

      // (20..24) Continent & Position Geometry
      outSeat[off + 19] = Math.min(1.5, FX_BON[q] / 12.0);
      outSeat[off + 20] = FX_GATES[q] > 0 ? Math.min(1.0, (FX_BON[q] / FX_GATES[q]) / 2.5) : 0.0;
      outSeat[off + 21] = (hasAusOnly[q] && FX_BON[q] === 2 && highBonHolders >= 2) ? 1.0 : 0.0;
      outSeat[off + 22] = FX_PROX[q];
      outSeat[off + 23] = Math.min(1.0, FX_GTHR[q] * invTotTr * 3.0);

      // (25..28) Turn Order & Behavioral Context
      let turnsUntil = 0;
      if (q !== actorP && aliveCnt > 1) {
        for (let step = 1; step < nP; step++) {
          const s = (actorP + step) % nP;
          if (aliveMask & (1 << s)) {
            turnsUntil++;
            if (s === q) break;
          }
        }
      }
      outSeat[off + 24] = aliveCnt > 1 ? turnsUntil / (aliveCnt - 1) : 0.0;
      if (hmm && q !== actorP) {
        const hoff = q * 4;
        outSeat[off + 25] = hmm.damped[hoff + 1] + 0.5 * hmm.damped[hoff + 2]; // inferred_aggression
        outSeat[off + 26] = hmm.damped[hoff + 0];                              // inferred_passivity
        outSeat[off + 27] = hmm.enmity[q];
      } else {
        outSeat[off + 25] = 0.34; // neutral lobby prior (0.22 + 0.5*0.24)
        outSeat[off + 26] = 0.16;
        outSeat[off + 27] = 0.0;
      }
    }

    // Fill 12 global board context features
    const round = opts.roundIdx || 0;
    outGlob[0] = aliveCnt / 6.0;
    outGlob[1] = Math.min(1.0, round / 125.0);
    outGlob[2] = Math.max(0.0, Math.min(1.0, (round - 90.0) / 35.0));
    outGlob[3] = troopGini;
    outGlob[4] = (topTr - secTr) * invTotTr;
    outGlob[5] = (topInc - secInc) * invTotInc;
    outGlob[6] = Math.min(1.0, totalHeldBon / 24.0);
    outGlob[7] = Math.min(1.5, Math.log(Math.max(1, totalTroops)) / 7.0);
    outGlob[8] = hmm ? Math.min(1.0, hmm.staleTurns / 15.0) : 0.0;
    outGlob[9] = Math.min(1.0, totalCards / Math.max(1, 5 * aliveCnt));
    outGlob[10] = round === 0 ? 1.0 : 0.0;
    outGlob[11] = Math.min(1.0, maxKillFeas * 0.5);

    return aliveMask;
  }

  // Zero-allocation 5,505-param DeepSets (InteractionMLP) forward pass (~65,280 FLOPs, <0.09ms in V8!)
  // Writes zero-centered seat worth logits into outLogits[0..5].
  function deepsetsForward(featSeat, featGlob, aliveMask, outLogits) {
    const W = DS_W;
    if (!W) return false;
    let aliveCnt = 0;
    for (let h = 0; h < DS_H; h++) {
      DS_MEAN[h] = 0.0;
      DS_MAX[h] = -1e9;
    }

    // 1. Shared per-seat encoder: 28 -> 32 (ReLU) -> 32 (ReLU)
    for (let q = 0; q < 6; q++) {
      if (!(aliveMask & (1 << q))) { outLogits[q] = -1e9; continue; }
      aliveCnt++;
      const fOff = q * DS_D_SEAT;
      const hOff = q * DS_H;
      // Layer 1
      for (let j = 0; j < DS_H; j++) {
        let sum = W[DS_B1_OFF + j];
        const wRow = DS_W1_OFF + j * DS_D_SEAT;
        for (let k = 0; k < DS_D_SEAT; k++) sum += W[wRow + k] * featSeat[fOff + k];
        DS_H1[hOff + j] = sum > 0.0 ? sum : 0.0;
      }
      // Layer 2 + accumulate masked mean & max pool
      for (let j = 0; j < DS_H; j++) {
        let sum = W[DS_B2_OFF + j];
        const wRow = DS_W2_OFF + j * DS_H;
        for (let k = 0; k < DS_H; k++) sum += W[wRow + k] * DS_H1[hOff + k];
        const v = sum > 0.0 ? sum : 0.0;
        DS_EMB[hOff + j] = v;
        DS_MEAN[j] += v;
        if (v > DS_MAX[j]) DS_MAX[j] = v;
      }
    }

    if (aliveCnt === 0) return false;
    const invA = 1.0 / aliveCnt;
    for (let j = 0; j < DS_H; j++) DS_MEAN[j] *= invA;

    // Copy pooled mean(32), pooled max(32), and global(12) into fixed tail of DS_DEC_IN[32..107]
    for (let j = 0; j < DS_H; j++) {
      DS_DEC_IN[DS_H + j] = DS_MEAN[j];
      DS_DEC_IN[DS_H * 2 + j] = DS_MAX[j];
    }
    for (let k = 0; k < DS_D_GLOB; k++) DS_DEC_IN[DS_H * 3 + k] = featGlob[k];

    // 2. Shared per-seat decoder: 108 -> 32 (ReLU) -> 1 logit
    let logitSum = 0.0;
    for (let q = 0; q < 6; q++) {
      if (!(aliveMask & (1 << q))) continue;
      const hOff = q * DS_H;
      for (let j = 0; j < DS_H; j++) DS_DEC_IN[j] = DS_EMB[hOff + j];
      for (let j = 0; j < DS_H; j++) {
        let sum = W[DS_B3_OFF + j];
        const wRow = DS_W3_OFF + j * DS_D_DEC;
        for (let k = 0; k < DS_D_DEC; k++) sum += W[wRow + k] * DS_DEC_IN[k];
        DS_DEC_H[j] = sum > 0.0 ? sum : 0.0;
      }
      let out = W[DS_B4_OFF];
      for (let j = 0; j < DS_H; j++) out += W[DS_W4_OFF + j] * DS_DEC_H[j];
      outLogits[q] = out;
      logitSum += out;
    }

    // Zero-center active logits
    const meanL = logitSum * invA;
    for (let q = 0; q < 6; q++) if (aliveMask & (1 << q)) outLogits[q] -= meanL;
    return true;
  }

  // Exact O(n * 2^n) Bitmask-DP Plackett-Luce placement matrix -> exact win probs & expected FoR points!
  // At most 384 transitions for 6 alive players (24 transitions for 3 alive players), <0.002ms!
  function plExactPlacement(logits, aliveMask, forWeights, outWinP, outExpFoR) {
    let k = 0, maxL = -1e9;
    for (let q = 0; q < 6; q++) {
      outWinP[q] = 0.0;
      outExpFoR[q] = 0.0;
      if (aliveMask & (1 << q)) {
        PL_SEAT_OF[k++] = q;
        if (logits[q] > maxL) maxL = logits[q];
      }
    }
    if (k === 0) return;
    if (k === 1) {
      const s0 = PL_SEAT_OF[0];
      outWinP[s0] = 1.0;
      outExpFoR[s0] = forWeights[0];
      return;
    }
    for (let i = 0; i < k; i++) PL_EXPS[i] = Math.exp(logits[PL_SEAT_OF[i]] - maxL);

    const M = 1 << k;
    for (let mask = 0; mask < M; mask++) {
      PL_DP[mask] = 0.0;
      let rs = 0.0;
      for (let i = 0; i < k; i++) if (!(mask & (1 << i))) rs += PL_EXPS[i];
      PL_REMSUM[mask] = rs;
    }
    PL_DP[0] = 1.0;

    for (let mask = 0; mask < M - 1; mask++) {
      const pm = PL_DP[mask];
      if (pm < 1e-12) continue;
      const r = PL_POP[mask];
      const wRank = forWeights[r];
      const invDen = 1.0 / Math.max(1e-15, PL_REMSUM[mask]);
      for (let i = 0; i < k; i++) {
        if (mask & (1 << i)) continue;
        const pNext = pm * PL_EXPS[i] * invDen;
        PL_DP[mask | (1 << i)] += pNext;
        const seat = PL_SEAT_OF[i];
        outExpFoR[seat] += pNext * wRank;
        if (r === 0) outWinP[seat] += pNext;
      }
    }
  }

  // ==================== SEER 3 STAGE 1: EXACT 1D BB DP & GRAPH ROUTING CORE ====================

  // Pre-allocated zero-GC buffers for Exact 1D Banded Balanced Blitz DP Convolution
  const DP_MAX = 256;
  const DP_CUR = new Float64Array(DP_MAX + 2);
  const DP_NXT = new Float64Array(DP_MAX + 2);

  // Exact 1D Banded Balanced Blitz DP Convolution across a single-stack attack chain.
  // Each step in `steps` is { d, cap, leaveMin, sliderCap }.
  // Propagates exact trunk stack distribution (including minIn=3 off-trunk branch drain!)
  // in ~100-1,500 scalar ops (<0.003ms in V8). Falls back smoothly to CLT/expected step for s > 150.
  function evalChain1DDP(startTroops, steps, bbBattle) {
    if (!steps || !steps.length) {
      return { pSuccess: 1.0, expEnd: startTroops, pGateGe3: startTroops >= 3 ? 1.0 : 0.0 };
    }
    if (startTroops < 2) return { pSuccess: 0.0, expEnd: 0.0, pGateGe3: 0.0 };

    // Fast path for giant late-game stacks (>150): CLT / expected step within +-0.3pp
    if (startTroops > 150) {
      let curT = startTroops, prob = 1.0;
      for (let si = 0; si < steps.length; si++) {
        const stp = steps[si];
        const maxA = Math.floor(curT) - 1;
        if (maxA < 1) return { pSuccess: 0.0, expEnd: 0.0, pGateGe3: 0.0 };
        const commit = stp.sliderCap ? Math.min(maxA, stp.sliderCap) : optimalBlitzCommit(maxA, stp.d, stp.cap, bbBattle);
        const res = maxA - commit;
        const bs = bbStats(commit, stp.d, stp.cap, bbBattle);
        prob *= bs.p;
        if (prob < 1e-4) return { pSuccess: prob, expEnd: 0.0, pGateGe3: 0.0 };
        const survC = Math.max(1, bs.expA);
        if (stp.leaveMin) {
          const mi = Math.min(3, survC);
          curT = survC + res + 1 - mi;
        } else {
          curT = survC + res;
        }
      }
      return { pSuccess: prob, expEnd: curT, pGateGe3: curT >= 3 ? prob : 0.0 };
    }

    const s0 = Math.min(DP_MAX, Math.round(startTroops));
    let cur = DP_CUR, nxt = DP_NXT;
    cur[s0] = 1.0;
    let lo = s0, hi = s0;

    for (let si = 0; si < steps.length; si++) {
      const stp = steps[si];
      const d = stp.d;
      const cap = !!stp.cap;
      const leaveMin = !!stp.leaveMin;
      const sliderCap = stp.sliderCap || 0;

      let nlo = DP_MAX + 1, nhi = -1;
      for (let s = Math.max(2, lo); s <= hi; s++) {
        const mass = cur[s];
        cur[s] = 0.0;
        if (mass < 1e-10) continue;
        const maxA = s - 1;
        const commit = sliderCap ? Math.min(maxA, sliderCap) : optimalBlitzCommit(maxA, d, cap, bbBattle);
        const res = maxA - commit;
        const r = bbBattle(commit, d, cap);
        const wArr = r.w;
        for (let k = 1; k <= commit; k++) {
          const pw = wArr[k];
          if (pw <= 1e-12) continue;
          let ns;
          if (leaveMin) {
            const mi = k < 3 ? k : 3;
            ns = k + res + 1 - mi;
          } else {
            ns = k + res;
          }
          if (ns > DP_MAX) ns = DP_MAX;
          if (ns >= 1) {
            nxt[ns] += mass * pw;
            if (ns < nlo) nlo = ns;
            if (ns > nhi) nhi = ns;
          }
        }
      }
      // Clear any remaining s < 2 mass in cur
      if (lo < 2) { cur[0] = 0.0; cur[1] = 0.0; }

      const tmp = cur; cur = nxt; nxt = tmp;
      lo = nlo; hi = nhi;
      if (hi < 1) return { pSuccess: 0.0, expEnd: 0.0, pGateGe3: 0.0 };
      if (si < steps.length - 1 && hi < 2) {
        cur[1] = 0.0;
        return { pSuccess: 0.0, expEnd: 0.0, pGateGe3: 0.0 };
      }
    }

    let pSucc = 0.0, sumT = 0.0, pGe3 = 0.0;
    for (let s = lo; s <= hi; s++) {
      const m = cur[s];
      cur[s] = 0.0;
      if (m <= 0) continue;
      pSucc += m;
      sumT += s * m;
      if (s >= 3) pGe3 += m;
    }
    return { pSuccess: pSucc, expEnd: pSucc > 1e-12 ? sumT / pSucc : 0.0, pGateGe3: pGe3 };
  }

  // Exact Held-Karp Bitmask DP (O(2^k * k^2), k <= 12) for zero-branch Hamiltonian capture paths.
  // Finds a zero-branch attack path starting from friendly `entry` that visits EVERY node in `nodes`
  // exactly once (0 off-trunk leaves => 0 minIn=3 stranding tax!) and terminates on the highest-scoring
  // endpoint (e.g. exterior border gate or high-centrality hub).
  // Returns array of [from, to, false] attacks, or null if no Hamiltonian path exists from `entry`.
  function solveHeldKarpPath(S, nodes, entry, endScoreFn, ctx) {
    const k = nodes.length;
    if (k === 0) return [];
    if (k > 12) return null;

    // Fast path for k === 1
    if (k === 1) {
      return ctx.adj[entry].includes(nodes[0]) ? [[entry, nodes[0], false]] : null;
    }

    const idxOf = new Int8Array(S.o.length).fill(-1);
    for (let i = 0; i < k; i++) idxOf[nodes[i]] = i;

    let startMask = 0;
    for (const w of ctx.adj[entry]) {
      const j = idxOf[w];
      if (j >= 0) startMask |= (1 << j);
    }
    if (startMask === 0) return null;

    const adjMask = new Int32Array(k);
    const defT = new Float64Array(k);
    for (let i = 0; i < k; i++) {
      const u = nodes[i];
      defT[i] = S.t[u];
      let m = 0;
      for (const w of ctx.adj[u]) {
        const j = idxOf[w];
        if (j >= 0) m |= (1 << j);
      }
      adjMask[i] = m;
    }

    const M = 1 << k;
    const dp = new Float64Array(M * k).fill(-1e9);
    const par = new Int8Array(M * k).fill(-1);

    for (let i = 0; i < k; i++) {
      if ((startMask >> i) & 1) {
        // Mildly prefer hitting larger defenders earlier while attacking stack is largest
        dp[(1 << i) * k + i] = defT[i] * 0.08 * k;
      }
    }

    for (let mask = 1; mask < M - 1; mask++) {
      // Count set bits to weight earlier hits slightly higher
      let pc = 0, tm = mask;
      while (tm) { tm &= tm - 1; pc++; }
      const stepW = (k - pc) * 0.08;
      const baseOff = mask * k;
      for (let u = 0; u < k; u++) {
        if (!((mask >> u) & 1)) continue;
        const curV = dp[baseOff + u];
        if (curV <= -1e8) continue;
        let rem = adjMask[u] & (~mask);
        while (rem) {
          const lsb = rem & -rem;
          const v = 31 - Math.clz32(lsb);
          rem ^= lsb;
          const nmask = mask | lsb;
          const idx = nmask * k + v;
          const nv = curV + defT[v] * stepW;
          if (nv > dp[idx]) {
            dp[idx] = nv;
            par[idx] = u;
          }
        }
      }
    }

    const fullOff = (M - 1) * k;
    let bestLast = -1, bestSc = -1e9;
    for (let last = 0; last < k; last++) {
      const baseV = dp[fullOff + last];
      if (baseV <= -1e8) continue;
      const sc = baseV + (endScoreFn ? endScoreFn(nodes[last]) : 0);
      if (sc > bestSc) { bestSc = sc; bestLast = last; }
    }
    if (bestLast < 0) return null;

    // Backtrack exact Hamiltonian sequence
    const order = new Array(k);
    let curM = M - 1, curU = bestLast;
    for (let pos = k - 1; pos >= 0; pos--) {
      order[pos] = nodes[curU];
      const prev = par[curM * k + curU];
      curM ^= (1 << curU);
      curU = prev;
    }

    const attacks = new Array(k);
    let prevNode = entry;
    for (let i = 0; i < k; i++) {
      attacks[i] = [prevNode, order[i], false];
      prevNode = order[i];
    }
    return attacks;
  }

  // Exact Node-Weighted Dreyfus-Wagner Steiner Tree (NWST) multi-pocket elimination router on G \ Own.
  // Finds provably minimum-cost connecting enemy subgraph spanning all victim pockets (K <= 6),
  // supports both single-source and 2-source friendly partitions, schedules dead-end branches first
  // (respecting minIn=3 stranding tax), and validates exact chain survival via 1D Banded BB DP.
  function solveNWSTElim(S, p, victim, pool, ctx, opts, isCap, bbBattle) {
    const N = S.o.length;
    const vNodes = [];
    let vTroops = 0;
    for (const i of ctx.live) {
      if (S.o[i] === victim) { vNodes.push(i); vTroops += S.t[i]; }
    }
    if (!vNodes.length || vNodes.length > 12) return null;

    const vCards = opts.hands && opts.hands[victim] ? opts.hands[victim].length : (S.c[victim] || 0);
    const topo = getTopology(ctx);

    // 1. Partition victim territories into connected pockets
    const pockets = [];
    const seen = new Uint8Array(N);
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

    // 2. FAST PATH: Single connected victim pocket adjacent to our frontier -> Exact Held-Karp + Exact 1D DP!
    if (pockets.length === 1) {
      const pk = pockets[0];
      const adjEntries = [];
      for (const f of ctx.live) {
        if (S.o[f] === p && ctx.adj[f].some(w => pk.set.has(w))) adjEntries.push(f);
      }
      if (adjEntries.length) {
        adjEntries.sort((a, b) => S.t[b] - S.t[a]);
        const endPref = u => topo.hubScore[u] * 12 + (isEnemyBorder(S, u, p, ctx) ? 4 : 0);
        let bestHK = null;
        for (const entry of adjEntries.slice(0, 3)) {
          const hkAtks = solveHeldKarpPath(S, pk.nodes, entry, endPref, ctx);
          if (!hkAtks) continue;
          const steps = hkAtks.map(a => ({ d: S.t[a[1]], cap: isCap(a[1]), leaveMin: false }));
          const dpMax = evalChain1DDP(S.t[entry] + pool, steps, bbBattle);
          if (dpMax.pSuccess < CFG.MIN_PLAN_PROB) continue;
          // Binary search exact minimum deploy for >=0.85 exact 1D DP kill probability (or best available)
          const targetP = Math.min(0.90, dpMax.pSuccess - 0.01);
          let lo = 0, hi = pool;
          while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (evalChain1DDP(S.t[entry] + mid, steps, bbBattle).pSuccess >= targetP) hi = mid;
            else lo = mid + 1;
          }
          // Allocate full pool onto entry if needed for post-kill defense/continuation, or keep exact minDeploy metadata
          const res = evalChain1DDP(S.t[entry] + pool, steps, bbBattle);
          const lossEst = Math.max(0, (S.t[entry] + pool) - res.expEnd - pk.nodes.length);
          const sc = res.pSuccess * 30 - lo * 0.45 - lossEst * 1.1;
          if (!bestHK || sc > bestHK.optSc) {
            bestHK = {
              tag: 'ELIM_HK_P' + victim, victim, vCards,
              deploys: pool > 0 ? [[entry, pool]] : [],
              attacks: hkAtks, prob: res.pSuccess, expLoss: lossEst, minDeploy: lo, optSc: sc
            };
          }
        }
        if (bestHK) return bestHK;
      }
    }

    // 3. MULTI-POCKET / BRIDGED ELIMINATION: Exact Node-Weighted Dreyfus-Wagner Steiner Tree on G \ Own
    const K = pockets.length;
    if (K > 6) return null; // Fall back to greedy if >6 disconnected pockets (extremely rare)

    // Enemy-only subgraph vertices (0..N-1 where S.o[v] >= 0 && S.o[v] !== p)
    const isEnemy = new Uint8Array(N);
    const vCost = new Float64Array(N).fill(1e9);
    const pocketOf = new Int8Array(N).fill(-1);
    for (let pi = 0; pi < K; pi++) {
      for (const u of pockets[pi].nodes) pocketOf[u] = pi;
    }
    for (const v of ctx.live) {
      if (S.o[v] >= 0 && S.o[v] !== p) {
        isEnemy[v] = 1;
        const d = S.t[v];
        // Exact expected BB troop drain + 1 leave-behind (caps cost extra)
        const expLoss = d * (isCap(v) ? 1.55 : 0.86) + (d <= 2 ? 0.35 : 0.65);
        vCost[v] = expLoss + 1.0;
      }
    }

    // All-pairs vertex-weighted shortest paths D[u*N + v] = min cost from u to v EXCLUDING u, INCLUDING v.
    // Within the same victim pocket, internal traversal cost is 0.01 (already counted once per pocket) so
    // any entry into pocket pi connects freely to its representative terminal node.
    const D = new Float64Array(N * N).fill(1e9);
    const nxtHop = new Int8Array(N * N).fill(-1);
    const enemyNodes = [];
    for (const v of ctx.live) if (isEnemy[v]) enemyNodes.push(v);
    const E = enemyNodes.length;
    if (E === 0) return null;

    for (let i = 0; i < E; i++) {
      const u = enemyNodes[i];
      D[u * N + u] = 0.0;
      nxtHop[u * N + u] = u;
      for (const w of ctx.adj[u]) {
        if (!isEnemy[w]) continue;
        const samePk = (pocketOf[u] >= 0 && pocketOf[u] === pocketOf[w]);
        const c = samePk ? 0.001 : vCost[w];
        if (c < D[u * N + w]) { D[u * N + w] = c; nxtHop[u * N + w] = w; }
      }
    }
    // Floyd-Warshall over <=42 enemy nodes (<= 74k ops, < 0.04ms!)
    for (let ki = 0; ki < E; ki++) {
      const k = enemyNodes[ki];
      const kOff = k * N;
      for (let ii = 0; ii < E; ii++) {
        const i = enemyNodes[ii];
        const dik = D[i * N + k];
        if (dik >= 1e8) continue;
        const iOff = i * N;
        for (let jj = 0; jj < E; jj++) {
          const j = enemyNodes[jj];
          const nd = dik + D[kOff + j];
          if (nd < D[iOff + j]) {
            D[iOff + j] = nd;
            nxtHop[iOff + j] = nxtHop[iOff + k];
          }
        }
      }
    }

    // Dreyfus-Wagner DP over K pocket terminals (representative node = pockets[pi].nodes[0])
    const terms = pockets.map(pk => pk.nodes[0]);
    const M = 1 << K;
    const dp = new Float64Array(M * N).fill(1e9);
    // Backpointers: btType 0=leaf, 1=split(btA=subMask), 2=relax(btA=prevNode)
    const btType = new Uint8Array(M * N);
    const btA = new Int16Array(M * N).fill(-1);

    for (let ti = 0; ti < K; ti++) {
      const t = terms[ti];
      const off = (1 << ti) * N;
      const baseC = pocketOf[t] >= 0 ? 0.0 : vCost[t];
      for (let ii = 0; ii < E; ii++) {
        const v = enemyNodes[ii];
        const d = D[t * N + v];
        if (d < 1e8) {
          // Cost includes v (since D[t][v] includes v, and pocket nodes' total cost is fixed constant)
          dp[off + v] = baseC + d;
          btType[off + v] = 0;
          btA[off + v] = t;
        }
      }
    }

    for (let mask = 1; mask < M; mask++) {
      // Skip singletons (already initialized)
      if ((mask & (mask - 1)) === 0) continue;
      const mOff = mask * N;
      // 1. Subtree merges at vertex v: dp[sub][v] + dp[mask^sub][v] - (pocketOf[v]>=0 ? 0 : vCost[v])
      for (let sub = (mask - 1) & mask; sub > 0; sub = (sub - 1) & mask) {
        const comp = mask ^ sub;
        if (sub > comp) continue; // Symmetric half pruning!
        const sOff = sub * N, cOff = comp * N;
        for (let ii = 0; ii < E; ii++) {
          const v = enemyNodes[ii];
          const dv = dp[sOff + v] + dp[cOff + v] - (pocketOf[v] >= 0 ? 0.0 : vCost[v]);
          if (dv < dp[mOff + v]) {
            dp[mOff + v] = dv;
            btType[mOff + v] = 1;
            btA[mOff + v] = sub;
          }
        }
      }
      // 2. Relax along shortest paths D[u][v]
      for (let ii = 0; ii < E; ii++) {
        const v = enemyNodes[ii];
        let best = dp[mOff + v], bestU = -1;
        for (let jj = 0; jj < E; jj++) {
          const u = enemyNodes[jj];
          if (u === v) continue;
          const cand = dp[mOff + u] + D[u * N + v];
          if (cand < best) { best = cand; bestU = u; }
        }
        if (bestU >= 0) {
          dp[mOff + v] = best;
          btType[mOff + v] = 2;
          btA[mOff + v] = bestU;
        }
      }
    }

    // Collect fixed victim troop cost (every victim territory must be captured regardless of Steiner bridges)
    let victimFixedCost = 0;
    for (const u of vNodes) victimFixedCost += vCost[u];

    // Evaluate best 1-source friendly frontier entry (and top-3 frontier candidates for 2-source split)
    const fronts = frontierTerrs(S, p, ctx);
    if (!fronts.length) return null;

    const full = M - 1;
    const fOff = full * N;
    const entryMeta = [];
    for (const f of fronts) {
      let bestU = -1, bestBridge = 1e9;
      for (const w of ctx.adj[f]) {
        if (!isEnemy[w]) continue;
        if (dp[fOff + w] < bestBridge) { bestBridge = dp[fOff + w]; bestU = w; }
      }
      if (bestU >= 0 && bestBridge < 1e8) {
        const estTotal = bestBridge + victimFixedCost;
        const need = Math.max(0, estTotal - (S.t[f] - 1));
        entryMeta.push({ f, u: bestU, bridgeCost: bestBridge, estTotal, need });
      }
    }
    if (!entryMeta.length) return null;
    entryMeta.sort((a, b) => (a.need + a.bridgeCost * 0.3) - (b.need + b.bridgeCost * 0.3));

    // Reconstruct Steiner vertex set (bridges + all victim nodes) from (mask, rootNode)
    const collectSteinerNodes = (mask, rootV, outSet) => {
      outSet.add(rootV);
      const off = mask * N + rootV;
      const tp = btType[off];
      const a = btA[off];
      if (tp === 0) {
        // Shortest path from a (terminal) to rootV
        let cur = a;
        let g = 0;
        while (cur >= 0 && cur !== rootV && g++ < 45) {
          outSet.add(cur);
          cur = nxtHop[cur * N + rootV];
        }
        outSet.add(rootV);
      } else if (tp === 1) {
        collectSteinerNodes(a, rootV, outSet);
        collectSteinerNodes(mask ^ a, rootV, outSet);
      } else if (tp === 2) {
        let cur = a;
        let g = 0;
        while (cur >= 0 && cur !== rootV && g++ < 45) {
          outSet.add(cur);
          cur = nxtHop[cur * N + rootV];
        }
        collectSteinerNodes(mask, a, outSet);
      }
    };

    // Build and simulate a tree-ordered capture schedule from `entry` over `targetSet`
    const buildTreeSchedule = (entry, firstEnemy, targetSet, deploys) => {
      // Include all victim nodes in targetSet
      for (const u of vNodes) targetSet.add(u);
      const tArr = Array.from(targetSet);

      // If total targets <= 12, try exact Held-Karp zero-branch Hamiltonian sweep FIRST!
      let attacks = null;
      if (tArr.length <= 12) {
        const endPref = u => topo.hubScore[u] * 10 + (isEnemyBorder(S, u, p, ctx) ? 3 : 0);
        attacks = solveHeldKarpPath(S, tArr, entry, endPref, ctx);
      }

      // Otherwise build a BFS spanning tree from `entry` inside targetSet and traverse dead-end-first!
      if (!attacks) {
        const vis = new Uint8Array(N);
        const children = new Map();
        const q = [firstEnemy];
        vis[firstEnemy] = 1;
        children.set(entry, [firstEnemy]);
        children.set(firstEnemy, []);
        for (let qi = 0; qi < q.length; qi++) {
          const u = q[qi];
          for (const w of ctx.adj[u]) {
            if (!vis[w] && targetSet.has(w)) {
              vis[w] = 1;
              children.get(u).push(w);
              children.set(w, []);
              q.push(w);
            }
          }
        }
        // Check all targetSet nodes were reached
        for (const u of tArr) if (!vis[u]) return null;

        // Post-order subtree size & cost to designate deepest/heaviest branch as main trunk
        const subCost = new Float64Array(N);
        const computeCost = u => {
          let c = vCost[u];
          const ch = children.get(u) || [];
          for (const w of ch) c += computeCost(w);
          subCost[u] = c;
          return c;
        };
        computeCost(firstEnemy);

        attacks = [];
        const emit = (parentNode, u, isMainTrunk) => {
          const ch = (children.get(u) || []).slice();
          if (!ch.length) {
            // Leaf node: if not on the main trunk end, leaveMin = true so trunk keeps its army!
            attacks.push([parentNode, u, !isMainTrunk]);
            return;
          }
          // Advance into u (not a leaf)
          attacks.push([parentNode, u, false]);
          // Sort children: smallest/dead-end branches FIRST, heaviest branch LAST (main trunk!)
          ch.sort((a, b) => subCost[a] - subCost[b]);
          for (let ci = 0; ci < ch.length; ci++) {
            const w = ch[ci];
            const isTrunkChild = isMainTrunk && (ci === ch.length - 1);
            emit(u, w, isTrunkChild);
          }
        };
        emit(entry, firstEnemy, true);
      }

      // Simulate on cloned state T + evaluate exact 1D DP probability for single-stack chains
      const T = cloneS(S);
      for (const [spot, amt] of deploys) T.t[spot] += amt;
      let prob = 1.0, totalLoss = 0, isSingleStackChain = true, curStackNode = entry;
      const dpSteps = [];

      for (let i = 0; i < attacks.length; i++) {
        const [f, w, lm] = attacks[i];
        if (f !== curStackNode) isSingleStackChain = false;
        if (T.o[f] !== p || T.t[f] < 2 || T.o[w] < 0 || T.o[w] === p) return null;
        dpSteps.push({ d: T.t[w], cap: isCap(w), leaveMin: lm });
        const r = simExpAttack(T, p, f, w, ctx, isCap, bbBattle, lm);
        if (!r.won) return null;
        prob *= r.prob;
        totalLoss += r.lossA;
        if (!lm) curStackNode = w;
      }
      for (const u of vNodes) if (T.o[u] === victim) return null;

      if (FLAGS.S3_DP1D_CHAIN && isSingleStackChain) {
        const dpRes = evalChain1DDP(S.t[entry] + deploys.reduce((s, x) => s + (x[0] === entry ? x[1] : 0), 0), dpSteps, bbBattle);
        prob = dpRes.pSuccess;
      }
      if (prob < CFG.MIN_PLAN_PROB) return null;
      return { attacks, prob, expLoss: totalLoss };
    };

    // Try top 2 single-source Steiner entries
    let bestPlan = null;
    for (const em of entryMeta.slice(0, 2)) {
      if (em.need > pool + 4) continue;
      const tSet = new Set();
      collectSteinerNodes(full, em.u, tSet);
      const deploys = pool > 0 ? [[em.f, pool]] : [];
      const res = buildTreeSchedule(em.f, em.u, tSet, deploys);
      if (!res) continue;
      const sc = res.prob * 30 - res.expLoss * 1.2 - em.need * 0.35;
      if (!bestPlan || sc > bestPlan.optSc) {
        bestPlan = {
          tag: 'ELIM_NWST_P' + victim, victim, vCards,
          deploys, attacks: res.attacks, prob: res.prob, expLoss: res.expLoss, optSc: sc
        };
      }
    }

    // Also try best 2-source partition (sub, full^sub) when K >= 2 and we have 2+ strong frontiers!
    if (K >= 2 && fronts.length >= 2) {
      const topF = fronts.slice().sort((a, b) => S.t[b] - S.t[a]).slice(0, 3);
      let bestPair = null, bestPairNeed = 1e9;
      for (let i = 0; i < topF.length; i++) {
        for (let j = i + 1; j < topF.length; j++) {
          const f1 = topF[i], f2 = topF[j];
          for (let sub = 1; sub < full; sub++) {
            const comp = full ^ sub;
            if (sub > comp) continue;
            let u1 = -1, c1 = 1e9, u2 = -1, c2 = 1e9;
            for (const w of ctx.adj[f1]) if (isEnemy[w] && dp[sub * N + w] < c1) { c1 = dp[sub * N + w]; u1 = w; }
            for (const w of ctx.adj[f2]) if (isEnemy[w] && dp[comp * N + w] < c2) { c2 = dp[comp * N + w]; u2 = w; }
            if (u1 < 0 || u2 < 0) continue;
            // Compute victim fixed cost per side
            let v1 = 0, v2 = 0;
            for (let pi = 0; pi < K; pi++) {
              let pc = 0;
              for (const u of pockets[pi].nodes) pc += vCost[u];
              if ((sub >> pi) & 1) v1 += pc; else v2 += pc;
            }
            const n1 = Math.max(0, c1 + v1 - (S.t[f1] - 1));
            const n2 = Math.max(0, c2 + v2 - (S.t[f2] - 1));
            const totN = n1 + n2;
            if (totN < bestPairNeed && totN <= pool + 2) {
              bestPairNeed = totN;
              bestPair = { f1, u1, sub, n1, f2, u2, comp, n2 };
            }
          }
        }
      }
      if (bestPair && (!bestPlan || bestPairNeed < entryMeta[0].need - 1.5)) {
        const s1 = new Set(), s2 = new Set();
        collectSteinerNodes(bestPair.sub, bestPair.u1, s1);
        collectSteinerNodes(bestPair.comp, bestPair.u2, s2);
        for (let pi = 0; pi < K; pi++) {
          const tgt = ((bestPair.sub >> pi) & 1) ? s1 : s2;
          for (const u of pockets[pi].nodes) tgt.add(u);
        }
        // Remove overlap so no territory is attacked twice
        for (const u of s1) if (s2.has(u)) s2.delete(u);
        const g1 = Math.min(pool, Math.ceil(bestPair.n1));
        const g2 = Math.max(0, pool - g1);
        const deploys = [];
        if (g1 > 0) deploys.push([bestPair.f1, g1]);
        if (g2 > 0) deploys.push([bestPair.f2, g2]);
        const T = cloneS(S);
        for (const [sp, am] of deploys) T.t[sp] += am;
        const atks = [];
        let prob = 1.0, loss = 0, ok = true;
        const runSide = (entry, firstE, setS) => {
          const arr = Array.from(setS);
          if (!arr.length) return true;
          const hk = arr.length <= 12 ? solveHeldKarpPath(T, arr, entry, u => topo.hubScore[u] * 8, ctx) : null;
          if (hk) {
            for (const [f, w, lm] of hk) {
              if (T.o[w] === p) continue;
              const r = simExpAttack(T, p, f, w, ctx, isCap, bbBattle, lm);
              if (!r.won) return false;
              prob *= r.prob; loss += r.lossA; atks.push([f, w, lm]);
            }
            return true;
          }
          // BFS fallback on side
          const vis = new Uint8Array(N);
          const q = [firstE]; vis[firstE] = 1;
          const parN = new Int16Array(N).fill(-1); parN[firstE] = entry;
          for (let qi = 0; qi < q.length; qi++) {
            const u = q[qi];
            for (const w of ctx.adj[u]) if (!vis[w] && setS.has(w)) { vis[w] = 1; parN[w] = u; q.push(w); }
          }
          for (const u of q) {
            if (T.o[u] === p) continue;
            const r = simExpAttack(T, p, parN[u], u, ctx, isCap, bbBattle, false);
            if (!r.won) return false;
            prob *= r.prob; loss += r.lossA; atks.push([parN[u], u, false]);
          }
          return true;
        };
        if (runSide(bestPair.f1, bestPair.u1, s1) && runSide(bestPair.f2, bestPair.u2, s2)) {
          for (const u of vNodes) if (T.o[u] === victim) ok = false;
          if (ok && prob >= CFG.MIN_PLAN_PROB) {
            const sc = prob * 30 - loss * 1.2 - bestPairNeed * 0.35;
            if (!bestPlan || sc > bestPlan.optSc) {
              bestPlan = {
                tag: 'ELIM_NWST2_P' + victim, victim, vCards,
                deploys, attacks: atks, prob, expLoss: loss, optSc: sc
              };
            }
          }
        }
      }
    }

    return bestPlan;
  }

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

  // Lightweight per-game behavioral memory (keyed per (ctx, seat), auto-GC'd when game ends)
  const MEM_CACHE = new WeakMap();
  function getMem(ctx, seat) {
    const bySeat = MEM_CACHE.get(ctx);
    return bySeat ? bySeat[seat] || null : null;
  }
  function updateMemory(S, p, ctx, opts) {
    const nP = opts.nPlayers;
    let bySeat = MEM_CACHE.get(ctx);
    if (!bySeat) { bySeat = new Array(6); MEM_CACHE.set(ctx, bySeat); }
    let mem = bySeat[p];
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
      bySeat[p] = mem;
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

  const CONT_STATIC_CACHE = new WeakMap();
  function getContStatic(ctx) {
    let sc = CONT_STATIC_CACHE.get(ctx);
    if (sc) return sc;
    sc = new Array(ctx.conts.length);
    for (let ci = 0; ci < ctx.conts.length; ci++) {
      const ct = ctx.conts[ci];
      const inSet = new Set(ct.m);
      const gates = [];
      for (const i of ct.m) {
        for (const w of ctx.adj[i]) {
          if (!inSet.has(w)) { gates.push(i); break; }
        }
      }
      sc[ci] = { inSet, gates, gateSet: new Set(gates), eff: ct.bonus / Math.max(1, gates.length) };
    }
    CONT_STATIC_CACHE.set(ctx, sc);
    return sc;
  }

  function getContMeta(S, p, ctx) {
    const scArr = getContStatic(ctx);
    const out = [];
    const oppCnt = new Int16Array(6);
    for (let ci = 0; ci < ctx.conts.length; ci++) {
      const ct = ctx.conts[ci];
      if (!ct.m.length || !ct.bonus) continue;
      const st = scArr[ci];
      let owner = -2, mine = 0, enemyCnt = 0, enemyTr = 0, myTr = 0;
      oppCnt.fill(0);
      for (let j = 0; j < ct.m.length; j++) {
        const i = ct.m[j];
        const o = S.o[i];
        if (o === p) { mine++; myTr += S.t[i]; }
        else if (o >= 0) {
          enemyCnt++; enemyTr += S.t[i];
          if (o < 6) oppCnt[o]++;
        }
        if (owner === -2) owner = o;
        else if (owner !== o) owner = -1;
      }
      let domOpp = -1, domOppCnt = 0;
      for (let o = 0; o < 6; o++) {
        if (oppCnt[o] > domOppCnt) { domOppCnt = oppCnt[o]; domOpp = o; }
      }
      out.push({
        idx: ci, ct, inSet: st.inSet, gates: st.gates, gateSet: st.gateSet,
        owner, mine, enemyCnt, enemyTr, myTr,
        domOpp, domOppCnt,
        eff: st.eff
      });
    }
    return out;
  }

  function ownedThreatGates(S, p, ctx) {
    const scArr = getContStatic(ctx);
    const gates = new Set();
    for (let ci = 0; ci < ctx.conts.length; ci++) {
      const ct = ctx.conts[ci];
      if (!ct.m.length || !ct.bonus) continue;
      let all = true;
      for (let j = 0; j < ct.m.length; j++) if (S.o[ct.m[j]] !== p) { all = false; break; }
      if (!all) continue;
      const st = scArr[ci];
      for (let j = 0; j < st.gates.length; j++) {
        const g = st.gates[j];
        if (isEnemyBorder(S, g, p, ctx)) gates.add(g);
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

  function evalTroopShare(S, p, simCards, myKnownHand, earnedCardForKnownHand, ctx, opts, dip) {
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

    const ov = (dip && dip.evalOverride) ? dip.evalOverride(S, p, troops, terrs, heldBon, aliveCnt, ctx, opts, simCards) : null;
    const bonP = (ov && ov.bonusPersist !== undefined) ? ov.bonusPersist : CFG.BONUS_PERSIST;

    const myNextInc = FFA.incomeN(S, p, ctx, opts.capSet);
    const myCardTr = fairCardValue(simCards[p], myKnownHand, S, p, terrs[p], opts, !!myKnownHand && earnedCardForKnownHand);
    const effAdd = ov && ov.effAdd;   // Seer 8: each seat's future income, in troops
    const myEff = troops[p] + myNextInc + myCardTr + bonP * heldBon[p] + (effAdd ? effAdd[p] : 0);

    let totalEff = myEff;
    let totalInc = myNextInc;
    let maxOppEff = 0;
    const G = (ov && ov.powerG !== undefined) ? ov.powerG : CFG.POWER_G;
    let powSum = G !== 1.0 ? Math.pow(Math.max(1e-6, myEff), G) : 0;
    for (let q = 0; q < nP; q++) {
      if (q === p || terrs[q] <= 0) continue;
      const qCardTr = fairCardValue(simCards[q], null, S, q, terrs[q], opts, false);
      const qEff = troops[q] + qCardTr + bonP * heldBon[q] + (effAdd ? effAdd[q] : 0);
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
      const memCur = getMem(ctx, p);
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
        const hubW = (ov && ov.hubMobilityW !== undefined) ? ov.hubMobilityW : CFG.HUB_MOBILITY_W;
        score += hubW * (conc * (1.2 + mob * 2.0) - trapRatio * 2.5);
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

    if (dip && dip.evalStateAdj) {
      score += dip.evalStateAdj(S, p, simCards, troops, terrs, heldBon, aliveCnt, ctx, opts);
    }

    const anaScore = Math.min(99.5, score);

    // STAGE 2: 5,505-param DeepSets-PL Value Core + 384-op Exact Plackett-Luce Expected FoR
    const nnAlpha = (ov && ov.nnBlend !== undefined) ? ov.nnBlend : CFG.NN_BLEND;
    if (FLAGS.S3_DEEPSETS && DS_W && nnAlpha > 0) {
      const aliveMask = extractFeatures(S, p, simCards, myKnownHand, ctx, opts, FEAT_SEAT, FEAT_GLOB);
      if (deepsetsForward(FEAT_SEAT, FEAT_GLOB, aliveMask, DS_LOGITS)) {
        const fw = CFG.FOR_WEIGHTS;
        plExactPlacement(DS_LOGITS, aliveMask, fw, DS_WIN_P, DS_EXP_FOR);
        const minW = fw[5], spanW = Math.max(1e-6, fw[0] - minW);
        let expFor = DS_EXP_FOR[p];
        // Round-90+ stalemate split-placement blending (Section 3.4)
        const round = opts.roundIdx || 0;
        if (round >= 90 && aliveCnt >= 2) {
          const hmm = getHMM(ctx, p);
          const staleFrac = hmm ? Math.min(1.0, hmm.staleTurns / 10.0) : 0.0;
          const pStale = Math.max(0.0, Math.min(0.85, ((round - 90.0) / 35.0) * staleFrac));
          if (pStale > 0.01) {
            let splitSum = 0.0;
            for (let r = 0; r < aliveCnt; r++) splitSum += fw[r];
            const splitPts = splitSum / aliveCnt;
            expFor = (1.0 - pStale) * expFor + pStale * splitPts;
          }
        }
        const normFoR = Math.max(0.0, Math.min(100.0, 100.0 * (expFor - minW) / spanW));
        const nnScore = Math.min(99.5, 0.65 * (100.0 * DS_WIN_P[p]) + 0.35 * normFoR);
        return Math.min(99.5, (1.0 - nnAlpha) * anaScore + nnAlpha * nnScore);
      }
    }

    return anaScore;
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

  function simOpponentTurn(T, q, me, simCards, mem, ctx, opts, isCap, bbBattle, dip, planMeta) {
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
    const hmm = FLAGS.S3_HMM_OPP ? getHMM(ctx, me) : null;
    const hmmTurtleConf = (hmm && hmm.obsCount[q] >= 3) ? (hmm.sesAlpha[q] * hmm.damped[q * 4 + 0]) : 0.0;
    const hmmBrawlerConf = (hmm && hmm.obsCount[q] >= 2) ? (hmm.sesAlpha[q] * hmm.damped[q * 4 + 1]) : 0.0;
    const meIsRunaway = FLAGS.H7_OPP_MODEL_V2 && (leader === me) && (leadScore > secondScore * 1.22);
    const qIsPassive = (FLAGS.H7_OPP_MODEL_V2 && mem && mem.turnsSeen[q] >= 3 && mem.turtleScore[q] > 0.65)
      || (FLAGS.V21_PASSIVE_OBS && mem && mem.turnsSeen[q] >= 3 && mem.turtleScore[q] >= 0.72)
      || (FLAGS.S3_HMM_OPP && hmmTurtleConf >= 0.38);

    // Optional diplomacy opponent model (Step 3 expected revenge / vendetta & Step 5 coalition)
    const oppDip = (dip && dip.oppBias) ? dip.oppBias(T, q, me, planMeta, ctx, opts, mem, hmm) : null;
    const qIsInert = !!(oppDip && oppDip.forceInert);
    const qPass = qIsPassive || qIsInert;

    // Priority A: Opportunistic elimination of a weak player with cards (or last opponent)
    let elimDone = false;
    let bestVictim = -1, bestEntry = -1, bestVScore = -1e9;
    if (!qPass) {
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
          const revBoost = (oppDip && v === me) ? oppDip.revOnMe * 12 : 0;
          const sc = simCards[v] * 12 + (aliveCnt === 2 ? 100 : 0) + (v === me && meIsRunaway ? 15 : 0) + revBoost - troops[v];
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

    // Priority B: Break an exposed rival-held continent (with SES-capped HMM Brawler / Step 3 Revenge / Step 5 Coalition!)
    if (!deployed && !qPass) {
      const cmeta = getContMeta(T, q, ctx);
      const baseBreakOdds = hmmBrawlerConf >= 0.30 ? 0.68 : 0.78;
      let bestBreak = null, bestBSc = 0;
      for (const cm of cmeta) {
        if (cm.owner < 0 || cm.owner === q) continue;
        if (oppDip && cm.owner === me && oppDip.truceMe && aliveCnt >= 3) continue;
        const revAdd = (oppDip && cm.owner === me) ? (oppDip.revOnMe * 2.4 + (oppDip.vendettaMe ? 2.5 : 0)) : 0;
        const coalAdd = (oppDip && cm.owner === oppDip.coalTarget) ? 2.8 : 0;
        const breakOddsReq = (oppDip && cm.owner === me && oppDip.vendettaMe) ? 0.60 : baseBreakOdds;
        const focusMult = (cm.owner === leader ? (meIsRunaway && cm.owner === me ? 4.4 : 3.5) : 2.6)
          + (hmmBrawlerConf >= 0.30 ? 0.8 : 0.0) + revAdd + coalAdd;
        for (const f of fronts) {
          for (const w of ctx.adj[f]) {
            if (cm.inSet.has(w)) {
              const need = minDeployForOdds(T.t[f], T.t[w], isCap(w), breakOddsReq, pool, bbBattle);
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

    // Priority B2 (Step 3 Revenge Model): If ego badly wronged q, model q throwing stack/chips at ego!
    if (!deployed && !qPass && oppDip && oppDip.vendettaMe && aliveCnt >= 3) {
      let bestF = -1, bestW = -1, bestSc = -1e9;
      for (const f of fronts) {
        for (const w of ctx.adj[f]) {
          if (T.o[w] !== me) continue;
          const sc = (T.t[f] + pool) - T.t[w] * 0.65;
          if (sc > bestSc) { bestSc = sc; bestF = f; bestW = w; }
        }
      }
      if (bestF >= 0) {
        T.t[bestF] += pool;
        pool = 0;
        deployed = true;
        const a = T.t[bestF] - 1, d = T.t[bestW];
        const st = bbStats(a, d, isCap(bestW), bbBattle);
        if (st.p >= (oppDip.allOutP || 0.55)) {
          const r = simExpAttack(T, q, bestF, bestW, ctx, isCap, bbBattle, false);
          if (r.won) gotCard = true;
        } else if (a >= 5 && d >= 5) {
          const rolls = Math.min(4, Math.floor((a - 2) / 1.5));
          const aLoss = Math.min(a - 2, Math.round(rolls * 0.92));
          const dLoss = Math.min(d - 1, Math.round(rolls * 1.08));
          T.t[bestF] -= aLoss;
          T.t[bestW] -= dLoss;
        }
      }
    }

    // Priority C: Complete an easy unowned continent
    if (!deployed && !qPass) {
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
      if (qIsInert) {
        let bestSpot = fronts[0], bestT = -1;
        for (const f of fronts) if (T.t[f] > bestT) { bestT = T.t[f]; bestSpot = f; }
        T.t[bestSpot] += pool;
        pool = 0;
      } else {
        const gates = ownedThreatGates(T, q, ctx);
        let bestSpot = fronts[0], bestSc = -1e9;
        for (const f of fronts) {
          let sc = T.t[f] * 0.5;
          if (gates.has(f)) sc += 20 + Math.max(0, maxAdjEnemy(T, f, q, ctx) - T.t[f]) * 2.5;
          for (const w of ctx.adj[f]) {
            const ow = T.o[w];
            if (ow >= 0 && ow !== q) {
              if (T.t[w] <= 2) sc += 4;
              if (ow === leader) sc += (meIsRunaway && ow === me) ? 4 : 2;
              if (oppDip) {
                if (ow === me) sc += oppDip.revOnMe * 6.0 - (oppDip.truceMe ? 5.0 : 0);
                if (ow === oppDip.coalTarget) sc += 6.0;
              }
            }
          }
          if (sc > bestSc) { bestSc = sc; bestSpot = f; }
        }
        T.t[bestSpot] += pool;
        pool = 0;
      }
    }

    // Safe card / endgame push / Step 5 coalition chip
    const maxExtra = qIsInert ? 0
      : (oppDip && typeof oppDip.maxExtra === 'number' ? oppDip.maxExtra
        : (qIsPassive ? 1 : (aliveCnt === 2 ? 10 : (aliveCnt === 3 ? 4 : (elimDone ? 1 : 2)))));
    for (let step = 0; step < maxExtra; step++) {
      let bf = -1, bw = -1, bestSc = -1e9;
      for (const f of ctx.live) {
        if (T.o[f] !== q || T.t[f] < 3) continue;
        const a = T.t[f] - 1;
        for (const w of ctx.adj[f]) {
          const ow = T.o[w];
          if (ow < 0 || ow === q) continue;
          if (oppDip && ow === me && oppDip.truceMe && gotCard && aliveCnt >= 3) continue;
          const d = T.t[w];
          const st = bbStats(a, d, isCap(w), bbBattle);
          const isRevTgt = oppDip && ow === me && oppDip.revOnMe > 0.4;
          const minP = aliveCnt === 2 ? 0.68 : (isRevTgt ? 0.65 : (gotCard ? 0.85 : 0.72));
          if (st.p < minP) continue;
          const expLoss = a - st.expA;
          if (gotCard && aliveCnt > 2 && !isRevTgt && expLoss > d * 0.85 + 0.5) continue;
          if (aliveCnt === 2 && expLoss > d * 1.15 + 1.0) continue;
          let sc = (d - expLoss) * 2.5 + st.p * 10 - d * 0.4 + (ow === leader ? 2 : 0) + (aliveCnt === 2 && d >= 3 ? d * 0.8 : 0);
          if (oppDip) {
            if (ow === me) sc += oppDip.revOnMe * 6.5 - (oppDip.truceMe ? 6.0 : 0);
            if (ow === oppDip.coalTarget) sc += 7.0;
          }
          if (sc > bestSc) { bestSc = sc; bf = f; bw = w; }
        }
      }
      if (bf < 0) break;
      const r = simExpAttack(T, q, bf, bw, ctx, isCap, bbBattle, gotCard && aliveCnt > 2);
      if (r.won) gotCard = true;
      else break;
    }

    // Step 5 Coalition partner slow-roll simulation against runaway leader
    if (!qPass && oppDip && oppDip.coalTarget >= 0 && oppDip.coalTarget !== q && oppDip.coalPartner) {
      let sf = -1, sw = -1, sBest = 0;
      for (const f of ctx.live) {
        if (T.o[f] !== q || T.t[f] < 9) continue;
        for (const w of ctx.adj[f]) {
          if (T.o[w] === oppDip.coalTarget && T.t[w] >= 8 && T.t[f] > sBest) {
            sBest = T.t[f]; sf = f; sw = w;
          }
        }
      }
      if (sf >= 0) {
        const rolls = Math.min(3, Math.floor((T.t[sf] - 4) / 2));
        if (rolls > 0) {
          T.t[sf] -= Math.round(rolls * 0.92);
          T.t[sw] = Math.max(1, T.t[sw] - Math.round(rolls * 1.08));
        }
      }
    }

    if (gotCard) simCards[q] = Math.min(9, simCards[q] + 1);
    fastFrontierFortify(T, q, ctx);
  }

  function evaluateOneTurnAhead(S_afterMyTurn, p, myKnownHandAfter, simCardsOverride, mem, ctx, opts, deps, dip, planMeta) {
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
      simOpponentTurn(T, q, p, simCards, mem, ctx, opts, isCap, bbBattle, dip, planMeta);
      if (!FFA.isAlive(T, p, ctx)) return 0.0;
      const wq = FFA.checkWinner(T, nP, ctx, opts);
      if (wq) return wq.winner === p ? 100.0 : 0.0;
    }

    return evalTroopShare(T, p, simCards, myKnownHandAfter, earnedCap, ctx, opts, dip);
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
        if (FLAGS.S3_DP1D_CHAIN && path.length >= 2) {
          const steps = [];
          for (let k = 1; k < path.length; k++) steps.push({ d: S.t[path[k]], cap: isCap(path[k]), leaveMin: false });
          const dp = evalChain1DDP(S.t[entry] + dep, steps, bbBattle);
          if (dp.pSuccess < 0.76) return { ok: false, prob: dp.pSuccess, loss: 1e9 };
          const loss = Math.max(0, (S.t[entry] + dep) - dp.expEnd - (path.length - 1));
          return { ok: true, prob: dp.pSuccess, loss, endT: dp.expEnd };
        }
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
    const maxEnemyCnt = FLAGS.S3_HELD_KARP ? 12 : 9;
    if (cm.owner === p || cm.enemyCnt === 0 || cm.enemyCnt > maxEnemyCnt) return null;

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

    // Precompute Held-Karp zero-branch Hamiltonian attack orders per entry (0 minIn=3 stranding tax!)
    const unownedNodes = cm.ct.m.filter(u => S.o[u] !== p);
    const topo = getTopology(ctx);
    const hkCache = new Map();
    const getHKAttacks = entry => {
      if (!FLAGS.S3_HELD_KARP) return null;
      if (hkCache.has(entry)) return hkCache.get(entry);
      const endPref = u => {
        let sc = topo.hubScore[u] * 10;
        if (cm.gateSet.has(u)) {
          // Strongly prefer ending on the most threatened exterior border gate!
          let extThr = 0;
          for (const w of ctx.adj[u]) if (!cm.inSet.has(w) && S.o[w] >= 0 && S.o[w] !== p) extThr = Math.max(extThr, S.t[w]);
          sc += 25 + extThr * 1.5;
        }
        return sc;
      };
      const path = solveHeldKarpPath(S, unownedNodes, entry, endPref, ctx);
      hkCache.set(entry, path);
      return path;
    };

    const runOrder = (deploys, fixedEntry) => {
      const T = cloneS(S);
      for (const [spot, amt] of deploys) T.t[spot] += amt;

      // Try Exact Held-Karp zero-branch path first if single-entry deploys match!
      if (FLAGS.S3_HELD_KARP && fixedEntry !== undefined && fixedEntry >= 0) {
        const hkAtks = getHKAttacks(fixedEntry);
        if (hkAtks && hkAtks.length === unownedNodes.length) {
          let prob = 1.0, totalLoss = 0, ok = true;
          const dpSteps = [];
          for (let i = 0; i < hkAtks.length; i++) {
            const [bf, bw, bMin] = hkAtks[i];
            if (T.o[bf] !== p || T.t[bf] < 2 || T.o[bw] === p) { ok = false; break; }
            dpSteps.push({ d: T.t[bw], cap: isCap(bw), leaveMin: bMin });
            const r = simExpAttack(T, p, bf, bw, ctx, isCap, bbBattle, bMin);
            if (!r.won) { ok = false; break; }
            prob *= r.prob;
            totalLoss += r.lossA;
          }
          if (ok && FLAGS.S3_DP1D_CHAIN) {
            const startT = S.t[fixedEntry] + deploys.reduce((s, x) => s + (x[0] === fixedEntry ? x[1] : 0), 0);
            const dpRes = evalChain1DDP(startT, dpSteps, bbBattle);
            prob = dpRes.pSuccess;
            totalLoss = Math.max(0, startT - dpRes.expEnd - hkAtks.length);
          }
          if (ok && prob >= CFG.MIN_PLAN_PROB) {
            let minGateGuard = 999;
            for (const g of cm.gates) {
              if (isEnemyBorder(T, g, p, ctx)) {
                const margin = T.t[g] - maxAdjEnemy(T, g, p, ctx);
                if (margin < minGateGuard) minGateGuard = margin;
              }
            }
            if (minGateGuard === 999) minGateGuard = 10;
            return { T, attacks: hkAtks, prob, totalLoss, minGateGuard };
          }
        }
      }

      // Fallback branching order (if friendly territory splits continent or 2-entry split)
      const T2 = cloneS(S);
      for (const [spot, amt] of deploys) T2.t[spot] += amt;
      const attacks = [];
      let prob = 1.0, totalLoss = 0;

      for (let step = 0; step < cm.enemyCnt + 2; step++) {
        let rem = 0;
        for (const u of cm.ct.m) if (T2.o[u] !== p) rem++;
        if (rem === 0) break;

        let bf = -1, bw = -1, bSc = -1e9, bMin = false;
        for (const f of ctx.live) {
          if (T2.o[f] !== p || T2.t[f] < 2) continue;
          const a = T2.t[f] - 1;
          for (const w of ctx.adj[f]) {
            if (!cm.inSet.has(w) || T2.o[w] === p) continue;
            const d = T2.t[w];
            const st = bbStats(a, d, isCap(w), bbBattle);
            if (st.p < 0.65) continue;
            let unownedDeg = 0;
            for (const z of ctx.adj[w]) if (cm.inSet.has(z) && T2.o[z] !== p) unownedDeg++;
            const isGate = cm.gateSet.has(w);
            let fHasOtherCm = false;
            for (const z of ctx.adj[f]) if (z !== w && cm.inSet.has(z) && T2.o[z] !== p) { fHasOtherCm = true; break; }
            const wantLeaveMin = (unownedDeg === 0 && fHasOtherCm);
            let sc = st.p * 40 + (a - d) * 0.5;
            if (rem > 1 && isGate && unownedDeg > 0) sc -= 8;
            if (unownedDeg === 0 && rem > 1) sc += 14;
            if (rem === 1 && isGate) sc += 15;
            if (sc > bSc) { bSc = sc; bf = f; bw = w; bMin = wantLeaveMin; }
          }
        }
        if (bf < 0) return null;
        const r = simExpAttack(T2, p, bf, bw, ctx, isCap, bbBattle, bMin);
        if (!r.won) return null;
        prob *= r.prob;
        if (prob < CFG.MIN_PLAN_PROB) return null;
        totalLoss += r.lossA;
        attacks.push([bf, bw, bMin]);
      }

      for (const u of cm.ct.m) if (T2.o[u] !== p) return null;
      let minGateGuard = 999;
      for (const g of cm.gates) {
        if (isEnemyBorder(T2, g, p, ctx)) {
          const margin = T2.t[g] - maxAdjEnemy(T2, g, p, ctx);
          if (margin < minGateGuard) minGateGuard = margin;
        }
      }
      if (minGateGuard === 999) minGateGuard = 10;
      return { T: T2, attacks, prob, totalLoss, minGateGuard };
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
      const fullRes = runOrder([[entry, pool]], entry);
      if (!fullRes) continue;
      let lo = 0, hi = pool;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        const r = runOrder([[entry, mid]], entry);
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
        const splitRes = runOrder(splitDeps, entry);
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
      const res = runOrder(splitDeps, -1);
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
    if (FLAGS.S3_NWST_ELIM) {
      const nwst = solveNWSTElim(S, p, victim, pool, ctx, opts, isCap, bbBattle);
      if (nwst) return nwst;
    }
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
      const dpSteps = [];
      let isSingleStack = true, curStack = primarySpot, hadMidTrade = false;
      let cumProb = 1.0;
      let orderIdx = 0;

      for (let step = 0; step < 65; step++) {
        const win = FFA.checkWinner(T, nP, ctx, opts);
        if (win && win.winner === p) {
          if (FLAGS.S3_SWEEP_BB && FLAGS.S3_DP1D_CHAIN && isSingleStack && !hadMidTrade && dpSteps.length >= 2) {
            const dpRes = evalChain1DDP(S.t[primarySpot] + pool, dpSteps, bbBattle);
            cumProb = dpRes.pSuccess;
            if (cumProb < CFG.SWEEP_EV_MIN_P) return null;
          }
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
            if (FLAGS.S3_SWEEP_BB) {
              // Warnsdorff's rule: strongly prefer lowest onward enemy degree to avoid disconnecting islands,
              // clear dead-end leaves first when branching, and hit big enemy stacks early while army is fresh!
              if (wEnemyDeg === 0) sc += 26;
              else sc += Math.max(0, 14 - wEnemyDeg * 4);
              if (f === curStack) sc += 6;
              if (d >= 4 && a >= d * 1.45) sc += Math.min(d, 12) * 0.8;
            } else {
              if (wEnemyDeg === 0) sc += 22;
              else if (wEnemyDeg === 1) sc += 6;
            }
            if (opts.mode === 'dom70') sc -= d * 2.5;
            if (sc > bSc) { bSc = sc; bf = f; bw = w; bMin = wantMin; }
          }
        }
        if (bf < 0) break;

        if (bf !== curStack) isSingleStack = false;
        const targetOwner = T.o[bw];
        const maxA = T.t[bf] - 1;
        const d = T.t[bw];
        const commit = optimalBlitzCommit(maxA, d, isCap(bw), bbBattle);
        const reserve = maxA - commit;
        const st = bbStats(commit, d, isCap(bw), bbBattle);
        cumProb *= st.p;
        if (cumProb < CFG.SWEEP_EV_MIN_P) return null;

        dpSteps.push({ d, cap: isCap(bw), leaveMin: bMin });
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
          curStack = bw;
        }
        attacks.push([bf, bw, bMin]);

        if (!FFA.isAlive(T, targetOwner, ctx)) {
          simCards[p] += simCards[targetOwner];
          simCards[targetOwner] = 0;
          while (simCards[p] >= 5) {
            hadMidTrade = true;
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

  function simulatePlan(S, p, plan, ctx, opts, isCap, bbBattle, myHand, trackHarm) {
    const T = cloneS(S);
    for (const [spot, amt] of plan.deploys) {
      if (spot >= 0 && amt > 0 && T.o[spot] === p) T.t[spot] += amt;
    }

    const nP = opts.nPlayers;
    const harmOn = trackHarm ? new Float64Array(nP) : null;
    const brokeContOn = trackHarm ? new Uint8Array(nP) : null;
    const slowRollsOn = trackHarm ? new Int16Array(nP) : null;
    const eliminated = trackHarm ? new Uint8Array(nP) : null;
    const normBoard = trackHarm ? Math.max(20, FFA.boardTotalTroops(T, ctx)) : 1;
    const incBefore = trackHarm ? new Int16Array(nP) : null;
    if (trackHarm) {
      for (let q = 0; q < nP; q++) if (q !== p && FFA.isAlive(T, q, ctx)) incBefore[q] = FFA.incomeN(T, q, ctx, opts.capSet);
    }

    let prob = 1.0;
    let worstStepIdx = -1, worstStepP = 2.0;
    const stepStates = [];

    const simCards = new Int8Array(nP);
    for (let q = 0; q < nP; q++) {
      simCards[q] = opts.hands && opts.hands[q] ? opts.hands[q].length : (T.c[q] || 0);
    }
    if (myHand) simCards[p] = myHand.length;
    let myExtraStolenCards = 0;

    // Track whether the attack list is a pure single-stack chain (including 1-hop leaveMin branches)
    // so Exact 1D Banded BB DP can compute the exact non-linear chain survival probability!
    let chainStartNode = -1, chainStartTroops = 0, curChainNode = -1, isSingleStackChain = (plan.attacks.length >= 2);
    let hadMidTrade = false;
    const dpSteps = isSingleStackChain && FLAGS.S3_DP1D_CHAIN ? [] : null;

    for (let idx = 0; idx < plan.attacks.length; idx++) {
      const atk = plan.attacks[idx];
      const f = atk[0], w = atk[1], leaveMin = atk[2], sliderCap = atk[3];
      if (T.o[f] !== p || T.t[f] < 2 || T.o[w] < 0 || T.o[w] === p) break;
      const targetOwner = T.o[w];

      // Step 4: Controlled slow-roll action [f, w, 'SLOW', nRolls, minKeep]
      if (leaveMin === 'SLOW') {
        isSingleStackChain = false;
        const nRolls = Math.max(1, sliderCap || 3);
        const minKeep = Math.max(3, atk[4] || Math.floor(T.t[f] * 0.55));
        const capW = isCap(w);
        const aPerRoll = capW ? 1.05 : 0.922;
        const dPerRoll = capW ? 0.95 : 1.078;
        const maxAffordRolls = Math.max(0, Math.floor((T.t[f] - minKeep) / aPerRoll));
        const actualRolls = Math.min(nRolls, maxAffordRolls);
        if (actualRolls <= 0) break;
        const dBefore = T.t[w];
        const aLoss = Math.min(T.t[f] - minKeep, Math.round(actualRolls * aPerRoll));
        const dLoss = Math.min(dBefore, Math.round(actualRolls * dPerRoll));
        T.t[f] -= aLoss;
        T.t[w] -= dLoss;
        if (T.t[w] <= 0) {
          const surv = Math.max(1, T.t[f] - 1);
          T.o[w] = p;
          T.t[w] = surv;
          T.t[f] = 1;
          T.cap = 1;
        }
        if (trackHarm && targetOwner >= 0 && targetOwner < nP) {
          harmOn[targetOwner] += dLoss / normBoard;
          slowRollsOn[targetOwner] += actualRolls;
        }
        continue;
      }

      if (dpSteps) {
        if (idx === 0) {
          chainStartNode = f;
          chainStartTroops = T.t[f];
          curChainNode = f;
        } else if (f !== curChainNode) {
          isSingleStackChain = false;
        }
        if (isSingleStackChain) {
          dpSteps.push({ d: T.t[w], cap: isCap(w), leaveMin: !!leaveMin, sliderCap: sliderCap || 0 });
        }
      }
      const beforeFail = cloneS(T);
      const dBefore = T.t[w];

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

      if (trackHarm && targetOwner >= 0 && targetOwner < nP) {
        const killed = r.won ? dBefore : Math.max(0, dBefore - T.t[w]);
        harmOn[targetOwner] += killed / normBoard;
      }

      if (r.prob < worstStepP) { worstStepP = r.prob; worstStepIdx = stepStates.length; }
      stepStates.push({ before: beforeFail, f, w, prob: r.prob });
      prob *= r.prob;
      if (!r.won) break;
      if (dpSteps && isSingleStackChain && !leaveMin && !(!isEnemyBorder(T, w, p, ctx) && isEnemyBorder(T, f, p, ctx))) {
        curChainNode = w;
      }

      if (targetOwner >= 0 && !FFA.isAlive(T, targetOwner, ctx)) {
        if (trackHarm && targetOwner < nP) eliminated[targetOwner] = 1;
        const stolen = simCards[targetOwner];
        simCards[p] += stolen;
        myExtraStolenCards += stolen;
        simCards[targetOwner] = 0;
        let midTraded = 0;
        while (simCards[p] >= 5) {
          hadMidTrade = true;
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
            const d2 = T.t[bw];
            const r2 = simExpAttack(T, p, bf, bw, ctx, isCap, bbBattle, false);
            if (trackHarm && tOwn2 >= 0 && tOwn2 < nP) {
              harmOn[tOwn2] += (r2.won ? d2 : Math.max(0, d2 - T.t[bw])) / normBoard;
            }
            if (!r2.won) break;
            if (tOwn2 >= 0 && !FFA.isAlive(T, tOwn2, ctx)) {
              if (trackHarm && tOwn2 < nP) eliminated[tOwn2] = 1;
              simCards[p] += simCards[tOwn2];
              myExtraStolenCards += simCards[tOwn2];
              simCards[tOwn2] = 0;
            }
          }
        }
      }
    }

    if (trackHarm) {
      for (let q = 0; q < nP; q++) {
        if (q === p || incBefore[q] <= 0) continue;
        const incAfter = FFA.isAlive(T, q, ctx) ? FFA.incomeN(T, q, ctx, opts.capSet) : 0;
        const denied = Math.max(0, incBefore[q] - incAfter);
        if (denied > 0) {
          harmOn[q] += denied / normBoard;
          if (denied >= 2) brokeContOn[q] = 1;
        }
      }
    }

    // Replace naive prob*=r.prob with exact 1D Banded BB DP chain probability (catches mid-chain cliffs!)
    if (dpSteps && isSingleStackChain && !hadMidTrade && dpSteps.length === plan.attacks.length && chainStartNode >= 0) {
      const dpRes = evalChain1DDP(chainStartTroops, dpSteps, bbBattle);
      prob = dpRes.pSuccess;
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
    return { simWin: T, simFail: Tfail, prob, handAfter, simCardsAfter: simCards, harmOn, brokeContOn, slowRollsOn, eliminated };
  }

  function generateCuratedPlans(S, p, pool, mem, ctx, opts, deps, dip) {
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

    // Optional diplomacy candidate generator (per-target card takes, slow rolls, fortress stacks, coalition offers)
    if (dip && dip.addPlans) {
      dip.addPlans(S, p, pool, plans, {
        fronts, cmeta, gates, defSpot, offSpot, aliveCnt, pTroops,
        bbBattle, isCap, minDeployForOdds, optimalBlitzCommit, bbStats
      }, ctx, opts);
    }

    // Deduplicate
    const uniq = [];
    const seenSig = new Set();
    for (const pl of plans) {
      const sig = pl.deploys.map(x => x[0] + ':' + x[1]).join(',') + '|' + pl.attacks.map(x => x[0] + '>' + x[1] + (x[2] === 'SLOW' ? 'S' + (x[3] || 3) : (x[2] ? 'm' : '')) + (x[2] !== 'SLOW' && x[3] ? 'c' + x[3] : '')).join(';');
      if (!seenSig.has(sig)) { seenSig.add(sig); uniq.push(pl); }
    }
    if (dip && dip.filterPlans) return dip.filterPlans(uniq, S, p, pool, ctx, opts);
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

  // ==================== SEER 3 STAGE 3B: GAME-THEORETIC 3-4P ENDGAME ENGINE ====================

  // Compute full 6-seat utility vector (expected FoR/win blend) in ~0.11ms using DeepSets-PL (or Power Share fallback)
  function evalStateVector(S, actorP, simCards, ctx, opts) {
    const nP = opts.nPlayers;
    const vec = new Float64Array(6);
    const terrs = new Int16Array(nP);
    const troops = new Int32Array(nP);
    let aliveCnt = 0, lastAlive = -1;
    for (const i of ctx.live) {
      const o = S.o[i];
      if (o >= 0 && o < nP) {
        if (terrs[o] === 0) { aliveCnt++; lastAlive = o; }
        terrs[o]++; troops[o] += S.t[i];
      }
    }
    if (aliveCnt === 1 && lastAlive >= 0) { vec[lastAlive] = 100.0; return vec; }

    if (FLAGS.S3_DEEPSETS && DS_W) {
      const am = extractFeatures(S, actorP, simCards, null, ctx, opts, FEAT_SEAT, FEAT_GLOB);
      if (deepsetsForward(FEAT_SEAT, FEAT_GLOB, am, DS_LOGITS)) {
        const fw = CFG.FOR_WEIGHTS;
        plExactPlacement(DS_LOGITS, am, fw, DS_WIN_P, DS_EXP_FOR);
        const minW = fw[5], spanW = Math.max(1e-6, fw[0] - minW);
        for (let q = 0; q < nP; q++) {
          if (!(am & (1 << q))) continue;
          const normF = Math.max(0.0, Math.min(100.0, 100.0 * (DS_EXP_FOR[q] - minW) / spanW));
          vec[q] = 0.65 * (100.0 * DS_WIN_P[q]) + 0.35 * normF;
        }
        return vec;
      }
    }

    // Analytic Power Share fallback vector (G = CFG.POWER_G)
    const heldBon = new Int16Array(nP);
    for (const ct of ctx.conts) {
      if (!ct.m.length || !ct.bonus) continue;
      const o0 = S.o[ct.m[0]];
      if (o0 >= 0 && o0 < nP && ct.m.every(x => S.o[x] === o0)) heldBon[o0] += ct.bonus;
    }
    const eff = new Float64Array(nP);
    const G = CFG.POWER_G;
    let pSum = 0.0;
    for (let q = 0; q < nP; q++) {
      if (terrs[q] <= 0) continue;
      const c = simCards ? simCards[q] : (S.c[q] || 0);
      eff[q] = troops[q] + c * 2.7 + CFG.BONUS_PERSIST * heldBon[q] + FFA.incomeN(S, q, ctx, opts.capSet) * 0.5;
      pSum += Math.pow(Math.max(1e-6, eff[q]), G);
    }
    for (let q = 0; q < nP; q++) {
      if (terrs[q] > 0) vec[q] = 100.0 * Math.pow(Math.max(1e-6, eff[q]), G) / Math.max(1e-9, pSum);
    }
    return vec;
  }

  // Generate up to 3 lightweight macro replies for seat `q` in 2-3p endgame tree:
  //   kind 0 = PASS_CONSOL (defend + cheap 1-card take),
  //   kind 1 = BREAK_LEADER (pop strongest rival's bonus),
  //   kind 2 = AGGRO_PUSH (press strongest frontier / eliminate weak target).
  function genEndgameReplies(S, q, simCards, ctx, opts, isCap, bbBattle) {
    const nP = opts.nPlayers;
    const fronts = frontierTerrs(S, q, ctx);
    if (!fronts.length) return [];

    let basePool = FFA.incomeN(S, q, ctx, opts.capSet);
    const mode = opts.cards || 'fixed';
    let tradeUsed = false;
    if (simCards[q] >= 4) {
      basePool += Math.round(expectedTradeVal(mode, S.k, ownTerrs(S, q, ctx).length));
      tradeUsed = true;
    }

    const replies = [];
    const gates = ownedThreatGates(S, q, ctx);
    const defSpot = bestLeftoverFrontier(S, q, ctx, gates);

    // Reply 0: PASS_CONSOL (deploy on main gate/hub + 1 easy card capture if >=88%)
    {
      const T = cloneS(S);
      const sc = Int8Array.from(simCards);
      if (tradeUsed) { sc[q] -= 3; T.k++; }
      if (defSpot >= 0) T.t[defSpot] += basePool;
      let bf = -1, bw = -1, bestD = 99;
      for (const f of fronts) {
        if (T.t[f] < 3) continue;
        for (const w of ctx.adj[f]) {
          if (T.o[w] >= 0 && T.o[w] !== q && T.t[w] < bestD && bbStats(T.t[f] - 1, T.t[w], isCap(w), bbBattle).p >= 0.88) {
            bestD = T.t[w]; bf = f; bw = w;
          }
        }
      }
      if (bf >= 0 && bestD <= 2) {
        const r = simExpAttack(T, q, bf, bw, ctx, isCap, bbBattle, false);
        if (r.won) sc[q]++;
      }
      fastFrontierFortify(T, q, ctx);
      replies.push({ kind: 0, T, sc });
    }

    // Reply 1: BREAK_LEADER (pop highest-bonus rival continent if reachable)
    {
      const cmeta = getContMeta(S, q, ctx).filter(cm => cm.owner >= 0 && cm.owner !== q);
      cmeta.sort((a, b) => b.ct.bonus - a.ct.bonus);
      for (const cm of cmeta.slice(0, 1)) {
        const brk = optimizeBreakSingle(S, q, cm, basePool, ctx, isCap, bbBattle);
        if (brk) {
          const T = cloneS(S);
          const sc = Int8Array.from(simCards);
          if (tradeUsed) { sc[q] -= 3; T.k++; }
          T.t[brk.entry] += basePool;
          let got = false;
          for (let k = 1; k < brk.path.length; k++) {
            const ow = T.o[brk.path[k]];
            const r = simExpAttack(T, q, brk.path[k - 1], brk.path[k], ctx, isCap, bbBattle, false);
            if (!r.won) break;
            got = true;
            if (ow >= 0 && !FFA.isAlive(T, ow, ctx)) { sc[q] += sc[ow]; sc[ow] = 0; }
          }
          if (got) sc[q]++;
          fastFrontierFortify(T, q, ctx);
          replies.push({ kind: 1, T, sc });
        }
      }
    }

    // Reply 2: AGGRO_PUSH (deploy on strongest offensive stack + up to 3 high-odds captures)
    {
      let offF = fronts[0], bestS = -1e9;
      for (const f of fronts) {
        const s = S.t[f] * 1.5 + (ctx.adj[f].some(w => S.o[w] >= 0 && S.o[w] !== q && S.t[w] <= 3) ? 5 : 0);
        if (s > bestS) { bestS = s; offF = f; }
      }
      const T = cloneS(S);
      const sc = Int8Array.from(simCards);
      if (tradeUsed) { sc[q] -= 3; T.k++; }
      T.t[offF] += basePool;
      let got = false;
      for (let step = 0; step < 3; step++) {
        let bf = -1, bw = -1, bSc = -1e9;
        for (const f of ctx.live) {
          if (T.o[f] !== q || T.t[f] < 3) continue;
          const a = T.t[f] - 1;
          for (const w of ctx.adj[f]) {
            if (T.o[w] < 0 || T.o[w] === q) continue;
            const d = T.t[w];
            const st = bbStats(a, d, isCap(w), bbBattle);
            if (st.p < 0.78) continue;
            const sw = d - (a - st.expA) + st.p * 4;
            if (sw > bSc) { bSc = sw; bf = f; bw = w; }
          }
        }
        if (bf < 0) break;
        const ow = T.o[bw];
        const r = simExpAttack(T, q, bf, bw, ctx, isCap, bbBattle, false);
        if (!r.won) break;
        got = true;
        if (ow >= 0 && !FFA.isAlive(T, ow, ctx)) { sc[q] += sc[ow]; sc[ow] = 0; }
      }
      if (got) sc[q]++;
      fastFrontierFortify(T, q, ctx);
      replies.push({ kind: 2, T, sc });
    }

    return replies;
  }

  // Archetype prior tau(kind) for Logit-AQRE opponent softmax using SES-capped HMM posterior
  function aqrePrior(q, kind, hmm) {
    // Rational baseline priors for [PASS_CONSOL, BREAK_LEADER, AGGRO_PUSH]
    const base = kind === 0 ? 0.34 : (kind === 1 ? 0.36 : 0.30);
    if (!hmm || hmm.obsCount[q] < 2) return base;
    const off = q * 4;
    const pT = hmm.damped[off + 0], pB = hmm.damped[off + 1], pR = hmm.damped[off + 2], pS = hmm.damped[off + 3];
    const arch = kind === 0 ? (0.76 * pT + 0.14 * pB + 0.28 * pR + 0.36 * pS)
      : (kind === 1 ? (0.12 * pT + 0.42 * pB + 0.34 * pR + 0.40 * pS)
        : (0.12 * pT + 0.44 * pB + 0.38 * pR + 0.24 * pS));
    const a = hmm.sesAlpha[q];
    return Math.max(0.05, (1.0 - a) * base + a * arch);
  }

  // KL-regularized Logit-AQRE backup over child utility vectors for opponent `q`
  function aqreBackup(q, egoP, egoIsRunaway, childReplies, childVecs, hmm) {
    const k = childReplies.length;
    if (k === 0) return new Float64Array(6);
    if (k === 1) return childVecs[0];
    const beta = CFG.AQRE_BETA * 0.15; // scaled for [0..100] utility vectors
    const scores = new Float64Array(k);
    let maxS = -1e18;
    for (let i = 0; i < k; i++) {
      const v = childVecs[i];
      // MP-MIX Paranoid shift when ego holds a runaway lead (leadingEdge >= Td)
      const obj = egoIsRunaway ? (0.58 * v[q] - 0.42 * v[egoP]) : v[q];
      const lp = Math.log(aqrePrior(q, childReplies[i].kind, hmm)) + beta * obj;
      scores[i] = lp;
      if (lp > maxS) maxS = lp;
    }
    let z = 0.0;
    const probs = new Float64Array(k);
    for (let i = 0; i < k; i++) { probs[i] = Math.exp(scores[i] - maxS); z += probs[i]; }
    const out = new Float64Array(6);
    for (let i = 0; i < k; i++) {
      const w = probs[i] / Math.max(1e-12, z);
      for (let s = 0; s < 6; s++) out[s] += w * childVecs[i][s];
    }
    return out;
  }

  function chooseBestPlan(S, p, pool, myHand, mem, ctx, opts, deps, dip) {
    const isCap = deps.isCap || (() => false);
    const bbBattle = deps.bbBattle;
    const cands = generateCuratedPlans(S, p, pool, mem, ctx, opts, deps, dip);
    if (!cands.length) return null;

    const trackHarm = !!dip;
    let best = null, bestVal = -1e9;
    const all = (CFG.DICE_SAMPLES > 0 || FLAGS.S3_ENDGAME_GT) ? [] : null;
    for (const pl of cands) {
      const sim = simulatePlan(S, p, pl, ctx, opts, isCap, bbBattle, myHand, trackHarm);
      const vWin = evaluateOneTurnAhead(sim.simWin, p, sim.handAfter, sim.simCardsAfter, mem, ctx, opts, deps, dip, sim);
      let val = vWin;
      if (sim.simFail && sim.prob < 0.96) {
        const vFail = evaluateOneTurnAhead(sim.simFail, p, myHand, null, mem, ctx, opts, deps, dip, null);
        val = sim.prob * vWin + (1.0 - sim.prob) * vFail;
      }
      if (dip && dip.scorePlanAdj && val < 98.5) {
        val += dip.scorePlanAdj(S, p, pl, sim, val, ctx, opts);
      }
      const entry = { plan: pl, val, sim };
      if (all) all.push(entry);
      if (val > bestVal) { bestVal = val; best = entry; }
    }

    // STAGE 3B: Game-Theoretic 2-4p Endgame Engine (Volunteer's Dilemma + Logit-AQRE Prob-MaxN + 2-Turn 1v1!)
    if (FLAGS.S3_ENDGAME_GT && all && all.length >= 2 && best && best.val < 99.4) {
      const nP = opts.nPlayers;
      const aliveSeats = [];
      const tr = new Int32Array(nP);
      let totTr = 0;
      for (const i of ctx.live) {
        const o = S.o[i];
        if (o >= 0 && o < nP) { if (tr[o] === 0) aliveSeats.push(o); tr[o] += S.t[i]; totTr += S.t[i]; }
      }
      const aliveCnt = aliveSeats.length;
      const hmm = getHMM(ctx, p);

      // Compute current leader & leading edge for MP-MIX / Volunteer's Dilemma
      let leader = -1, topTr = 0, secTr = 0;
      for (const q of aliveSeats) {
        if (tr[q] >= topTr) { secTr = topTr; topTr = tr[q]; leader = q; }
        else if (tr[q] > secTr) secTr = tr[q];
      }
      const leadEdge = (topTr - secTr) / Math.max(1, totTr);
      const egoIsRunaway = (leader === p && leadEdge >= CFG.MPMIX_TD);

      // 1. Sequential Volunteer's Dilemma & Anti-Kingmaking Gate (3-4p when a rival leader holds a bonus)
      if ((aliveCnt === 3 || aliveCnt === 4) && leader >= 0 && leader !== p) {
        const lConts = getContMeta(S, p, ctx).filter(cm => cm.owner === leader);
        if (lConts.length > 0) {
          // Find next non-leader rival acting between ego p and leader L
          let pNext = -1;
          for (let step = 1; step < nP; step++) {
            const q = (p + step) % nP;
            if (q === leader) break;
            if (tr[q] > 0) { pNext = q; break; }
          }
          if (pNext >= 0) {
            const passCand = all.find(e => e.plan.tag === 'PASS_DEFEND' || e.plan.tag === 'HUB_CONSOL' || e.plan.tag === 'CARD_TAKE');
            const brkCand = all.find(e => e.plan.tag && e.plan.tag.indexOf('BREAK') === 0);
            if (passCand && brkCand) {
              // Estimate pNext breaking leader from damped HMM posterior
              let pNextBreak = 0.65;
              if (hmm && hmm.obsCount[pNext] >= 2) {
                const off = pNext * 4;
                pNextBreak = 0.18 * hmm.damped[off + 0] + 0.88 * hmm.damped[off + 1] + 0.76 * hmm.damped[off + 2] + 0.78 * hmm.damped[off + 3];
              }
              // Check if pNext actually borders leader's continent
              let pNextAdjL = false;
              for (const cm of lConts) {
                for (const u of cm.ct.m) if (ctx.adj[u].some(w => S.o[w] === pNext)) { pNextAdjL = true; break; }
              }
              if (!pNextAdjL) pNextBreak *= 0.25;

              const uFail = passCand.val;
              const uVol = brkCand.val;
              // Simulate free-ride outcome: ego passes AND pNext breaks leader
              const Tfree = cloneS(passCand.sim.simWin);
              const lPool = FFA.incomeN(Tfree, pNext, ctx, opts.capSet);
              const brkNext = optimizeBreakSingle(Tfree, pNext, lConts[0], lPool, ctx, isCap, bbBattle);
              if (brkNext) {
                Tfree.t[brkNext.entry] += lPool;
                for (let k = 1; k < brkNext.path.length; k++) {
                  const r = simExpAttack(Tfree, pNext, brkNext.path[k - 1], brkNext.path[k], ctx, isCap, bbBattle, false);
                  if (!r.won) break;
                }
                const vFree = evalStateVector(Tfree, p, passCand.sim.simCardsAfter, ctx, opts)[p];
                if (vFree > uVol && uVol >= uFail - 1.0) {
                  // Regime A: Sequential Volunteer's Dilemma — adjust pass expectation by pNextBreak!
                  const expPass = pNextBreak * vFree + (1.0 - pNextBreak) * uFail;
                  passCand.val = 0.65 * passCand.val + 0.35 * expPass;
                } else if (uVol < uFail - 0.5) {
                  // Regime B: Pure Kingmaking Trap — veto self-destructive solo break
                  brkCand.val -= 2.5;
                }
              }
            }
          }
        }
      }

      // 2. Selective Multi-Ply Game-Theoretic Endgame Search (aliveCnt <= 3)
      if (aliveCnt === 2 || aliveCnt === 3) {
        all.sort((a, b) => b.val - a.val);
        const topK = all.slice(0, 4);
        // Cyclic opponent order after p
        const oppOrd = [];
        for (let step = 1; step < nP; step++) {
          const q = (p + step) % nP;
          if (tr[q] > 0) oppOrd.push(q);
        }

        for (const cand of topK) {
          if (cand.val >= 99.4) continue;
          const S1 = cand.sim.simWin;
          const sc1 = cand.sim.simCardsAfter;
          // Immediate win check
          const w1 = FFA.checkWinner(S1, nP, ctx, opts);
          if (w1 && w1.winner === p) continue;

          if (aliveCnt === 2 && oppOrd.length === 1) {
            // 1v1 Selective 2-Turn Search: Root -> Opp top 3 replies -> Ego Turn-2 best reply!
            const q1 = oppOrd[0];
            const oppReps = genEndgameReplies(S1, q1, sc1, ctx, opts, isCap, bbBattle);
            if (oppReps.length) {
              let worstOppVal = 1e9;
              for (const rep of oppReps) {
                const wOpp = FFA.checkWinner(rep.T, nP, ctx, opts);
                if (wOpp) {
                  const vEnd = wOpp.winner === p ? 100.0 : 0.0;
                  if (vEnd < worstOppVal) worstOppVal = vEnd;
                  continue;
                }
                // Ego Turn-2 counter-reply (best of up to 2 fast replies!)
                const myT2 = genEndgameReplies(rep.T, p, rep.sc, ctx, opts, isCap, bbBattle);
                let bestT2 = evalStateVector(rep.T, p, rep.sc, ctx, opts)[p];
                for (const m2 of myT2) {
                  const v2 = evalStateVector(m2.T, p, m2.sc, ctx, opts)[p];
                  if (v2 > bestT2) bestT2 = v2;
                }
                if (bestT2 < worstOppVal) worstOppVal = bestT2;
              }
              if (worstOppVal < 1e8) {
                // Blend 2-turn minimax value with 1-turn expected-risk score cleanly
                const v2Turn = cand.sim.prob * worstOppVal + (1.0 - cand.sim.prob) * (cand.val * 0.65);
                cand.val = 0.55 * cand.val + 0.45 * v2Turn;
              }
            }
          } else if (aliveCnt === 3 && oppOrd.length === 2) {
            // 3p Logit-AQRE Prob-MaxN Search: Root -> q1 (top 3) -> q2 (top 3) -> 6-seat vector backup!
            const q1 = oppOrd[0], q2 = oppOrd[1];
            const r1s = genEndgameReplies(S1, q1, sc1, ctx, opts, isCap, bbBattle);
            if (r1s.length) {
              const vec1s = [];
              for (const r1 of r1s) {
                if (!FFA.isAlive(r1.T, q2, ctx)) {
                  vec1s.push(evalStateVector(r1.T, p, r1.sc, ctx, opts));
                  continue;
                }
                const r2s = genEndgameReplies(r1.T, q2, r1.sc, ctx, opts, isCap, bbBattle);
                if (!r2s.length) {
                  vec1s.push(evalStateVector(r1.T, p, r1.sc, ctx, opts));
                  continue;
                }
                const vec2s = r2s.map(r2 => evalStateVector(r2.T, p, r2.sc, ctx, opts));
                vec1s.push(aqreBackup(q2, p, egoIsRunaway, r2s, vec2s, hmm));
              }
              const backed = aqreBackup(q1, p, egoIsRunaway, r1s, vec1s, hmm);
              const vAQRE = cand.sim.prob * backed[p] + (1.0 - cand.sim.prob) * (cand.val * 0.65);
              cand.val = 0.55 * cand.val + 0.45 * vAQRE;
            }
          }
        }
      }

      // Re-pick best after Stage 3B game-theoretic endgame evaluation
      best = all[0]; bestVal = all[0].val;
      for (let i = 1; i < all.length; i++) {
        if (all[i].val > bestVal) { bestVal = all[i].val; best = all[i]; }
      }
    }

    if (CFG.DICE_SAMPLES > 0 && all && all.length >= 2) {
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

  function chooseBestFortify(S, p, mem, ctx, opts, deps, dip) {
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

    if (dip && dip.addFortCands) {
      dip.addFortCands(S, p, fronts, gates, addCand, reachableFrontiers, ctx, opts);
    }

    if (!cands.length) return null;

    cands.sort((a, b) => b[3] - a[3]);
    const top = cands.slice(0, CFG.FORTIFY_TOP_K);

    let bestMove = null;
    let bestVal = evaluateOneTurnAhead(S, p, myHand, null, mem, ctx, opts, deps, dip, null);

    for (const [f, t, amt] of top) {
      S.t[f] -= amt;
      S.t[t] += amt;
      let v = evaluateOneTurnAhead(S, p, myHand, null, mem, ctx, opts, deps, dip, null);
      if (dip && dip.scoreFortAdj) v += dip.scoreFortAdj(S, p, f, t, amt, ctx, opts);
      S.t[f] += amt;
      S.t[t] -= amt;
      if (v > bestVal + 0.02) { bestVal = v; bestMove = [f, t, amt]; }
    }
    return bestMove;
  }

  // ==================== MAIN TURN ORCHESTRATOR ====================

  function seer3PlayTurn(S, p, ctx, opts, deps, dip) {
    const isCap = deps.isCap || (() => false);
    const bbBattle = deps.bbBattle;
    const rec = deps.rec || null;
    const nP = opts.nPlayers;
    const mem = updateMemory(S, p, ctx, opts);
    if (FLAGS.S3_HMM_OPP || FLAGS.S3_DEEPSETS || FLAGS.S3_ENDGAME_GT) {
      updateHMM(S, p, ctx, opts);
    }
    if (dip && dip.onTurnStart) dip.onTurnStart(S, p, ctx, opts);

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
        const weigh = !!(dip && dip.weighSets);                // Seer 10: even a big set is only cashed when it does more on the board than in hand
        if (dip && dip.checkFinisher && !dip.checkFinisher(S, p, baseInc + extra, ctx, opts, deps)
          && dip.checkFinisher(S, p, baseInc + extra + tv, ctx, opts, deps)) {
          wantTrade = true;
        } else if (!weigh && hand.length >= 4 && (opts.cards !== 'fixed' || tv >= 8)) {
          wantTrade = true;
        } else if (!weigh && opts.cards === 'fixed' && tv >= 10 && (!FLAGS.H1_CARD_OPT || !usesWild || hand.length >= 4)) {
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
            const resWith = chooseBestPlan(Ttrade, p, poolWith, handAfterTrade, mem, ctx, opts, deps, dip);
            const resWithout = chooseBestPlan(S, p, poolWithout, hand, mem, ctx, opts, deps, dip);
            const vWith = resWith ? resWith.val : 0;
            const vWithout = resWithout ? resWithout.val : 0;
            const wildHold = (FLAGS.H1_CARD_OPT && usesWild && hand.length === 3) ? 0.8 : 0.0;
            const margin = weigh ? dip.weighSets(S, p, hand, tv, resWith, resWithout, ctx, opts) : (hand.length >= 4 ? -0.5 : ((opts.cards === 'fixed' && tv < 8) ? 0.5 : 0.0)) + (weigh ? 0 : wildHold);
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
    if (dip && dip.runFinisher && dip.runFinisher(S, p, totalPool, ctx, opts, deps)) return;
    const sweep = findWinningSweep(S, p, totalPool, ctx, opts, deps);
    let chosenPlan = null;
    let chosenEntry = null;

    if (sweep && sweep.cumProb >= CFG.WIN_SWEEP_P) {
      chosenPlan = { tag: 'WIN_SWEEP', deploys: sweep.deploys, attacks: sweep.attacks, isSweep: true };
    } else {
      const normalBest = chooseBestPlan(S, p, totalPool, myHandNow, mem, ctx, opts, deps, dip);
      if (sweep && sweep.cumProb >= CFG.SWEEP_EV_MIN_P) {
        const sweepEV = sweep.cumProb * 100.0 + (1.0 - sweep.cumProb) * 18.0;
        if (!normalBest || sweepEV > normalBest.val) {
          chosenPlan = { tag: 'EV_SWEEP', deploys: sweep.deploys, attacks: sweep.attacks, isSweep: true };
        } else {
          chosenPlan = normalBest.plan;
          chosenEntry = normalBest;
        }
      } else if (normalBest) {
        chosenPlan = normalBest.plan;
        chosenEntry = normalBest;
      }
    }

    if (!chosenPlan) {
      const f = bestLeftoverFrontier(S, p, ctx, null);
      chosenPlan = { tag: 'FALLBACK', deploys: (f >= 0 && totalPool > 0) ? [[f, totalPool]] : [], attacks: [] };
    }
    if (dip && dip.onPlanChosen) dip.onPlanChosen(S, p, chosenPlan, chosenEntry ? chosenEntry.sim : null, ctx, opts);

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

    // --- PHASE 4: EXECUTE PLANNED ATTACKS (BLITZ SLIDER + STEP 4 SLOW ROLLS) & LIVE RE-SYNC ---
    let planBroken = false;
    for (let i = 0; i < chosenPlan.attacks.length; i++) {
      const atk = chosenPlan.attacks[i];
      const f = atk[0], w = atk[1], leaveMin = atk[2], sliderCap = atk[3];
      if (S.o[f] !== p || S.t[f] < 2 || S.o[w] < 0 || S.o[w] === p) {
        planBroken = true;
        break;
      }

      // Step 4: Execute controlled single slow-rolls via execRollOnce
      if (leaveMin === 'SLOW') {
        const maxRolls = Math.max(1, sliderCap || 3);
        const minKeep = Math.max(3, atk[4] || Math.floor(S.t[f] * 0.55));
        for (let r = 0; r < maxRolls; r++) {
          if (S.o[f] !== p || S.o[w] === p || S.o[w] < 0) break;
          if (S.t[f] <= minKeep || S.t[f] < 4) break;
          const res = execRollOnce(S, p, f, w, ctx, opts, deps, makeSplitFn(false), deployMidTurn);
          if (res.wonGame) return;
          if (res.won) break;
        }
        continue;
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
        const rePlan = chooseBestPlan(S, p, 0, opts.hands ? opts.hands[p] : null, mem, ctx, opts, deps, dip);
        if (rePlan && rePlan.plan.attacks.length) {
          chosenPlan = rePlan.plan;
          if (dip && dip.onReplan) dip.onReplan(S, p, chosenPlan, opts);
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
        if (dip && dip.runFinisher && dip.runFinisher(S, p, 0, ctx, opts, deps)) return;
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
        const recov = chooseBestPlan(S, p, 0, opts.hands ? opts.hands[p] : null, mem, ctx, opts, deps, dip);
        if (recov && recov.plan.attacks.length) {
          for (const atk of recov.plan.attacks) {
            const f = atk[0], w = atk[1], lm = atk[2];
            if (lm === 'SLOW') continue;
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
        if (dip && dip.skipFollowUp && dip.skipFollowUp(S, p, chosenPlan, ctx, opts)) break;
        const curHand = opts.hands && opts.hands[p] ? opts.hands[p] : null;
        const stopT = cloneS(S);
        fastFrontierFortify(stopT, p, ctx);
        const stopVal = evaluateOneTurnAhead(stopT, p, curHand, null, mem, ctx, opts, deps, dip, null);

        let bestAtk = null, bestV = stopVal + (FLAGS.H12_TACTICAL_PLUS ? 0.25 : 0.35);
        const quick = [];
        for (const f of ctx.live) {
          if (S.o[f] !== p || S.t[f] < 3) continue;
          const a = S.t[f] - 1;
          for (const w of ctx.adj[f]) {
            if (S.o[w] < 0 || S.o[w] === p) continue;
            if (dip && dip.allowFollowUp && !dip.allowFollowUp(S, p, f, w, ctx, opts)) continue;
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
          const v = evaluateOneTurnAhead(U, p, curHand, null, mem, ctx, opts, deps, dip, null);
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

    const fort = chooseBestFortify(S, p, mem, ctx, opts, deps, dip);
    if (fort) {
      execFortify(S, p, fort[0], fort[1], fort[2], ctx, opts, deps);
    }
  }

  function makeVariant(key, name, shortName, dipConfig) {
    return BOTS.makeBot(key, name, shortName, 5, (S, p, ctx, opts, deps) => seer3PlayTurn(S, p, ctx, opts, deps, dipConfig));
  }

  BOTS.makeBot('seer3', 'Seer 3 (Exact+Neural+GT)', 'Seer 3', 5, (S, p, ctx, opts, deps) => seer3PlayTurn(S, p, ctx, opts, deps, null));

  loadDeepSetsWeights(DEFAULT_DS_WEIGHTS_B64);
  warmupJIT();

  function warmupJIT() {
    if (!DS_W) return;
    const dummyS = new Float32Array(6 * DS_D_SEAT);
    const dummyG = new Float32Array(DS_D_GLOB);
    const dummyL = new Float64Array(6);
    const dummyW = new Float64Array(6);
    const dummyF = new Float64Array(6);
    for (let i = 0; i < dummyS.length; i++) dummyS[i] = 0.2;
    for (let i = 0; i < dummyG.length; i++) dummyG[i] = 0.3;
    for (let it = 0; it < 200; it++) {
      deepsetsForward(dummyS, dummyG, 0x3F, dummyL);
      plExactPlacement(dummyL, 0x3F, CFG.FOR_WEIGHTS, dummyW, dummyF);
    }
  }

  return {
    FLAGS,
    CFG,
    DS_TOTAL_PARAMS,
    seer3PlayTurn,
    makeVariant,
    evaluateOneTurnAhead,
    fairCardValue,
    findWinningSweep,
    generateCuratedPlans,
    optimizeTakeContinent,
    getContMeta,
    evalChain1DDP,
    solveHeldKarpPath,
    solveNWSTElim,
    updateHMM,
    extractFeatures,
    deepsetsForward,
    plExactPlacement,
    loadDeepSetsWeights,
    warmupJIT
  };
});
