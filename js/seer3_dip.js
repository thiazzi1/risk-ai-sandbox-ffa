// ================= Seer 4 (formerly Seer 3 Diplomat, key seer3dip) & Seer-3 Diplomacy Variants =================
// Implements Sterling & Claude's 5-step diplomacy architecture on top of Seer 3's exact engine:
//   - Step 1: Shared public karma ledger (in ffa.js / bots.js / ui.js)
//   - Step 2: Direct + second-hand karma weighting in plan selection (STEP2_KARMA_PLAN)
//   - Step 3: Expecting opponent revenge & vendetta inside 1-turn lookahead (STEP3_EXPECT_REV)
//   - Step 4: Controlled single slow-roll plans against large stacks (STEP4_SLOW_ROLL)
//   - Step 5: Conditional tit-for-tat runaway-leader chipping & temporary truce (STEP5_LEADER_COAL)
//
// Also defines 4 Seer-3-caliber diplomacy test opponents (s3_grudge, s3_bully, s3_table, s3_snowballer)
// so diplomacy can be tested cleanly between Seer 3 variants with zero tactical skill gap.
//
// Fair-play strict: reads ONLY public board state, shared public opts.ledger, and own private hand.
// Zero botKey checks, zero secret handshakes.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./ffa.js'), require('./bots.js'), require('./seer3.js'));
  } else {
    root.SEER3_DIP = factory(root.FFA, root.FFA_BOTS, root.SEER3);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (FFA, BOTS, SEER3) {
  'use strict';

  // Independent switches for step-by-step paired A/B ablations
  const DIP_FLAGS = {
    STEP2_KARMA_PLAN: true,   // Step 2: direct + second-hand karma in plan selection
    STEP3_EXPECT_REV: true,   // Step 3: expect revenge / vendetta in opponent lookahead
    STEP4_SLOW_ROLL:  true,   // Step 4: slow-roll chipping plans on large stacks
    STEP5_LEADER_COAL: true,  // Step 5: conditional tit-for-tat runaway-leader coalition & truce
    // Selective diplomacy research ablations (R2 & R4 validated on N=1,000 paired games -> enabled)
    R1_DESERVED_BREAK: false, // Rejected (-1.3pp): discounting leader revenge under-respected counter-punches
    R2_WOUNDED_3P:     true,  // Validated: 15th Law wounded-enemy vendetta + role-based 3p endgame (#1/#2/#3)
    R3_SLEEPING_DRAGON:false, // Rejected (-1.7pp): tall-poppy penalty made Seer too timid when holding a lead
    R4_ROLE_SLOW_ROLL: true   // Validated: gate slow rolls strictly to runaway-leader coalition or 3p standoff
  };

  // Tunable diplomacy parameters (calibrated from step-by-step ablations)
  const DIP_CFG = {
    // Step 2: Karma in plan selection (gentle tie-breaker unless karma gap is huge)
    DIRECT_W: 0.65,          // credit for settling direct karma owed to ego
    DIRECT_EARLY_W: 0.55,    // small early retaliation signal (R1-10) so bullies back off
    POKE_PENALTY: 0.55,      // penalty for poking peaceful neighbor without eliminating them
    BREAK_PEACE_PEN: 0.45,   // extra penalty for breaking a peaceful non-leader's continent
    SECOND_HAND_W: 0.75,     // reward hitting free riders / avoid hitting rival-fighters
    ENDGAME_3P_MULT: 1.6,    // extra weight on 3-way alliance momentum
    MAX_KARMA_ADJ: 2.0,      // soft cap via tanh so clearly dominant tactical move always wins

    // Step 3: Expecting opponent revenge in simOpponentTurn
    REV_DEBT_MIN: 0.032,     // debt where opponent starts prioritizing retaliation on ego
    REV_VENDETTA: 0.14,      // debt where badly wronged opponent throws stack / chips at ego
    REV_SCALE: 1.0,          // multiplier on expected revenge intensity
    REV_ALLOUT_P: 0.56,      // odds floor when badly wronged opponent throws stack at ego

    // Step 4: Controlled slow rolls
    SLOW_MIN_ATK: 8,         // minimum attacker stack to consider slow rolling
    SLOW_MIN_DEF: 7,         // minimum defender wall (too large for clean blitz)
    SLOW_MAX_ROLLS: 4,       // default max single rolls per turn
    SLOW_KEEP_FRAC: 0.58,    // keep at least this fraction of attacking stack

    // Step 5: Conditional tit-for-tat runaway-leader coalition
    LEAD_SHARE_TRIG: 0.39,   // troop share threshold for a genuine runaway leader
    LEAD_INC_MULT: 1.52,     // income ratio threshold (with >= 30% troop share)
    OFFER_COOLDOWN: 3,       // turns before re-offering if nobody joined after ~1 turn
    COAL_CHIP_BONUS: 1.6,    // bonus for chipping/breaking leader during ACTIVE coalition
    OFFER_CHIP_BONUS: 0.9,   // modest bonus for one-shot low-cost OFFER
    TRUCE_PROTECT_W: 1.6     // penalty for breaking a peaceful/cooperating non-leader's bonus
  };

  // Per-(ctx, seat) coalition offer state (personal to each seat, zero cross-seat sharing)
  const COAL_CACHE = new WeakMap();
  function getCoalState(ctx, seat, round) {
    let bySeat = COAL_CACHE.get(ctx);
    if (!bySeat) { bySeat = new Array(6); COAL_CACHE.set(ctx, bySeat); }
    let st = bySeat[seat];
    if (!st || round < st.lastRound) {
      st = { offeredRound: -99, offeredLeader: -1, lastRound: -1 };
      bySeat[seat] = st;
    }
    st.lastRound = round;
    return st;
  }

  function isSA(ct) { return (ct.name || '').toLowerCase().includes('south america'); }
  function isNA(ct) { return (ct.name || '').toLowerCase().includes('north america'); }
  function isAus(ct) { return (ct.name || '').toLowerCase().includes('australia'); }

  // Public board & runaway-leader snapshot (100% public info)
  function analyzeBoard(S, p, ctx, opts, cfg) {
    const nP = opts.nPlayers;
    const troops = new Int32Array(nP);
    const terrs = new Int16Array(nP);
    const inc = new Int16Array(nP);
    const heldBon = new Int16Array(nP);
    const alive = [];
    let totalTroops = 0, totalInc = 0;

    for (const i of ctx.live) {
      const o = S.o[i];
      if (o >= 0 && o < nP) {
        if (terrs[o] === 0) alive.push(o);
        terrs[o]++;
        troops[o] += S.t[i];
        totalTroops += S.t[i];
      }
    }
    for (const ct of ctx.conts) {
      if (!ct.m.length || !ct.bonus) continue;
      const o0 = S.o[ct.m[0]];
      if (o0 >= 0 && o0 < nP && ct.m.every(x => S.o[x] === o0)) heldBon[o0] += ct.bonus;
    }

    let leader = -1, leadScore = -1, secondScore = -1;
    for (const q of alive) {
      inc[q] = FFA.incomeN(S, q, ctx, opts.capSet);
      totalInc += inc[q];
      const c = opts.hands && opts.hands[q] ? opts.hands[q].length : (S.c[q] || 0);
      const sc = troops[q] + inc[q] * 2.5 + c * 2.8;
      if (sc > leadScore) { secondScore = leadScore; leadScore = sc; leader = q; }
      else if (sc > secondScore) secondScore = sc;
    }

    const leadShare = leader >= 0 ? troops[leader] / Math.max(1, totalTroops) : 0;
    const avgOtherInc = alive.length > 1 ? (totalInc - (leader >= 0 ? inc[leader] : 0)) / (alive.length - 1) : 3;
    const trigShare = (cfg && cfg.LEAD_SHARE_TRIG) || 0.34;
    const trigIncM = (cfg && cfg.LEAD_INC_MULT) || 1.42;

    const runawayLeader = (alive.length >= 3 && leader >= 0 && (
      leadShare >= trigShare ||
      (leadShare >= 0.30 && inc[leader] >= Math.max(8, avgOtherInc * trigIncM) && heldBon[leader] >= 5) ||
      (leadScore >= secondScore * 1.40 && troops[leader] >= 30 && heldBon[leader] >= 5)
    )) ? leader : -1;

    return { nP, troops, terrs, inc, heldBon, alive, totalTroops, leader, leadShare, runawayLeader };
  }

  // Evaluate conditional tit-for-tat coalition state against a runaway leader
  function evalCoalitionMode(S, p, snap, ctx, opts, cfg) {
    const rl = snap.runawayLeader;
    const L = opts.ledger || null;
    if (rl < 0 || rl === p || !L || snap.alive.length < 3) {
      return { mode: 'NONE', leader: -1, partners: [], attackedMe: new Uint8Array(snap.nP) };
    }
    const nP = snap.nP;
    const round = opts.roundIdx || 0;
    const partners = [];
    const attackedMe = new Uint8Array(nP);
    let anyPartnerHitMe = false;

    for (const r of snap.alive) {
      if (r === p || r === rl) continue;
      if (L.lastTurn[r * nP + p] >= 0.03) {
        attackedMe[r] = 1;
        anyPartnerHitMe = true;
      }
      const hitLeader = L.recent[r * nP + rl] >= 0.022 || L.recentSlow[r * nP + rl] >= 0.8;
      if (hitLeader && !attackedMe[r]) partners.push(r);
    }

    const st = getCoalState(ctx, p, round);
    if (partners.length > 0) {
      return { mode: 'ACTIVE', leader: rl, partners, attackedMe };
    }
    // No one else hit the leader yet: offer ONCE if we haven't made an unanswered offer recently
    const cd = (cfg && cfg.OFFER_COOLDOWN) || 3;
    const canOffer = !anyPartnerHitMe && (st.offeredLeader !== rl || (round - st.offeredRound) >= cd);
    if (canOffer) {
      return { mode: 'OFFER', leader: rl, partners, attackedMe };
    }
    return { mode: 'NORMAL', leader: rl, partners, attackedMe };
  }

  // Measure public observed responsiveness of opponent q (how much q hits back when hit)
  function observedResponsiveness(L, nP, q) {
    if (!L) return 0.5;
    let inQ = 0, outQ = 0;
    for (let r = 0; r < nP; r++) {
      if (r === q) continue;
      inQ += L.perm[r * nP + q];
      outQ += L.perm[q * nP + r];
    }
    if (inQ < 0.025) return 0.72; // moderate cautious prior before we've seen q tested
    // Check direct reciprocity: when someone hit q, did q hit back?
    let recipHits = 0, hitByCnt = 0;
    for (let r = 0; r < nP; r++) {
      if (r === q) continue;
      if (L.perm[r * nP + q] >= 0.025) {
        hitByCnt++;
        if (L.perm[q * nP + r] >= L.perm[r * nP + q] * 0.45) recipHits++;
      }
    }
    const recipFrac = hitByCnt > 0 ? recipHits / hitByCnt : 0.65;
    const ratio = Math.min(1.3, (outQ + 0.04) / (inQ + 0.06));
    return Math.max(0.20, Math.min(1.35, 0.55 * recipFrac + 0.45 * ratio));
  }

  // Helper: add targeted per-opponent card takes and controlled slow-roll plans
  function addDiplomaticCandidates(S, p, pool, plans, h, ctx, opts, getFlags, getCfg, role) {
    const { fronts, gates, defSpot, aliveCnt, bbBattle, isCap, minDeployForOdds, optimalBlitzCommit, bbStats } = h;
    if (aliveCnt <= 2) return;
    const L = opts.ledger || null;
    const flags = getFlags();
    const cfg = getCfg();
    const snap = analyzeBoard(S, p, ctx, opts, cfg);
    const nP = snap.nP;

    // 1. Per-opponent cheap card/retaliation candidate so Step 2/personas can pick WHO to hit!
    if (flags.STEP2_KARMA_PLAN || role) {
      const bestPerOpp = new Array(nP).fill(null);
      for (const f of fronts) {
        const fIsGate = gates.has(f);
        for (const w of ctx.adj[f]) {
          const ow = S.o[w];
          if (ow < 0 || ow === p) continue;
          const d = S.t[w];
          if (d > 5) continue;
          const need = minDeployForOdds(S.t[f], d, isCap(w), 0.88, pool, bbBattle);
          if (need > pool) continue;
          const a = S.t[f] - 1 + need;
          const commit = optimalBlitzCommit(a, d, isCap(w), bbBattle);
          const st = bbStats(commit, d, isCap(w), bbBattle);
          const expLoss = commit - st.expA;
          if (expLoss > 3.2) continue;
          const wEnemyAfter = ctx.adj[w].some(z => z !== f && S.o[z] >= 0 && S.o[z] !== p);
          const leaveMin = fIsGate || !wEnemyAfter;
          const sc = st.p * 20 - expLoss * 3.5 - need * 0.4;
          if (!bestPerOpp[ow] || sc > bestPerOpp[ow].sc) {
            bestPerOpp[ow] = { f, w, need, leaveMin, sc };
          }
        }
      }
      // Keep only top 2 most relevant distinct targets (highest diplomatic priority + cheapest peaceful)
      const scoredOpps = [];
      for (let ow = 0; ow < nP; ow++) {
        const cand = bestPerOpp[ow];
        if (!cand) continue;
        let dPri = 0;
        if (L) {
          const dRec = FFA.karmaDirectRecent(L, p, ow);
          const sh = FFA.karmaSecondHand(L, p, ow, snap.alive, false);
          dPri = Math.max(0, dRec * 20) + Math.max(0, -sh * 15) + (ow === snap.runawayLeader ? 5 : 0);
        }
        scoredOpps.push({ ow, cand, dPri });
      }
      if (scoredOpps.length) {
        const pickSet = new Set();
        scoredOpps.sort((a, b) => b.dPri - a.dPri);
        pickSet.add(scoredOpps[0].ow);
        scoredOpps.sort((a, b) => b.cand.sc - a.cand.sc);
        for (const it of scoredOpps) {
          if (pickSet.size >= 2) break;
          pickSet.add(it.ow);
        }
        for (const ow of pickSet) {
          const cand = bestPerOpp[ow];
          const depsA = [];
          if (cand.need > 0) depsA.push([cand.f, cand.need]);
          const rem = pool - cand.need;
          if (rem > 0) {
            if (defSpot === cand.f && depsA.length) depsA[0][1] += rem;
            else depsA.push([defSpot, rem]);
          }
          plans.push({ tag: 'DIP_CARD_' + ow, deploys: depsA, attacks: [[cand.f, cand.w, cand.leaveMin]] });
        }
      }
    }

    // 2. Step 4 Slow-Roll candidate plans against large enemy stacks we can't blitz cleanly!
    const allowSlow = flags.STEP4_SLOW_ROLL || role === 'table' || role === 'grudge';
    if (allowSlow) {
      const coal = (flags.STEP5_LEADER_COAL || role === 'table') ? evalCoalitionMode(S, p, snap, ctx, opts, cfg) : null;
      const strictRoleSlow = !role && !!flags.R4_ROLE_SLOW_ROLL;
      const slowCands = [];
      for (const f of fronts) {
        if (S.t[f] + pool < cfg.SLOW_MIN_ATK) continue;
        for (const w of ctx.adj[f]) {
          const ow = S.o[w];
          if (ow < 0 || ow === p || S.t[w] < cfg.SLOW_MIN_DEF) continue;
          // Only slow roll when wall is too big to blitz cleanly
          if (bbStats(S.t[f] - 1 + pool, S.t[w], isCap(w), bbBattle).p >= 0.72) continue;

          // R4: strict diplomatic-role gating (Section 5) — only runaway leader or 3p standoff
          if (strictRoleSlow) {
            const isLeaderTarget = ow === snap.runawayLeader || (coal && coal.leader === ow && (coal.mode === 'ACTIVE' || coal.mode === 'OFFER'));
            const is3pStandoff = aliveCnt === 3 && ow === snap.leader;
            const is3pJoin = aliveCnt === 3 && L && (() => {
              const ally = snap.alive.find(r => r !== p && r !== ow);
              return ally !== undefined && (L.recent[ally * nP + ow] > 0.02 || L.recentSlow[ally * nP + ow] >= 0.8);
            })();
            if (!isLeaderTarget && !is3pStandoff && !is3pJoin) continue;
          }

          // Score priority of this slow-roll target
          let pri = 0;
          if (ow === snap.runawayLeader) pri += 25;
          if (coal && coal.leader === ow && (coal.mode === 'ACTIVE' || coal.mode === 'OFFER')) pri += 18;
          if (L) {
            const dRec = FFA.karmaDirectRecent(L, p, ow);
            if (dRec > 0.04) pri += dRec * 45;
            const sh = FFA.karmaSecondHand(L, p, ow, snap.alive, false);
            if (sh < -0.02) pri += (-sh) * 35;
            if (aliveCnt === 3) {
              const ally = snap.alive.find(r => r !== p && r !== ow);
              if (ally !== undefined && (L.recent[ally * nP + ow] > 0.02 || L.recentSlow[ally * nP + ow] >= 0.8)) {
                pri += 22;
              }
            }
          }
          if (pri <= 2 && ow !== snap.leader) continue;
          slowCands.push({ f, w, ow, pri: pri + S.t[f] * 0.4 + S.t[w] * 0.3 });
        }
      }
      slowCands.sort((a, b) => b.pri - a.pri);

      // Find cheapest safe 1-2 troop card capture (to optionally pair with slow roll!)
      let cheapCard = null, cheapSc = -1e9;
      if (slowCands.length) {
        for (const f of fronts) {
          for (const w of ctx.adj[f]) {
            const ow = S.o[w];
            if (ow < 0 || ow === p || S.t[w] > 2) continue;
            const need = minDeployForOdds(S.t[f], S.t[w], isCap(w), 0.92, pool, bbBattle);
            if (need > Math.min(pool, 3)) continue;
            const sc = (ow === snap.runawayLeader ? 5 : 0) - S.t[w] * 2 - need;
            if (sc > cheapSc) { cheapSc = sc; cheapCard = { f, w, need }; }
          }
        }
      }

      for (const sc of slowCands.slice(0, 1)) {
        const isOfferOnly = coal && coal.mode === 'OFFER' && sc.ow === coal.leader;
        const nRolls = isOfferOnly ? 3 : cfg.SLOW_MAX_ROLLS;
        const stackAfterDep = S.t[sc.f] + pool;
        const minKeep = Math.max(4, Math.floor(stackAfterDep * cfg.SLOW_KEEP_FRAC));
        if (stackAfterDep - minKeep < 2) continue;

        plans.push({
          tag: 'SLOW_ROLL_' + sc.ow,
          deploys: pool > 0 ? [[sc.f, pool]] : [],
          attacks: [[sc.f, sc.w, 'SLOW', nRolls, minKeep]]
        });

        // Also offer slow roll + cheap card take if distinct and affordable
        if (cheapCard && cheapCard.w !== sc.w && cheapCard.f !== sc.f && pool >= cheapCard.need) {
          const rem = pool - cheapCard.need;
          const minKeep2 = Math.max(4, Math.floor((S.t[sc.f] + rem) * cfg.SLOW_KEEP_FRAC));
          if (S.t[sc.f] + rem - minKeep2 >= 2) {
            const deps = [];
            if (cheapCard.need > 0) deps.push([cheapCard.f, cheapCard.need]);
            if (rem > 0) deps.push([sc.f, rem]);
            plans.push({
              tag: 'SLOW_CARD_' + sc.ow,
              deploys: deps,
              attacks: [[sc.f, sc.w, 'SLOW', nRolls, minKeep2], [cheapCard.f, cheapCard.w, true]]
            });
          }
        }
      }
    }
  }

  // ==================== SEER 3 DIPLOMAT HOOK BUILDER ====================
  function makeDiplomatHooks(getFlags, getCfg) {
    let turnSnap = null;
    let turnCoal = null;
    return {
      onTurnStart(S, p, ctx, opts) {
        const cfg = getCfg();
        turnSnap = analyzeBoard(S, p, ctx, opts, cfg);
        turnCoal = evalCoalitionMode(S, p, turnSnap, ctx, opts, cfg);
      },

      addPlans(S, p, pool, plans, h, ctx, opts) {
        addDiplomaticCandidates(S, p, pool, plans, h, ctx, opts, getFlags, getCfg, null);
      },

      oppBias(T, q, me, planMeta, ctx, opts, mem, hmm) {
        const flags = getFlags();
        const cfg = getCfg();
        const L = opts.ledger || null;
        if (!L) return null;

        let revOnMe = 0, vendettaMe = false;
        let coalTarget = -1, truceMe = false, coalPartner = false;
        const nP = opts.nPlayers;

        // Step 3: Expected revenge from q based on projected post-plan debt ego owes q
        if (flags.STEP3_EXPECT_REV) {
          const dRec = FFA.karmaDirectRecent(L, me, q);
          const dPerm = FFA.karmaDirectPerm(L, me, q);
          // Negative direct karma means ego hurt q more than q hurt ego -> ego owes q
          const priorOwed = Math.max(0, -(0.65 * dRec + 0.35 * dPerm));
          const newHarm = (planMeta && planMeta.harmOn) ? planMeta.harmOn[q] : 0;
          const brokeCont = (planMeta && planMeta.brokeContOn) ? planMeta.brokeContOn[q] : 0;
          const elim = (planMeta && planMeta.eliminated) ? planMeta.eliminated[q] : 0;
          if (!elim) {
            const owed = priorOwed + newHarm + (brokeCont ? 0.045 : 0);
            const resp = observedResponsiveness(L, nP, q) * cfg.REV_SCALE;
            if (owed >= cfg.REV_DEBT_MIN) {
              revOnMe = Math.min(2.5, ((owed - cfg.REV_DEBT_MIN) * 14.0 + 0.35) * resp);
              if (owed >= cfg.REV_VENDETTA && resp >= 0.45) {
                vendettaMe = true;
              }
            }

            // R1: Deserved break vs underdog suicide-slam asymmetry (Sections 4 & 8)
            if (flags.R1_DESERVED_BREAK && turnSnap && turnSnap.runawayLeader >= 0) {
              const rl = turnSnap.runawayLeader;
              if (q === rl) {
                // Hitting a runaway leader is "deserved" & leader must defend vs whole table
                revOnMe *= 0.55;
                if (owed < cfg.REV_VENDETTA * 1.65) vendettaMe = false;
              } else if (q !== me && brokeCont) {
                // Breaking Africa while Asia farms freely -> high suicide-slam risk!
                revOnMe = Math.min(2.8, Math.max(revOnMe * 1.65, 1.15 * resp));
                if (owed >= cfg.REV_VENDETTA * 0.65 && resp >= 0.35) vendettaMe = true;
              }
            }

            // R2: 15th Law of Power — heavily wounding an opponent without finishing them invites a suicide slam
            if (flags.R2_WOUNDED_3P && newHarm > 0.025 && turnSnap && turnSnap.troops[q] >= 10) {
              let qAfter = 0;
              for (const i of ctx.live) if (T.o[i] === q) qAfter += T.t[i];
              if (qAfter >= 7 && qAfter <= turnSnap.troops[q] * 0.62) {
                revOnMe = Math.min(2.8, revOnMe + 0.95 * resp);
                if (resp >= 0.40) vendettaMe = true;
              }
            }
          }
        }

        // R3: Sleeping Dragon / Tall-Poppy lookahead — model rivals piling onto a visibly overextended #1 (4+ alive)
        if (flags.R3_SLEEPING_DRAGON && turnSnap && turnSnap.alive.length >= 4) {
          let meTr = 0, totTr = 0, meTer = 0, qTr = 0;
          for (const i of ctx.live) {
            const o = T.o[i];
            if (o >= 0) {
              totTr += T.t[i];
              if (o === me) { meTr += T.t[i]; meTer++; }
              else if (o === q) qTr += T.t[i];
            }
          }
          if (qTr > 0 && totTr > 0) {
            const meShare = meTr / totTr;
            let meBon = 0;
            for (const ct of ctx.conts) {
              if (!ct.m.length || !ct.bonus) continue;
              if (T.o[ct.m[0]] === me && ct.m.every(x => T.o[x] === me)) meBon += ct.bonus;
            }
            const meInc = Math.max(3, Math.floor(meTer / 3)) + meBon;
            const tallPoppy = meShare >= 0.36 || (meShare >= 0.28 && meBon >= 5 && meInc >= 10);
            if (tallPoppy) {
              revOnMe = Math.min(2.8, revOnMe + 0.65);
            }
          }
        }

        // Step 5: Model active coalition partners focusing on runaway leader & honoring truce
        if (flags.STEP5_LEADER_COAL && turnCoal && turnCoal.mode === 'ACTIVE') {
          const coal = turnCoal;
          if (coal.leader >= 0 && coal.leader !== q && coal.leader !== me) {
            const qIsPartner = coal.partners.includes(q);
            const myPlanBrokeQ = planMeta && planMeta.brokeContOn && planMeta.brokeContOn[q];
            const myPlanHitQ = planMeta && planMeta.harmOn && planMeta.harmOn[q] > 0.03;
            if (qIsPartner && !myPlanBrokeQ && !myPlanHitQ && revOnMe < 0.3) {
              coalTarget = coal.leader;
              truceMe = true;
              coalPartner = true;
            }
          }
        }

        if (revOnMe <= 0 && !vendettaMe && coalTarget < 0 && !truceMe) return null;
        return { revOnMe, vendettaMe, allOutP: cfg.REV_ALLOUT_P, coalTarget, truceMe, coalPartner };
      },

      scorePlanAdj(S, p, plan, sim, baseVal, ctx, opts) {
        const flags = getFlags();
        const cfg = getCfg();
        const L = opts.ledger || null;
        if (!L || !sim || !sim.harmOn) return 0;

        const snap = analyzeBoard(S, p, ctx, opts, cfg);
        if (snap.alive.length <= 2) return 0;
        const nP = snap.nP;
        const round = opts.roundIdx || 0;
        let adj = 0;

        // Step 2: Direct & second-hand karma adjustment in plan selection
        if (flags.STEP2_KARMA_PLAN) {
          let raw = 0;
          const isBalanced3p = snap.alive.length === 3 && snap.leadShare < 0.48;

          for (const q of snap.alive) {
            if (q === p) continue;
            const h = sim.harmOn[q];
            if (h <= 0) continue;

            const dRec = FFA.karmaDirectRecent(L, p, q);
            const dPerm = FFA.karmaDirectPerm(L, p, q);
            const hitLast = L.lastTurn[q * nP + p];
            const owedToMe = 0.65 * dRec + 0.35 * dPerm + 0.30 * hitLast;
            const elimQ = sim.eliminated && sim.eliminated[q];

            // Direct karma: reward settling debt owed to me; penalize poking peacefuls unless eliminating!
            if (owedToMe > 0.012) {
              const settled = Math.min(h, owedToMe + 0.06);
              raw += cfg.DIRECT_W * settled * 12.0;
              // Early small retaliation shows character so Bullies back off
              // R3 (Tier-1 Absorb & Signal): skip tiny Round 1-3 spawn friction to avoid Turn-1 blood feuds
              const absorbEarly = flags.R3_SLEEPING_DRAGON && round <= 3 && hitLast < 0.035;
              if (!absorbEarly && round <= 10 && hitLast > 0.015 && L.perm[p * nP + q] < 0.015) {
                raw += cfg.DIRECT_EARLY_W * Math.min(1.0, (hitLast + h) * 10.0);
              }
            }
            if (!elimQ) {
              const excess = Math.max(0, h - Math.max(0, owedToMe) - 0.012);
              if (excess > 0) {
                const isLeader = q === snap.runawayLeader;
                raw -= (isLeader ? 0.25 : 1.0) * cfg.POKE_PENALTY * excess * 8.0;
              }
              if (sim.brokeContOn[q] && owedToMe <= 0.01 && q !== snap.runawayLeader && snap.heldBon[q] <= 3) {
                raw -= cfg.BREAK_PEACE_PEN * 0.55;
              }
            }

            // R1: Deserved break credit on runaway leader & explicit penalty for breaking underdog while leader farms
            if (flags.R1_DESERVED_BREAK && snap.runawayLeader >= 0 && snap.runawayLeader !== p) {
              if (q === snap.runawayLeader && sim.brokeContOn[q]) {
                raw += 0.65;
              } else if (q !== snap.runawayLeader && !elimQ && sim.brokeContOn[q] && owedToMe <= 0.02) {
                raw -= 0.95;
              }
            }

            // Second-hand karma: avoid hitting active rival-fighters, favour hitting free riders!
            const sh = 0.70 * FFA.karmaSecondHand(L, p, q, snap.alive, false)
                     + 0.30 * FFA.karmaSecondHand(L, p, q, snap.alive, true);
            const hScale = Math.min(0.25, h) * 18.0;
            raw += cfg.SECOND_HAND_W * (-sh) * hScale;

            // Quiet balanced 3-way endgame: join whoever started hitting/slow-rolling the 3rd player!
            if (isBalanced3p) {
              const ally = snap.alive.find(r => r !== p && r !== q);
              if (ally !== undefined) {
                const allyOnQ = L.recent[ally * nP + q] + 0.045 * L.recentSlow[ally * nP + q];
                const qOnAlly = L.recent[q * nP + ally] + 0.045 * L.recentSlow[q * nP + ally];
                if (allyOnQ > 0.022 && FFA.karmaDirectRecent(L, p, ally) <= 0.025) {
                  raw += cfg.ENDGAME_3P_MULT * Math.min(2.2, allyOnQ * 18.0) * Math.min(1.0, h * 12.0);
                }
                if (qOnAlly > 0.022 && dRec <= 0.025 && !elimQ) {
                  raw -= cfg.ENDGAME_3P_MULT * Math.min(2.0, qOnAlly * 16.0) * Math.min(1.0, h * 12.0);
                }
              }
            }
          }

          // R2: Role-Based 3-Player Fixed Endgame Playbook (#1 chips #2, #2 allies #3 vs #1, #3 stays invisible)
          if (flags.R2_WOUNDED_3P && snap.alive.length === 3) {
            const ranked = snap.alive.slice().sort((a, b) => {
              const ca = opts.hands && opts.hands[a] ? opts.hands[a].length : (S.c[a] || 0);
              const cb = opts.hands && opts.hands[b] ? opts.hands[b].length : (S.c[b] || 0);
              return (snap.troops[b] + snap.inc[b] * 2.5 + cb * 2.8) - (snap.troops[a] + snap.inc[a] * 2.5 + ca * 2.8);
            });
            const [r1, r2, r3] = ranked;
            if (p === r1) {
              // #1: avoid 2-front war with #3; gently pressure #2 so #3 stays neutral or finishes #2
              if (sim.harmOn[r3] > 0.02 && !(sim.eliminated && sim.eliminated[r3]) && L.lastTurn[r3 * nP + p] < 0.02) {
                raw -= 0.75 * Math.min(1.0, sim.harmOn[r3] * 10.0);
              }
              if (sim.harmOn[r2] > 0.015) raw += 0.55 * Math.min(1.0, sim.harmOn[r2] * 10.0);
            } else if (p === r2) {
              // #2: don't poke #3; focus pressure on #1
              if (sim.harmOn[r3] > 0.02 && !(sim.eliminated && sim.eliminated[r3]) && L.lastTurn[r3 * nP + p] < 0.02) {
                raw -= 0.85 * Math.min(1.0, sim.harmOn[r3] * 10.0);
              }
              if (sim.harmOn[r1] > 0.015) raw += 0.55 * Math.min(1.0, sim.harmOn[r1] * 10.0);
            } else if (p === r3) {
              // #3: "third-strongest win condition" — stay quiet while #1 and #2 bleed each other
              const r1Lead = snap.troops[r1] / Math.max(1, snap.troops[r2]);
              const r2HitR1 = L.recent[r2 * nP + r1] > 0.025;
              for (const big of [r1, r2]) {
                if (sim.harmOn[big] > 0.03 && !(sim.eliminated && sim.eliminated[big])) {
                  if (big === r1 && r1Lead >= 1.35 && r2HitR1) continue; // joining #2 vs runaway #1 is fine
                  raw -= 0.70 * Math.min(1.0, sim.harmOn[big] * 10.0);
                }
              }
            }
          }

          const cap = cfg.MAX_KARMA_ADJ;
          adj += cap * Math.tanh(raw / Math.max(0.5, cap));
        }

        // Step 5: Conditional tit-for-tat runaway leader chipping & truce
        if (flags.STEP5_LEADER_COAL) {
          const coal = evalCoalitionMode(S, p, snap, ctx, opts, cfg);
          if (coal.mode === 'ACTIVE' || coal.mode === 'OFFER') {
            const rl = coal.leader;
            const chipMult = coal.mode === 'ACTIVE' ? cfg.COAL_CHIP_BONUS : cfg.OFFER_CHIP_BONUS;
            const truceMult = coal.mode === 'ACTIVE' ? cfg.TRUCE_PROTECT_W : (cfg.TRUCE_PROTECT_W * 0.65);

            // Reward chipping, breaking, or slow-rolling the runaway leader
            const hL = sim.harmOn[rl];
            const srL = sim.slowRollsOn ? sim.slowRollsOn[rl] : 0;
            if (hL > 0 || srL > 0) {
              const eff = Math.min(1.2, hL * 10.0 + (sim.brokeContOn[rl] ? 0.6 : 0) + srL * 0.22);
              adj += chipMult * eff;
            }
            // Truce: penalize breaking peaceful/cooperating non-leaders' bonuses while leader runs away
            for (const r of snap.alive) {
              if (r === p || r === rl || coal.attackedMe[r]) continue;
              if (sim.eliminated && sim.eliminated[r]) continue;
              const isPartner = coal.partners.includes(r);
              if (sim.brokeContOn[r]) {
                adj -= truceMult * (isPartner ? 1.25 : 0.75);
              } else if (sim.harmOn[r] > 0.04 && isPartner) {
                adj -= truceMult * 0.45;
              }
            }
          }
        }

        return adj;
      },

      onPlanChosen(S, p, plan, sim, ctx, opts) {
        const flags = getFlags();
        const cfg = getCfg();
        if (!flags.STEP5_LEADER_COAL || !sim) return;
        const snap = analyzeBoard(S, p, ctx, opts, cfg);
        const coal = evalCoalitionMode(S, p, snap, ctx, opts, cfg);
        if (coal.mode === 'OFFER' && coal.leader >= 0) {
          const rl = coal.leader;
          const chippedLeader = (sim.harmOn && sim.harmOn[rl] > 0.01) || (sim.slowRollsOn && sim.slowRollsOn[rl] > 0);
          if (chippedLeader) {
            const st = getCoalState(ctx, p, opts.roundIdx || 0);
            st.offeredRound = opts.roundIdx || 0;
            st.offeredLeader = rl;
          }
        }
      },

      allowFollowUp(S, p, f, w, ctx, opts) {
        const flags = getFlags();
        const cfg = getCfg();
        const ow = S.o[w];
        if (ow < 0 || ow === p || !opts.ledger) return true;
        // Don't randomly poke a coalition partner in Phase 4B after honoring truce!
        if (flags.STEP5_LEADER_COAL) {
          const snap = analyzeBoard(S, p, ctx, opts, cfg);
          if (snap.alive.length >= 3) {
            const coal = evalCoalitionMode(S, p, snap, ctx, opts, cfg);
            if ((coal.mode === 'ACTIVE' || coal.mode === 'OFFER') && ow !== coal.leader && !coal.attackedMe[ow]) {
              if (S.cap && snap.heldBon[ow] > 0) return false;
            }
          }
        }
        return true;
      }
    };
  }

  // ==================== 4 SEER-3-CALIBER DIPLOMACY TEST OPPONENTS (STEP 6) ====================
  // Built directly on Seer 3's exact engine so diplomacy effects are measured cleanly with zero skill gap!

  const BASE_PERSONA_FLAGS = () => ({ STEP2_KARMA_PLAN: false, STEP3_EXPECT_REV: false, STEP4_SLOW_ROLL: false, STEP5_LEADER_COAL: false });
  const BASE_PERSONA_CFG = () => DIP_CFG;

  // 1. Seer 3 Grudge (Level 1): goes hard after whoever hit it; polite to peaceful neighbors
  const GRUDGE_HOOKS = {
    addPlans(S, p, pool, plans, h, ctx, opts) {
      addDiplomaticCandidates(S, p, pool, plans, h, ctx, opts, BASE_PERSONA_FLAGS, BASE_PERSONA_CFG, 'grudge');
    },
    scorePlanAdj(S, p, plan, sim, baseVal, ctx, opts) {
      const L = opts.ledger;
      if (!L || !sim || !sim.harmOn) return 0;
      const snap = analyzeBoard(S, p, ctx, opts, DIP_CFG);
      if (snap.alive.length <= 2) return 0;
      const nP = snap.nP;
      let raw = 0;
      for (const q of snap.alive) {
        if (q === p) continue;
        const h = sim.harmOn[q];
        if (h <= 0) continue;
        const debt = 0.65 * FFA.karmaDirectRecent(L, p, q) + 0.35 * FFA.karmaDirectPerm(L, p, q) + 0.40 * L.lastTurn[q * nP + p];
        if (debt > 0.02 || L.recentBreaks[q * nP + p] >= 0.8) {
          const vend = (debt > 0.12 || L.recentBreaks[q * nP + p] >= 0.85) ? 2.0 : 1.0;
          raw += vend * (debt * 42.0 + 1.8) * Math.min(1.0, h * 11.0 + (sim.brokeContOn[q] ? 0.5 : 0));
        } else if (!sim.eliminated[q] && debt <= 0.005) {
          raw -= 2.2 * Math.min(1.0, h * 9.0) + (sim.brokeContOn[q] ? 1.8 : 0);
        }
      }
      return 8.0 * Math.tanh(raw / 8.0);
    }
  };

  // 2. Seer 3 Bully (Predator): picks on whoever doesn't hit back; backs off from fighters
  const BULLY_HOOKS = {
    addPlans(S, p, pool, plans, h, ctx, opts) {
      addDiplomaticCandidates(S, p, pool, plans, h, ctx, opts, BASE_PERSONA_FLAGS, BASE_PERSONA_CFG, 'bully');
    },
    scorePlanAdj(S, p, plan, sim, baseVal, ctx, opts) {
      const L = opts.ledger;
      if (!L || !sim || !sim.harmOn) return 0;
      const snap = analyzeBoard(S, p, ctx, opts, DIP_CFG);
      if (snap.alive.length <= 2) return 0;
      const nP = snap.nP;
      let raw = 0;
      for (const q of snap.alive) {
        if (q === p) continue;
        const h = sim.harmOn[q];
        if (h <= 0) continue;
        const myHits = L.perm[p * nP + q];
        const qRetal = L.perm[q * nP + p];
        const qRecRetal = L.recent[q * nP + p];
        const qLastRetal = L.lastTurn[q * nP + p];
        const dRec = FFA.karmaDirectRecent(L, p, q);

        // If q hits back -> back off!
        if (!sim.eliminated[q] && (qLastRetal > 0.018 || qRecRetal > 0.028 || dRec > 0.02)) {
          raw -= Math.min(5.5, (qRecRetal + qLastRetal) * 50.0 + 1.8) * Math.min(1.0, h * 10.0);
          continue;
        }
        // Soft mark check: we hit q (or others hit q) and q didn't hit back!
        const unretal = Math.max(0, myHits - qRetal * 2.0);
        const resp = observedResponsiveness(L, nP, q);
        const softness = unretal * 40.0 + Math.max(0, 0.85 - resp) * 4.5 + (snap.heldBon[q] >= 2 ? 1.2 : 0);
        if (softness > 0.4) {
          raw += Math.min(6.5, softness) * Math.min(1.0, h * 10.0 + (sim.brokeContOn[q] ? 0.45 : 0));
        }
      }
      return 7.5 * Math.tanh(raw / 7.5);
    }
  };

  // 3. Seer 3 Table (Level 2): rewards rival-fighters & coalition partners, punishes free riders & leaders
  const TABLE_HOOKS = {
    addPlans(S, p, pool, plans, h, ctx, opts) {
      addDiplomaticCandidates(S, p, pool, plans, h, ctx, opts, BASE_PERSONA_FLAGS, BASE_PERSONA_CFG, 'table');
    },
    scorePlanAdj(S, p, plan, sim, baseVal, ctx, opts) {
      const L = opts.ledger;
      if (!L || !sim || !sim.harmOn) return 0;
      const snap = analyzeBoard(S, p, ctx, opts, DIP_CFG);
      if (snap.alive.length <= 2) return 0;
      const nP = snap.nP;
      const coal = evalCoalitionMode(S, p, snap, ctx, opts, DIP_CFG);
      let raw = 0;
      for (const q of snap.alive) {
        if (q === p) continue;
        const h = sim.harmOn[q];
        const sr = sim.slowRollsOn ? sim.slowRollsOn[q] : 0;
        if (h <= 0 && sr <= 0) continue;
        const dRec = FFA.karmaDirectRecent(L, p, q);
        const sh = 0.7 * FFA.karmaSecondHand(L, p, q, snap.alive, false)
                 + 0.3 * FFA.karmaSecondHand(L, p, q, snap.alive, true);

        // Direct + strong second-hand karma
        raw += (dRec * 18.0 - sh * 26.0) * Math.min(1.0, h * 10.0);

        // Runaway leader coalition & free-rider punishment
        if (coal.leader >= 0) {
          if (q === coal.leader) {
            raw += (coal.mode === 'ACTIVE' ? 4.8 : 2.8) * Math.min(1.2, h * 10.0 + sr * 0.25 + (sim.brokeContOn[q] ? 0.6 : 0));
          } else if (!coal.attackedMe[q] && !sim.eliminated[q]) {
            const qHelps = coal.partners.includes(q);
            if (qHelps && sim.brokeContOn[q]) raw -= 5.0;
            else if (qHelps) raw -= 2.2 * Math.min(1.0, h * 10.0);
            else if (L.turnsActed[q] >= 3 && L.recent[q * nP + coal.leader] < 0.01 && snap.heldBon[q] >= 2) {
              // Free rider sitting on a bonus while leader runs away!
              raw += 2.5 * Math.min(1.0, h * 10.0 + (sim.brokeContOn[q] ? 0.5 : 0));
            }
          }
        } else if (snap.alive.length === 3 && snap.leadShare < 0.48) {
          const ally = snap.alive.find(r => r !== p && r !== q);
          if (ally !== undefined) {
            const allyOnQ = L.recent[ally * nP + q] + 0.05 * L.recentSlow[ally * nP + q];
            if (allyOnQ > 0.02 && FFA.karmaDirectRecent(L, p, ally) <= 0.02) {
              raw += Math.min(4.2, allyOnQ * 30.0) * Math.min(1.0, h * 12.0 + sr * 0.25);
            }
          }
        }
      }
      return 7.5 * Math.tanh(raw / 7.5);
    }
  };

  // 4. Seer 3 Snowballer (Fortress Americas/Australia): grabs SA/NA/Aus, stacks border walls patiently, then sweeps!
  const SNOWBALLER_HOOKS = {
    addPlans(S, p, pool, plans, h, ctx, opts) {
      const { cmeta, fronts, aliveCnt, bbBattle, isCap, minDeployForOdds } = h;
      if (aliveCnt <= 2 || pool <= 0) return;
      const owned = cmeta.filter(c => c.owner === p && (isSA(c.ct) || isNA(c.ct) || isAus(c.ct)));
      if (!owned.length) return;

      // Build balanced fortress border stack across all exterior gates of our held Americas/Australia!
      const myTerr = new Set();
      for (const cm of owned) for (const u of cm.ct.m) myTerr.add(u);
      const extGates = [];
      for (const u of myTerr) if (ctx.adj[u].some(w => !myTerr.has(w))) extGates.push(u);
      if (!extGates.length) return;

      // Find one low-aggro exterior 1-2 troop card capture (avoid breaking rivals' continents!)
      const oppContSet = new Set();
      for (const cm of cmeta) if (cm.owner >= 0 && cm.owner !== p) for (const u of cm.ct.m) oppContSet.add(u);

      let card = null, bestSc = -1e9;
      for (const f of fronts) {
        for (const w of ctx.adj[f]) {
          if (S.o[w] < 0 || S.o[w] === p || S.t[w] > 3) continue;
          const need = minDeployForOdds(S.t[f], S.t[w], isCap(w), 0.92, pool, bbBattle);
          if (need > Math.min(pool, 3)) continue;
          const sc = (oppContSet.has(w) ? -12 : 6) - S.t[w] * 3 - need + (extGates.includes(f) ? 2 : 0);
          if (sc > bestSc) { bestSc = sc; card = { f, w, need }; }
        }
      }

      // Distribute remaining pool evenly onto thinnest / most threatened exterior fortress gates
      const makeGateDeploys = (remPool, seedDeploys) => {
        const alloc = new Map();
        for (const [sp, am] of seedDeploys) alloc.set(sp, (alloc.get(sp) || 0) + am);
        let left = remPool;
        while (left > 0) {
          let pick = extGates[0], bestNeed = -1e9;
          for (const g of extGates) {
            let maxE = 0;
            for (const w of ctx.adj[g]) if (S.o[w] >= 0 && S.o[w] !== p && S.t[w] > maxE) maxE = S.t[w];
            const cur = S.t[g] + (alloc.get(g) || 0);
            const needSc = (maxE * 1.3 + 10) - cur;
            if (needSc > bestNeed) { bestNeed = needSc; pick = g; }
          }
          const chunk = Math.min(left, Math.max(1, Math.ceil(left / extGates.length)));
          alloc.set(pick, (alloc.get(pick) || 0) + chunk);
          left -= chunk;
        }
        return Array.from(alloc.entries()).filter(x => x[1] > 0);
      };

      plans.push({
        tag: 'SNOW_FORT_PASS',
        deploys: makeGateDeploys(pool, []),
        attacks: []
      });
      if (card) {
        const seed = card.need > 0 ? [[card.f, card.need]] : [];
        plans.push({
          tag: 'SNOW_FORT_CARD',
          deploys: makeGateDeploys(pool - card.need, seed),
          attacks: [[card.f, card.w, true]]
        });
      }
    },
    scorePlanAdj(S, p, plan, sim, baseVal, ctx, opts) {
      if (!sim || !sim.simWin) return 0;
      const snap = analyzeBoard(S, p, ctx, opts, DIP_CFG);
      if (snap.alive.length <= 2) return 0;
      const myShare = snap.troops[p] / Math.max(1, snap.totalTroops);
      // Once dominant (>44% share), drop patience and close out ruthlessly!
      if (myShare >= 0.44) return 0;

      const T = sim.simWin;
      let adj = 0;
      let holdsSA = false, holdsNA = false, holdsAus = false;
      const myFortTerr = new Set();
      for (const ct of ctx.conts) {
        if (!ct.m.length || !ct.bonus) continue;
        if (ct.m.every(x => T.o[x] === p)) {
          if (isSA(ct)) { holdsSA = true; for (const x of ct.m) myFortTerr.add(x); }
          else if (isNA(ct)) { holdsNA = true; for (const x of ct.m) myFortTerr.add(x); }
          else if (isAus(ct)) { holdsAus = true; for (const x of ct.m) myFortTerr.add(x); }
        }
      }
      if (holdsSA && holdsNA) adj += 5.5;
      else if (holdsNA) adj += 3.5;
      else if (holdsSA || holdsAus) adj += 2.4;

      // Reward keeping exterior fortress gates heavily stacked and avoiding unprovoked continent breaks!
      if (myFortTerr.size) {
        let minGate = 999, gateCnt = 0;
        for (const u of myFortTerr) {
          if (ctx.adj[u].some(w => !myFortTerr.has(w))) {
            gateCnt++;
            if (T.t[u] < minGate) minGate = T.t[u];
          }
        }
        if (gateCnt > 0) adj += Math.min(3.0, minGate * 0.14);
        // Low-profile patience: penalize breaking others' bonuses while quietly snowballing
        if (sim.brokeContOn) {
          for (let q = 0; q < snap.nP; q++) {
            if (q !== p && sim.brokeContOn[q] && !(sim.eliminated && sim.eliminated[q])) adj -= 3.2;
          }
        }
        if (plan.attacks.length > 2 && !plan.tag.startsWith('TAKE')) adj -= 1.8;
      }
      return adj;
    },
    skipFollowUp(S, p, chosenPlan, ctx, opts) {
      const snap = analyzeBoard(S, p, ctx, opts, DIP_CFG);
      if (snap.alive.length <= 2) return false;
      const myShare = snap.troops[p] / Math.max(1, snap.totalTroops);
      if (myShare >= 0.44) return false;
      return !!(chosenPlan && chosenPlan.tag && chosenPlan.tag.startsWith('SNOW_FORT'));
    }
  };

  // Register Seer 4 + the 4 Seer-3-grade Diplomacy Opponents!
  const DIP_HOOKS = makeDiplomatHooks(() => DIP_FLAGS, () => DIP_CFG);
  SEER3.makeVariant('seer4', 'Seer 4 (Diplomat)', 'Seer 4', DIP_HOOKS);
  // Seer 4's name while it was being built. Old setup codes and the tools still use it.
  SEER3.makeVariant('seer3dip', 'Seer 4 (Diplomat)', 'Seer 4', DIP_HOOKS);
  SEER3.makeVariant('s3_grudge', 'Seer 3 Grudge (L1)', 'S3-Grudge', GRUDGE_HOOKS);
  SEER3.makeVariant('s3_bully', 'Seer 3 Bully (Predator)', 'S3-Bully', BULLY_HOOKS);
  SEER3.makeVariant('s3_table', 'Seer 3 Table (L2)', 'S3-Table', TABLE_HOOKS);
  SEER3.makeVariant('s3_snowballer', 'Seer 3 Snowballer', 'S3-Snow', SNOWBALLER_HOOKS);

  return {
    DIP_FLAGS,
    DIP_CFG,
    makeDiplomatHooks,
    analyzeBoard,
    evalCoalitionMode,
    observedResponsiveness
  };
});
