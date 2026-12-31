#!/usr/bin/env node
'use strict';

// Paired-seed 4-core benchmark harness for Seer 3 vs Seer 2, Seer 1, Top-5, Random-5,
// Apex (Seer3 + Seer2 vs Top-4), 3v3 Duel (Seer3 vs Seer2), and stress lobbies
// (2-Turtle, 2-Brawler, 6x Seer3 mirrors).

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
  require(path.join(ROOT, 'js/seer2.js'));
  const SEER3 = require(path.join(ROOT, 'js/seer3.js'));

  if (workerData.flags) Object.assign(SEER3.FLAGS, workerData.flags);
  if (workerData.cfg) Object.assign(SEER3.CFG, workerData.cfg);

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

  function simGame(job) {
    const { seats, seed, idx, focusSeat, focusKey } = job;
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
    const doTrade = (p, idxArr) => {
      const cs = idxArr.map(i => hands[p][i]);
      const spot = FFA.bonusSpot(cs, S, p);
      const v = FFA.setValue(cs, 'fixed', S.k);
      hands[p] = hands[p].filter((_, i) => !idxArr.includes(i));
      discard.push(...cs);
      S.k++; S.c[p] = hands[p].length;
      if (spot >= 0) S.t[spot] += 2;
      return { v, spot, cs };
    };

    const elimOrder = [];
    const onEliminate = (killer, victim) => {
      const stolen = hands[victim].length;
      if (stolen > 0) { hands[killer].push(...hands[victim]); hands[victim] = []; S.c[killer] = hands[killer].length; S.c[victim] = 0; }
      if (!elimOrder.includes(victim)) elimOrder.push(victim);
      return stolen;
    };

    let win = null, round = 0;
    let fMs = 0, fTurns = 0, maxTurnMs = 0;
    const fKey = focusKey || 'seer3';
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
        const t0 = key === fKey ? performance.now() : 0;
        bot.playTurn(S, p, ctx, opts, {
          bbBattle: safeBBBattle, attack: safeAttack, doTrade, onEliminate, checkWin, isCap: () => false
        });
        if (key === fKey) {
          const dt = performance.now() - t0;
          fMs += dt; fTurns++;
          if (dt > maxTurnMs) maxTurnMs = dt;
        }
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
    const fSeat = focusSeat !== undefined ? focusSeat : seats.indexOf(fKey);
    const winKey = win ? seats[win.winner] : null;
    // Team average points for 3v3
    let teamPts = 0, teamCnt = 0;
    for (let s = 0; s < 6; s++) if (seats[s] === fKey) { teamPts += pts[s]; teamCnt++; }
    return {
      idx,
      won: fSeat >= 0 && win && win.winner === fSeat ? 1 : 0,
      teamWon: winKey === fKey ? 1 : 0,
      s2Won: winKey === 'seer2' ? 1 : 0,
      top2: fSeat >= 0 && ranks[fSeat] <= 2.0 ? 1 : 0,
      pts: fSeat >= 0 ? pts[fSeat] : 0,
      teamPts: teamCnt ? teamPts / teamCnt : 0,
      stalemate: win ? 0 : 1,
      rounds: roundsPlayed,
      fMs, fTurns, maxTurnMs
    };
  }

  parentPort.postMessage(workerData.jobs.map(simGame));
  return;
}

// ==================== MAIN THREAD ====================

const ALL_NON_SEER = JSON.parse(fs.readFileSync(path.join(ROOT, 'bots.json'), 'utf8'))
  .bots.map(b => b.key).filter(k => k !== 'seer1' && k !== 'seer2' && k !== 'seer3');

const TOP5 = ['reaper', 'aiparam', 'dad', 'killbot', 'ultimate'];

function makeTop5Jobs(nGames, baseSeed, focusKey) {
  const jobs = [];
  for (let i = 0; i < nGames; i++) {
    const seat = i % 6;
    const rot = Math.floor(i / 6) % 5;
    const opp = TOP5.slice(rot).concat(TOP5.slice(0, rot));
    const seats = opp.slice();
    seats.splice(seat, 0, focusKey);
    jobs.push({ idx: i, seats, seed: baseSeed + Math.floor(i / 6) * 101 + seat, focusSeat: seat, focusKey });
  }
  return jobs;
}

function makeRandomJobs(nGames, baseSeed, focusKey) {
  const jobs = [];
  for (let i = 0; i < nGames; i++) {
    const seat = i % 6;
    const r = mulberry32(baseSeed + i * 7919 + 13);
    const pool = ALL_NON_SEER.slice();
    for (let j = pool.length - 1; j > 0; j--) {
      const k = Math.floor(r() * (j + 1));
      [pool[j], pool[k]] = [pool[k], pool[j]];
    }
    const seats = pool.slice(0, 5);
    seats.splice(seat, 0, focusKey);
    jobs.push({ idx: i, seats, seed: baseSeed + i * 101 + seat, focusSeat: seat, focusKey });
  }
  return jobs;
}

function makeApexS2Jobs(nGames, baseSeed) {
  const opps = ['seer2', 'reaper', 'killbot', 'dad', 'aiparam'];
  const jobs = [];
  for (let i = 0; i < nGames; i++) {
    const seat = i % 6;
    const rot = Math.floor(i / 6) % 5;
    const opp = opps.slice(rot).concat(opps.slice(0, rot));
    const seats = opp.slice();
    seats.splice(seat, 0, 'seer3');
    jobs.push({ idx: i, seats, seed: baseSeed + Math.floor(i / 6) * 101 + seat, focusSeat: seat, focusKey: 'seer3' });
  }
  return jobs;
}

function make3v3S2Jobs(nPairs, baseSeed) {
  const jobs = [];
  for (let i = 0; i < nPairs; i++) {
    const seed = baseSeed + i * 101;
    jobs.push({ idx: i * 2, seats: ['seer3', 'seer2', 'seer3', 'seer2', 'seer3', 'seer2'], seed, focusSeat: 0, focusKey: 'seer3' });
    jobs.push({ idx: i * 2 + 1, seats: ['seer2', 'seer3', 'seer2', 'seer3', 'seer2', 'seer3'], seed, focusSeat: 1, focusKey: 'seer3' });
  }
  return jobs;
}

function makeStressJobs(kind, nGames, baseSeed, focusKey) {
  const jobs = [];
  const lineup = kind === '2turtle' ? ['shaft', 'shaft', 'reaper', 'killbot', 'dad']
    : kind === '2brawler' ? ['angry', 'angry', 'reaper', 'killbot', 'dad']
    : [focusKey, focusKey, focusKey, focusKey, focusKey];
  for (let i = 0; i < nGames; i++) {
    const seat = i % 6;
    const seats = lineup.slice();
    seats.splice(seat, 0, focusKey);
    jobs.push({ idx: i, seats, seed: baseSeed + i * 101 + seat, focusSeat: seat, focusKey });
  }
  return jobs;
}

async function runBatch(jobs, flags, cfg) {
  const nWorkers = Math.min(os.cpus().length, 4, jobs.length);
  const buckets = Array.from({ length: nWorkers }, () => []);
  jobs.forEach((j, idx) => buckets[idx % nWorkers].push(j));
  const t0 = Date.now();
  const res = await Promise.all(buckets.map(b => new Promise((resolve, reject) => {
    const w = new Worker(__filename, { workerData: { jobs: b, flags, cfg } });
    w.on('message', resolve);
    w.on('error', reject);
  })));
  const games = res.flat().sort((a, b) => a.idx - b.idx);
  const elapsed = (Date.now() - t0) / 1000;
  let ms = 0, turns = 0, maxT = 0;
  for (const g of games) { ms += g.fMs; turns += g.fTurns; if (g.maxTurnMs > maxT) maxT = g.maxTurnMs; }
  return { games, elapsed, msPerTurn: ms / Math.max(1, turns), maxTurnMs: maxT };
}

function summarize(name, run, baseRun, mode) {
  const G = run.games, n = G.length;
  const field = mode === '3v3' ? 'teamWon' : 'won';
  const ptsField = mode === '3v3' ? 'teamPts' : 'pts';
  const win = G.reduce((s, x) => s + x[field], 0) / n;
  const top2 = G.reduce((s, x) => s + x.top2, 0) / n;
  const pts = G.reduce((s, x) => s + x[ptsField], 0) / n;
  const stale = G.reduce((s, x) => s + x.stalemate, 0) / n;
  const avgR = G.reduce((s, x) => s + x.rounds, 0) / n;
  const s2w = G.reduce((s, x) => s + x.s2Won, 0) / n;

  let diffStr = '    (base)     ';
  if (baseRun) {
    const B = baseRun.games;
    const diffs = G.map((x, i) => x[field] - B[i][field]);
    const mean = diffs.reduce((s, d) => s + d, 0) / n;
    const variance = diffs.reduce((s, d) => s + (d - mean) * (d - mean), 0) / n;
    const ci = 1.96 * Math.sqrt(variance / n);
    diffStr = `${(mean * 100 >= 0 ? '+' : '')}${(mean * 100).toFixed(1).padStart(5)} ± ${(ci * 100).toFixed(1)}pp`;
  }
  const extra = mode === 'apex' ? ` | S2=${(s2w * 100).toFixed(1)}%` : (mode === '3v3' ? ` | S2team=${(s2w * 100).toFixed(1)}%` : '');
  console.log(
    `${name.padEnd(26)} | Win ${(win * 100).toFixed(1).padStart(5)}% (${diffStr}) | T2 ${(top2 * 100).toFixed(1).padStart(5)}% | Pts ${pts.toFixed(2)} | Stale ${(stale * 100).toFixed(1)}% | R=${avgR.toFixed(1)} | ${run.msPerTurn.toFixed(1)}ms/t (${run.elapsed.toFixed(1)}s)${extra}`
  );
  return { name, win, top2, pts, stale, msPerTurn: run.msPerTurn, run };
}

const OFF_S1 = { S3_DP1D_CHAIN: false, S3_HELD_KARP: false, S3_NWST_ELIM: false, S3_SWEEP_BB: false };

async function main() {
  const mode = process.argv[2] || 'stage1';
  const N = +(process.argv[3] || 240);

  if (mode === 'stage1_ablate') {
    const jobsTop5 = makeTop5Jobs(N, 1100000, 'seer3');
    console.log(`\n=== STAGE 1 ABLATION: Top-5 (${N}g, seeds 1100000+) ===`);
    const base = await runBatch(jobsTop5, OFF_S1, {});
    summarize('Seer2_equiv (Stage1 OFF)', base, null, 'top5');
    for (const [nm, fl] of [
      ['+S3_DP1D_CHAIN', Object.assign({}, OFF_S1, { S3_DP1D_CHAIN: true })],
      ['+S3_HELD_KARP',  Object.assign({}, OFF_S1, { S3_HELD_KARP: true })],
      ['+S3_NWST_ELIM',  Object.assign({}, OFF_S1, { S3_NWST_ELIM: true })],
      ['+S3_SWEEP_BB',   Object.assign({}, OFF_S1, { S3_SWEEP_BB: true })],
      ['ALL_STAGE1',     {}]
    ]) {
      summarize(nm, await runBatch(jobsTop5, fl, {}), base, 'top5');
    }
  } else if (mode === 'stage1_gate') {
    const fJson = JSON.parse(process.argv[4] || '{}');
    const flags = fJson.flags || {};
    const cfg = fJson.cfg || {};
    const label = process.argv[5] || 'Seer3_Stage1';

    console.log(`\n=== STAGE 1 GATE (${N}g/suite, fresh seeds 1200000+) ===`);
    const jT5_s2 = makeTop5Jobs(N, 1200000, 'seer2');
    const jT5_s3 = makeTop5Jobs(N, 1200000, 'seer3');
    console.log(`--- Top-5 (${N}g) ---`);
    const b1 = await runBatch(jT5_s2, {}, {});
    summarize('Seer2 (shipped G=2)', b1, null, 'top5');
    const r1 = await runBatch(jT5_s3, flags, cfg);
    summarize(label, r1, b1, 'top5');

    const jR5_s2 = makeRandomJobs(N, 1300000, 'seer2');
    const jR5_s3 = makeRandomJobs(N, 1300000, 'seer3');
    console.log(`--- Random-5 (${N}g) ---`);
    const b2 = await runBatch(jR5_s2, {}, {});
    summarize('Seer2 (shipped G=2)', b2, null, 'rand');
    const r2 = await runBatch(jR5_s3, flags, cfg);
    summarize(label, r2, b2, 'rand');

    const nH2H = Math.min(N, 180);
    console.log(`--- Apex: Seer3 + Seer2 vs Top-4 (${nH2H}g) ---`);
    const r3 = await runBatch(makeApexS2Jobs(nH2H, 1400000), flags, cfg);
    summarize(label + ' vs S2', r3, null, 'apex');

    console.log(`--- 3v3 Paired Duel: Seer3 vs Seer2 (${nH2H}g) ---`);
    const r4 = await runBatch(make3v3S2Jobs(Math.floor(nH2H / 2), 1500000), flags, cfg);
    summarize(label + ' 3v3 vs S2', r4, null, '3v3');
  } else if (mode === 'stage23_ablate') {
    const suite = process.argv[4] || 'top5';
    const jobs = suite === 'rand' ? makeRandomJobs(N, 1750000, 'seer3')
      : (suite === 'apex' ? makeApexS2Jobs(N, 1800000) : makeTop5Jobs(N, 1700000, 'seer3'));
    console.log(`\n=== STAGE 2+3 ABLATION (${suite.toUpperCase()}, ${N}g) ===`);
    const base = await runBatch(jobs, { S3_DEEPSETS: false, S3_HMM_OPP: false, S3_ENDGAME_GT: false }, {});
    summarize('S3_Stage1 (base)', base, null, suite);
    for (const [nm, fl, cf] of [
      ['+DeepSets (b=0.25)',   { S3_DEEPSETS: true }, { NN_BLEND: 0.25 }],
      ['+DeepSets (b=0.45)',   { S3_DEEPSETS: true }, { NN_BLEND: 0.45 }],
      ['+DeepSets (b=0.75)',   { S3_DEEPSETS: true }, { NN_BLEND: 0.75 }],
      ['+DeepSets (pure 1.0)', { S3_DEEPSETS: true }, { NN_BLEND: 1.00 }],
      ['+HMM_OPP',             { S3_HMM_OPP: true },  {}],
      ['+ENDGAME_GT',          { S3_ENDGAME_GT: true }, {}],
      ['ALL (DS0.35+HMM+GT)',  { S3_DEEPSETS: true, S3_HMM_OPP: true, S3_ENDGAME_GT: true }, { NN_BLEND: 0.35 }]
    ]) {
      summarize(nm, await runBatch(jobs, fl, cf), base, suite);
    }
  } else if (mode === 'finalist_shootout') {
    const vars = [
      ['S3_Stage1 (base)',      { S3_DEEPSETS: false, S3_HMM_OPP: false, S3_ENDGAME_GT: false }, {}],
      ['S3_S1+HMM',             { S3_DEEPSETS: false, S3_HMM_OPP: true,  S3_ENDGAME_GT: false }, {}],
      ['S3_S1+HMM+DS(0.30)',    { S3_DEEPSETS: true,  S3_HMM_OPP: true,  S3_ENDGAME_GT: false }, { NN_BLEND: 0.30 }],
      ['S3_S1+HMM+DS(0.45)',    { S3_DEEPSETS: true,  S3_HMM_OPP: true,  S3_ENDGAME_GT: false }, { NN_BLEND: 0.45 }]
    ];
    console.log(`\n=== FINALIST SHOOTOUT: RANDOM-5 (${N}g, seeds 1850000+) ===`);
    const jR = makeRandomJobs(N, 1850000, 'seer3');
    const bR = await runBatch(jR, vars[0][1], vars[0][2]);
    summarize(vars[0][0], bR, null, 'rand');
    for (const v of vars.slice(1)) summarize(v[0], await runBatch(jR, v[1], v[2]), bR, 'rand');

    console.log(`\n=== FINALIST SHOOTOUT: APEX Seer3+Seer2 vs Top-4 (${N}g, seeds 1900000+) ===`);
    const jA = makeApexS2Jobs(N, 1900000);
    const bA = await runBatch(jA, vars[0][1], vars[0][2]);
    summarize(vars[0][0], bA, null, 'apex');
    for (const v of vars.slice(1)) summarize(v[0], await runBatch(jA, v[1], v[2]), bA, 'apex');
  } else if (mode === 'stress') {
    const fJson = JSON.parse(process.argv[4] || '{}');
    const flags = fJson.flags || {};
    const cfg = fJson.cfg || {};
    const label = process.argv[5] || 'Seer3';
    for (const kind of ['2turtle', '2brawler', 'mirror']) {
      console.log(`\n--- Stress Lobby: ${kind} (${N}g) ---`);
      if (kind !== 'mirror') {
        const b = await runBatch(makeStressJobs(kind, N, 1600000, 'seer2'), {}, {});
        summarize('Seer2 (' + kind + ')', b, null, 'top5');
        const r = await runBatch(makeStressJobs(kind, N, 1600000, 'seer3'), flags, cfg);
        summarize(label + ' (' + kind + ')', r, b, 'top5');
      } else {
        const r = await runBatch(makeStressJobs(kind, N, 1600000, 'seer3'), flags, cfg);
        summarize(label + ' (6x mirror)', r, null, 'top5');
      }
    }
  }
}

main().catch(e => { console.error(e); process.exit(1); });
