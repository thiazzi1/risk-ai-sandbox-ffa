#!/usr/bin/env node
'use strict';

// ================= Seer 7 Full-Game Social Telemetry & Strength Floor Benchmark =================
// Evaluates Seer 7 across 4 6-player FFA Classic Fixed (#8,035) suites using worker_threads:
//   A. Diplomatic Mixed Table: seer7 + 3 temper peers (Patient, Touchy, Boat-Rocker) + seer3 + nomad
//   B. 6x Seer 7 Mirror: verifies dynamic diplomacy without stalemate freeze
//   C. Strength Floor vs Classic Top-5: seer7 vs [reaper, aiparam, dad, killbot, ultimate]
//   D. Seer 7 vs Seer 4 / Seer 3 / Nomad: head-to-head strength & free-rider suppression

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const os = require('os');
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');

const ROOT = path.resolve(__dirname, '..');

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

if (!isMainThread) {
  const engineCode = fs.readFileSync(path.join(ROOT, 'js/engine.js'), 'utf8');
  const ctxObj = { console, Math, Int8Array, Int16Array, Int32Array, Uint8Array, Float64Array, Float32Array, Set, Map, Array, Object, Number };
  vm.createContext(ctxObj);
  vm.runInContext(engineCode, ctxObj, { filename: 'js/engine.js' });
  ctxObj.BIG = vm.runInContext('BIG', ctxObj);

  const FFA = require(path.join(ROOT, 'js/ffa.js'));
  require(path.join(ROOT, 'js/bots.js'));
  require(path.join(ROOT, 'js/sparring_bots.js'));
  require(path.join(ROOT, 'js/seer3.js'));
  require(path.join(ROOT, 'js/seer3_dip.js'));
  require(path.join(ROOT, 'js/finisher.js'));
  const SEER7 = require(path.join(ROOT, 'js/seer7.js'));

  // Register 3 realistic diplomatic peer tempers for Suite A!
  SEER7.makeTemper('s7_patient', 'Seer 7 (Patient)', 'S7-Pat', {
    warnSensitivity: 0.75, forgiveRate: 1.4, impatienceStart: 12, impatienceFull: 24, passengerPatience: 6
  });
  SEER7.makeTemper('s7_touchy', 'Seer 7 (Touchy)', 'S7-Tch', {
    warnSensitivity: 1.35, escalateRate: 1.3, forgiveRate: 0.7, passengerPatience: 3, coalOfferBudget: 3
  });
  SEER7.makeTemper('s7_rocker', 'Seer 7 (Boat-Rocker)', 'S7-Rck', {
    impatienceStart: 5, impatienceFull: 12, passengerPatience: 3, coalOfferBudget: 3, coalJoinBudget: 6
  });

  const clData = JSON.parse(fs.readFileSync(path.join(ROOT, 'maps/cl.json'), 'utf8'));
  ctxObj.registerMapData(clData);
  vm.runInContext('KEYS = BIG.cl.keys; NT = KEYS.length;', ctxObj);

  // Safe wrappers for large stacks (>160) so workers never stall on O(a*d) exact BB DP
  const rawBB = ctxObj.bbBattle;
  const rawAttack = ctxObj.attack;
  let bbCalls = 0;
  function safeBBBattle(a, d, cap) {
    if (++bbCalls > 200000) { bbCalls = 0; vm.runInContext('BBC.clear();', ctxObj); }
    if (a > 160 || d > 160) {
      const sc = 160 / Math.max(a, d);
      const sa = Math.max(1, Math.round(a * sc)), sd = Math.max(1, Math.round(d * sc));
      const r = rawBB(sa, sd, cap);
      const w = new Float64Array(a + 1), l = new Float64Array(d + 1);
      for (let i = 1; i <= sa; i++) if (r.w[i]) w[Math.min(a, Math.max(1, Math.round(i / sc)))] += r.w[i];
      for (let j = 1; j <= sd; j++) if (r.l[j]) l[Math.min(d, Math.max(1, Math.round(j / sc)))] += r.l[j];
      return { w, l, p: r.p };
    }
    return rawBB(a, d, cap);
  }
  function safeAttack(S, f, t, rng) {
    const a = S.t[f] - 1, d = S.t[t];
    if (a > 160 || d > 160) {
      const sc = 160 / Math.max(a, d);
      const sa = Math.max(1, Math.round(a * sc)), sd = Math.max(1, Math.round(d * sc));
      const r = rawBB(sa, sd, false);
      let u = rng();
      for (let i = sa; i >= 1; i--) { u -= r.w[i]; if (u <= 0) { S.o[t] = S.o[f]; S.t[t] = Math.min(a, Math.max(1, Math.round(i / sc))); S.t[f] = 1; return true; } }
      for (let j = 1; j <= sd; j++) { u -= r.l[j]; if (u <= 0) { S.t[f] = 1; S.t[t] = Math.min(d, Math.max(1, Math.round(j / sc))); return false; } }
      if (r.p >= 0.5) { S.o[t] = S.o[f]; S.t[t] = Math.max(1, Math.round(a * 0.5)); S.t[f] = 1; return true; }
      S.t[f] = 1; S.t[t] = Math.max(1, Math.round(d * 0.5)); return false;
    }
    return rawAttack(S, f, t, rng);
  }

  const { jobs } = workerData;
  const out = [];

  for (const job of jobs) {
    const rng = mulberry32(job.seed);
    const ctx = ctxObj.bigCtx(ctxObj.BIG.cl, []);
    ctx.baseAdj = ctx.adj.map(a => a.slice());
    const portals = FFA.initPortals(ctx, 'off', rng, null);
    const alliances = FFA.makeAlliances(6);
    const ledger = FFA.createLedger(6);
    const S = { o: new Int8Array(42).fill(-1), t: new Int16Array(42), c: new Int8Array(6), k: 0, cap: 0, mv: 0 };
    FFA.autoSetup(S, 6, ctx, clData.start, rng);

    let deck = ctx.live.map((t, n) => ({ t, s: n % 3 }));
    deck.push({ t: -1, s: 3 }, { t: -1, s: 3 });
    for (let i = deck.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [deck[i], deck[j]] = [deck[j], deck[i]]; }
    let discard = [];
    const hands = Array.from({ length: 6 }, () => []);
    const drawCard = p => { if (!deck.length) { deck = discard; discard = []; } if (deck.length) { hands[p].push(deck.pop()); S.c[p] = hands[p].length; } };
    const doTrade = (p, idx) => {
      const cs = idx.map(i => hands[p][i]);
      const spot = FFA.bonusSpot(cs, S, p);
      const v = FFA.setValue(cs, 'fixed', S.k);
      hands[p] = hands[p].filter((_, i) => !idx.includes(i));
      discard.push(...cs);
      S.k++; S.c[p] = hands[p].length;
      if (spot >= 0) S.t[spot] += 2;
      return { v, spot, cs };
    };
    const elimOrder = [];
    const onEliminate = (killer, victim) => {
      elimOrder.push(victim);
      const stolen = hands[victim].length;
      if (stolen > 0) { hands[killer].push(...hands[victim]); hands[victim] = []; S.c[killer] = hands[killer].length; S.c[victim] = 0; }
      return stolen;
    };

    const seats = job.seats;
    const s7Seats = [];
    for (let i = 0; i < 6; i++) if (seats[i] === 'seer7') s7Seats.push(i);

    let s7Turns = 0, s7Ms = 0, s7MidTurns = 0, s7BonusTurns = 0;
    let s7UnprovBreaksReceived = 0, s7UnprovBreaksAnswered = 0;
    let s7SlowRolls = 0, s7Blitzes = 0, maxFrozen = 0;
    const pendingRetal = new Array(6).fill(null).map(() => new Set());

    let win = null, round = 0;
    const MAX_ROUNDS = 125;
    while (!win && round < MAX_ROUNDS) {
      for (let p = 0; p < 6; p++) {
        if (!FFA.isAlive(S, p, ctx)) continue;
        const key = seats[p];
        const bot = FFA.getBot(key);
        FFA.beginTurnKarma(ledger, p, round);
        S.mv = p; S.cap = 0;

        // Track who broke Seer 7 unprovoked before Seer 7's turn
        const isS7 = (key === 'seer7');
        const hitTargetThisTurn = new Set();
        const ownerSnap = S.o.slice();
        const rec = (type, a, b) => {
          if (type === 'attack' || type === 'roll') {
            if (b >= 0 && ownerSnap[b] >= 0) hitTargetThisTurn.add(ownerSnap[b]);
            if (isS7) {
              if (type === 'roll') s7SlowRolls++;
              else s7Blitzes++;
            }
          }
        };

        const opts = {
          nPlayers: 6, mode: 'dom', cards: 'fixed', roundIdx: round,
          portals, hands, alliances, alliancesOn: true, ledger,
          extra: round === 0 ? FFA.turnOrderBonus(6, p) : 0, rng, capSet: null, botKey: key
        };
        const checkWin = () => FFA.checkWinner(S, 6, ctx, opts);
        const watched = fn => (S1, f, w, ...x) => { const k = FFA.watchStart(ledger, S1, ctx, f, w), y = fn(S1, f, w, ...x); FFA.watchEnd(k); return y; };

        const t0 = performance.now();
        bot.playTurn(S, p, ctx, opts, {
          bbBattle: safeBBBattle, attack: watched(safeAttack), rollOnce: watched(FFA.rollDiceOnce),
          doTrade, onEliminate, checkWin, isCap: () => false, rec
        });
        const dt = performance.now() - t0;
        FFA.watchTurnEnd(ledger, p, S, ctx);

        if (ledger.social.frozenRounds > maxFrozen) maxFrozen = ledger.social.frozenRounds;

        if (isS7) {
          s7Turns++; s7Ms += dt;
          if (round >= 3) {
            s7MidTurns++;
            const held = ctx.conts.some(ct => ct.bonus && ct.m.every(u => S.o[u] === p));
            if (held) s7BonusTurns++;
          }
          // Did Seer 7 answer any pending unprovoked breaks?
          for (const agg of pendingRetal[p]) {
            if (FFA.isAlive(S, agg, ctx)) {
              s7UnprovBreaksReceived++;
              if (hitTargetThisTurn.has(agg)) s7UnprovBreaksAnswered++;
            }
          }
          pendingRetal[p].clear();
        }
        // Record if this player broke any other Seer 7 seat unprovoked
        for (const s7p of s7Seats) {
          if (s7p === p) continue;
          if (ledger.social.unprovokedBreaks[p * 6 + s7p] >= 0.8 && !ledger.social.unprovokedBreaks[s7p * 6 + p]) {
            pendingRetal[s7p].add(p);
          }
        }

        win = checkWin();
        if (win) break;
        if (S.cap) drawCard(p);
      }
      if (!win) round++;
    }

    // Collect placements (winner = 1st, last eliminated = 2nd, etc.; stalemate split by troops)
    let winnerKey = win ? seats[win.winner] : 'STALEMATE';
    let top2Keys = [];
    if (win) {
      top2Keys.push(seats[win.winner]);
      if (elimOrder.length) top2Keys.push(seats[elimOrder[elimOrder.length - 1]]);
    }

    // Aggregate Seer 7 diagnostics across all seer7 seats in this game
    const diag = { dipIntents: 0, dipExecuted: 0, dipRefused: 0, warnings: 0, retreatsSeen: 0, coalOffers: 0, coalJoins: 0, coalDrops: 0, blockMoves: 0, leakResponses: 0, emotesSent: 0 };
    for (const s7p of s7Seats) {
      const ws = SEER7.getWorldSnapshot(ctx, s7p);
      if (ws && ws.diag) {
        for (const k of Object.keys(diag)) diag[k] += (ws.diag[k] || 0);
      }
    }

    out.push({
      suite: job.suite,
      winnerKey,
      winnerSeat: win ? win.winner : -1,
      top2Keys,
      stale: !win,
      rounds: round,
      maxFrozen,
      s7SeatsCount: s7Seats.length,
      s7Turns, s7Ms, s7MidTurns, s7BonusTurns,
      s7UnprovBreaksReceived, s7UnprovBreaksAnswered,
      s7SlowRolls, s7Blitzes,
      diag
    });
  }
  parentPort.postMessage(out);
  process.exit(0);
}

// ==================== MAIN THREAD ====================
async function main() {
  const N = parseInt(process.argv[2] || '36', 10);
  const nWorkers = Math.min(4, os.cpus().length || 2);
  console.log(`=== Seer 7 Full-Game Social Telemetry & Strength Floor (N=${N}/suite, ${nWorkers} workers) ===\n`);

  const SUITES = [
    { id: 'A_DIP_MIXED', label: 'A. Diplomatic Mixed (seer7 + 3 tempers + seer3 + nomad)', base: ['seer7', 's7_patient', 's7_touchy', 's7_rocker', 'seer3', 'nomad'] },
    { id: 'B_S7_MIRROR', label: 'B. 6x Seer 7 Mirror (social dynamics & anti-freeze)',     base: ['seer7', 'seer7', 'seer7', 'seer7', 'seer7', 'seer7'] },
    { id: 'C_TOP5_FLOOR',label: 'C. Strength Floor vs Classic Top-5',                       base: ['seer7', 'reaper', 'aiparam', 'dad', 'killbot', 'ultimate'] },
    { id: 'D_VS_SEER4',  label: 'D. Seer 7 vs Seer 4/3 + Nomad',                            base: ['seer7', 'seer4', 'seer4', 'seer3', 'seer3', 'nomad'] }
  ];

  const allJobs = [];
  let seedBase = 7000;
  for (const s of SUITES) {
    for (let g = 0; g < N; g++) {
      // Rotate seats evenly so seat 0..5 is perfectly balanced!
      const rot = g % 6;
      const seats = s.base.map((_, idx) => s.base[(idx + rot) % 6]);
      allJobs.push({ suite: s.id, seats, seed: seedBase++ });
    }
  }

  const tStart = Date.now();
  const buckets = Array.from({ length: nWorkers }, () => []);
  allJobs.forEach((j, i) => buckets[i % nWorkers].push(j));

  const results = [];
  await Promise.all(buckets.map(jobs => new Promise((resolve, reject) => {
    const w = new Worker(__filename, { workerData: { jobs } });
    w.on('message', msg => { results.push(...msg); resolve(); });
    w.on('error', reject);
  })));

  const elapsed = ((Date.now() - tStart) / 1000).toFixed(1);
  console.log(`Completed ${results.length} 6-player Classic Fixed games in ${elapsed}s.\n`);

  for (const s of SUITES) {
    const rows = results.filter(r => r.suite === s.id);
    const n = rows.length;
    const winsByKey = {};
    let stales = 0, sumRounds = 0, sumMaxFrozen = 0;
    let s7Turns = 0, s7Ms = 0, s7Mid = 0, s7Bon = 0, s7BrkRec = 0, s7BrkAns = 0, s7Slow = 0, s7Blitz = 0;
    let s7SeatsTot = 0, s7Top2 = 0;
    const diag = { dipIntents: 0, dipExecuted: 0, dipRefused: 0, warnings: 0, retreatsSeen: 0, coalOffers: 0, coalJoins: 0, coalDrops: 0, blockMoves: 0, leakResponses: 0, emotesSent: 0 };

    for (const r of rows) {
      winsByKey[r.winnerKey] = (winsByKey[r.winnerKey] || 0) + 1;
      if (r.top2Keys.includes('seer7')) s7Top2++;
      if (r.stale) stales++;
      sumRounds += r.rounds;
      sumMaxFrozen += r.maxFrozen;
      s7SeatsTot += r.s7SeatsCount;
      s7Turns += r.s7Turns; s7Ms += r.s7Ms;
      s7Mid += r.s7MidTurns; s7Bon += r.s7BonusTurns;
      s7BrkRec += r.s7UnprovBreaksReceived; s7BrkAns += r.s7UnprovBreaksAnswered;
      s7Slow += r.s7SlowRolls; s7Blitz += r.s7Blitzes;
      for (const k of Object.keys(diag)) diag[k] += r.diag[k];
    }

    const winStr = Object.entries(winsByKey).sort((a, b) => b[1] - a[1])
      .map(([k, v]) => `${k}=${(100 * v / n).toFixed(1)}%(${v})`).join(', ');
    const bonRate = s7Mid ? (100 * s7Bon / s7Mid).toFixed(1) : '0.0';
    const ansRate = s7BrkRec ? (100 * s7BrkAns / s7BrkRec).toFixed(1) : 'n/a';
    const refRate = diag.dipIntents ? (100 * diag.dipRefused / diag.dipIntents).toFixed(1) : '0.0';
    const avgMs = s7Turns ? (s7Ms / s7Turns).toFixed(1) : '0.0';

    console.log(`--- ${s.label} (N=${n}) ---`);
    console.log(`  Wins: ${winStr}`);
    console.log(`  Rounds: avg=${(sumRounds / n).toFixed(1)}, stalemate=${(100 * stales / n).toFixed(1)}%, avgMaxFrozen=${(sumMaxFrozen / n).toFixed(1)}, seer7_top2=${(100 * s7Top2 / n).toFixed(1)}%`);
    console.log(`  Seer 7 Social Telemetry (per seat-game across ${s7SeatsTot} seat-games):`);
    console.log(`    BonusHold(R>=3)=${bonRate}% | UnprovBrkAnswered=${ansRate}% (${s7BrkAns}/${s7BrkRec}) | SearchRefusal=${refRate}% (${diag.dipRefused}/${diag.dipIntents})`);
    console.log(`    Warnings=${(diag.warnings / s7SeatsTot).toFixed(2)} | RetreatsSeen=${(diag.retreatsSeen / s7SeatsTot).toFixed(2)} | CoalOffer=${(diag.coalOffers / s7SeatsTot).toFixed(2)} | CoalJoin=${(diag.coalJoins / s7SeatsTot).toFixed(2)} | CoalDrop=${(diag.coalDrops / s7SeatsTot).toFixed(2)}`);
    console.log(`    CardBlockMoves=${(diag.blockMoves / s7SeatsTot).toFixed(2)} | LeakResp=${(diag.leakResponses / s7SeatsTot).toFixed(2)} | SlowRolls=${(s7Slow / s7SeatsTot).toFixed(1)} | Blitzes=${(s7Blitz / s7SeatsTot).toFixed(1)} | Emotes=${(diag.emotesSent / s7SeatsTot).toFixed(1)} | Speed=${avgMs}ms/turn\n`);
  }
}

main().catch(err => { console.error(err); process.exit(1); });
