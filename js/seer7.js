// ================= Seer 7: First-Principles Diplomatic Worldview Bot =================
// Built cleanly on top of Seer 3's exact tactical search + FINISHER.surePlan, driven by
// a unified social worldview rather than isolated special-case rules:
//   "Every player keeps a running sense of how each other player's behavior affects their
//    own chance of winning — and separately whether that player understands diplomatic
//    play — and treats them accordingly."
//
// Core components (100% map-agnostic, strictly fair-play: public board + opts.ledger + own hand):
//   1. Two-axis Relational Worldview per seat (personal to each seat via WeakMap(ctx)):
//        - goodwill[q] in [-1, +1]: intent-adjusted direct harm, encroachment, table contribution, deal keeping
//        - savvy[q]    in [ 0,  1]: diplomatic fluency (probes, backing off, joining coalitions, respecting
//                                   bonuses, card-block discipline, truthful emotes)
//   2. First-Principles Intent & Encroachment Detection:
//        - Distinguishes forced card-takes (boxed in, no alt -> 80% discounted) from unprovoked breaks
//        - Detects border encroachment (rival holds another bonus & parks a large stack inside our majority continent)
//   3. Proportional Escalation Ladder (L0 Peaceful -> L1 Warn -> L2 Escalate -> L3 War) with immediate de-escalation
//   4. Cost-Budgeted Signal Planner: prefers surgical blitz over slow-roll when a clean small stack exists,
//      uses calibrated 2 / 4 / 8 escalating slow-rolls on giant walls, giving opponents room to respond
//   5. Conditional Coalition & Impatience Engine: targets runaway leaders, chronic free-riders, 3-way novices
//      (partnering with the savvy rival even after a probe!), or weakest player when board freezes
//   6. Dual Bonus Guarding: balanced border walls vs uncertain neighbors, single retaliation stack behind 1s vs allies
//   7. Cooperative Card Blocking: blocks trapped targets ONLY with a savvy partner, card-trades via attack_me,
//      and deals with leaks who feed the blocked target
//   8. Truthful Risk: GD Emote & Alliance Protocol (backed 100% by real moves) + live UI diagnostics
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
    root.SEER7 = factory(root.FFA, root.FFA_BOTS, root.SEER3, root.SEER3_DIP, root.FINISHER);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (FFA, BOTS, SEER3, SEER3_DIP, FIN) {
  'use strict';

  const { isEnemyBorder, bbStats, optimalBlitzCommit } = BOTS;
  const { analyzeBoard } = SEER3_DIP;

  // Default balanced Grandmaster temperament (can be parameterized for diplomatic peer tests!)
  const DEFAULT_TEMPER = {
    name: 'Balanced GM',
    initGoodwill: 0.25,      // starts friendly with everyone
    initSavvy: 0.50,         // neutral prior until tested
    warnSensitivity: 1.0,    // how quickly encroachment/breaks trigger L1 warning
    escalateRate: 1.0,       // how fast L1 -> L2 -> L3 escalates if ignored
    forgiveRate: 1.0,        // how fast goodwill recovers when peace holds
    impatienceStart: 8,      // frozen rounds before impatience begins rising
    impatienceFull: 20,      // frozen rounds for full boat-rocking urgency
    passengerPatience: 4,    // passive turns before losing patience with a 1-stack free-rider
    coalOfferBudget: 2,      // cheap initial coalition probe (rolls / troops)
    coalJoinBudget: 5,       // follow-up buildup when others join
    coalCooldown: 4,         // rounds before re-offering after an ignored probe
    wallGuardBias: 1.0,      // willingness to split-guard multi-gate bonuses vs untrusted neighbors
    cardBlockEnable: true,   // cooperative card blocking with savvy partners
    emotesEnable: true       // truthful Risk GD emote & alliance bus
  };

  // Per-(ctx, seat) personal diplomatic memory — strictly isolated per seat!
  const WORLD_CACHE = new WeakMap();
  function getWorld(ctx, seat, nP, round, temper) {
    let bySeat = WORLD_CACHE.get(ctx);
    if (!bySeat) { bySeat = new Array(8); WORLD_CACHE.set(ctx, bySeat); }
    let w = bySeat[seat];
    if (!w || round < w.lastRound || w.nP !== nP) {
      w = {
        nP,
        seat,
        lastRound: -1,
        goodwill: new Float64Array(nP).fill(temper.initGoodwill),
        savvy: new Float64Array(nP).fill(temper.initSavvy),
        escLevel: new Int8Array(nP),           // 0=peace, 1=warned, 2=escalated, 3=war
        warnRound: new Int16Array(nP).fill(-99),
        warnReason: new Array(nP).fill(''),
        encroachTurns: new Int16Array(nP),
        prevEncroach: new Uint8Array(nP),
        peaceTurns: new Int16Array(nP),        // consecutive peaceful turns while bordering us
        prevAttackedMe: new Float64Array(nP),  // snapshot of L.perm[q->p] last turn
        prevWarnedQ: new Uint8Array(nP),       // did we warn q on our last turn?
        lastEmoteRound: new Int16Array(nP + 1).fill(-99), // throttle emotes to human pace
        lastEmoteType: new Array(nP + 1).fill(''),
        coalState: {
          mode: 'NONE',                        // NONE | OFFER | ACTIVE | ABANDONED
          target: -1,
          reason: '',
          partner: -1,
          probedRound: -99,
          probedTarget: -1,
          responders: []
        },
        blockState: {
          active: false,
          target: -1,
          partner: -1,
          leaker: -1
        },
        impatience: 0,
        lastSnap: null,                        // exposed for UI & test inspection
        diag: { turns: 0, dipIntents: 0, dipExecuted: 0, dipRefused: 0, warnings: 0, retreatsSeen: 0, coalOffers: 0, coalJoins: 0, coalDrops: 0, blockMoves: 0, leakResponses: 0, emotesSent: 0 }
      };
      bySeat[seat] = w;
    }
    return w;
  }

  function sendEmoteThrottled(w, L, round, p, to, type, target, minGap) {
    if (!L) return false;
    const slot = (to >= 0 && to < w.nP) ? to : w.nP;
    const gap = round - w.lastEmoteRound[slot];
    if (w.lastEmoteType[slot] === type && gap < (minGap || 3)) return false;
    if (gap < 1 && w.lastEmoteType[slot] === type) return false;
    const ok = FFA.emitEmote(L, round, p, to, type, target);
    if (ok) {
      w.lastEmoteRound[slot] = round;
      w.lastEmoteType[slot] = type;
      w.diag.emotesSent++;
    }
    return ok;
  }

  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }

  // ==================== FIRST-PRINCIPLES BOARD & SOCIAL DETECTORS ====================

  // Detect border encroachment by rival q into a continent where ego p holds >= 50% (and q already holds another bonus or <= 25% of this continent)
  function detectEncroachments(S, p, snap, ctx) {
    const nP = snap.nP;
    const out = new Array(nP).fill(null);
    for (let ci = 0; ci < ctx.conts.length; ci++) {
      const ct = ctx.conts[ci];
      if (!ct.m.length || !ct.bonus) continue;
      const sz = ct.m.length;
      let myCnt = 0, myTrIn = 0;
      const oppCnt = new Int16Array(nP);
      const oppMaxSpot = new Int16Array(nP).fill(-1);
      const oppMaxTr = new Int32Array(nP);
      for (const u of ct.m) {
        const o = S.o[u];
        if (o === p) { myCnt++; myTrIn += S.t[u]; }
        else if (o >= 0 && o < nP) {
          oppCnt[o]++;
          if (S.t[u] > oppMaxTr[o]) { oppMaxTr[o] = S.t[u]; oppMaxSpot[o] = u; }
        }
      }
      // Ego must have a clear claim (>=50% of territories, and at least 2 territories, not already owned)
      if (myCnt === sz || myCnt < Math.ceil(sz * 0.5) || myCnt < 2) continue;
      for (let q = 0; q < nP; q++) {
        if (q === p || oppCnt[q] === 0) continue;
        // Encroachment = q sits on 1-2 spots (<=35% of cont) with a significant stack (>=12 or >=22% of q's army)
        // especially when q ALREADY holds another bonus (like Africa holding Brazil!) or has no real claim here
        const bigStack = oppMaxTr[q] >= Math.max(10, Math.floor(snap.troops[q] * 0.22));
        const minorPresence = oppCnt[q] <= Math.max(1, Math.floor(sz * 0.35));
        const holdsElsewhere = snap.heldBon[q] > 0;
        const blocksOnlyUs = (myCnt + oppCnt[q] === sz);
        if (bigStack && minorPresence && (holdsElsewhere || blocksOnlyUs)) {
          const severity = (holdsElsewhere ? 1.0 : 0.7) * (blocksOnlyUs ? 1.25 : 0.9) * Math.min(1.5, (ct.bonus + 1) / 3);
          if (!out[q] || severity > out[q].severity) {
            out[q] = { contIdx: ci, contName: ct.name || ('C' + ci), bonus: ct.bonus, spot: oppMaxSpot[q], stack: oppMaxTr[q], blocksOnlyUs, holdsElsewhere, severity };
          }
        }
      }
    }
    return out;
  }

  // Detect whether player q borders any continent fully owned by ego p
  function bordersMyBonus(S, p, q, ctx) {
    for (const ct of ctx.conts) {
      if (!ct.m.length || !ct.bonus) continue;
      if (!ct.m.every(u => S.o[u] === p)) continue;
      for (const u of ct.m) {
        for (const nb of ctx.adj[u]) if (S.o[nb] === q) return ct.bonus;
      }
    }
    return 0;
  }

  // Detect whether ego p borders any continent fully owned by q
  function iBorderTheirBonus(S, p, q, ctx) {
    for (const ct of ctx.conts) {
      if (!ct.m.length || !ct.bonus) continue;
      if (!ct.m.every(u => S.o[u] === q)) continue;
      for (const u of ct.m) {
        for (const nb of ctx.adj[u]) if (S.o[nb] === p) return ct.bonus;
      }
    }
    return 0;
  }

  // Find a blockable player v (small/pocketed territory footprint, <=2 exit gates or already boxed in)
  function detectCardBlockOpportunity(S, p, snap, w, ctx, opts) {
    const res = { active: false, target: -1, partner: -1, leaker: -1, gates: [] };
    if (snap.alive.length < 3) return res;
    const L = opts.ledger, sc = L && L.social ? L.social : null;
    const emotes = FFA.recentEmotes(L, opts.roundIdx || 0, 3);
    const nP = snap.nP;

    // Look for an opponent v whose exit boundary touches <= 3 external territories and isn't already huge across the whole map
    let bestCand = null, bestSc = -1e9;
    for (const v of snap.alive) {
      if (v === p || snap.terrs[v] > 6) continue;
      const extSet = new Set();
      const myGates = [];
      const extOwners = new Set();
      let cheapExits = 0;
      for (const u of ctx.live) {
        if (S.o[u] !== v) continue;
        for (const nb of ctx.adj[u]) {
          const on = S.o[nb];
          if (on >= 0 && on !== v) {
            extSet.add(nb);
            extOwners.add(on);
            if (on === p && !myGates.includes(nb)) myGates.push(nb);
            if (S.t[nb] <= 3) cheapExits++;
          }
        }
      }
      if (!myGates.length || extSet.size > 4) continue;
      const alreadyBoxed = FFA.isPlayerBoxedIn(S, v, ctx);
      const someoneSignaledCards = emotes.some(e => e.type === 'cards' && e.target === v && e.from !== p);
      // Need a savvy partner (another alive player who shares the border OR signaled cards OR is in a 3-way with high savvy)
      let bestPartner = -1, bestPSc = -1;
      for (const q of snap.alive) {
        if (q === p || q === v) continue;
        const signaled = emotes.some(e => (e.type === 'cards' && e.target === v || e.type === 'attack_me') && e.from === q);
        const fedV = sc ? sc.fedBlocked[q * nP + v] : 0;
        const ps = w.savvy[q] + (signaled ? 0.35 : 0) + (extOwners.has(q) ? 0.15 : 0) - fedV * 0.6;
        if (ps > bestPSc && (w.savvy[q] >= 0.52 || signaled) && fedV < 0.5) {
          bestPSc = ps; bestPartner = q;
        }
      }
      if (bestPartner < 0) continue;
      // Check if a 3rd player is leaking cards to v!
      let leaker = -1, maxLeak = 0.6;
      if (sc) {
        for (const q of snap.alive) {
          if (q === p || q === v || q === bestPartner) continue;
          const fed = sc.fedBlocked[q * nP + v];
          if (fed > maxLeak) { maxLeak = fed; leaker = q; }
        }
      }
      if (alreadyBoxed || cheapExits <= 2 || someoneSignaledCards || leaker >= 0) {
        const scVal = (alreadyBoxed ? 4 : 1) + (someoneSignaledCards ? 3 : 0) + (leaker >= 0 ? 3 : 0) + bestPSc * 3 - extSet.size;
        if (scVal > bestSc) {
          bestSc = scVal;
          bestCand = { active: true, target: v, partner: bestPartner, leaker, gates: myGates, alreadyBoxed };
        }
      }
    }
    return bestCand || res;
  }

  // ==================== UPDATE WORLDVIEW AT TURN START ====================
  function updateWorldview(S, p, ctx, opts, temper) {
    const nP = opts.nPlayers || 6;
    const round = opts.roundIdx || 0;
    const L = opts.ledger || null;
    const sc = L && L.social ? L.social : null;
    const w = getWorld(ctx, p, nP, round, temper);
    if (w.lastRound === round) return w;
    w.lastRound = round;
    w.diag.turns++;

    const snap = analyzeBoard(S, p, ctx, opts, { LEAD_SHARE_TRIG: 0.36, LEAD_INC_MULT: 1.45 });
    const encroach = detectEncroachments(S, p, snap, ctx);
    const emotes = FFA.recentEmotes(L, round, 3);

    // 1. Update Impatience (Section 5.6: game-advancement pressure on frozen boards)
    const frozen = sc ? sc.frozenRounds : 0;
    w.impatience = clamp((frozen - temper.impatienceStart) / Math.max(1, temper.impatienceFull - temper.impatienceStart), 0, 1);

    // 2. Check if anyone else is fighting (so we know whether passive players are free-riding!)
    let tableFighting = 0;
    if (L) {
      for (const q of snap.alive) {
        for (const r of snap.alive) if (q !== r) tableFighting += L.lastTurn[q * nP + r];
      }
    }

    // 3. Update per-player Goodwill (Axis 1), Savvy (Axis 2), and Escalation Ladder
    for (const q of snap.alive) {
      if (q === p) continue;
      const idxQP = q * nP + p;
      const idxPQ = p * nP + q;
      const rawLast = L ? L.lastTurn[idxQP] : 0;
      const slowLast = L ? L.lastTurnSlow[idxQP] : 0;
      const brkRec = L ? L.recentBreaks[idxQP] : 0;
      const unprov = sc ? sc.unprovoked[idxQP] : rawLast;
      const forced = sc ? sc.forced[idxQP] : 0;
      const unprovBrk = sc ? sc.unprovokedBreaks[idxQP] : brkRec;
      const forcedBrk = sc ? sc.forcedBreaks[idxQP] : 0;
      const passStreak = sc ? sc.passiveStreak[q] : 0;
      const enc = encroach[q];

      // A. Did q back off after we warned them?
      const backedOffEnc = (w.prevEncroach[q] && !enc);
      const backedOffAtk = (w.prevWarnedQ[q] && rawLast < 0.012 && slowLast === 0 && !enc);
      if (backedOffEnc || backedOffAtk) {
        w.diag.retreatsSeen++;
        w.escLevel[q] = 0;
        w.warnReason[q] = '';
        w.savvy[q] = clamp(w.savvy[q] + 0.22, 0.05, 0.98);
        w.goodwill[q] = clamp(w.goodwill[q] + 0.22 * temper.forgiveRate, -1, 1);
      }

      // B. Intent-adjusted direct harm (Section 5.1: forced card vs unprovoked break!)
      // Check if q sent an attack_me-authorized card take
      const iOfferedCardTrade = emotes.some(e => e.from === p && (e.to === q || e.to < 0) && e.type === 'attack_me');
      let harmSignal = 0;
      if (rawLast > 0.001) {
        // Distinguish calibrated small slow-roll probe (1-4 rolls, no break) from hostile assault!
        const isSmallProbe = (slowLast >= 1 && slowLast <= 4 && brkRec < 0.5 && rawLast < 0.06);
        if (isSmallProbe && snap.alive.length === 3) {
          // Section 5.4: Sterling slow-rolled us in a 3-way! That's a DIPLOMATIC SIGNAL, not blind malice!
          harmSignal = rawLast * 0.35; // minimal grudge
          w.savvy[q] = clamp(w.savvy[q] + 0.24, 0.05, 0.98);
        } else if (iOfferedCardTrade && unprovBrk < 0.5 && rawLast < 0.03) {
          // Authorized card trade during a card block -> zero harm!
          harmSignal = 0;
          w.savvy[q] = clamp(w.savvy[q] + 0.12, 0.05, 0.98);
        } else if (forced > 0 && unprov < 0.005 && unprovBrk < 0.5) {
          // Section 5.1 / Scenario 7: Boxed-in player took our 1 because it was their ONLY way out -> 80% discounted!
          harmSignal = forced * 0.18;
        } else {
          // Genuine unprovoked harm or bonus break!
          harmSignal = unprov * 1.35 + unprovBrk * 0.32 + forcedBrk * 0.10;
          if (unprovBrk >= 0.8) {
            // Unprovoked bonus break when easier card existed -> sharp drop in goodwill & savvy (unless we owed them!)
            const iOwedThem = L ? (L.recent[idxPQ] > L.recent[idxQP] * 1.1) : false;
            if (!iOwedThem) {
              w.goodwill[q] = clamp(w.goodwill[q] - 0.38 * temper.warnSensitivity, -1, 1);
              w.savvy[q] = clamp(w.savvy[q] - 0.12, 0.05, 0.98);
            }
          }
        }
        w.goodwill[q] = clamp(w.goodwill[q] - harmSignal * 2.2 * temper.warnSensitivity, -1, 1);
        w.peaceTurns[q] = 0;
      } else {
        // Peaceful turn toward us!
        const adjBon = bordersMyBonus(S, p, q, ctx);
        if (adjBon > 0) {
          w.peaceTurns[q]++;
          w.goodwill[q] = clamp(w.goodwill[q] + 0.06 * temper.forgiveRate, -1, 1);
          if (w.peaceTurns[q] >= 2) w.savvy[q] = clamp(w.savvy[q] + 0.04, 0.05, 0.98);
        } else {
          w.goodwill[q] = clamp(w.goodwill[q] + 0.025 * temper.forgiveRate, -1, 1);
        }
        // De-escalate if peaceful and no active encroachment
        if (!enc && w.escLevel[q] > 0 && (round - w.warnRound[q]) >= 1) {
          w.escLevel[q] = Math.max(0, w.escLevel[q] - 1);
        }
      }

      // C. Border Encroachment pressure (Scenario 1 & 2: derived from first principles!)
      if (enc) {
        w.encroachTurns[q]++;
        w.goodwill[q] = clamp(w.goodwill[q] - 0.14 * enc.severity * temper.warnSensitivity, -1, 1);
        if (w.prevWarnedQ[q]) {
          // Ignored our warning and stayed parked! Escalate & mark less responsive
          w.escLevel[q] = Math.min(3, Math.max(w.escLevel[q] + 1, 2));
          w.savvy[q] = clamp(w.savvy[q] - 0.10, 0.05, 0.98);
          w.warnReason[q] = 'encroach';
        } else if (w.escLevel[q] === 0) {
          w.escLevel[q] = 1;
          w.warnReason[q] = 'encroach';
        }
      } else {
        w.encroachTurns[q] = 0;
      }

      // D. Escalate on unprovoked bonus break or repeated hits
      if (unprovBrk >= 0.75 || (rawLast >= 0.045 && !(forced > 0 && unprov < 0.005))) {
        const isSmall3pProbe = (slowLast >= 1 && slowLast <= 4 && brkRec < 0.5 && snap.alive.length === 3);
        if (!isSmall3pProbe) {
          const nextL = w.prevWarnedQ[q] ? Math.min(3, w.escLevel[q] + 1) : (unprovBrk >= 0.75 ? 2 : 1);
          w.escLevel[q] = Math.max(w.escLevel[q], nextL);
          w.warnReason[q] = unprovBrk >= 0.75 ? 'break' : 'hit';
        }
      }

      // E. Table Contribution & Free-Rider Penalty (Section 5.5!)
      if (L) {
        const rivalWork = FFA.karmaRivalWork(L, p, q, snap.alive, false);
        if (rivalWork > 0.03) {
          w.goodwill[q] = clamp(w.goodwill[q] + Math.min(0.14, rivalWork * 1.1), -1, 1);
          // Credit someone who steps up to break a frozen board or chip a leader!
          if (w.impatience >= 0.3 || (snap.runawayLeader >= 0 && L.recent[q * nP + snap.runawayLeader] >= 0.02)) {
            w.savvy[q] = clamp(w.savvy[q] + 0.08, 0.05, 0.98);
          }
        }
      }
      // Chronic passenger / one-stacker sitting still while others fight (Scenario 9!)
      if (passStreak >= temper.passengerPatience && snap.troops[q] >= 12 && (tableFighting > 0.02 || snap.alive.length >= 3)) {
        const excess = Math.min(6, passStreak - temper.passengerPatience + 1);
        w.goodwill[q] = clamp(w.goodwill[q] - 0.09 * excess, -1, 1);
        // Sitting completely passive while someone else probed in a 3-way signals novice / non-collaborator!
        if (snap.alive.length === 3) w.savvy[q] = clamp(w.savvy[q] - 0.08, 0.05, 0.98);
      }

      // F. Card-block leak penalty (Scenario 10!)
      if (sc) {
        let totalFed = 0;
        for (const v of snap.alive) if (v !== p && v !== q) totalFed += sc.fedBlocked[q * nP + v];
        if (totalFed >= 0.6) {
          w.savvy[q] = clamp(w.savvy[q] - 0.16 * Math.min(2, totalFed), 0.05, 0.98);
          w.goodwill[q] = clamp(w.goodwill[q] - 0.10, -1, 1);
        }
      }

      // G. Truthful Emote Signals (backed by moves, Section 5.10!)
      for (const e of emotes) {
        if (e.from !== q) continue;
        if (e.type === 'dab' || e.type === 'alliance_accept' || e.type === 'alliance_req') {
          w.savvy[q] = clamp(w.savvy[q] + 0.04, 0.05, 0.98);
        } else if (e.type === 'fist_bump' && rawLast < 0.01) {
          w.goodwill[q] = clamp(w.goodwill[q] + 0.05, -1, 1);
          w.savvy[q] = clamp(w.savvy[q] + 0.05, 0.05, 0.98);
        } else if ((e.type === 'attack_target' || e.type === 'cards' || e.type === 'victory') && e.target >= 0 && e.target !== p) {
          // Trust emote more if backed by actual attack/block!
          const backed = L && (L.recent[q * nP + e.target] >= 0.015 || L.recentSlow[q * nP + e.target] >= 0.8 || e.type === 'cards');
          if (backed) w.savvy[q] = clamp(w.savvy[q] + 0.07, 0.05, 0.98);
        }
      }

      w.prevEncroach[q] = enc ? 1 : 0;
      w.prevWarnedQ[q] = 0;
    }

    // 4. Evaluate Coalition Target & Conditional Tit-for-Tat State (Sections 5.3, 5.4, 5.5, 5.6, 5.7)
    const coal = evaluateCoalitionAgenda(S, p, snap, w, ctx, opts, temper, emotes);
    w.coalState = coal;

    // 5. Evaluate Cooperative Card Block (Section 5.9)
    w.blockState = temper.cardBlockEnable ? detectCardBlockOpportunity(S, p, snap, w, ctx, opts) : { active: false, target: -1, partner: -1, leaker: -1, gates: [] };

    // 6. Save clean public snapshot for UI inspection & test assertions!
    w.lastSnap = {
      round,
      frozenRounds: frozen,
      impatience: w.impatience,
      runawayLeader: snap.runawayLeader,
      goodwill: Array.from(w.goodwill),
      savvy: Array.from(w.savvy),
      escLevel: Array.from(w.escLevel),
      warnReason: w.warnReason.slice(),
      encroach: encroach.map(e => e ? { cont: e.contName, spot: e.spot, stack: e.stack, bonus: e.bonus } : null),
      coal: Object.assign({}, coal),
      block: Object.assign({}, w.blockState),
      chosenTag: '',
      chosenReason: ''
    };
    return w;
  }

  // Unified Coalition Target Selector (runaway leader -> 3-way novice -> chronic free-rider -> frozen game-advancer)
  function evaluateCoalitionAgenda(S, p, snap, w, ctx, opts, temper, emotes) {
    const L = opts.ledger || null;
    const sc = L && L.social ? L.social : null;
    const nP = snap.nP;
    const round = opts.roundIdx || 0;
    const prev = w.coalState;
    const none = { mode: 'NONE', target: -1, reason: '', partner: -1, probedRound: prev.probedRound, probedTarget: prev.probedTarget, responders: [] };
    if (snap.alive.length < 3 || !L) return none;

    let target = -1, reason = '', partner = -1;

    // Priority 1: Runaway Leader (Section 5.3)
    if (snap.runawayLeader >= 0 && snap.runawayLeader !== p) {
      target = snap.runawayLeader;
      reason = 'runaway_leader';
    }

    // Priority 2: 3-Player Endgame Partner & Target Selection (Section 5.4 — Savvy supersedes small grudge!)
    if (target < 0 && snap.alive.length === 3) {
      const opps = snap.alive.filter(q => q !== p);
      const qA = opps[0], qB = opps[1];
      // Check if either player probed us or the other rival recently, or is a passive novice!
      const pScore = q => {
        const passPen = sc ? Math.min(0.45, sc.passiveStreak[q] * 0.12) : 0;
        const probedUs = (L.lastTurnSlow[q * nP + p] >= 1 && L.lastTurnSlow[q * nP + p] <= 4) ? 0.25 : 0;
        const hitOther = L.recent[q * nP + (q === qA ? qB : qA)] >= 0.02 ? 0.22 : 0;
        return 0.65 * w.savvy[q] + 0.25 * (0.5 + 0.5 * w.goodwill[q]) + probedUs + hitOther - passPen;
      };
      const sA = pScore(qA), sB = pScore(qB);
      const diff = Math.abs(sA - sB);
      const anyProbeOrStandoff = diff >= 0.14 || w.impatience >= 0.25 || L.lastTurnSlow[qA * nP + p] > 0 || L.lastTurnSlow[qB * nP + p] > 0;
      if (anyProbeOrStandoff) {
        if (sA >= sB) { partner = qA; target = qB; }
        else { partner = qB; target = qA; }
        reason = 'three_way_partner';
      }
    }

    // Priority 3: Chronic Free-Rider / One-Stack Passenger (Section 5.5 / Scenario 9)
    if (target < 0 && sc) {
      let bestFR = -1, bestFRSc = 0;
      for (const q of snap.alive) {
        if (q === p) continue;
        const ps = sc.passiveStreak[q];
        const zr = L.seen ? L.seen.sty[q * 4 + 2] : 0;
        if ((ps >= temper.passengerPatience || (zr >= 0.50 && ps >= 2)) && snap.troops[q] >= 14) {
          const score = ps * 1.5 + snap.troops[q] * 0.08 + zr * 4;
          if (score > bestFRSc) { bestFRSc = score; bestFR = q; }
        }
      }
      if (bestFR >= 0) { target = bestFR; reason = 'free_rider'; }
    }

    // Priority 4: Frozen-Board Game-Advancer (Section 5.6 & 5.7 / Scenario 6 — target weakest or most isolated to shrink table!)
    if (target < 0 && w.impatience >= 0.45) {
      let bestT = -1, bestTSc = -1e9;
      for (const q of snap.alive) {
        if (q === p) continue;
        // Prefer targeting a weak player (to advance N -> N-1) OR a low-goodwill/low-savvy player
        const weakBonus = (1 - snap.troops[q] / Math.max(1, snap.totalTroops)) * 3.0;
        const scQ = weakBonus - w.goodwill[q] * 1.8 - w.savvy[q] * 0.8;
        if (scQ > bestTSc) { bestTSc = scQ; bestT = q; }
      }
      if (bestT >= 0) { target = bestT; reason = 'advance_game'; }
    }

    if (target < 0) return none;

    // Pick best savvy partner if not already chosen
    if (partner < 0) {
      let bp = -1, bps = -1;
      for (const q of snap.alive) {
        if (q === p || q === target) continue;
        const ps = w.savvy[q] + 0.3 * w.goodwill[q];
        if (ps > bps) { bps = ps; bp = q; }
      }
      partner = bp;
    }

    // Check who is ALREADY joining against `target`!
    const responders = [];
    for (const r of snap.alive) {
      if (r === p || r === target) continue;
      const hitT = L.recent[r * nP + target] >= 0.014 || L.recentSlow[r * nP + target] >= 0.7 || L.lastTurnSlow[r * nP + target] >= 1;
      const emJoin = emotes.some(e => e.from === r && ((e.type === 'attack_target' && e.target === target) || (e.type === 'thumbs_up' && prev.probedTarget === target)));
      if ((hitT || emJoin) && L.lastTurn[r * nP + p] < 0.03) {
        responders.push(r);
        w.savvy[r] = clamp(w.savvy[r] + 0.06, 0.05, 0.98);
      }
    }

    // Conditional Tit-for-Tat State Machine (Scenarios 3 & 4!)
    if (responders.length > 0) {
      return { mode: 'ACTIVE', target, reason, partner: responders[0], probedRound: prev.probedRound, probedTarget: prev.probedTarget, responders };
    }
    // Did we probe `target` last round and NOBODY joined? -> ABANDON (don't martyr yourself!)
    if (prev.probedTarget === target && prev.probedRound >= 0 && (round - prev.probedRound) >= 1 && (round - prev.probedRound) < temper.coalCooldown) {
      if (round - prev.probedRound === 1) {
        w.diag.coalDrops++;
        for (const r of snap.alive) if (r !== p && r !== target) w.savvy[r] = clamp(w.savvy[r] - 0.12, 0.05, 0.98);
      }
      return { mode: 'ABANDONED', target, reason, partner, probedRound: prev.probedRound, probedTarget: prev.probedTarget, responders: [] };
    }
    // Otherwise: OFFER ONCE cheaply!
    return { mode: 'OFFER', target, reason, partner, probedRound: prev.probedRound, probedTarget: prev.probedTarget, responders: [] };
  }

  // ==================== DIPLOMATIC TOOLBOX CANDIDATE GENERATORS ====================

  // Build cost-budgeted signal plans against `target` (Section 5.2: surgical blitz preferred over slow-roll when clean small stack exists!)
  function addSignalPlans(S, p, pool, plans, h, ctx, target, budgetTroops, tagPrefix, reason, optsExtra) {
    const { fronts, gates, defSpot, bbBattle, isCap, minDeployForOdds } = h;
    const extra = optsExtra || {};
    const prefSpot = extra.prefSpot !== undefined ? extra.prefSpot : -1;
    const allowBreakOnBlitz = extra.allowBreak !== undefined ? extra.allowBreak : true;
    const remSpot = (extra.remSpot !== undefined && extra.remSpot >= 0 && S.o[extra.remSpot] === p) ? extra.remSpot : defSpot;
    const dipKindBlitz = extra.dipKindBlitz || 'blitz_signal';
    const dipKindSlow = extra.dipKindSlow || 'slow_signal';

    // Option A: Best surgical blitz costing ~1..budgetTroops (better attacker's advantage than slow-rolling!)
    let bestBlitz = null, bestBSc = -1e9;
    for (const f of fronts) {
      for (const w of ctx.adj[f]) {
        if (S.o[w] !== target) continue;
        const d = S.t[w];
        // Don't blitz a massive wall if we're only sending a warning/probe (unless budget allows)
        if (d > Math.max(4, budgetTroops + 2)) continue;
        // Check if w breaks target's continent
        let brkBon = 0;
        for (const ct of ctx.conts) if (ct.bonus && ct.m.includes(w) && ct.m.every(u => S.o[u] === target)) brkBon += ct.bonus;
        // On a gentle L1 warning (e.g. encroachment), don't jump straight to breaking their whole continent if we can warn cleanly!
        if (!allowBreakOnBlitz && brkBon > 0) continue;
        const need = minDeployForOdds(S.t[f], d, isCap(w), 0.85, pool, bbBattle);
        if (need > pool) continue;
        const a = S.t[f] - 1 + need;
        const commit = optimalBlitzCommit(a, d, isCap(w), bbBattle);
        const st = bbStats(commit, d, isCap(w), bbBattle);
        const expLoss = commit - st.expA;
        if (expLoss > Math.max(3.5, budgetTroops * 1.1)) continue;
        const wEnemyAfter = ctx.adj[w].some(z => z !== f && S.o[z] >= 0 && S.o[z] !== p);
        const leaveMin = gates.has(f) || !wEnemyAfter;
        const sc = (w === prefSpot ? 20 : 0) + d * 1.6 + brkBon * 3.0 - expLoss * 2.5 + st.p * 6 - Math.abs(d - budgetTroops) * 0.6;
        if (sc > bestBSc) {
          bestBSc = sc;
          bestBlitz = { f, w, need, leaveMin, expLoss, d, brkBon };
        }
      }
    }
    if (bestBlitz) {
      const depsA = [];
      if (bestBlitz.need > 0) depsA.push([bestBlitz.f, bestBlitz.need]);
      const rem = pool - bestBlitz.need;
      if (rem > 0) {
        if (remSpot === bestBlitz.f && depsA.length) depsA[0][1] += rem;
        else depsA.push([remSpot, rem]);
      }
      plans.push({
        tag: tagPrefix + '_BLITZ',
        dipTarget: target,
        dipReason: reason,
        dipKind: dipKindBlitz,
        deploys: depsA,
        attacks: [[bestBlitz.f, bestBlitz.w, bestBlitz.leaveMin]]
      });
    }

    // Option B: Calibrated escalating slow-roll on a large adjacent stack of `target` (e.g. encroaching stack or 100-stack leader!)
    let bestSlow = null, bestSSc = -1e9;
    if (!extra.skipSlow) for (const f of fronts) {
      const avail = S.t[f] + pool;
      if (avail < 8) continue;
      for (const w of ctx.adj[f]) {
        if (S.o[w] !== target) continue;
        const d = S.t[w];
        if (d < 6) continue;
        // Strongly prefer hitting the exact encroaching spot when applicable, else largest wall of `target`
        const sc = (w === prefSpot ? 120 : 0) + Math.min(80, d) + Math.min(60, S.t[f]) * 0.5;
        if (sc > bestSSc) { bestSSc = sc; bestSlow = { f, w, d }; }
      }
    }
    if (bestSlow) {
      const rolls = Math.max(1, Math.min(10, Math.round(budgetTroops)));
      // Leave ample stack behind so we NEVER suicide on a warning/probe!
      const minKeep = Math.max(5, Math.floor((S.t[bestSlow.f] + pool) * (rolls <= 3 ? 0.78 : (rolls <= 6 ? 0.65 : 0.52))));
      const depsA = pool > 0 ? [[bestSlow.f, pool]] : [];
      plans.push({
        tag: tagPrefix + '_SLOW',
        dipTarget: target,
        dipReason: reason,
        dipKind: dipKindSlow,
        dipRolls: rolls,
        deploys: depsA,
        attacks: [[bestSlow.f, bestSlow.w, 'SLOW', rolls, minKeep]]
      });
    }
  }

  // Build Dual Bonus Guarding plans (Section 5.8: balanced border walls when facing untrusted/uncertain neighbors!)
  function addBorderWallPlans(S, p, pool, plans, h, ctx, w) {
    if (pool <= 0) return;
    const { gates } = h;
    if (!gates || gates.size < 2) return;
    // Only split-guard if we actually hold a continent with >=2 exposed gates facing untrusted/non-allied threats
    const gateArr = Array.from(gates).filter(g => S.o[g] === p);
    if (gateArr.length < 2) return;
    let totalThreat = 0;
    const threats = new Map();
    for (const g of gateArr) {
      let thr = 0;
      for (const nb of ctx.adj[g]) {
        const on = S.o[nb];
        if (on >= 0 && on !== p) {
          // Untrusted neighbor (low goodwill or low savvy) requires real border deterrence!
          const trust = clamp(0.5 + 0.5 * w.goodwill[on], 0, 1) * w.savvy[on];
          thr = Math.max(thr, S.t[nb] * (1.25 - 0.7 * trust));
        }
      }
      const gap = Math.max(1, thr - S.t[g] * 0.7 + 2);
      threats.set(g, gap);
      totalThreat += gap;
    }
    if (totalThreat <= 0) return;
    const deploys = [];
    let left = pool;
    const sorted = gateArr.slice().sort((a, b) => threats.get(b) - threats.get(a));
    for (let i = 0; i < sorted.length && left > 0; i++) {
      const g = sorted[i];
      const give = i === sorted.length - 1 ? left : Math.max(1, Math.min(left, Math.round(pool * (threats.get(g) / totalThreat))));
      if (give > 0) { deploys.push([g, give]); left -= give; }
    }
    // Pair border wall with either hold-peace OR a cheap non-provocative card take!
    plans.push({ tag: 'S7_WALL_HOLD', dipKind: 'wall_hold', deploys, attacks: [] });
    // Also pair with cheapest 1-troop non-bonus card take from a gate if safe
    let bestCard = null, bestCSc = -1e9;
    for (const g of gateArr) {
      for (const u of ctx.adj[g]) {
        const ou = S.o[u];
        if (ou < 0 || ou === p || S.t[u] > 2) continue;
        // Skip breaking peaceful neighbor's bonus
        let brk = false;
        for (const ct of ctx.conts) if (ct.bonus && ct.m.includes(u) && ct.m.every(x => S.o[x] === ou)) { brk = true; break; }
        if (brk) continue;
        const sc = -S.t[u] * 3 - w.goodwill[ou] * 2;
        if (sc > bestCSc && S.t[g] >= 4) { bestCSc = sc; bestCard = [g, u]; }
      }
    }
    if (bestCard) {
      plans.push({ tag: 'S7_WALL_CARD', dipKind: 'wall_card', deploys, attacks: [[bestCard[0], bestCard[1], true]] });
    }
  }

  // Build Cooperative Card-Block Hold / Partner Card-Trade / Leak-Fix plans (Section 5.9 / Scenario 10!)
  function addCardBlockPlans(S, p, pool, plans, h, ctx, w) {
    const bs = w.blockState;
    if (!bs || !bs.active || bs.target < 0) return;
    const { fronts } = h;
    // 1. Fortify blocking gates facing `bs.target` so `bs.target` stays locked out of cards!
    const gates = bs.gates.filter(g => S.o[g] === p);
    const weakestGate = gates.length ? gates.slice().sort((a, b) => S.t[a] - S.t[b])[0] : -1;
    if (weakestGate >= 0) {
      const depsHold = pool > 0 ? [[weakestGate, pool]] : [];
      // Look for a safe card take that does NOT touch `bs.target` (preferring partner's 1-troop border!)
      let safeCard = null, bestSc = -1e9;
      for (const f of fronts) {
        if (gates.includes(f) && S.t[f] <= 6) continue; // keep blocking gate strong!
        for (const u of ctx.adj[f]) {
          const ou = S.o[u];
          if (ou < 0 || ou === p || ou === bs.target) continue;
          if (S.t[u] > 2) continue;
          // Don't break partner's bonus!
          let brk = false;
          for (const ct of ctx.conts) if (ct.bonus && ct.m.includes(u) && ct.m.every(x => S.o[x] === ou)) { brk = true; break; }
          if (brk) continue;
          const sc = (ou === bs.partner ? 6 : 2) - S.t[u] * 2;
          if (sc > bestSc) { bestSc = sc; safeCard = [f, u]; }
        }
      }
      if (safeCard) {
        plans.push({ tag: 'S7_BLOCK_TRADE', dipKind: 'card_block', dipTarget: bs.target, deploys: depsHold, attacks: [[safeCard[0], safeCard[1], true]] });
      }
      plans.push({ tag: 'S7_BLOCK_HOLD', dipKind: 'card_block', dipTarget: bs.target, deploys: depsHold, attacks: [] });
    }
    // 2. If there is a LEAKER feeding `bs.target`, generate plans to warn / cut off / hit `bs.leaker` while keeping the gate reinforced!
    if (bs.leaker >= 0) {
      addSignalPlans(S, p, pool, plans, h, ctx, bs.leaker, 4, 'S7_LEAK', 'block_leak', {
        remSpot: weakestGate,
        dipKindBlitz: 'card_block_leak',
        dipKindSlow: 'card_block_leak'
      });
    }
  }

  // ==================== BUILD COMPLETE SEER 7 DIP-CONFIG ====================
  function buildSeer7Config(temperOverrides) {
    const temper = Object.assign({}, DEFAULT_TEMPER, temperOverrides || {});
    let activeWorld = null;
    let activeSnap = null;
    let activeEncroach = null;

    return {
      temper,

      onTurnStart(S, p, ctx, opts) {
        activeWorld = updateWorldview(S, p, ctx, opts, temper);
        activeSnap = analyzeBoard(S, p, ctx, opts, { LEAD_SHARE_TRIG: 0.36, LEAD_INC_MULT: 1.45 });
        activeEncroach = detectEncroachments(S, p, activeSnap, ctx);

        // Early alliance greeting & auto-accept (Section 5.10)
        if (temper.emotesEnable && opts.alliancesOn && opts.alliances && opts.ledger) {
          const r = opts.roundIdx || 0;
          if (r <= 1) {
            for (const q of activeSnap.alive) {
              if (q !== p && !FFA.isAllied(opts.alliances, p, q) && activeWorld.goodwill[q] >= 0) {
                FFA.emitEmote(opts.ledger, r, p, q, 'alliance_req', q);
                // Auto-form alliance if the other seat also requested or accepted
                const reqBack = FFA.recentEmotes(opts.ledger, r, 3).some(e => e.from === q && (e.to === p || e.to < 0) && e.type === 'alliance_req');
                if (reqBack) {
                  FFA.setAllied(opts.alliances, p, q, true);
                  FFA.emitEmote(opts.ledger, r, p, q, 'alliance_accept', q);
                }
              }
            }
          }
          // Friendly 69 dab (Section 5.10)
          const sc = opts.ledger.social;
          if (sc && !sc.dabbed69[p]) {
            for (const i of ctx.live) {
              if (S.t[i] === 69) {
                sc.dabbed69[p] = 1;
                FFA.emitEmote(opts.ledger, r, p, -1, 'dab', -1);
                break;
              }
            }
          }
        }
      },

      checkFinisher(S, p, pool, ctx, opts, deps) {
        if ((opts.mode && opts.mode !== 'dom') || (opts.capSet && opts.capSet.size > 0)) return false;
        return !!(FIN && FIN.surePlan && FIN.surePlan(S, p, pool, ctx, deps.bbBattle));
      },

      runFinisher(S, p, pool, ctx, opts, deps) {
        if ((opts.mode && opts.mode !== 'dom') || (opts.capSet && opts.capSet.size > 0)) return false;
        if (!FIN || !FIN.surePlan) return false;
        const plan = FIN.surePlan(S, p, pool, ctx, deps.bbBattle);
        if (!plan) return false;
        // Customary etiquette: break formal alliances before sweeping (Section 5.10)
        if (temper.emotesEnable && opts.alliancesOn && opts.alliances && opts.ledger) {
          for (let q = 0; q < opts.nPlayers; q++) {
            if (q !== p && FFA.isAllied(opts.alliances, p, q)) {
              FFA.setAllied(opts.alliances, p, q, false);
              FFA.emitEmote(opts.ledger, opts.roundIdx || 0, p, q, 'alliance_break', q);
            }
          }
        }
        const rec = deps.rec || (() => {});
        const bb = deps.bbBattle, rng = opts.rng || Math.random, isCap = deps.isCap || (() => false);
        const G = opts.ledger;
        let R = pool;
        let todo = plan.deploys.slice();
        if (!todo.length && plan.steps.length && R > 0) todo = [[plan.steps[0].f, R]];
        for (const [i, n] of todo) {
          const m = Math.min(n, R);
          if (m > 0 && S.o[i] === p) { S.t[i] += m; R -= m; rec('deploy', i, -1, m); }
        }
        if (R > 0 && plan.steps.length && S.o[plan.steps[0].f] === p) { S.t[plan.steps[0].f] += R; rec('deploy', plan.steps[0].f, -1, R); R = 0; }
        for (let si = 0; si < plan.steps.length; si++) {
          const step = plan.steps[si];
          const f = step.f, w = step.w;
          if (S.o[f] !== p || S.t[f] < 2 || S.o[w] < 0 || S.o[w] === p) return false;
          const ow = S.o[w], d0 = S.t[w], t0 = G ? FFA.boardTotalTroops(S, ctx) : 0, i0 = G ? FFA.incomeN(S, ow, ctx, opts.capSet) : 0;
          const mA = S.t[f] - 1, commit = Math.min(mA, step.commit), res = mA - commit;
          S.t[f] = commit + 1;
          const won = deps.attack(S, f, w, rng);
          S.t[f] += res;
          if (G) FFA.recordAttackKarma(G, p, ow, won ? d0 : Math.max(0, d0 - S.t[w]), Math.max(0, i0 - (FFA.isAlive(S, ow, ctx) ? FFA.incomeN(S, ow, ctx, opts.capSet) : 0)), t0, false);
          if (!won) return false;
          S.cap = 1;
          const surv = S.t[w], a = surv + res, mn = Math.min(3, surv);
          const later = plan.steps.slice(si + 1).filter(x => x.f === f).reduce((t, x) => t + x.commit + Math.max(0, x.send - FIN.certain(S.t[x.w], bb).s), 0);
          const mv = Math.max(mn, Math.min(a, a - later));
          S.t[w] = mv; S.t[f] = 1 + a - mv;
          rec('attack', f, w, commit, d0, true, { portal: FFA.isPortalLink(ctx, opts.portals, f, w) });
          if (!FFA.isAlive(S, ow, ctx)) {
            const st = deps.onEliminate(p, ow);
            rec('elim', f, w, ow, st, true);
            if (deps.checkWin && deps.checkWin()) return true;
          }
        }
        return !!(deps.checkWin && deps.checkWin());
      },

      addPlans(S, p, pool, plans, h, ctx, opts) {
        const w = activeWorld || updateWorldview(S, p, ctx, opts, temper);
        const snap = activeSnap || analyzeBoard(S, p, ctx, opts, { LEAD_SHARE_TRIG: 0.36, LEAD_INC_MULT: 1.45 });
        const encMap = activeEncroach || detectEncroachments(S, p, snap, ctx);
        if (snap.alive.length <= 2) return;

        // 1. Focus escalation/warning plans on the SINGLE highest-priority escalated offender (don't fight 3 vendettas at once!)
        let topEscQ = -1, topEscScore = -1;
        for (const q of snap.alive) {
          if (q === p || w.escLevel[q] <= 0) continue;
          const isEnc = (w.warnReason[q] === 'encroach' && encMap[q]);
          // Skip encroachment warnings in opening Rounds 0-1 while initial borders are still forming
          if (isEnc && (opts.roundIdx || 0) < 2) continue;
          const sc = w.escLevel[q] * 4 + (isEnc ? 3 : 0) + (w.warnReason[q] === 'break' ? 2.5 : 0) + w.savvy[q] * 1.5;
          if (sc > topEscScore) { topEscScore = sc; topEscQ = q; }
        }
        if (topEscQ >= 0) {
          const q = topEscQ;
          const lvl = w.escLevel[q];
          const budget = lvl === 1 ? 2 : (lvl === 2 ? 5 : 9);
          const prefix = lvl === 1 ? 'S7_WARN' : (lvl === 2 ? 'S7_ESC' : 'S7_WAR');
          const enc = encMap[q];
          // Against a proven non-diplomat barbarian (savvy < 0.32, no active encroachment), skip futile slow-roll lessons
          const skipSlow = (!enc && w.savvy[q] < 0.32 && lvl >= 2);
          addSignalPlans(S, p, pool, plans, h, ctx, q, budget, prefix, w.warnReason[q] || 'retal', {
            prefSpot: enc ? enc.spot : -1,
            allowBreak: lvl >= 2,
            skipSlow
          });
        }

        // 2. Coalition Probe / Join plans (leader / 3-way partner / free-rider / frozen game-advancer)
        const coal = w.coalState;
        if (coal && coal.target >= 0 && (coal.mode === 'OFFER' || coal.mode === 'ACTIVE')) {
          const budget = coal.mode === 'OFFER' ? temper.coalOfferBudget : temper.coalJoinBudget;
          const prefix = coal.mode === 'OFFER' ? 'S7_COAL_OFFER' : 'S7_COAL_JOIN';
          addSignalPlans(S, p, pool, plans, h, ctx, coal.target, budget, prefix, coal.reason);
        }

        // 3. Always ensure a peaceful non-provocative card-take exists so Seer 7 isn't forced to break a good neighbor!
        let bestPeaceCard = null, bestPCSc = -1e9;
        for (const f of h.fronts) {
          for (const u of ctx.adj[f]) {
            const ou = S.o[u];
            if (ou < 0 || ou === p || S.t[u] > 3) continue;
            if (w.blockState && w.blockState.active && ou === w.blockState.target) continue;
            let brk = false;
            for (const ct of ctx.conts) if (ct.bonus && ct.m.includes(u) && ct.m.every(x => S.o[x] === ou)) { brk = true; break; }
            if (brk && w.goodwill[ou] >= -0.05 && ou !== snap.runawayLeader) continue;
            const need = h.minDeployForOdds(S.t[f], S.t[u], h.isCap(u), 0.88, pool, h.bbBattle);
            if (need > pool) continue;
            const sc = -S.t[u] * 3 - need * 0.5 - w.goodwill[ou] * 2.5 - (w.escLevel[ou] === 0 && !brk ? 0 : -2);
            if (sc > bestPCSc) { bestPCSc = sc; bestPeaceCard = { f, u, need }; }
          }
        }
        if (bestPeaceCard) {
          const depsA = [];
          if (bestPeaceCard.need > 0) depsA.push([bestPeaceCard.f, bestPeaceCard.need]);
          const rem = pool - bestPeaceCard.need;
          if (rem > 0) {
            if (h.defSpot === bestPeaceCard.f && depsA.length) depsA[0][1] += rem;
            else depsA.push([h.defSpot, rem]);
          }
          plans.push({ tag: 'S7_PEACE_CARD', dipKind: 'peace_card', deploys: depsA, attacks: [[bestPeaceCard.f, bestPeaceCard.u, true]] });
        }

        // 4. Dual Bonus Guarding (Section 5.8: balanced border walls)
        if (temper.wallGuardBias > 0) addBorderWallPlans(S, p, pool, plans, h, ctx, w);

        // 5. Cooperative Card Blocking + Leak Handling (Section 5.9 / Scenario 10)
        addCardBlockPlans(S, p, pool, plans, h, ctx, w);
      },

      // Multi-Turn Relational Shadow Pricing (Solves "Search Overruling Diplomacy"!)
      scorePlanAdj(S, p, pl, sim, baseVal, ctx, opts) {
        if (baseVal >= 95.0) return 0; // Never override a near-certain win!
        const w = activeWorld || updateWorldview(S, p, ctx, opts, temper);
        const snap = activeSnap || analyzeBoard(S, p, ctx, opts, { LEAD_SHARE_TRIG: 0.36, LEAD_INC_MULT: 1.45 });
        const encMap = activeEncroach || detectEncroachments(S, p, snap, ctx);
        if (snap.alive.length <= 2) return 0;

        const nP = snap.nP;
        const hitAmt = new Float64Array(nP);
        const hitBreaks = new Uint8Array(nP);
        const hitSlow = new Uint8Array(nP);
        let totalAtk = 0;

        for (const atk of (pl.attacks || [])) {
          const f = atk[0], u = atk[1], lm = atk[2];
          if (u < 0 || S.o[u] < 0 || S.o[u] === p) continue;
          const ow = S.o[u];
          totalAtk++;
          if (lm === 'SLOW') {
            hitSlow[ow] += (atk[3] || 2);
            hitAmt[ow] += (atk[3] || 2);
          } else {
            hitAmt[ow] += S.t[u];
            for (const ct of ctx.conts) {
              if (ct.bonus && ct.m.includes(u) && ct.m.every(x => S.o[x] === ow)) { hitBreaks[ow] = 1; break; }
            }
          }
        }

        let adj = 0;
        const didElim = !!(sim && sim.elims && sim.elims.length > 0);

        // 1. GOOD NEIGHBOR PRINCIPLE (Section 5.1 & 5.8):
        // Breaking a peaceful, non-runaway, non-escalated neighbor's bonus triggers 4-6 rounds of revenge & destroys mutual income!
        // (Slightly softer when the plan eliminates a player for cards, or when neighbor is proven low-savvy!)
        for (const q of snap.alive) {
          if (q === p) continue;
          const isTarget = (w.coalState.target === q && (w.coalState.mode === 'OFFER' || w.coalState.mode === 'ACTIVE'));
          const isLeak = (w.blockState.active && w.blockState.leaker === q);
          if (hitBreaks[q] && w.escLevel[q] === 0 && !isTarget && !isLeak && q !== snap.runawayLeader) {
            const peaceCost = (4.8 + 4.2 * w.savvy[q] + (snap.heldBon[p] > 0 ? 3.5 : 0)) * (0.60 + 0.6 * Math.max(0, w.goodwill[q])) * (didElim ? 0.5 : 1.0);
            adj -= peaceCost;
          } else if (hitAmt[q] > 0 && w.escLevel[q] === 0 && !isTarget && !isLeak && w.goodwill[q] >= 0.15) {
            const isBlockPartnerTrade = (w.blockState.active && q === w.blockState.partner && hitAmt[q] <= 2 && !hitBreaks[q]);
            if (!isBlockPartnerTrade) {
              adj -= Math.min(3.2, 0.7 + hitAmt[q] * 0.22) * (0.45 + w.goodwill[q]) * (0.5 + 0.5 * w.savvy[q]);
            }
          }
        }

        // 2. ENCROACHMENT & ESCALATION LADDER (Scenarios 1, 2, 8):
        // Price the real multi-turn value of sending a calibrated warning vs ignoring vs slamming.
        // Adapts to barbarian opponents: if someone has proven low savvy (<0.35) and isn't encroaching, don't throw away
        // huge tactical plays just to poke a brick wall!
        for (const q of snap.alive) {
          if (q === p || w.escLevel[q] <= 0) continue;
          const lvl = w.escLevel[q];
          const enc = encMap[q];
          const isEnc = (w.warnReason[q] === 'encroach' && enc && (opts.roundIdx || 0) >= 2);
          const isBrk = (w.warnReason[q] === 'break');
          if (!isEnc && !isBrk && w.savvy[q] < 0.35) continue; // Don't obsess over minor pokes from a non-diplomat
          const savvyScale = isEnc ? 1.0 : (0.55 + 0.75 * w.savvy[q]);
          const expectedStakes = (isEnc ? (enc.bonus * 4.5 + 6.5) : (isBrk ? 11.0 : 5.5)) * savvyScale;

          if (hitAmt[q] <= 0) {
            adj -= expectedStakes * (didElim ? 0.25 : 0.60);
          } else {
            if (lvl === 1) {
              if (pl.dipKind === 'slow_signal' || pl.dipKind === 'blitz_signal' || (hitAmt[q] <= 6 && !hitBreaks[q])) {
                adj += expectedStakes * 0.78;
                if (pl.dipKind === 'blitz_signal') adj += 1.5;
              } else if (hitAmt[q] >= 18) {
                adj -= 8.5;
              } else {
                adj += expectedStakes * 0.35;
              }
            } else if (lvl === 2) {
              if (hitBreaks[q] || (hitAmt[q] >= 3 && hitAmt[q] <= 14)) adj += expectedStakes * 0.85;
              else adj += expectedStakes * 0.35;
            } else {
              adj += expectedStakes * 0.85 + (hitBreaks[q] ? 3.0 : 0);
            }
          }
        }

        // 3. CONDITIONAL COALITION ENGINE (Scenarios 3, 4, 5, 6, 9):
        const coal = w.coalState;
        if (coal && coal.target >= 0) {
          const tq = coal.target;
          const hitT = hitAmt[tq];
          const isThreeWay = (coal.reason === 'three_way_partner');
          const isFreeRider = (coal.reason === 'free_rider');
          const isLeader = (coal.reason === 'runaway_leader');
          const baseCoalVal = isLeader ? 10.5 : (isThreeWay ? 9.5 : (isFreeRider ? 8.5 : 6.5));

          if (coal.mode === 'OFFER') {
            if (hitT > 0 && hitT <= 6) {
              adj += baseCoalVal * 0.78;
            } else if (hitT > 14 && !hitBreaks[tq]) {
              adj -= 5.0;
            } else if (hitT === 0) {
              adj -= baseCoalVal * 0.28;
            }
          } else if (coal.mode === 'ACTIVE') {
            if (hitT > 0) {
              adj += baseCoalVal * 1.10 + (hitBreaks[tq] ? 3.0 : 0) + (hitSlow[tq] >= 4 ? 2.0 : 0);
            } else {
              adj -= baseCoalVal * 0.40;
            }
            for (const r of coal.responders) {
              if (hitBreaks[r]) adj -= 8.5;
              else if (hitAmt[r] > 0) adj -= 4.0;
            }
          } else if (coal.mode === 'ABANDONED') {
            if (hitSlow[tq] > 0) adj -= 12.0;
            else if (pl.dipKind === 'slow_signal' && pl.dipTarget === tq) adj -= 12.0;
          }

          if (isThreeWay && coal.partner >= 0 && hitAmt[coal.partner] > 0) {
            adj -= 7.5;
          }
        }

        // 4. IMPATIENCE / MOVE THE GAME ON (Section 5.6 / Scenario 6):
        if (w.impatience > 0.05) {
          if (totalAtk === 0) adj -= w.impatience * 9.5;
          else adj += w.impatience * 4.0;
        }

        // 5. COOPERATIVE CARD BLOCK & LEAK HANDLING (Section 5.9 / Scenario 10):
        const bs = w.blockState;
        if (bs && bs.active && bs.target >= 0) {
          const elimTarget = sim && sim.elims && sim.elims.includes(bs.target);
          if (hitAmt[bs.target] > 0 && !elimTarget) adj -= 16.0;
          if (bs.leaker >= 0) {
            if (hitAmt[bs.leaker] > 0) adj += 18.0 + (pl.dipKind === 'card_block_leak' ? 4.0 : 0);
            else adj -= 8.0;
          } else if (pl.dipKind === 'card_block') {
            adj += 5.5;
          }
        }

        // 6. DUAL BONUS GUARDING (Section 5.8):
        if (pl.dipKind === 'wall_hold' || pl.dipKind === 'wall_card') {
          let untrustedBorder = 0;
          for (const q of snap.alive) if (q !== p && bordersMyBonus(S, p, q, ctx) > 0 && (w.goodwill[q] < 0.2 || w.savvy[q] < 0.55)) untrustedBorder = 1;
          if (untrustedBorder) adj += 3.2;
        }

        return adj;
      },

      // Exact Seer 3 opponent-model bias: peaceful neighbors honor truces; provoked neighbors retaliate!
      oppBias(T, q, me, planMeta, ctx, opts) {
        const w = activeWorld;
        if (!w || q === me) return null;
        const L = opts.ledger;
        const elim = (planMeta && planMeta.eliminated) ? planMeta.eliminated[q] : 0;
        if (elim) return null;

        const newHarm = (planMeta && planMeta.harmOn) ? planMeta.harmOn[q] : 0;
        const brokeCont = (planMeta && planMeta.brokeContOn) ? planMeta.brokeContOn[q] : 0;
        const priorOwed = L ? Math.max(0, -(0.65 * FFA.karmaDirectRecent(L, me, q) + 0.35 * FFA.karmaDirectPerm(L, me, q))) : 0;
        const owed = priorOwed + newHarm + (brokeCont ? 0.055 : 0);

        let revOnMe = 0, vendettaMe = false, truceMe = false, coalTarget = -1;
        const resp = 0.45 + 0.75 * w.savvy[q];

        // 1. Peaceful good neighbors don't randomly slam/break us unless we provoke them —
        //    EXCEPT a runaway leader, active coalition target, or proven low-savvy barbarian!
        const isCoalTarget = !!(w.coalState && w.coalState.target === q && (w.coalState.mode === 'OFFER' || w.coalState.mode === 'ACTIVE'));
        const isRunaway = !!(activeSnap && activeSnap.runawayLeader === q);
        const unprovokedThisTurn = (newHarm <= 0.002 && !brokeCont);
        if (unprovokedThisTurn && !isRunaway && !isCoalTarget && w.escLevel[q] === 0 && w.goodwill[q] >= 0.08 && w.savvy[q] >= 0.40 && priorOwed < 0.03) {
          truceMe = true;
        }
        // 2. Active coalition partners target the coalition target & keep truce with us
        if (w.coalState && w.coalState.mode === 'ACTIVE' && w.coalState.responders.includes(q) && unprovokedThisTurn) {
          coalTarget = w.coalState.target;
          truceMe = true;
        }
        // 3. Provoking a neighbor (or owing them a debt) triggers realistic expected revenge!
        const isTinyProbe = (newHarm < 0.045 && !brokeCont && (w.escLevel[q] === 1 || (w.coalState && w.coalState.mode === 'OFFER' && w.coalState.target === q)));
        if (owed >= 0.03 && !isTinyProbe) {
          revOnMe = clamp(((owed - 0.03) * 14.0 + 0.45) * resp, 0.3, 2.5);
          if (owed >= 0.12 || brokeCont) vendettaMe = true;
        }
        // 4. Ignoring an encroacher / attacker -> expect them to keep pressing us!
        if (w.escLevel[q] >= 1 && unprovokedThisTurn) {
          revOnMe = Math.max(revOnMe, 0.65 * w.escLevel[q]);
        }
        return { revOnMe, vendettaMe, allOutP: 0.56, coalTarget, truceMe, forceInert: false };
      },

      addFortCands(S, p, fronts, gates, addCand, reachableFrontiers, ctx, opts) {
        const w = activeWorld;
        if (!w) return;
        // 1. Border-wall balancing fortify when holding a multi-gate continent facing untrusted neighbors
        if (gates && gates.size >= 2) {
          const gArr = Array.from(gates).filter(g => S.o[g] === p);
          const bigG = gArr.slice().sort((a, b) => S.t[b] - S.t[a])[0];
          const weakG = gArr.slice().sort((a, b) => S.t[a] - S.t[b])[0];
          if (bigG !== undefined && weakG !== undefined && bigG !== weakG && S.t[bigG] >= S.t[weakG] + 6) {
            const reach = reachableFrontiers(S, bigG, p, ctx);
            if (reach.includes(weakG)) {
              const mv = Math.floor((S.t[bigG] - S.t[weakG]) * 0.45);
              if (mv >= 2) addCand(bigG, weakG, mv);
            }
          }
        }
        // 2. Card-block gate reinforcement fortify (keep blocking gates strong!)
        if (w.blockState && w.blockState.active && w.blockState.gates.length) {
          for (const g of w.blockState.gates) {
            if (S.o[g] !== p || S.t[g] >= 10) continue;
            for (const f of fronts) {
              if (f === g || S.t[f] < 8) continue;
              if (reachableFrontiers(S, f, p, ctx).includes(g)) {
                addCand(f, g, Math.min(S.t[f] - 4, 10 - S.t[g]));
              }
            }
          }
        }
      },

      scoreFortAdj(S, p, f, t, amt, ctx, opts) {
        const w = activeWorld;
        if (!w) return 0;
        let bonus = 0;
        if (w.blockState && w.blockState.active && w.blockState.gates.includes(t) && S.t[t] < 8) bonus += 3.5;
        if (w.blockState && w.blockState.active && w.blockState.gates.includes(f) && (S.t[f] - amt) <= 3) bonus -= 6.0;
        return bonus;
      },

      // Track diagnostics, update escalation/probe memory, and emit human-paced 100% truthful emotes!
      onPlanChosen(S, p, chosenPlan, sim, ctx, opts) {
        const w = activeWorld;
        if (!w) return;
        const round = opts.roundIdx || 0;
        const L = opts.ledger;
        const snap = activeSnap;
        const tag = chosenPlan ? (chosenPlan.tag || '') : '';

        const hitMap = new Int32Array(w.nP);
        const slowMap = new Int32Array(w.nP);
        for (const atk of (chosenPlan && chosenPlan.attacks ? chosenPlan.attacks : [])) {
          const u = atk[1];
          if (u >= 0 && S.o[u] >= 0 && S.o[u] !== p) {
            if (atk[2] === 'SLOW') slowMap[S.o[u]] += (atk[3] || 2);
            else hitMap[S.o[u]] += S.t[u];
          }
        }

        let hadDipIntent = false, executedDip = false, chosenReason = tag;
        for (const q of (snap ? snap.alive : [])) {
          if (q === p) continue;
          if (w.escLevel[q] >= 1) {
            hadDipIntent = true;
            if (hitMap[q] > 0 || slowMap[q] > 0) {
              executedDip = true;
              w.warnRound[q] = round;
              w.prevWarnedQ[q] = 1;
              w.diag.warnings++;
              chosenReason = `L${w.escLevel[q]}_${w.warnReason[q] || 'warn'}_P${q}`;
              if (temper.emotesEnable && L) {
                const em = w.escLevel[q] === 1 ? 'frown' : (w.escLevel[q] === 2 ? 'furious' : 'gg');
                sendEmoteThrottled(w, L, round, p, q, em, q, 3);
              }
            }
          }
        }

        const coal = w.coalState;
        if (coal && coal.target >= 0 && (coal.mode === 'OFFER' || coal.mode === 'ACTIVE')) {
          hadDipIntent = true;
          const tq = coal.target;
          if (hitMap[tq] > 0 || slowMap[tq] > 0) {
            executedDip = true;
            if (coal.mode === 'OFFER') {
              w.coalState.probedRound = round;
              w.coalState.probedTarget = tq;
              w.diag.coalOffers++;
              chosenReason = `coal_offer_${coal.reason}_P${tq}`;
            } else {
              w.diag.coalJoins++;
              chosenReason = `coal_join_${coal.reason}_P${tq}`;
            }
            if (temper.emotesEnable && L) {
              const emType = coal.reason === 'runaway_leader' ? 'victory' : 'attack_target';
              sendEmoteThrottled(w, L, round, p, coal.partner >= 0 ? coal.partner : -1, emType, tq, 4);
              if (coal.mode === 'ACTIVE' && coal.partner >= 0) {
                sendEmoteThrottled(w, L, round, p, coal.partner, 'thumbs_up', tq, 4);
              }
            }
          }
        }

        const bs = w.blockState;
        if (bs && bs.active && bs.target >= 0) {
          if (hitMap[bs.target] === 0 && slowMap[bs.target] === 0) {
            w.diag.blockMoves++;
            if (temper.emotesEnable && L) {
              sendEmoteThrottled(w, L, round, p, -1, 'cards', bs.target, 5);
              if (bs.partner >= 0) sendEmoteThrottled(w, L, round, p, bs.partner, 'attack_me', p, 5);
            }
          }
          if (bs.leaker >= 0 && (hitMap[bs.leaker] > 0 || slowMap[bs.leaker] > 0)) {
            w.diag.leakResponses++;
            executedDip = true;
            chosenReason = `deal_leak_P${bs.leaker}`;
            if (temper.emotesEnable && L) {
              sendEmoteThrottled(w, L, round, p, bs.leaker, 'frown', bs.leaker, 3);
            }
          }
        }

        // Good-neighbor fist bump (paced every ~5 rounds so it feels natural!)
        if (temper.emotesEnable && L && snap) {
          for (const q of snap.alive) {
            if (q === p || hitMap[q] > 0 || slowMap[q] > 0) continue;
            if (w.goodwill[q] >= 0.25 && w.escLevel[q] === 0 && (bordersMyBonus(S, p, q, ctx) > 0 || iBorderTheirBonus(S, p, q, ctx) > 0)) {
              sendEmoteThrottled(w, L, round, p, q, 'fist_bump', q, 5);
              break;
            }
          }
          // Customarily break alliance before killing an ally (Section 5.10)
          if (opts.alliancesOn && opts.alliances && sim && sim.elims) {
            for (const elimQ of sim.elims) {
              if (FFA.isAllied(opts.alliances, p, elimQ)) {
                FFA.setAllied(opts.alliances, p, elimQ, false);
                FFA.emitEmote(L, round, p, elimQ, 'alliance_break', elimQ);
              }
            }
          }
        }

        if (hadDipIntent) {
          w.diag.dipIntents++;
          if (executedDip) w.diag.dipExecuted++;
          else w.diag.dipRefused++;
        }
        if (w.lastSnap) {
          w.lastSnap.chosenTag = tag;
          w.lastSnap.chosenReason = chosenReason;
        }
      },

      // Don't let Phase 4B follow-up loops ruin a calibrated warning, probe, truce, or card block!
      skipFollowUp(S, p, chosenPlan) {
        if (!chosenPlan) return false;
        const k = chosenPlan.dipKind || '';
        return k === 'slow_signal' || k === 'blitz_signal' || k === 'card_block' || k === 'wall_hold' || k === 'wall_card' || k === 'peace_card';
      },

      allowFollowUp(S, p, f, u, ctx, opts) {
        const w = activeWorld;
        if (!w || u < 0) return true;
        const ow = S.o[u];
        if (ow < 0 || ow === p) return true;
        // Never leak a card to a card-blocked target in Phase 4B!
        if (w.blockState && w.blockState.active && ow === w.blockState.target) return false;
        // Never break a peaceful good neighbor's bonus in Phase 4B!
        if (w.escLevel[ow] === 0 && w.goodwill[ow] >= 0.1 && !(activeSnap && ow === activeSnap.runawayLeader)) {
          for (const ct of ctx.conts) {
            if (ct.bonus && ct.m.includes(u) && ct.m.every(x => S.o[x] === ow)) return false;
          }
        }
        return true;
      }
    };
  }

  function getWorldSnapshot(ctx, seat) {
    const bySeat = WORLD_CACHE.get(ctx);
    if (!bySeat || !bySeat[seat]) return null;
    return { snap: bySeat[seat].lastSnap, diag: Object.assign({}, bySeat[seat].diag) };
  }

  function makeTemper(key, name, shortName, temperOverrides) {
    const cfg = buildSeer7Config(temperOverrides);
    return SEER3.makeVariant(key, name, shortName, cfg);
  }

  // Register main Seer 7 bot
  makeTemper('seer7', 'Seer 7 (Diplomat GM)', 'Seer 7', DEFAULT_TEMPER);

  return {
    DEFAULT_TEMPER,
    makeTemper,
    buildSeer7Config,
    getWorldSnapshot,
    detectEncroachments,
    detectCardBlockOpportunity
  };
});
