// ================= Seer 5: Anti-Turtle & Anti-Roamer Exploiter FFA Bot =================
// Built on top of Seer 3's exact graph/DP lookahead + Seer 4's diplomacy foundation,
// with modular, strictly fair-play strategy modules iteratively ablated against Alpha 1:
//   - F1_FINISHER: exact FINISHER.surePlan 100%-certain sweep (turn start + trade + mid-turn)
//   - F2_TIGHT_STACK: anti-bleed Phase 4B cutoff + single-stack card plans
//   - F4_DEADLIEST_TRAP: World's Deadliest Trap (active bonus pact + out-earning passive turtles)
//   - F5_SLOW_TURTLE: conditional tit-for-tat collaborative slow-rolling of big a0 turtles
//   - F6_ROAM_EXPLOIT: surgical 1-troop free-pop breaks on roaming/undefended-border rivals
//   - F8_STACK_EVAL: explicit single-stack consolidation & anti-fragmentation leaf evaluation
//   - F9_SUPER_DISCIPLINE: R1-R14 anti-bleed opening + full super-stack fortify consolidation
//   - F10_ANTI_SNOWBALL: scale-aware income deficit + anti-thin-spread + 1/2/3-hop undefended raids
//   - F11_SCALED_SLOW_AND_TRAP: stack-scaled slow rolls (up to 18 rolls) + strict Deadliest Trap war guard
//
// Strict fair play: reads ONLY public board state, shared public opts.ledger (including
// ledger.seen.sty), and own private hand. Zero botKey checks, zero secret handshakes.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(
      require('./ffa.js'),
      require('./bots.js'),
      require('./seer3.js'),
      require('./seer3_dip.js'),
      require('./finisher.js')
    );
  } else {
    root.SEER5 = factory(root.FFA, root.FFA_BOTS, root.SEER3, root.SEER3_DIP, root.FINISHER);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (FFA, BOTS, SEER3, SEER3_DIP, FIN) {
  'use strict';

  const { isEnemyBorder } = BOTS;
  const { analyzeBoard } = SEER3_DIP;

  // Immutable base Seer 4 diplomacy settings (never mutates SEER3_DIP globals)
  const BASE_DIP_FLAGS = Object.assign({}, SEER3_DIP.DIP_FLAGS);
  const BASE_DIP_CFG = Object.assign({}, SEER3_DIP.DIP_CFG);

  // Empirically validated champion flags from 9 rounds of paired ablations vs Alpha 1
  const S5_FLAGS = {
    F1_FINISHER:             true,  // Exact FINISHER.surePlan 100%-certain sweep (turn start + trade + mid-turn)
    F2_TIGHT_STACK:          true,  // WINNER (+4.2pp solo): anti-bleed Phase 4B cutoff + single-stack card plans
    F3_TURTLE_MODEL:         false, // Rejected (-4.2pp): forceInert exposed borders to waking Alpha 1 turtles
    F4_DEADLIEST_TRAP:       true,  // WINNER (+4.2pp solo, 0% stale): World's Deadliest Trap active bonus pact
    F5_SLOW_TURTLE:          true,  // WINNER (+4.2pp solo, +0.18pt): collaborative slow-rolling of big a0 turtles
    F6_ROAM_EXPLOIT:         true,  // WINNER (+8.3pp solo): surgical 1-troop free-pop breaks on undefended borders
    F7_PURE_ANALYTIC:        false, // Rejected (+16.7pp stalemates): legacy DeepSets prevents stalemates
    F8_STACK_EVAL:           true,  // Explicit single-stack consolidation & anti-fragmentation eval
    F9_SUPER_DISCIPLINE:     true,  // WINNER (+8.4pp): R1-R14 ultra-tight opening + full super-stack fortify consolidation
    F10_ANTI_SNOWBALL:       true,  // WINNER (+8.3pp w/F11): scale-aware bonus/income deficit + 3-hop undefended raids
    F11_SCALED_SLOW_AND_TRAP:true,  // WINNER (+8.3pp w/F10): stack-scaled turtle slow rolls + strict Deadliest Trap war guard
    F12_NO_SUICIDE_ELIM:     false, // Rejected (+33pp stalemates): blocked decisive late-game kills
    F13_MULTI_BREAK:         true,  // WINNER (+4.2 to +8.3pp): single-stack multi-continent undefended raid
    F14_SUPER_CLAIM:         false, // Rejected (-25pp): multi-cont sweeps bled 15-26 troops & fed a0 turtles
    F15_DISCIPLINED_MIDGAME: false, // Rejected (-8.4pp): nerfing slow-rolls let A1 turtles jump 25% -> 42%
    F16_GOOD_NEIGHBOR_HOLD:  false, // Rejected (-12.5pp): letting A1 hold +2/+3 uncontested + G=2.6 hurt
    F17_RECIPROCAL_TRAP:     false  // Rejected (-16.7pp): over-slow-rolling (13/g) & dropping early trap peace hurt
  };

  const S5_CFG = {
    // F2 / F8 / F9 / F15: Tight stack & super-stack discipline
    TIGHT_SKIP_FOLLOW_ALIVE: 3,
    TIGHT_HUB_W: 2.2,
    STACK_CONC_W: 3.6,
    SPLIT_PEN_W: 0.85,
    BOUNTY_DANGER_W: 2.0,
    OPEN_MAX_ROUND: 14,         // Strict anti-bleed opening window (R1-14)
    OPEN_MAX_TAKE_LOSS: 4.0,
    FORT_CONSOL_W: 1.8,         // Reward merging loose stacks into single main mobile stack
    MID_SKIP_CARD_LOSS: 2.1,    // F15: Don't force a -EV card attack costing >2.1 expected troops when alive>=4
    MID_SLOW_COOLDOWN: 8,       // F15: Offer turtle slow-roll once per 8 rounds if table ignores offer

    // F3 / Profiler thresholds (100% public via ledger.seen.sty & board)
    TURTLE_ZERO_RATE: 0.38,
    TURTLE_MAX_TERRS: 4,
    TURTLE_MIN_TROOPS: 12,
    TURTLE_SWEEP_SHARE: 0.50,
    TURTLE_BON_PERSIST: 2.8,

    // F4 / F11 / F16: World's Deadliest Trap & Good-Neighbor Hold
    TRAP_TURTLE_MIN_TR: 18,
    TRAP_PACT_BREAK_PEN: 3.0,
    TRAP_STRICT_BREAK_PEN: 4.8,
    TRAP_HOLD_BON_W: 0.60,
    TRAP_TRUCE_ACTIVE: true,
    TRAP_WAR_AVOID_W: 1.4,
    GN_PEACE_SMALL_PEN: 2.2,    // F16: Avoid breaking peaceful non-leader's +2/+3 bonus in crowded games
    GN_HOLD_CONSOL_W: 0.45,     // F16: Extra credit for holding a continent WITH >=62% single-stack consolidation
    GN_POWER_G: 2.6,            // F16: Sharper balance-of-game exponent (punishes bleeding while leader waits)

    // F5 / F11: Collaborative slow-rolling of big a0 turtles
    SLOW_T_MIN_TR: 24,
    SLOW_T_MIN_SHARE: 0.20,
    SLOW_T_MIN_ATK: 14,
    SLOW_T_ROLLS_OFFER: 3,
    SLOW_T_ROLLS_JOIN: 5,
    SLOW_T_SCALED_MAX: 18,
    SLOW_T_KEEP_FRAC: 0.68,
    SLOW_T_JOIN_BONUS: 2.6,
    SLOW_T_OFFER_BONUS: 1.4,
    SLOW_T_COOLDOWN: 3,

    // F6 / F10: Exploiting roaming / undefended borders & stopping +10/+20 snowballs
    ROAM_MAX_ST_RATIO: 0.64,
    ROAM_MIN_TERRS: 6,
    ROAM_FREEPOP_BON: 1.5,
    ROAM_LEADER_POP_BON: 2.4,
    SNOW_INC_HORIZON: 4.2,
    SNOW_DEFICIT_W: 26.0,
    THIN_SPREAD_PEN: 4.5,

    // F12: Surgical anti-suicide kill guard
    SUICIDE_LOSS_MIN: 42,
    SUICIDE_NET_MIN: 32,
    SUICIDE_RATIO_CAP: 0.80,
    SUICIDE_PEN_MAX: 30.0,

    // F14: Single-stack super-claim parameters
    SUPER_MIN_STACK: 24,
    SUPER_MAX_TILE_DEF: 4,
    SUPER_MAX_LOSS_FRAC: 0.28,

    // F7: Eval overrides
    NN_BLEND: 0.0,
    POWER_G: 2.0,
    BONUS_PERSIST: 2.2
  };

  // Per-(ctx, seat) turtle slow-roll offer memory (strictly personal to each seat)
  const TCOAL_CACHE = new WeakMap();
  function getTCoalState(ctx, seat, round) {
    let bySeat = TCOAL_CACHE.get(ctx);
    if (!bySeat) { bySeat = new Array(6); TCOAL_CACHE.set(ctx, bySeat); }
    let st = bySeat[seat];
    if (!st || round < st.lastRound) {
      st = { offeredRound: -99, offeredTurtle: -1, lastRound: -1 };
      bySeat[seat] = st;
    }
    st.lastRound = round;
    return st;
  }

  // ==================== PUBLIC BEHAVIORAL PROFILER ====================
  function profileTable(S, p, ctx, opts, cfg) {
    const nP = opts.nPlayers;
    const L = opts.ledger || null;
    const sty = L && L.seen ? L.seen.sty : null;
    const round = opts.roundIdx || 0;

    const troops = new Int32Array(nP);
    const terrs = new Int16Array(nP);
    const maxSt = new Int32Array(nP);
    const maxStIdx = new Int16Array(nP).fill(-1);
    const heldBon = new Int16Array(nP);
    const alive = [];
    let totalTroops = 0;

    for (const i of ctx.live) {
      const o = S.o[i];
      if (o >= 0 && o < nP) {
        if (terrs[o] === 0) alive.push(o);
        terrs[o]++;
        troops[o] += S.t[i];
        totalTroops += S.t[i];
        if (S.t[i] > maxSt[o]) { maxSt[o] = S.t[i]; maxStIdx[o] = i; }
      }
    }
    for (const ct of ctx.conts) {
      if (!ct.m.length || !ct.bonus) continue;
      const o0 = S.o[ct.m[0]];
      if (o0 >= 0 && o0 < nP && ct.m.every(x => S.o[x] === o0)) heldBon[o0] += ct.bonus;
    }

    const zeroRate = new Float64Array(nP);
    const stRatio = new Float64Array(nP);
    const isZeroTurtle = new Uint8Array(nP);
    const isTightStacker = new Uint8Array(nP);
    const isRoamer = new Uint8Array(nP);
    const inc = new Int16Array(nP);
    const turtles = [];
    let turtleTroops = 0;
    let maxOppInc = 0, maxOppSt = 0;

    for (const q of alive) {
      inc[q] = FFA.incomeN(S, q, ctx, opts.capSet);
      if (q !== p) {
        if (inc[q] > maxOppInc) maxOppInc = inc[q];
        if (maxSt[q] > maxOppSt) maxOppSt = maxSt[q];
      }
      const sr = maxSt[q] / Math.max(1, troops[q]);
      stRatio[q] = sr;
      const zr = sty ? sty[q * 4 + 2] : 0;
      zeroRate[q] = zr;

      let lastOut = 0;
      if (L) {
        for (let r = 0; r < nP; r++) if (r !== q) lastOut += L.lastTurn[q * nP + r];
      }

      const share = troops[q] / Math.max(1, totalTroops);
      const compactTurtle = terrs[q] <= cfg.TURTLE_MAX_TERRS
        && troops[q] >= cfg.TURTLE_MIN_TROOPS
        && share < cfg.TURTLE_SWEEP_SHARE
        && (
          zr >= cfg.TURTLE_ZERO_RATE ||
          (round >= 4 && zr >= 0.25 && sr >= 0.80 && lastOut < 0.005)
        );
      if (compactTurtle) {
        isZeroTurtle[q] = 1;
        if (q !== p && troops[q] >= cfg.TRAP_TURTLE_MIN_TR) {
          turtles.push(q);
          turtleTroops += troops[q];
        }
      } else if (sr >= 0.72 && (zr >= 0.14 || (round >= 3 && heldBon[q] <= 2))) {
        isTightStacker[q] = 1;
      }

      if (q !== p && terrs[q] >= cfg.ROAM_MIN_TERRS && sr >= cfg.ROAM_MAX_ST_RATIO) {
        isRoamer[q] = 1;
      }
    }

    const inBloodwar = new Uint8Array(nP);
    if (L && alive.length >= 4) {
      for (const a of alive) {
        if (a === p) continue;
        for (const b of alive) {
          if (b <= a || b === p) continue;
          if (L.recent[a * nP + b] >= 0.05 && L.recent[b * nP + a] >= 0.05) {
            inBloodwar[a] = 1;
            inBloodwar[b] = 1;
          }
        }
      }
    }

    const isPactPartner = new Uint8Array(nP);
    const trapActive = alive.length >= 3 && turtles.length >= 1;
    if (trapActive && L) {
      for (const q of alive) {
        if (q === p || isZeroTurtle[q]) continue;
        const hitMe = L.recent[q * nP + p] >= 0.035 || L.lastTurn[q * nP + p] >= 0.025;
        const brokeMe = L.recentBreaks[q * nP + p] >= 0.45;
        const runaway = (troops[q] > troops[p] * 1.55 && heldBon[q] >= 5) || (inc[q] >= inc[p] + 6 && heldBon[q] >= 7);
        if (!hitMe && !brokeMe && !runaway) {
          isPactPartner[q] = 1;
        }
      }
    }

    // Identify snowballers (rivals holding >=+5 bonus or >=18 territories out-earning ego significantly)
    const isSnowballer = new Uint8Array(nP);
    for (const q of alive) {
      if (q === p) continue;
      if ((heldBon[q] >= 5 && inc[q] >= inc[p] + 4) || (heldBon[q] >= 7) || (terrs[q] >= 18 && inc[q] >= inc[p] + 5)) {
        isSnowballer[q] = 1;
      }
    }

    return {
      nP, round, troops, terrs, maxSt, maxStIdx, heldBon, inc, alive, totalTroops,
      zeroRate, stRatio, isZeroTurtle, isTightStacker, isRoamer, inBloodwar,
      turtles, turtleTroops, trapActive, isPactPartner, isSnowballer, maxOppInc, maxOppSt
    };
  }

  // ==================== F1: EXACT FINISHER.surePlan EXECUTION ====================
  function checkFinisher(S, p, pool, ctx, opts, deps) {
    if (!FIN || !FIN.surePlan || !deps || !deps.bbBattle) return false;
    if (opts.mode && opts.mode !== 'dom') return false;
    if (opts.capSet && opts.capSet.size > 0) return false;
    return !!FIN.surePlan(S, p, pool, ctx, deps.bbBattle);
  }

  function runFinisher(S, p, pool, ctx, opts, deps) {
    if (!FIN || !FIN.surePlan || !deps || !deps.bbBattle) return false;
    if (opts.mode && opts.mode !== 'dom') return false;
    if (opts.capSet && opts.capSet.size > 0) return false;

    const bb = deps.bbBattle;
    const rec = deps.rec || null;
    let plan = FIN.surePlan(S, p, pool, ctx, bb);
    if (!plan || !plan.steps || !plan.steps.length) return false;

    let rem = pool;
    const todo = plan.deploys.length ? plan.deploys : (rem > 0 ? [[plan.steps[0].f, rem]] : []);
    for (const [spot, amt] of todo) {
      if (rem <= 0) break;
      const m = Math.min(amt, rem);
      if (m > 0 && S.o[spot] === p) {
        S.t[spot] += m;
        rem -= m;
        rec && rec('deploy', spot, -1, m);
      }
    }
    if (rem > 0 && S.o[plan.steps[0].f] === p) {
      S.t[plan.steps[0].f] += rem;
      rec && rec('deploy', plan.steps[0].f, -1, rem);
      rem = 0;
    }

    const deployMid = amt => {
      if (amt <= 0) return;
      const nextF = plan && plan.steps.length && S.o[plan.steps[0].f] === p ? plan.steps[0].f : -1;
      let dst = nextF;
      if (dst < 0) {
        let bt = -1;
        for (const i of ctx.live) {
          if (S.o[i] === p && isEnemyBorder(S, i, p, ctx) && S.t[i] > bt) { bt = S.t[i]; dst = i; }
        }
      }
      if (dst >= 0) {
        S.t[dst] += amt;
        rec && rec('deploy', dst, -1, amt);
      }
    };

    for (let guard = 0; guard < 240 && plan && plan.steps.length; guard++) {
      const step = plan.steps.shift();
      const f = step.f, w = step.w;
      if (S.o[f] !== p || S.t[f] < 2 || S.o[w] < 0 || S.o[w] === p) {
        plan = FIN.surePlan(S, p, 0, ctx, bb);
        continue;
      }
      const maxA = S.t[f] - 1;
      const commit = Math.min(maxA, Math.max(1, step.commit));
      let later = 0;
      for (const x of plan.steps) {
        if (x.f === f && S.o[x.w] >= 0 && S.o[x.w] !== p) {
          later += x.commit + Math.max(0, x.send - FIN.certain(S.t[x.w], bb).s);
        }
      }
      const splitFn = () => 1 + later;
      const res = BOTS.execAttack(S, p, f, w, ctx, opts, deps, splitFn, deployMid, commit);
      if (res.wonGame) return true;
      if (!res.won) {
        plan = FIN.surePlan(S, p, 0, ctx, bb);
        if (!plan) return pool > 0;
      }
    }
    const winNow = deps.checkWin ? deps.checkWin() : FFA.checkWinner(S, opts.nPlayers, ctx, opts);
    return !!winNow || pool > 0;
  }

  // ==================== F10: 1/2/3-HOP UNDEFENDED RAID BFS ====================
  function findDeepUndefendedRaid(S, p, targetOwner, targetSet, fronts, pool, ctx, isCap, minDeployForOdds, bbBattle) {
    // Shortest low-troop path (<=3 hops) from any frontier into targetSet hitting only <=3 troop tiles
    let best = null, bestCost = 1e9;
    const N = S.o.length;
    for (const startF of fronts) {
      // BFS up to depth 3
      const distTr = new Int16Array(N).fill(9999);
      const depth = new Int8Array(N).fill(99);
      const par = new Int16Array(N).fill(-1);
      distTr[startF] = 0;
      depth[startF] = 0;
      const q = [startF];
      for (let qi = 0; qi < q.length; qi++) {
        const u = q[qi];
        if (depth[u] >= 3) continue;
        for (const v of ctx.adj[u]) {
          if (S.o[v] < 0 || S.o[v] === p) continue;
          const d = S.t[v];
          // Don't smash through big stacks on intermediate hops (only thin <=3 tiles!)
          if (d > 3) continue;
          const nd = distTr[u] + d + 1;
          if (nd < distTr[v]) {
            distTr[v] = nd;
            depth[v] = depth[u] + 1;
            par[v] = u;
            if (targetSet.has(v) && S.o[v] === targetOwner) {
              // Evaluate feasibility from startF
              const need = minDeployForOdds(S.t[startF], Math.max(1, nd), isCap(v), 0.90, pool, bbBattle);
              if (need <= pool) {
                const cost = nd * 1.1 + need * 0.4 + depth[v] * 0.6;
                if (cost < bestCost) {
                  // Reconstruct path
                  const path = [];
                  for (let cur = v; cur >= 0; cur = par[cur]) path.push(cur);
                  path.reverse();
                  bestCost = cost;
                  best = { entry: startF, path, need, totalDef: nd };
                }
              }
            } else if (depth[v] < 3 && d <= 2) {
              q.push(v);
            }
          }
        }
      }
    }
    return best;
  }

  // ==================== SEER 5 HOOK BUILDER ====================
  function makeSeer5Hooks(getFlags, getCfg) {
    const baseDip = SEER3_DIP.makeDiplomatHooks(() => BASE_DIP_FLAGS, () => BASE_DIP_CFG);
    let prof = null;

    return {
      onTurnStart(S, p, ctx, opts) {
        baseDip.onTurnStart(S, p, ctx, opts);
        const cfg = getCfg();
        prof = profileTable(S, p, ctx, opts, cfg);
      },

      checkFinisher(S, p, pool, ctx, opts, deps) {
        const flags = getFlags();
        return flags.F1_FINISHER ? checkFinisher(S, p, pool, ctx, opts, deps) : false;
      },

      runFinisher(S, p, pool, ctx, opts, deps) {
        const flags = getFlags();
        return flags.F1_FINISHER ? runFinisher(S, p, pool, ctx, opts, deps) : false;
      },

      evalOverride(S, p, troops, terrs, heldBon, aliveCnt, ctx, opts) {
        const flags = getFlags();
        const cfg = getCfg();
        if (!flags.F2_TIGHT_STACK && !flags.F3_TURTLE_MODEL && !flags.F7_PURE_ANALYTIC
          && !flags.F8_STACK_EVAL && !flags.F9_SUPER_DISCIPLINE && !flags.F10_ANTI_SNOWBALL
          && !flags.F16_GOOD_NEIGHBOR_HOLD) {
          return null;
        }
        const ov = {};
        if (flags.F7_PURE_ANALYTIC) {
          ov.nnBlend = cfg.NN_BLEND;
          ov.powerG = cfg.POWER_G;
          ov.bonusPersist = cfg.BONUS_PERSIST;
        }
        if (flags.F16_GOOD_NEIGHBOR_HOLD) {
          ov.powerG = cfg.GN_POWER_G;
        }
        if (flags.F10_ANTI_SNOWBALL && aliveCnt >= 3) {
          let tot = 0;
          for (let q = 0; q < opts.nPlayers; q++) tot += troops[q];
          const avgSt = tot / Math.max(1, aliveCnt);
          const scaledBP = Math.min(4.8, Math.max(2.2, 2.2 + (avgSt - 45) * 0.022));
          ov.bonusPersist = scaledBP;
        }
        if (flags.F3_TURTLE_MODEL && prof && prof.trapActive && aliveCnt >= 3) {
          ov.bonusPersist = Math.max(ov.bonusPersist !== undefined ? ov.bonusPersist : 2.2, cfg.TURTLE_BON_PERSIST);
        }
        if (flags.F2_TIGHT_STACK || flags.F8_STACK_EVAL || flags.F9_SUPER_DISCIPLINE) {
          ov.hubMobilityW = cfg.TIGHT_HUB_W;
        }
        return ov;
      },

      evalStateAdj(S, p, simCards, troops, terrs, heldBon, aliveCnt, ctx, opts) {
        const flags = getFlags();
        const cfg = getCfg();
        const nP = opts.nPlayers;
        let adj = 0;

        // F8 / F9: Explicit single-stack consolidation & anti-fragmentation + kill-bounty protection
        let myMaxS = 0;
        if ((flags.F8_STACK_EVAL || flags.F9_SUPER_DISCIPLINE || flags.F16_GOOD_NEIGHBOR_HOLD) && aliveCnt >= 3 && troops[p] >= 10) {
          let splitWalls = 0, bigBorder = 0;
          for (const i of ctx.live) {
            if (S.o[i] !== p) continue;
            if (S.t[i] > myMaxS) { myMaxS = S.t[i]; bigBorder = isEnemyBorder(S, i, p, ctx) ? 1 : 0; }
            if (S.t[i] >= 4) splitWalls++;
          }
          const conc = myMaxS / troops[p];
          if (flags.F8_STACK_EVAL || flags.F9_SUPER_DISCIPLINE) {
            if (bigBorder) adj += cfg.STACK_CONC_W * Math.max(0, conc - 0.45);
            if (splitWalls > 2) adj -= (splitWalls - 2) * cfg.SPLIT_PEN_W;

            const myC = simCards[p];
            if (myC >= 3 && terrs[p] <= 5) {
              let maxOpp = 0;
              for (let q = 0; q < nP; q++) if (q !== p && troops[q] > maxOpp) maxOpp = troops[q];
              if (troops[p] < maxOpp * 0.55) {
                adj -= cfg.BOUNTY_DANGER_W * (myC - 2) * (6 - terrs[p]) * 0.30;
              }
            }
          }
          // F16: Extra credit for holding a continent WHILE staying consolidated (>=62% on 1 mobile stack!)
          if (flags.F16_GOOD_NEIGHBOR_HOLD && heldBon[p] > 0 && bigBorder && conc >= 0.62) {
            adj += Math.min(3.5, heldBon[p] * cfg.GN_HOLD_CONSOL_W);
          }
        }

        // F10: Scale-aware snowball income deficit + anti-thin-spread guard!
        if (flags.F10_ANTI_SNOWBALL && aliveCnt >= 3) {
          const myInc = FFA.incomeN(S, p, ctx, opts.capSet);
          let totTr = 0, myMaxS = 0, oppMaxS = 0, worstIncGap = 0;
          for (let q = 0; q < nP; q++) {
            if (terrs[q] <= 0) continue;
            totTr += troops[q];
            if (q !== p) {
              const qInc = FFA.incomeN(S, q, ctx, opts.capSet);
              const gap = qInc - myInc;
              // Especially penalize letting a rival hold >=+5 bonus / >=18 terrs uncontested!
              if (gap >= 4 && (heldBon[q] >= 5 || terrs[q] >= 18)) {
                const effGap = gap * (heldBon[q] >= 7 ? 1.35 : 1.0);
                if (effGap > worstIncGap) worstIncGap = effGap;
              }
            }
          }
          if (worstIncGap > 0 && totTr > 0) {
            const avgSt = totTr / Math.max(1, aliveCnt);
            const hor = Math.min(6.0, cfg.SNOW_INC_HORIZON * Math.max(1.0, avgSt / 60));
            const frac = (worstIncGap * hor) / Math.max(40, totTr);
            adj -= Math.min(10.0, cfg.SNOW_DEFICIT_W * frac);
          }

          // Anti-thin-spread guard: never stretch 126 troops across 31 tiles with a 34m maxStack next to a 96m giant!
          if (troops[p] >= 30) {
            for (const i of ctx.live) {
              const o = S.o[i];
              if (o === p) { if (S.t[i] > myMaxS) myMaxS = S.t[i]; }
              else if (o >= 0) { if (S.t[i] > oppMaxS) oppMaxS = S.t[i]; }
            }
            const myConc = myMaxS / troops[p];
            if (myConc < 0.48 && oppMaxS >= myMaxS * 1.60) {
              adj -= cfg.THIN_SPREAD_PEN * ((0.48 - myConc) / 0.30);
            }
          }
        }

        // F4: Deadliest Trap — reward holding a continent bonus while inert turtles sit at +3/turn
        if (flags.F4_DEADLIEST_TRAP && prof && prof.trapActive && aliveCnt >= 3) {
          if (heldBon[p] > 0) {
            adj += Math.min(4.8, heldBon[p] * cfg.TRAP_HOLD_BON_W);
          }
        }

        return adj;
      },

      addPlans(S, p, pool, plans, h, ctx, opts) {
        baseDip.addPlans(S, p, pool, plans, h, ctx, opts);
        const flags = getFlags();
        const cfg = getCfg();
        const { fronts, cmeta, gates, defSpot, aliveCnt, bbBattle, isCap, minDeployForOdds, optimalBlitzCommit, bbStats } = h;
        const L = opts.ledger || null;
        const pr = prof || profileTable(S, p, ctx, opts, cfg);

        let mainF = fronts.length ? fronts[0] : -1, mainT = -1;
        for (const f of fronts) if (S.t[f] > mainT) { mainT = S.t[f]; mainF = f; }

        // F2 / F9: Pure Single-Stack + 1 Safe Card (moving main stack together!) & Pure Stack Pass
        if ((flags.F2_TIGHT_STACK || flags.F9_SUPER_DISCIPLINE) && aliveCnt >= 3 && mainF >= 0) {
          if (pool > 0) {
            plans.push({ tag: 'S5_PURE_STACK', deploys: [[mainF, pool]], attacks: [] });
          }
          let bestMainCard = null, bestMainSc = -1e9;
          for (const w of ctx.adj[mainF]) {
            const ow = S.o[w];
            if (ow < 0 || ow === p || S.t[w] > 2) continue;
            const need = minDeployForOdds(S.t[mainF], S.t[w], isCap(w), 0.94, pool, bbBattle);
            if (need > pool) continue;
            const a = S.t[mainF] - 1 + pool;
            const commit = optimalBlitzCommit(a, S.t[w], isCap(w), bbBattle);
            const st = bbStats(commit, S.t[w], isCap(w), bbBattle);
            const expLoss = commit - st.expA;
            if (expLoss > 1.25) continue;
            let breaksPact = false;
            if (flags.F4_DEADLIEST_TRAP && pr.trapActive && pr.isPactPartner[ow]) {
              for (const cm of cmeta) if (cm.owner === ow && cm.inSet.has(w)) { breaksPact = true; break; }
            }
            if (breaksPact) continue;
            const wEn = ctx.adj[w].some(z => z !== mainF && S.o[z] >= 0 && S.o[z] !== p);
            const lm = gates.has(mainF) || !wEn;
            const sc = (wEn ? 5 : 0) - expLoss * 6 - S.t[w] * 2 + (pr.isRoamer[ow] ? 2.5 : 0);
            if (sc > bestMainSc) { bestMainSc = sc; bestMainCard = { f: mainF, w, lm }; }
          }
          if (bestMainCard) {
            plans.push({
              tag: 'S5_STACK_CARD',
              deploys: pool > 0 ? [[mainF, pool]] : [],
              attacks: [[bestMainCard.f, bestMainCard.w, bestMainCard.lm]]
            });
          }
          let bestAny = null, bestAnySc = -1e9;
          for (const f of fronts) {
            if (f === mainF) continue;
            for (const w of ctx.adj[f]) {
              const ow = S.o[w];
              if (ow < 0 || ow === p || S.t[w] > 2) continue;
              const need = minDeployForOdds(S.t[f], S.t[w], isCap(w), 0.94, pool, bbBattle);
              if (need > Math.min(pool, 3)) continue;
              const a = S.t[f] - 1 + need;
              const commit = optimalBlitzCommit(a, S.t[w], isCap(w), bbBattle);
              const st = bbStats(commit, S.t[w], isCap(w), bbBattle);
              const expLoss = commit - st.expA;
              if (expLoss > 1.15) continue;
              let breaksPact = false;
              if (flags.F4_DEADLIEST_TRAP && pr.trapActive && pr.isPactPartner[ow]) {
                for (const cm of cmeta) if (cm.owner === ow && cm.inSet.has(w)) { breaksPact = true; break; }
              }
              if (breaksPact) continue;
              const sc = -expLoss * 6 - S.t[w] * 2 - need * 1.2 + (pr.isRoamer[ow] ? 2.0 : 0);
              if (sc > bestAnySc) { bestAnySc = sc; bestAny = { f, w, need }; }
            }
          }
          if (bestAny) {
            const deps = [];
            if (bestAny.need > 0) deps.push([bestAny.f, bestAny.need]);
            if (pool > bestAny.need) deps.push([mainF, pool - bestAny.need]);
            plans.push({
              tag: 'S5_STACK_CARD_SAT',
              deploys: deps,
              attacks: [[bestAny.f, bestAny.w, true]]
            });
          }
        }

        // F5 / F11 / F17: Collaborative Slow-Rolling of Big Passive (a0) Turtles
        if ((flags.F5_SLOW_TURTLE || flags.F11_SCALED_SLOW_AND_TRAP) && aliveCnt >= 3 && pr.turtles.length) {
          const stCoal = getTCoalState(ctx, p, pr.round);
          const scaled = !!flags.F11_SCALED_SLOW_AND_TRAP;
          const boostT = !!flags.F17_RECIPROCAL_TRAP;
          const minShare = boostT ? 0.15 : cfg.SLOW_T_MIN_SHARE;
          const keepFrac = boostT ? 0.62 : cfg.SLOW_T_KEEP_FRAC;
          const maxRollsCap = boostT ? 26 : cfg.SLOW_T_SCALED_MAX;

          let cheapCard = null, cheapSc = -1e9;
          for (const f of fronts) {
            for (const w of ctx.adj[f]) {
              const ow = S.o[w];
              if (ow < 0 || ow === p || S.t[w] > 2 || pr.isZeroTurtle[ow]) continue;
              const need = minDeployForOdds(S.t[f], S.t[w], isCap(w), 0.94, pool, bbBattle);
              if (need > Math.min(pool, 3)) continue;
              const sc = -S.t[w] * 3 - need;
              if (sc > cheapSc) { cheapSc = sc; cheapCard = { f, w, need }; }
            }
          }

          let bestT = null, bestTPri = -1e9;
          for (const tq of pr.turtles) {
            const tShare = pr.troops[tq] / Math.max(1, pr.totalTroops);
            if (pr.troops[tq] < cfg.SLOW_T_MIN_TR || tShare < minShare) continue;
            let otherChipped = false;
            if (L) {
              for (const r of pr.alive) {
                if (r === p || r === tq) continue;
                if (L.recent[r * pr.nP + tq] >= 0.015 || L.recentSlow[r * pr.nP + tq] >= 0.5) {
                  otherChipped = true; break;
                }
              }
            }
            const cd = flags.F15_DISCIPLINED_MIDGAME ? cfg.MID_SLOW_COOLDOWN : cfg.SLOW_T_COOLDOWN;
            const avgTr = pr.totalTroops / Math.max(1, pr.alive.length);
            const healthyForOffer = !flags.F15_DISCIPLINED_MIDGAME || pr.troops[p] >= avgTr * 0.95;
            const canOffer = !otherChipped && healthyForOffer && (stCoal.offeredTurtle !== tq || (pr.round - stCoal.offeredRound) >= cd);
            if (!otherChipped && !canOffer) continue;

            for (const f of fronts) {
              if (S.t[f] + pool < cfg.SLOW_T_MIN_ATK) continue;
              for (const w of ctx.adj[f]) {
                if (S.o[w] !== tq || S.t[w] < 10) continue;
                if (bbStats(S.t[f] - 1 + pool, S.t[w], isCap(w), bbBattle).p >= 0.72) continue;
                const pri = (otherChipped ? 50 : 20) + pr.troops[tq] * 0.5 + S.t[f] * 0.3;
                if (pri > bestTPri) { bestTPri = pri; bestT = { f, w, tq, otherChipped }; }
              }
            }
          }

          if (bestT) {
            const afterDep = S.t[bestT.f] + pool;
            const minKeep = Math.max(6, Math.floor(afterDep * keepFrac));
            const availBudget = afterDep - minKeep;
            if (availBudget >= 2) {
              const nRolls = scaled
                ? (bestT.otherChipped
                  ? Math.min(maxRollsCap, Math.max(5, Math.floor(availBudget / 1.05)))
                  : Math.min(boostT ? 10 : 8, Math.max(3, Math.floor(availBudget / 2.0))))
                : (bestT.otherChipped ? cfg.SLOW_T_ROLLS_JOIN : cfg.SLOW_T_ROLLS_OFFER);
              plans.push({
                tag: 'S5_SLOW_TURTLE_' + bestT.tq,
                deploys: pool > 0 ? [[bestT.f, pool]] : [],
                attacks: [[bestT.f, bestT.w, 'SLOW', nRolls, minKeep]]
              });
              if (cheapCard && cheapCard.f !== bestT.f && cheapCard.w !== bestT.w && pool >= cheapCard.need) {
                const rem = pool - cheapCard.need;
                const mk2 = Math.max(6, Math.floor((S.t[bestT.f] + rem) * keepFrac));
                if (S.t[bestT.f] + rem - mk2 >= 2) {
                  const deps = [];
                  if (cheapCard.need > 0) deps.push([cheapCard.f, cheapCard.need]);
                  if (rem > 0) deps.push([bestT.f, rem]);
                  plans.push({
                    tag: 'S5_SLOW_TCARD_' + bestT.tq,
                    deploys: deps,
                    attacks: [[bestT.f, bestT.w, 'SLOW', nRolls, mk2], [cheapCard.f, cheapCard.w, true]]
                  });
                }
              }
            }
          }
        }

        // F6: Surgical 1-Troop Free-Pop Breaks on Undefended Borders of Roaming / Single-Stack Rivals
        if (flags.F6_ROAM_EXPLOIT && aliveCnt >= 3 && mainF >= 0) {
          const pops = [];
          for (const cm of cmeta) {
            const ow = cm.owner;
            if (ow < 0 || ow === p) continue;
            if (flags.F4_DEADLIEST_TRAP && pr.trapActive && pr.isPactPartner[ow] && pr.heldBon[ow] <= 5) continue;
            const undefendedHolder = pr.isRoamer[ow] || pr.heldBon[ow] >= 5;
            if (!undefendedHolder) continue;

            let bestPop = null, bestPopSc = -1e9;
            for (const f of fronts) {
              for (const w of ctx.adj[f]) {
                if (cm.inSet.has(w) && S.o[w] === ow && S.t[w] <= 2) {
                  const need = minDeployForOdds(S.t[f], S.t[w], isCap(w), 0.92, pool, bbBattle);
                  if (need > Math.min(pool, 4)) continue;
                  const a = S.t[f] - 1 + need;
                  const commit = optimalBlitzCommit(a, S.t[w], isCap(w), bbBattle);
                  const st = bbStats(commit, S.t[w], isCap(w), bbBattle);
                  const expLoss = commit - st.expA;
                  if (expLoss > 1.35) continue;
                  const sc = cm.ct.bonus * 4 - expLoss * 5 - need * 1.2 + (f !== mainF ? 2.5 : 0);
                  if (sc > bestPopSc) { bestPopSc = sc; bestPop = { ow, bon: cm.ct.bonus, f, bridge: -1, w, need, expLoss }; }
                } else if (S.o[w] >= 0 && S.o[w] !== p && S.t[w] === 1 && !pr.isZeroTurtle[S.o[w]]) {
                  for (const z of ctx.adj[w]) {
                    if (!cm.inSet.has(z) || S.o[z] !== ow || S.t[z] > 1) continue;
                    const need = minDeployForOdds(S.t[f], 3, isCap(z), 0.92, pool, bbBattle);
                    if (need > Math.min(pool, 5)) continue;
                    const sc = cm.ct.bonus * 3.5 - 2.0 - need * 1.0;
                    if (sc > bestPopSc) { bestPopSc = sc; bestPop = { ow, bon: cm.ct.bonus, f, bridge: w, w: z, need, expLoss: 1.4 }; }
                  }
                }
              }
            }
            if (bestPop) pops.push(bestPop);
          }

          pops.sort((a, b) => (b.bon * 3 - b.expLoss) - (a.bon * 3 - a.expLoss));
          for (const pop of pops.slice(0, 2)) {
            const deps = [];
            if (pop.need > 0) deps.push([pop.f, pop.need]);
            const rem = pool - pop.need;
            if (rem > 0) {
              const dst = (defSpot >= 0 && S.o[defSpot] === p) ? defSpot : mainF;
              if (dst === pop.f && deps.length) deps[0][1] += rem;
              else deps.push([dst, rem]);
            }
            const atks = pop.bridge >= 0
              ? [[pop.f, pop.bridge, false], [pop.bridge, pop.w, true]]
              : [[pop.f, pop.w, true]];
            plans.push({
              tag: 'S5_FREEPOP_' + pop.ow,
              deploys: deps,
              attacks: atks
            });
          }
        }

        // F10: Deep 1/2/3-hop Undefended Snowball-Breaker against >=+5 bonus / >=18 terr snowballers!
        if (flags.F10_ANTI_SNOWBALL && aliveCnt >= 3 && mainF >= 0) {
          const snowConts = [];
          for (const cm of cmeta) {
            const ow = cm.owner;
            if (ow < 0 || ow === p || !pr.isSnowballer[ow]) continue;
            if (flags.F4_DEADLIEST_TRAP && pr.trapActive && pr.isPactPartner[ow] && pr.heldBon[ow] <= 5) continue;
            snowConts.push(cm);
          }
          snowConts.sort((a, b) => b.ct.bonus - a.ct.bonus);
          const raids = [];
          for (const cm of snowConts.slice(0, 3)) {
            const raid = findDeepUndefendedRaid(S, p, cm.owner, cm.inSet, fronts, pool, ctx, isCap, minDeployForOdds, bbBattle);
            if (raid) {
              raids.push({ ow: cm.owner, bon: cm.ct.bonus, raid });
              const deps = [];
              const use = Math.min(pool, raid.need + (raid.path.length > 2 ? 1 : 0));
              if (use > 0) deps.push([raid.entry, use]);
              const rem = pool - use;
              if (rem > 0) {
                if (mainF === raid.entry && deps.length) deps[0][1] += rem;
                else deps.push([mainF, rem]);
              }
              const atks = [];
              for (let k = 1; k < raid.path.length; k++) {
                atks.push([raid.path[k - 1], raid.path[k], k === raid.path.length - 1]);
              }
              plans.push({
                tag: 'S5_SNOWBREAK_' + cm.owner,
                deploys: deps,
                attacks: atks
              });
            }
          }
          if (raids.length >= 2 && raids[0].raid.entry !== raids[1].raid.entry) {
            const r1 = raids[0].raid, r2 = raids[1].raid;
            if (r1.need + r2.need <= pool) {
              const deps = [];
              if (r1.need > 0) deps.push([r1.entry, r1.need]);
              if (r2.need > 0) deps.push([r2.entry, r2.need]);
              const rem = pool - r1.need - r2.need;
              if (rem > 0) {
                const ex = deps.find(x => x[0] === mainF);
                if (ex) ex[1] += rem; else deps.push([mainF, rem]);
              }
              const atks = [];
              for (let k = 1; k < r1.path.length; k++) atks.push([r1.path[k - 1], r1.path[k], k === r1.path.length - 1]);
              for (let k = 1; k < r2.path.length; k++) atks.push([r2.path[k - 1], r2.path[k], k === r2.path.length - 1]);
              plans.push({
                tag: 'S5_DOUBLE_POP_' + raids[0].ow,
                deploys: deps,
                attacks: atks
              });
            }
          }

          // F13: Single-stack multi-continent surgical raid walking ONE stack through <=2 troop tiles to break 2-3 bonuses!
          if (flags.F13_MULTI_BREAK && snowConts.length >= 2 && S.t[mainF] + pool >= 14) {
            // Find the top snowballer holding >= 2 continents
            const byOwner = new Map();
            for (const cm of snowConts) {
              if (!byOwner.has(cm.owner)) byOwner.set(cm.owner, []);
              byOwner.get(cm.owner).push(cm);
            }
            for (const [ow, oConts] of byOwner.entries()) {
              if (oConts.length < 2) continue;
              // Greedily chain shortest <=2-troop hops from curNode into each un-broken continent of ow!
              const broken = new Set();
              const visited = new Set([mainF]);
              const atks = [];
              let cur = mainF, remStack = S.t[mainF] + pool, totalDef = 0;
              for (let step = 0; step < 3; step++) {
                const targets = new Set();
                for (let ci = 0; ci < oConts.length; ci++) {
                  if (!broken.has(ci)) for (const u of oConts[ci].ct.m) targets.add(u);
                }
                if (!targets.size) break;
                // BFS up to depth 4 from cur through <=2 troop tiles (and never smashing a >3 stack!)
                const N = S.o.length;
                const dist = new Int16Array(N).fill(9999);
                const dep = new Int8Array(N).fill(99);
                const par = new Int16Array(N).fill(-1);
                dist[cur] = 0; dep[cur] = 0;
                const q = [cur];
                let hitNode = -1, hitDist = 9999;
                for (let qi = 0; qi < q.length; qi++) {
                  const u = q[qi];
                  if (dep[u] >= 4) continue;
                  for (const v of ctx.adj[u]) {
                    if (visited.has(v)) continue;
                    const isMine = S.o[v] === p;
                    const d = isMine ? 0 : S.t[v];
                    if (S.o[v] < 0 || (!isMine && d > 2)) continue;
                    const nd = dist[u] + (isMine ? 0 : d + 1);
                    if (nd < dist[v]) {
                      dist[v] = nd; dep[v] = dep[u] + 1; par[v] = u;
                      if (targets.has(v) && S.o[v] === ow && nd < hitDist) {
                        hitDist = nd; hitNode = v;
                      } else if (dep[v] < 4) {
                        q.push(v);
                      }
                    }
                  }
                }
                if (hitNode < 0 || hitDist > 10 || totalDef + hitDist > Math.min(18, remStack * 0.28)) break;
                const seg = [];
                for (let x = hitNode; x >= 0 && x !== cur; x = par[x]) seg.push(x);
                seg.reverse();
                let prev = cur, okSeg = true;
                for (const nxt of seg) {
                  if (S.o[nxt] === p) { okSeg = false; break; } // can't attack own tile mid-chain
                  atks.push([prev, nxt, false]);
                  visited.add(nxt);
                  prev = nxt;
                }
                if (!okSeg) break;
                totalDef += hitDist;
                cur = hitNode;
                for (let ci = 0; ci < oConts.length; ci++) {
                  if (oConts[ci].inSet.has(hitNode)) broken.add(ci);
                }
              }
              if (broken.size >= 2 && atks.length >= 2) {
                plans.push({
                  tag: 'S5_MULTI_RAID_' + ow,
                  deploys: pool > 0 ? [[mainF, pool]] : [],
                  attacks: atks
                });
              }
            }
          }
        }

        // F14: Single-Stack Bridge-Take & Multi-Continent Thin-Board Super-Claim!
        // Lets Seer 5 walk its ONE consolidated super-stack across thin 1-4 troop tiles (even 1-2 hops away!)
        // to claim +5 to +15 bonuses in a single turn while keeping >=72% of its army on ONE monster stack!
        if (flags.F14_SUPER_CLAIM && aliveCnt >= 3 && mainF >= 0 && pr.round >= 6) {
          const stackAvail = S.t[mainF] + pool;
          if (stackAvail >= cfg.SUPER_MIN_STACK) {
            const maxTileDef = cfg.SUPER_MAX_TILE_DEF;
            const maxBudget = Math.min(26, Math.floor(stackAvail * cfg.SUPER_MAX_LOSS_FRAC));
            // Find all thin claimable continents (not owned by p, no >maxTileDef stack inside, not a pact partner's held bonus!)
            const thinConts = [];
            for (const cm of cmeta) {
              if (cm.owner === p || !cm.ct.bonus) continue;
              if (flags.F4_DEADLIEST_TRAP && pr.trapActive && cm.owner >= 0 && pr.isPactPartner[cm.owner] && cm.ct.bonus <= 5) continue;
              let maxD = 0, sumD = 0, cnt = 0, touchesPact = false;
              for (const u of cm.ct.m) {
                if (S.o[u] === p) continue;
                const d = S.t[u];
                if (d > maxD) maxD = d;
                sumD += d;
                cnt++;
                if (flags.F4_DEADLIEST_TRAP && pr.trapActive && S.o[u] >= 0 && pr.isPactPartner[S.o[u]] && pr.heldBon[S.o[u]] > 0) {
                  for (const cm2 of cmeta) if (cm2.owner === S.o[u] && cm2.inSet.has(u)) { touchesPact = true; break; }
                }
              }
              if (touchesPact || cnt === 0 || maxD > maxTileDef || sumD + cnt > maxBudget) continue;
              thinConts.push({ cm, sumD, cnt, ratio: cm.ct.bonus / Math.max(1, sumD + cnt * 0.6) });
            }
            thinConts.sort((a, b) => (b.cm.ct.bonus * 2 - b.sumD * 0.6) - (a.cm.ct.bonus * 2 - a.sumD * 0.6));

            // Helper: greedily walk ONE super-stack from startNode to capture a set of unowned target nodes
            const walkSuperStack = (startNode, targetSet, alreadyOwned, budgetLeft) => {
              const N = S.o.length;
              const own = new Uint8Array(N);
              for (const u of ctx.live) if (S.o[u] === p || alreadyOwned.has(u)) own[u] = 1;
              const remT = new Set();
              for (const u of targetSet) if (!own[u]) remT.add(u);
              let cur = startNode, spent = 0;
              const atks = [];
              const maxSteps = 22;
              for (let st = 0; st < maxSteps && remT.size > 0; st++) {
                // Find shortest <=maxTileDef path from cur to ANY node in remT (preferring dead-end leaves first or low-degree!)
                const dist = new Int16Array(N).fill(9999);
                const dep = new Int8Array(N).fill(99);
                const par = new Int16Array(N).fill(-1);
                dist[cur] = 0; dep[cur] = 0;
                const q = [cur];
                let bestNode = -1, bestScore = 1e9;
                for (let qi = 0; qi < q.length; qi++) {
                  const u = q[qi];
                  if (dep[u] >= 4) continue;
                  for (const v of ctx.adj[u]) {
                    if (own[v]) continue; // single-stack walk can't step backward through own tiles without fortify
                    if (S.o[v] < 0) continue;
                    const d = S.t[v];
                    if (d > maxTileDef) continue;
                    const nd = dist[u] + d + 1;
                    if (nd < dist[v]) {
                      dist[v] = nd; dep[v] = dep[u] + 1; par[v] = u;
                      if (remT.has(v)) {
                        // Prefer adjacent targets with fewest unvisited neighbors (Warnsdorff heuristic avoids stranding!)
                        let deg = 0;
                        for (const z of ctx.adj[v]) if (remT.has(z)) deg++;
                        const sc = nd * 10 + deg * 2;
                        if (sc < bestScore) { bestScore = sc; bestNode = v; }
                      } else if (dep[v] < 3 && d <= 2) {
                        q.push(v);
                      }
                    }
                  }
                }
                if (bestNode < 0 || spent + dist[bestNode] > budgetLeft) return null;
                const seg = [];
                for (let x = bestNode; x >= 0 && x !== cur; x = par[x]) seg.push(x);
                seg.reverse();
                let prev = cur;
                for (const nxt of seg) {
                  // If nxt is a dead-end stub (zero unvisited neighbors outside prev) and remT still has other nodes adjacent to prev, leaveMin!
                  const hasMoreFromPrev = remT.size > 1 && ctx.adj[prev].some(z => z !== nxt && remT.has(z));
                  const hasFwdFromNxt = ctx.adj[nxt].some(z => z !== prev && !own[z] && S.o[z] >= 0 && S.t[z] <= maxTileDef);
                  const lm = hasMoreFromPrev && !hasFwdFromNxt;
                  atks.push([prev, nxt, lm]);
                  own[nxt] = 1;
                  remT.delete(nxt);
                  spent += S.t[nxt] + 1;
                  if (!lm) prev = nxt;
                }
                cur = prev;
              }
              if (remT.size > 0) return null;
              return { atks, endNode: cur, spent, own };
            };

            // 1. Best single bridge-take continent (including 1-2 hops away from mainF!)
            let bestSingle = null;
            for (const tc of thinConts.slice(0, 4)) {
              const res = walkSuperStack(mainF, tc.cm.inSet, new Set(), maxBudget);
              if (res && res.atks.length >= 1) {
                if (!bestSingle) bestSingle = { tc, res };
                plans.push({
                  tag: 'S5_BRIDGE_TAKE_' + tc.cm.ct.bonus,
                  deploys: pool > 0 ? [[mainF, pool]] : [],
                  attacks: res.atks
                });
              }
            }

            // 2. Multi-continent super-claim: chain a 2nd (and 3rd!) thin continent from endNode of bestSingle!
            if (bestSingle && thinConts.length >= 2) {
              const ownedAfter1 = new Set();
              for (const u of ctx.live) if (bestSingle.res.own[u]) ownedAfter1.add(u);
              let bestPair = null, bestPairBon = 0;
              for (const tc2 of thinConts) {
                if (tc2 === bestSingle.tc) continue;
                const remBud = maxBudget - bestSingle.res.spent;
                if (tc2.sumD + tc2.cnt > remBud) continue;
                const res2 = walkSuperStack(bestSingle.res.endNode, tc2.cm.inSet, ownedAfter1, remBud);
                if (res2 && bestSingle.tc.cm.ct.bonus + tc2.cm.ct.bonus > bestPairBon) {
                  bestPairBon = bestSingle.tc.cm.ct.bonus + tc2.cm.ct.bonus;
                  bestPair = {
                    bon: bestPairBon,
                    atks: bestSingle.res.atks.concat(res2.atks),
                    endNode: res2.endNode,
                    spent: bestSingle.res.spent + res2.spent,
                    own: res2.own,
                    tc2
                  };
                }
              }
              if (bestPair) {
                plans.push({
                  tag: 'S5_SUPER_CLAIM_' + bestPair.bon,
                  deploys: pool > 0 ? [[mainF, pool]] : [],
                  attacks: bestPair.atks
                });
                // Try chaining a 3rd thin continent if we're in a huge-stack late game!
                const ownedAfter2 = new Set();
                for (const u of ctx.live) if (bestPair.own[u]) ownedAfter2.add(u);
                for (const tc3 of thinConts) {
                  if (tc3 === bestSingle.tc || tc3 === bestPair.tc2) continue;
                  const remBud = maxBudget - bestPair.spent;
                  if (tc3.sumD + tc3.cnt > remBud) continue;
                  const res3 = walkSuperStack(bestPair.endNode, tc3.cm.inSet, ownedAfter2, remBud);
                  if (res3) {
                    plans.push({
                      tag: 'S5_SUPER_CLAIM_' + (bestPair.bon + tc3.cm.ct.bonus),
                      deploys: pool > 0 ? [[mainF, pool]] : [],
                      attacks: bestPair.atks.concat(res3.atks)
                    });
                    break;
                  }
                }
              }
            }
          }
        }
      },

      filterPlans(plans, S, p, pool, ctx, opts) {
        const flags = getFlags();
        const cfg = getCfg();
        if (!flags.F2_TIGHT_STACK && !flags.F9_SUPER_DISCIPLINE && !flags.F15_DISCIPLINED_MIDGAME) return plans;
        const pr = prof;
        if (!pr || pr.alive.length < 4) return plans;

        if (flags.F9_SUPER_DISCIPLINE && pr.round < cfg.OPEN_MAX_ROUND) {
          const filtered = plans.filter(pl => {
            const t = pl.tag || '';
            if (t === 'EXPAND_CHEAP' || t === 'STRIKE_SINGLE' || t === 'STRIKE_CHAIN'
              || t === 'BREAK_2' || t === 'BREAK_3' || t === 'TAKE_PAIR') return false;
            if (t.startsWith('TAKE') && pl.attacks && pl.attacks.length > 3) return false;
            return true;
          });
          return filtered.length ? filtered : plans;
        }

        // F15: Extend anti-bleed beyond R14 whenever 4+ players remain alive!
        if (flags.F15_DISCIPLINED_MIDGAME) {
          const filtered = plans.filter(pl => {
            const t = pl.tag || '';
            return t !== 'EXPAND_CHEAP' && t !== 'STRIKE_CHAIN';
          });
          return filtered.length ? filtered : plans;
        }

        if (flags.F2_TIGHT_STACK && pr.round < 30) {
          return plans.filter(pl => {
            const t = pl.tag || '';
            return t !== 'EXPAND_CHEAP' && t !== 'STRIKE_CHAIN';
          });
        }
        return plans;
      },

      addFortCands(S, p, fronts, gates, addCand, reachableFrontiers, ctx, opts) {
        const flags = getFlags();
        if (!flags.F9_SUPER_DISCIPLINE || fronts.length < 2) return;
        let mainF = fronts[0], mainT = -1;
        for (const f of fronts) if (S.t[f] > mainT) { mainT = S.t[f]; mainF = f; }
        for (const i of ctx.live) {
          if (S.o[i] !== p || i === mainF || S.t[i] < 2) continue;
          const reach = reachableFrontiers(S, i, p, ctx);
          if (reach.includes(mainF)) {
            addCand(i, mainF, S.t[i] - 1, 95 + S.t[i] * 4);
          }
        }
      },

      scoreFortAdj(S, p, f, t, amt, ctx, opts) {
        const flags = getFlags();
        const cfg = getCfg();
        if (!flags.F9_SUPER_DISCIPLINE || !prof || prof.alive.length < 3) return 0;
        let maxS = 0, tot = 0, maxI = -1;
        for (const i of ctx.live) {
          if (S.o[i] !== p) continue;
          tot += S.t[i];
          if (S.t[i] > maxS) { maxS = S.t[i]; maxI = i; }
        }
        if (tot <= 0 || maxI < 0) return 0;
        if (t === maxI && isEnemyBorder(S, t, p, ctx)) {
          return cfg.FORT_CONSOL_W * (amt / Math.max(8, tot));
        }
        return 0;
      },

      oppBias(T, q, me, planMeta, ctx, opts, mem, hmm) {
        const flags = getFlags();
        const cfg = getCfg();
        const base = baseDip.oppBias(T, q, me, planMeta, ctx, opts, mem, hmm);
        const pr = prof;
        if (!pr) return base;

        let out = base ? Object.assign({}, base) : null;
        const ensure = () => {
          if (!out) out = { revOnMe: 0, vendettaMe: false, allOutP: BASE_DIP_CFG.REV_ALLOUT_P, coalTarget: -1, truceMe: false, coalPartner: false };
          return out;
        };

        if (flags.F3_TURTLE_MODEL) {
          if (pr.isZeroTurtle[q]) {
            const myHarmOnQ = (planMeta && planMeta.harmOn) ? planMeta.harmOn[q] : 0;
            if (myHarmOnQ < 0.08) {
              const o = ensure();
              o.forceInert = true;
              o.maxExtra = 0;
            }
          } else if (pr.isTightStacker[q] && pr.alive.length >= 4) {
            const o = ensure();
            o.maxExtra = 1;
          }
        }

        if (flags.F4_DEADLIEST_TRAP && cfg.TRAP_TRUCE_ACTIVE && pr.trapActive && pr.isPactPartner[q]) {
          const recipOk = !flags.F17_RECIPROCAL_TRAP || pr.heldBon[me] >= 2;
          const myHitQ = (planMeta && planMeta.harmOn && planMeta.harmOn[q] > 0.025)
            || (planMeta && planMeta.brokeContOn && planMeta.brokeContOn[q]);
          if (recipOk && !myHitQ && pr.heldBon[q] >= 2) {
            const o = ensure();
            o.truceMe = true;
          }
        }

        if ((flags.F5_SLOW_TURTLE || flags.F11_SCALED_SLOW_AND_TRAP) && pr.turtles.length && opts.ledger) {
          const L = opts.ledger;
          for (const tq of pr.turtles) {
            if (q === tq) continue;
            if (L.recent[q * pr.nP + tq] >= 0.015 || L.recentSlow[q * pr.nP + tq] >= 0.5) {
              const o = ensure();
              if (o.coalTarget < 0) {
                o.coalTarget = tq;
                o.coalPartner = true;
              }
              break;
            }
          }
        }

        return out;
      },

      scorePlanAdj(S, p, plan, sim, baseVal, ctx, opts) {
        let adj = baseDip.scorePlanAdj(S, p, plan, sim, baseVal, ctx, opts);
        const flags = getFlags();
        const cfg = getCfg();
        const pr = prof;
        const L = opts.ledger || null;
        if (!pr || !sim || pr.alive.length <= 2) return adj;

        const tag = plan.tag || '';

        // F12: Surgical Anti-Suicide Elimination Guard!
        // ONLY blocks extreme Fixed-card suicides (burning >=42 combat troops / >=32 net troops after cards
        // while dropping below 0.80x an untouched rival when >=2 rivals remain alive) — never paralyzes normal plays!
        if (flags.F12_NO_SUICIDE_ELIM && sim.simWin && plan.attacks && plan.attacks.length) {
          const W = sim.simWin;
          let depSum = 0;
          for (const [, amt] of (plan.deploys || [])) depSum += amt;
          let aliveAfter = 0, maxSurvOpp = 0;
          const oppTrAfter = new Int32Array(pr.nP);
          for (const u of ctx.live) {
            const o = W.o[u];
            if (o >= 0 && o < pr.nP) {
              if (oppTrAfter[o] === 0) aliveAfter++;
              oppTrAfter[o] += W.t[u];
            }
          }
          const myTrAfter = oppTrAfter[p];
          let stolenCards = 0;
          for (let q = 0; q < pr.nP; q++) {
            if (q === p) continue;
            if (oppTrAfter[q] > maxSurvOpp) maxSurvOpp = oppTrAfter[q];
            if (sim.eliminated && sim.eliminated[q]) {
              const qc = opts.hands && opts.hands[q] ? opts.hands[q].length : (S.c[q] || 0);
              stolenCards += qc;
            }
          }
          const myStart = pr.troops[p] + depSum;
          const combatLoss = Math.max(0, myStart - myTrAfter);
          const netLoss = combatLoss - stolenCards * 3.2;

          if (aliveAfter >= 3 && combatLoss >= cfg.SUICIDE_LOSS_MIN && netLoss >= cfg.SUICIDE_NET_MIN
            && myTrAfter < maxSurvOpp * cfg.SUICIDE_RATIO_CAP) {
            const sev = Math.min(1.0, (netLoss - cfg.SUICIDE_NET_MIN + 10) / 50.0);
            adj -= Math.min(cfg.SUICIDE_PEN_MAX, 12.0 + sev * 18.0);
          }
        }

        // F4 / F11 / F17: World's Deadliest Trap — protect peaceful active neighbors' bonuses while out-earning turtles!
        // Under F17, pact protection is strictly RECIPROCAL: only honor bonus-truce when ego ALSO holds a continent bonus!
        if ((flags.F4_DEADLIEST_TRAP || flags.F11_SCALED_SLOW_AND_TRAP) && pr.trapActive) {
          const recipOk = !flags.F17_RECIPROCAL_TRAP || pr.heldBon[p] >= 2;
          const brkPen = flags.F11_SCALED_SLOW_AND_TRAP ? cfg.TRAP_STRICT_BREAK_PEN : cfg.TRAP_PACT_BREAK_PEN;
          if (recipOk && sim.brokeContOn) {
            for (const q of pr.alive) {
              if (q === p) continue;
              if (sim.brokeContOn[q] && pr.isPactPartner[q] && !(sim.eliminated && sim.eliminated[q])) {
                adj -= brkPen;
              }
            }
          }
          if (recipOk && flags.F11_SCALED_SLOW_AND_TRAP && pr.turtleTroops >= pr.totalTroops * 0.22 && sim.harmOn) {
            for (const q of pr.alive) {
              if (q === p || pr.isZeroTurtle[q] || pr.isSnowballer[q]) continue;
              if (pr.isPactPartner[q] && sim.harmOn[q] > 0.04 && !(sim.eliminated && sim.eliminated[q])) {
                adj -= 2.2 * Math.min(1.5, sim.harmOn[q] * 12.0);
              }
            }
          }
          if (sim.harmOn) {
            for (const q of pr.alive) {
              if (q === p) continue;
              if (pr.inBloodwar[q] && sim.harmOn[q] > 0.03 && !(sim.eliminated && sim.eliminated[q]) && pr.heldBon[q] < 5) {
                adj -= cfg.TRAP_WAR_AVOID_W * Math.min(1.0, sim.harmOn[q] * 10.0);
              }
            }
          }
        }

        // F5 / F11 / F17: Collaborative Turtle Slow-Rolling
        if ((flags.F5_SLOW_TURTLE || flags.F11_SCALED_SLOW_AND_TRAP) && pr.turtles.length
          && (tag.startsWith('S5_SLOW_TURTLE_') || tag.startsWith('S5_SLOW_TCARD_'))) {
          const tq = parseInt(tag.split('_').pop(), 10);
          if (tq >= 0 && tq < pr.nP && pr.isZeroTurtle[tq]) {
            let otherChipped = false;
            if (L) {
              for (const r of pr.alive) {
                if (r === p || r === tq) continue;
                if (L.recent[r * pr.nP + tq] >= 0.015 || L.recentSlow[r * pr.nP + tq] >= 0.5) {
                  otherChipped = true; break;
                }
              }
            }
            const boostT = !!flags.F17_RECIPROCAL_TRAP;
            if (otherChipped) {
              adj += boostT ? 3.6 : cfg.SLOW_T_JOIN_BONUS;
            } else {
              const myBonAdvantage = pr.heldBon[p] - pr.heldBon[tq];
              if (myBonAdvantage < (boostT ? 7 : 5)) adj += boostT ? 2.0 : cfg.SLOW_T_OFFER_BONUS;
            }
          }
        }

        // F6 / F10 / F13: Reward surgical free-pop & multi-continent snowball raids
        if ((flags.F6_ROAM_EXPLOIT || flags.F10_ANTI_SNOWBALL || flags.F13_MULTI_BREAK)
          && (tag.startsWith('S5_FREEPOP_') || tag.startsWith('S5_SNOWBREAK_') || tag.startsWith('S5_DOUBLE_POP_') || tag.startsWith('S5_MULTI_RAID_'))) {
          const ow = parseInt(tag.split('_').pop(), 10);
          if (ow >= 0 && ow < pr.nP && sim.brokeContOn && sim.brokeContOn[ow]) {
            const mult = tag.startsWith('S5_MULTI_RAID_') ? 1.35 : 1.0;
            adj += mult * (pr.heldBon[ow] >= 5 ? cfg.ROAM_LEADER_POP_BON : cfg.ROAM_FREEPOP_BON);
          }
        }

        // F15: Arco selective card-skip discipline (don't bleed >2.1 troops for a bare card in 4-6p!)
        if (flags.F15_DISCIPLINED_MIDGAME && pr.alive.length >= 4 && sim.simWin && plan.attacks && plan.attacks.length === 1) {
          const isCardOnly = tag.startsWith('CARD_') || tag.startsWith('DIP_CARD_') || tag.startsWith('S5_STACK_CARD');
          if (isCardOnly) {
            let depSum = 0;
            for (const [, amt] of (plan.deploys || [])) depSum += amt;
            let myTrAfter = 0;
            for (const u of ctx.live) if (sim.simWin.o[u] === p) myTrAfter += sim.simWin.t[u];
            const loss = (pr.troops[p] + depSum) - myTrAfter;
            const myC = opts.hands && opts.hands[p] ? opts.hands[p].length : (S.c[p] || 0);
            if (loss > cfg.MID_SKIP_CARD_LOSS && myC < 4) {
              adj -= Math.min(3.5, (loss - cfg.MID_SKIP_CARD_LOSS) * 1.1);
            }
          }
        }

        // F16: Good-Neighbor peace — avoid breaking peaceful non-snowballer +2/+3 bonuses in 4-6p games!
        if (flags.F16_GOOD_NEIGHBOR_HOLD && pr.alive.length >= 4 && sim.brokeContOn && L) {
          for (const q of pr.alive) {
            if (q === p || !sim.brokeContOn[q] || (sim.eliminated && sim.eliminated[q])) continue;
            if (pr.isSnowballer[q] || pr.heldBon[q] >= 5) continue;
            const hitMe = L.recent[q * pr.nP + p] >= 0.025 || L.recentBreaks[q * pr.nP + p] >= 0.4;
            if (!hitMe) {
              adj -= cfg.GN_PEACE_SMALL_PEN;
            }
          }
        }

        return adj;
      },

      onPlanChosen(S, p, plan, sim, ctx, opts) {
        baseDip.onPlanChosen(S, p, plan, sim, ctx, opts);
        const flags = getFlags();
        const tag = (plan && plan.tag) || '';
        if ((flags.F5_SLOW_TURTLE || flags.F11_SCALED_SLOW_AND_TRAP) && prof
          && (tag.startsWith('S5_SLOW_TURTLE_') || tag.startsWith('S5_SLOW_TCARD_'))) {
          const tq = parseInt(tag.split('_').pop(), 10);
          if (tq >= 0 && tq < prof.nP) {
            const st = getTCoalState(ctx, p, prof.round);
            st.offeredRound = prof.round;
            st.offeredTurtle = tq;
          }
        }
      },

      skipFollowUp(S, p, chosenPlan, ctx, opts) {
        const flags = getFlags();
        const cfg = getCfg();
        if (baseDip.skipFollowUp && baseDip.skipFollowUp(S, p, chosenPlan, ctx, opts)) return true;
        if ((flags.F2_TIGHT_STACK || flags.F9_SUPER_DISCIPLINE) && prof) {
          const tag = (chosenPlan && chosenPlan.tag) || '';
          if (prof.alive.length >= cfg.TIGHT_SKIP_FOLLOW_ALIVE) {
            if (tag === 'PASS' || tag === 'S5_PURE_STACK' || tag.startsWith('S5_SLOW_')) return true;
            if (S.cap) return true;
          }
        }
        return false;
      },

      allowFollowUp(S, p, f, w, ctx, opts) {
        if (baseDip.allowFollowUp && !baseDip.allowFollowUp(S, p, f, w, ctx, opts)) return false;
        const flags = getFlags();
        if ((flags.F4_DEADLIEST_TRAP || flags.F11_SCALED_SLOW_AND_TRAP) && prof && prof.trapActive) {
          const ow = S.o[w];
          if (ow >= 0 && ow !== p && prof.isPactPartner[ow]) {
            for (const ct of ctx.conts) {
              if (ct.bonus > 0 && ct.m.includes(w) && ct.m.every(x => S.o[x] === ow)) return false;
            }
          }
        }
        return true;
      }
    };
  }

  const S5_HOOKS = makeSeer5Hooks(() => S5_FLAGS, () => S5_CFG);
  SEER3.makeVariant('seer5', 'Seer 5 (Exploiter)', 'Seer 5', S5_HOOKS);

  return {
    S5_FLAGS,
    S5_CFG,
    profileTable,
    makeSeer5Hooks
  };
});
