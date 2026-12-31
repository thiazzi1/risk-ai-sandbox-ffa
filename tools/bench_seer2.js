#!/usr/bin/env node
'use strict';

// Fast 4-core paired-seed A/B experiment harness for Seer 2 vs Seer 1 & the FFA roster
// on official WC #8,035 Classic Fixed World Domination (6p).
//
// Usage:
//   node tools/bench_seer2.js --ablation            (runs baseline + H1..H8 one-by-one!)
//   node tools/bench_seer2.js --test '{"flags":{...},"cfg":{...}}' --label "MyTest"
//   node tools/bench_seer2.js --full                (480-game final validation of locked Seer 2)

const fs = require('fs');
const path = require('path');
const os = require('os');
const vm = require('vm');
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');

const ROOT = path.resolve(__dirname, '..');
const MAX_ROUNDS = 125;
const WC_PTS = [12, 10, 8, 6, 4, 2];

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
  const ctxObj = {
    console, Math, Int8Array, Int16Array, Int32Array, Uint8Array, Float64Array, Float32Array,
    Set, Map, Array, Object, Number
  };
  vm.createContext(ctxObj);
  vm.runInContext(engineCode, ctxObj, { filename: 'js/engine.js' });
  ctxObj.BIG = vm.runInContext('BIG', ctxObj);

  const FFA = require(path.join(ROOT, 'js/ffa.js'));
  require(path.join(ROOT, 'js/bots.js'));
  require(path.join(ROOT, 'js/seer1.js'));
  const SEER2 = require(path.join(ROOT, 'js/seer2.js'));

  if (workerData.flags) Object.assign(SEER2.FLAGS, workerData.flags);
  if (workerData.cfg) Object.assign(SEER2.CFG, workerData.cfg);

  const clData = JSON.parse(fs.readFileSync(path.join(ROOT, 'maps/cl.json'), 'utf8'));
  ctxObj.registerMapData(clData);
  vm.runInContext('KEYS = BIG.cl.keys; NT = KEYS.length;', ctxObj);

  const rawBB = ctxObj.bbBattle;
  const rawAttack = ctxObj.attack;
  let bbCalls = 0;

  function safeBBBattle(a, d, cap) {
    if (++bbCalls > 250000) { bbCalls = 0; vm.runInContext('BBC.clear();', ctxObj); }
    if (a > 160 || d > 160) {
      const sc = 160 / Math.max(a, d);
      const sa = Math.max(1, Math.round(a * sc));
      const sd = Math.max(1, Math.round(d * sc));
      const r = rawBB(sa, sd, cap);
      const w = new Float64Array(a + 1);
      const l = new Float64Array(d + 1);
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
      const sa = Math.max(1, Math.round(a * sc));
      const sd = Math.max(1, Math.round(d * sc));
      const r = rawBB(sa, sd, false);
      let u = rng();
      for (let i = sa; i >= 1; i--) {
        u -= r.w[i];
        if (u <= 0) { S.o[t] = S.o[f]; S.t[t] = Math.min(a, Math.max(1, Math.round(i / sc))); S.t[f] = 1; return true; }
      }
      for (let j = 1; j <= sd; j++) {
        u -= r.l[j];
        if (u <= 0) { S.t[f] = 1; S.t[t] = Math.min(d, Math.max(1, Math.round(j / sc))); return false; }
      }
      if (r.p >= 0.5) { S.o[t] = S.o[f]; S.t[t] = Math.max(1, Math.round(a * 0.5)); S.t[f] = 1; return true; }
      S.t[f] = 1; S.t[t] = Math.max(1, Math.round(d * 0.5)); return false;
    }
    return rawAttack(S, f, t, rng);
  }

  function simGame(seats, seed) {
    const rng = mulberry32(seed);
    const ctx = ctxObj.bigCtx(ctxObj.BIG.cl, []);
    ctx.baseAdj = ctx.adj.map(a => a.slice());
    const portals = FFA.initPortals(ctx, 'off', rng, null);
    const alliances = FFA.makeAlliances(6);
    const S = { o: new Int8Array(42).fill(-1), t: new Int16Array(42), c: new Int8Array(6), k: 0, cap: 0, mv: 0 };
    FFA.autoSetup(S, 6, ctx, clData.start, rng);

    let deck = ctx.live.map((t, n) => ({ t, s: n % 3 }));
    deck.push({ t: -1, s: 3 }, { t: -1, s: 3 });
    for (let i = deck.length - 1; i > 0; i--) { const j = (rng() * (i + 1)) | 0; [deck[i], deck[j]] = [deck[j], deck[i]]; }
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
    const elimsBy = new Int16Array(6);
    const onEliminate = (killer, victim) => {
      const stolen = hands[victim].length;
      if (stolen > 0) { hands[killer].push(...hands[victim]); hands[victim] = []; S.c[killer] = hands[killer].length; S.c[victim] = 0; }
      if (!elimOrder.includes(victim)) { elimOrder.push(victim); elimsBy[killer]++; }
      return stolen;
    };

    let win = null, round = 0;
    let s2Ms = 0, s2Turns = 0;
    for (round = 0; round < MAX_ROUNDS; round++) {
      for (let p = 0; p < 6; p++) {
        if (!FFA.isAlive(S, p, ctx)) continue;
        const key = seats[p];
        const bot = FFA.getBot(key);
        S.mv = p; S.cap = 0;
        const opts = {
          nPlayers: 6, mode: 'dom', cards: 'fixed', roundIdx: round,
          portals, hands, alliances, alliancesOn: false,
          extra: round === 0 ? FFA.turnOrderBonus(6, p) : 0,
          rng, capSet: null, botKey: key
        };
        const checkWin = () => FFA.checkWinner(S, 6, ctx, opts);
        const t0 = key === 'seer2' ? performance.now() : 0;
        bot.playTurn(S, p, ctx, opts, {
          bbBattle: safeBBBattle, attack: safeAttack, doTrade, onEliminate, checkWin, isCap: () => false
        });
        if (key === 'seer2') { s2Ms += (performance.now() - t0); s2Turns++; }
        for (let q = 0; q < 6; q++) {
          if (q !== p && !elimOrder.includes(q) && !FFA.isAlive(S, q, ctx)) elimOrder.push(q);
        }
        win = checkWin();
        if (win) break;
        if (S.cap) drawCard(p);
      }
      if (win) break;
    }

    const roundsPlayed = win ? (round + 1) : MAX_ROUNDS;
    const ranks = new Array(6).fill(0);
    const pts = new Array(6).fill(0);
    for (let k = 0; k < elimOrder.length; k++) {
      const seat = elimOrder[k];
      const rank = 6 - k;
      ranks[seat] = rank;
      pts[seat] = WC_PTS[rank - 1];
    }
    if (win) {
      ranks[win.winner] = 1;
      pts[win.winner] = WC_PTS[0];
    } else {
      const alive = [];
      for (let q = 0; q < 6; q++) if (!elimOrder.includes(q)) alive.push(q);
      let sP = 0, sR = 0;
      for (let r = 1; r <= alive.length; r++) { sP += WC_PTS[r - 1]; sR += r; }
      for (const q of alive) { ranks[q] = sR / alive.length; pts[q] = sP / alive.length; }
    }
    return { seats, winner: win ? win.winner : -1, stalemate: !win, rounds: roundsPlayed, ranks, pts, elimsBy: Array.from(elimsBy), s2Ms, s2Turns };
  }

  const results = [];
  for (const job of workerData.jobs) results.push(simGame(job.seats, job.seed));
  parentPort.postMessage(results);
  return;
}

// ==================== MAIN THREAD ====================

async function runJobs(jobs, flags, cfg) {
  const nWorkers = Math.min(os.cpus().length, 4, jobs.length);
  const buckets = Array.from({ length: nWorkers }, () => []);
  jobs.forEach((j, idx) => buckets[idx % nWorkers].push(j));
  const t0 = Date.now();
  const all = await Promise.all(buckets.map(b => new Promise((resolve, reject) => {
    const w = new Worker(__filename, { workerData: { jobs: b, flags, cfg } });
    w.on('message', resolve);
    w.on('error', reject);
  })));
  const games = all.flat();
  const elapsed = (Date.now() - t0) / 1000;

  const byBot = {};
  let stalemates = 0, sumRounds = 0, s2Ms = 0, s2Turns = 0;
  for (const g of games) {
    if (g.stalemate) stalemates++;
    sumRounds += g.rounds;
    s2Ms += g.s2Ms;
    s2Turns += g.s2Turns;
    for (let s = 0; s < 6; s++) {
      const k = g.seats[s];
      if (!byBot[k]) byBot[k] = { g: 0, wins: 0, top2: 0, sixth: 0, pts: 0, rank: 0, elims: 0 };
      const st = byBot[k];
      st.g++;
      if (g.winner === s) st.wins++;
      if (g.ranks[s] <= 2.0) st.top2++;
      if (g.ranks[s] >= 5.5) st.sixth++;
      st.pts += g.pts[s];
      st.rank += g.ranks[s];
      st.elims += g.elimsBy[s];
    }
  }
  return { byBot, stalemates, games: games.length, avgRounds: sumRounds / games.length, elapsed, msPerTurn: s2Ms / Math.max(1, s2Turns) };
}

function make3v3Jobs(nPairs) {
  const jobs = [];
  for (let i = 0; i < nPairs; i++) {
    const seed = 50000 + i;
    jobs.push({ seats: ['seer2', 'seer1', 'seer2', 'seer1', 'seer2', 'seer1'], seed });
    jobs.push({ seats: ['seer1', 'seer2', 'seer1', 'seer2', 'seer1', 'seer2'], seed });
  }
  return jobs;
}

function makeApexJobs(nGames) {
  const line = ['seer2', 'seer1', 'reaper', 'killbot', 'dad', 'aiparam'];
  const jobs = [];
  for (let i = 0; i < nGames; i++) {
    const rot = i % 6;
    const seats = line.map((_, idx) => line[(idx + rot) % 6]);
    jobs.push({ seats, seed: 60000 + i });
  }
  return jobs;
}

function makeTop5Jobs(nGames) {
  const line = ['seer2', 'reaper', 'killbot', 'dad', 'ultimate', 'aiparam'];
  const jobs = [];
  for (let i = 0; i < nGames; i++) {
    const rot = i % 6;
    const seats = line.map((_, idx) => line[(idx + rot) % 6]);
    jobs.push({ seats, seed: 70000 + i });
  }
  return jobs;
}

function makeRandomJobs(nGames) {
  const botsJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'bots.json'), 'utf8'));
  const pool0 = botsJson.bots.map(b => b.key).filter(k => k !== 'seer2' && k !== 'seer1');
  const jobs = [];
  const rng = mulberry32(99123);
  for (let i = 0; i < nGames; i++) {
    const pool = pool0.slice();
    for (let j = pool.length - 1; j > 0; j--) { const r = (rng() * (j + 1)) | 0; [pool[j], pool[r]] = [pool[r], pool[j]]; }
    const seats = pool.slice(0, 5);
    seats.splice(i % 6, 0, 'seer2');
    jobs.push({ seats, seed: 90000 + i });
  }
  return jobs;
}

function printTable(title, res) {
  console.log(`\n=== ${title} (${res.games}g in ${res.elapsed.toFixed(1)}s | Stale: ${(100 * res.stalemates / res.games).toFixed(1)}% | AvgR: ${res.avgRounds.toFixed(1)} | Seer2: ${res.msPerTurn.toFixed(1)}ms/t) ===`);
  const rows = Object.entries(res.byBot).sort((a, b) => (b[1].pts / b[1].g) - (a[1].pts / a[1].g));
  console.log('Bot        | Games |  Win% | Top2% |  6th% | AvgPts | AvgRank | Elim/g');
  console.log('-----------+-------+-------+-------+-------+--------+---------+-------');
  for (const [k, st] of rows) {
    console.log(
      `${k.padEnd(10)} | ${String(st.g).padStart(5)} | ${(100 * st.wins / st.g).toFixed(1).padStart(5)}% | ${(100 * st.top2 / st.g).toFixed(1).padStart(5)}% | ${(100 * st.sixth / st.g).toFixed(1).padStart(5)}% | ${(st.pts / st.g).toFixed(2).padStart(6)} | ${(st.rank / st.g).toFixed(2).padStart(7)} | ${(st.elims / st.g).toFixed(2).padStart(6)}`
    );
  }
}

async function evalCandidate(label, flags, cfg, nPairs, nApex) {
  const r3 = await runJobs(make3v3Jobs(nPairs), flags, cfg);
  const rA = await runJobs(makeApexJobs(nApex), flags, cfg);
  const s2_3 = r3.byBot.seer2, s1_3 = r3.byBot.seer1;
  const s2_A = rA.byBot.seer2, s1_A = rA.byBot.seer1;
  const duelWin2 = 100 * s2_3.wins / r3.games;
  const duelWin1 = 100 * s1_3.wins / r3.games;
  const duelPts2 = s2_3.pts / s2_3.g;
  const apexWin2 = 100 * s2_A.wins / s2_A.g;
  const apexWin1 = 100 * s1_A.wins / s1_A.g;
  const apexPts2 = s2_A.pts / s2_A.g;
  const apexPts1 = s1_A.pts / s1_A.g;
  const stale = 100 * (r3.stalemates + rA.stalemates) / (r3.games + rA.games);
  console.log(
    `${label.padEnd(20)} | 3v3: S2 ${duelWin2.toFixed(1).padStart(5)}% vs S1 ${duelWin1.toFixed(1).padStart(5)}% (pts ${duelPts2.toFixed(2)}) | Apex: S2 ${apexWin2.toFixed(1).padStart(5)}% (${apexPts2.toFixed(2)}) vs S1 ${apexWin1.toFixed(1).padStart(5)}% (${apexPts1.toFixed(2)}) | Stale ${stale.toFixed(1)}% | ${rA.msPerTurn.toFixed(1)}ms`
  );
  return { label, duelWin2, duelPts2, apexWin2, apexWin1, apexPts2, apexPts1, stale, ms: rA.msPerTurn };
}

(async function main() {
  const args = process.argv.slice(2);
  if (args[0] === '--ablation') {
    const nPairs = parseInt(args[1] || '24', 10); // 48 paired 3v3 games (144 seats each)
    const nApex = parseInt(args[2] || '60', 10);  // 60 Apex games (10 full seat rotations)
    const ALL_OFF = {
      H1_CARD_OPT: false, H2_GM_OPENING: false, H3_HUB_RETAL: false, H4_CARD_SKIP_VULT: false,
      H5_PARK_CHIP: false, H6_GM_ENDGAME: false, H7_OPP_MODEL_V2: false, H8_INCOME_SURV: false
    };
    console.log(`\nRunning Paired-Seed Ablation (${nPairs * 2}g 3v3 + ${nApex}g Apex = ${nPairs * 2 + nApex}g per hypothesis):`);
    console.log('Variant              | 3v3 Paired Duel (S2 vs S1)              | Apex 6p (S2+S1 vs Top-4)                       | Stale  | Speed');
    console.log('---------------------+-----------------------------------------+------------------------------------------------+--------+-------');
    await evalCandidate('0. BASELINE (=S1)', ALL_OFF, null, nPairs, nApex);
    for (const k of Object.keys(ALL_OFF)) {
      const fl = Object.assign({}, ALL_OFF, { [k]: true });
      await evalCandidate(k, fl, null, nPairs, nApex);
    }
    return;
  }

  if (args[0] === '--test') {
    const spec = JSON.parse(args[1]);
    const label = args[2] || 'Custom';
    const nPairs = parseInt(args[3] || '30', 10);
    const nApex = parseInt(args[4] || '72', 10);
    await evalCandidate(label, spec.flags || {}, spec.cfg || {}, nPairs, nApex);
    return;
  }

  if (args[0] === '--round2') {
    const nPairs = parseInt(args[1] || '36', 10); // 72 paired 3v3 games (216 seats each)
    const nApex = parseInt(args[2] || '72', 10);  // 72 Apex games (12 full seat rotations)
    const H3 = { H3_HUB_RETAL: true };
    const specs = [
      { label: 'H3 (w=0.35)',         flags: H3, cfg: { HUB_MOBILITY_W: 0.35 } },
      { label: 'H3 (w=0.75)',         flags: H3, cfg: { HUB_MOBILITY_W: 0.75 } },
      { label: 'H3 (w=1.25)',         flags: H3, cfg: { HUB_MOBILITY_W: 1.25 } },
      { label: 'H3 (w=2.00)',         flags: H3, cfg: { HUB_MOBILITY_W: 2.00 } },
      { label: 'H3 + H5(ParkChip)',   flags: { ...H3, H5_PARK_CHIP: true }, cfg: { HUB_MOBILITY_W: 0.75 } },
      { label: 'H3 + H6(Endgame)',    flags: { ...H3, H6_GM_ENDGAME: true }, cfg: { HUB_MOBILITY_W: 0.75 } },
      { label: 'H3 + H9(GoodNbr)',    flags: { ...H3, H9_GOOD_NEIGHBOR: true }, cfg: { HUB_MOBILITY_W: 0.75 } },
      { label: 'H3 + H10(SuperCont)', flags: { ...H3, H10_SUPER_CONT: true }, cfg: { HUB_MOBILITY_W: 0.75 } },
      { label: 'H3 + H11(ChainKill)', flags: { ...H3, H11_CHAIN_KILL: true }, cfg: { HUB_MOBILITY_W: 0.75 } },
      { label: 'H3 + H12(TactPlus)',  flags: { ...H3, H12_TACTICAL_PLUS: true }, cfg: { HUB_MOBILITY_W: 0.75 } }
    ];
    console.log(`\nRunning Round 2 Tuning & Stacking (${nPairs * 2}g 3v3 + ${nApex}g Apex = ${nPairs * 2 + nApex}g per variant):`);
    console.log('Variant              | 3v3 Paired Duel (S2 vs S1)              | Apex 6p (S2+S1 vs Top-4)                       | Stale  | Speed');
    console.log('---------------------+-----------------------------------------+------------------------------------------------+--------+-------');
    for (const sp of specs) {
      await evalCandidate(sp.label, sp.flags, sp.cfg, nPairs, nApex);
    }
    return;
  }

  if (args[0] === '--round3') {
    const nPairs = parseInt(args[1] || '36', 10); // 72 paired 3v3 games
    const nApex = parseInt(args[2] || '72', 10);  // 72 Apex games
    const BASE = { H3_HUB_RETAL: true };
    const specs = [
      { label: 'C1: H3(1.25)',             flags: BASE, cfg: { HUB_MOBILITY_W: 1.25 } },
      { label: 'C2: H3(1.25)+H10',         flags: { ...BASE, H10_SUPER_CONT: true }, cfg: { HUB_MOBILITY_W: 1.25 } },
      { label: 'C3: H3(1.25)+H10+H13',     flags: { ...BASE, H10_SUPER_CONT: true, H13_MERGE_CLUSTERS: true }, cfg: { HUB_MOBILITY_W: 1.25 } },
      { label: 'C4: H3(1.25)+H10+Park',    flags: { ...BASE, H10_SUPER_CONT: true, H5_PARK_ONLY: true }, cfg: { HUB_MOBILITY_W: 1.25 } },
      { label: 'C5: H3(1.25)+H10+1v1',     flags: { ...BASE, H10_SUPER_CONT: true, H3_IN_1V1: true }, cfg: { HUB_MOBILITY_W: 1.25 } },
      { label: 'C6: H3+H10+H13+Park+1v1',  flags: { ...BASE, H10_SUPER_CONT: true, H13_MERGE_CLUSTERS: true, H5_PARK_ONLY: true, H3_IN_1V1: true, H11_CHAIN_KILL: true }, cfg: { HUB_MOBILITY_W: 1.25 } },
      { label: 'C7: C6 (BP=2.6, w=1.40)',  flags: { ...BASE, H10_SUPER_CONT: true, H13_MERGE_CLUSTERS: true, H5_PARK_ONLY: true, H3_IN_1V1: true, H11_CHAIN_KILL: true }, cfg: { HUB_MOBILITY_W: 1.40, BONUS_PERSIST: 2.6 } }
    ];
    console.log(`\nRunning Round 3 Champion Synergy Sweep (${nPairs * 2}g 3v3 + ${nApex}g Apex = ${nPairs * 2 + nApex}g per candidate):`);
    console.log('Variant              | 3v3 Paired Duel (S2 vs S1)              | Apex 6p (S2+S1 vs Top-4)                       | Stale  | Speed');
    console.log('---------------------+-----------------------------------------+------------------------------------------------+--------+-------');
    for (const sp of specs) {
      await evalCandidate(sp.label, sp.flags, sp.cfg, nPairs, nApex);
    }
    return;
  }

  if (args[0] === '--finalists') {
    const nPairs = parseInt(args[1] || '48', 10); // 96 paired 3v3 games (288 seats each!)
    const nApex = parseInt(args[2] || '96', 10);  // 96 Apex games (16 full seat rotations!)
    const specs = [
      { label: 'F1: H3+Park',             flags: { H3_HUB_RETAL: true, H5_PARK_ONLY: true }, cfg: { HUB_MOBILITY_W: 1.25 } },
      { label: 'F2: H3+Park+1v1',         flags: { H3_HUB_RETAL: true, H5_PARK_ONLY: true, H3_IN_1V1: true }, cfg: { HUB_MOBILITY_W: 1.25 } },
      { label: 'F3: H3+H10+Park+1v1',     flags: { H3_HUB_RETAL: true, H10_SUPER_CONT: true, H5_PARK_ONLY: true, H3_IN_1V1: true }, cfg: { HUB_MOBILITY_W: 1.25 } },
      { label: 'F4: F3+H11(Wild+Chain)',  flags: { H3_HUB_RETAL: true, H10_SUPER_CONT: true, H5_PARK_ONLY: true, H3_IN_1V1: true, H11_CHAIN_KILL: true }, cfg: { HUB_MOBILITY_W: 1.25 } }
    ];
    console.log(`\nRunning Finalist Shootout (${nPairs * 2}g 3v3 + ${nApex}g Apex = ${nPairs * 2 + nApex}g per finalist):`);
    console.log('Variant              | 3v3 Paired Duel (S2 vs S1)              | Apex 6p (S2+S1 vs Top-4)                       | Stale  | Speed');
    console.log('---------------------+-----------------------------------------+------------------------------------------------+--------+-------');
    for (const sp of specs) {
      await evalCandidate(sp.label, sp.flags, sp.cfg, nPairs, nApex);
    }
    return;
  }

  if (args[0] === '--v21') {
    const nPairs = parseInt(args[1] || '30', 10);  // 60g 3v3
    const nApex = parseInt(args[2] || '60', 10);   // 60g Apex
    const nRand = parseInt(args[3] || '120', 10);  // 120g Random-5 NON-SEER
    const botsJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'bots.json'), 'utf8'));
    const nonSeer = botsJson.bots.map(b => b.key).filter(k => k !== 'seer1' && k !== 'seer2');
    const randJobs = [];
    const rng = mulberry32(99123);
    for (let i = 0; i < nRand; i++) {
      const pool = nonSeer.slice();
      for (let j = pool.length - 1; j > 0; j--) { const r = (rng() * (j + 1)) | 0; [pool[j], pool[r]] = [pool[r], pool[j]]; }
      const seats = pool.slice(0, 5);
      seats.splice(i % 6, 0, 'seer2');
      randJobs.push({ seats, seed: 90000 + i });
    }

    const specs = [
      { label: 'S1: StrictPass+StrictPL(0.15)', flags: { V21_PASSIVE_OBS: true, V21_PASSIVE_LEADER: true }, cfg: { LEADER_BLEND: 0.15 } },
      { label: 'S2: StrictPass+TinyL(0.06)',    flags: { V21_PASSIVE_OBS: true, V21_LEADER_SHARE: true }, cfg: { LEADER_BASE: 0.06, LEADER_BLEND: 0.0, LEADER_TRIG: 9.0 } },
      { label: 'S3: StrictPass+TinyL(0.09)',    flags: { V21_PASSIVE_OBS: true, V21_LEADER_SHARE: true }, cfg: { LEADER_BASE: 0.09, LEADER_BLEND: 0.0, LEADER_TRIG: 9.0 } }
    ];
    console.log(`\nRunning Seer 2.1 3-Suite Test (${nPairs * 2}g 3v3 + ${nApex}g Apex + ${nRand}g Rand5-NonSeer):`);
    console.log('Variant                 | 3v3 (S2 vs S1)     | Apex (S2 vs S1)            | Rand5-NonSeer (Win% / Pts / Stale)');
    console.log('------------------------+--------------------+----------------------------+-----------------------------------');
    for (const sp of specs) {
      const r3 = await runJobs(make3v3Jobs(nPairs), sp.flags, sp.cfg);
      const rA = await runJobs(makeApexJobs(nApex), sp.flags, sp.cfg);
      const rR = await runJobs(randJobs, sp.flags, sp.cfg);
      const d2 = 100 * r3.byBot.seer2.wins / r3.games;
      const a2 = 100 * rA.byBot.seer2.wins / rA.byBot.seer2.g;
      const a1 = 100 * rA.byBot.seer1.wins / rA.byBot.seer1.g;
      const ap2 = rA.byBot.seer2.pts / rA.byBot.seer2.g;
      const rw = 100 * rR.byBot.seer2.wins / rR.byBot.seer2.g;
      const rp = rR.byBot.seer2.pts / rR.byBot.seer2.g;
      const rst = 100 * rR.stalemates / rR.games;
      console.log(
        `${sp.label.padEnd(23)} | ${d2.toFixed(1).padStart(5)}% (${(r3.byBot.seer2.pts / r3.byBot.seer2.g).toFixed(2)}) | ${a2.toFixed(1).padStart(5)}% (${ap2.toFixed(2)}) vs ${a1.toFixed(1).padStart(5)}% | ${rw.toFixed(1).padStart(5)}% | Pts ${rp.toFixed(2)} | Stale ${rst.toFixed(1)}%`
      );
    }
    return;
  }

  if (args[0] === '--full') {
    const n = parseInt(args[1] || '120', 10);
    printTable('Suite 1: 3x Seer 2 vs 3x Seer 1 Paired Duel', await runJobs(make3v3Jobs(n / 2), null, null));
    printTable('Suite 2: Seer 2 + Seer 1 vs Top-4 Finalists', await runJobs(makeApexJobs(n), null, null));
    printTable('Suite 3: Solo Seer 2 vs Top-5 Finalists', await runJobs(makeTop5Jobs(n), null, null));
    printTable('Suite 4: Solo Seer 2 vs Random-5 Non-Seer Field', await runJobs(makeRandomJobs(n), null, null));
    return;
  }

  console.log('Usage: --ablation | --test JSON LABEL | --full [N]');
})();
