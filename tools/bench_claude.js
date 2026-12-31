#!/usr/bin/env node
'use strict';

// Paired-seed 4-core benchmark with exact 95% confidence intervals for evaluating
// Power Share (G), min-3 sim, loop fix, dice sampling, and danger penalty
// under the true min-3 capture move-in rule on WC #8,035 Classic Fixed 6p FFA.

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

  function simGame(job) {
    const { seats, seed, idx, focusSeat } = job;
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
    const fSeat = focusSeat !== undefined ? focusSeat : seats.indexOf('seer2');
    const winKey = win ? seats[win.winner] : null;
    return {
      idx,
      won: fSeat >= 0 && win && win.winner === fSeat ? 1 : 0,
      teamWon: winKey === 'seer2' ? 1 : 0,
      s1Won: winKey === 'seer1' ? 1 : 0,
      top2: fSeat >= 0 && ranks[fSeat] <= 2.0 ? 1 : 0,
      pts: fSeat >= 0 ? pts[fSeat] : 0,
      stalemate: win ? 0 : 1,
      rounds: roundsPlayed,
      s2Ms, s2Turns
    };
  }

  parentPort.postMessage(workerData.jobs.map(simGame));
  return;
}

// ==================== MAIN THREAD ====================

const ALL_NON_SEER = JSON.parse(fs.readFileSync(path.join(ROOT, 'bots.json'), 'utf8'))
  .bots.map(b => b.key).filter(k => k !== 'seer1' && k !== 'seer2');

const TOP5 = ['reaper', 'aiparam', 'dad', 'killbot', 'ultimate'];
const APEX_OPPS = ['seer1', 'reaper', 'killbot', 'dad', 'aiparam'];

function makeTop5Jobs(nGames, baseSeed) {
  const jobs = [];
  for (let i = 0; i < nGames; i++) {
    const seat = i % 6;
    const rot = Math.floor(i / 6) % 5;
    const opp = TOP5.slice(rot).concat(TOP5.slice(0, rot));
    const seats = opp.slice();
    seats.splice(seat, 0, 'seer2');
    jobs.push({ idx: i, seats, seed: baseSeed + Math.floor(i / 6) * 101 + seat, focusSeat: seat });
  }
  return jobs;
}

function makeRandomJobs(nGames, baseSeed) {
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
    seats.splice(seat, 0, 'seer2');
    jobs.push({ idx: i, seats, seed: baseSeed + i * 101 + seat, focusSeat: seat });
  }
  return jobs;
}

function makeApexJobs(nGames, baseSeed) {
  const jobs = [];
  for (let i = 0; i < nGames; i++) {
    const seat = i % 6;
    const rot = Math.floor(i / 6) % 5;
    const opp = APEX_OPPS.slice(rot).concat(APEX_OPPS.slice(0, rot));
    const seats = opp.slice();
    seats.splice(seat, 0, 'seer2');
    jobs.push({ idx: i, seats, seed: baseSeed + Math.floor(i / 6) * 101 + seat, focusSeat: seat });
  }
  return jobs;
}

function make3v3Jobs(nPairs, baseSeed) {
  const jobs = [];
  for (let i = 0; i < nPairs; i++) {
    const seed = baseSeed + i * 101;
    jobs.push({ idx: i * 2, seats: ['seer2', 'seer1', 'seer2', 'seer1', 'seer2', 'seer1'], seed, focusSeat: 0 });
    jobs.push({ idx: i * 2 + 1, seats: ['seer1', 'seer2', 'seer1', 'seer2', 'seer1', 'seer2'], seed, focusSeat: 1 });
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
  let ms = 0, turns = 0;
  for (const g of games) { ms += g.s2Ms; turns += g.s2Turns; }
  return { games, elapsed, msPerTurn: ms / Math.max(1, turns) };
}

function summarize(name, run, baseRun, mode) {
  const G = run.games, n = G.length;
  const field = mode === '3v3' ? 'teamWon' : 'won';
  const win = G.reduce((s, x) => s + x[field], 0) / n;
  const top2 = G.reduce((s, x) => s + x.top2, 0) / n;
  const pts = G.reduce((s, x) => s + x.pts, 0) / n;
  const stale = G.reduce((s, x) => s + x.stalemate, 0) / n;
  const s1w = G.reduce((s, x) => s + x.s1Won, 0) / n;

  let diffStr = '    (base)     ';
  if (baseRun) {
    const B = baseRun.games;
    const diffs = G.map((x, i) => x[field] - B[i][field]);
    const mean = diffs.reduce((s, d) => s + d, 0) / n;
    const variance = diffs.reduce((s, d) => s + (d - mean) * (d - mean), 0) / n;
    const ci = 1.96 * Math.sqrt(variance / n);
    diffStr = `${(mean * 100 >= 0 ? '+' : '')}${(mean * 100).toFixed(1).padStart(5)} ± ${(ci * 100).toFixed(1)}pp`;
  }
  const extra = mode === 'apex' ? ` | S1=${(s1w * 100).toFixed(1)}%` : (mode === '3v3' ? ` | S1team=${(s1w * 100).toFixed(1)}%` : '');
  console.log(
    `${name.padEnd(26)} | Win ${(win * 100).toFixed(1).padStart(5)}% (${diffStr}) | T2 ${(top2 * 100).toFixed(1).padStart(5)}% | Pts ${pts.toFixed(2)} | Stale ${(stale * 100).toFixed(1)}% | ${run.msPerTurn.toFixed(1)}ms/t (${run.elapsed.toFixed(1)}s)${extra}`
  );
  return { name, win, top2, pts, stale, msPerTurn: run.msPerTurn, run };
}

const PURE_S1_FLAGS = {
  H3_HUB_RETAL: false, H5_PARK_ONLY: false, H3_IN_1V1: false, V21_PASSIVE_OBS: false, H11_CHAIN_KILL: false
};

async function main() {
  const mode = process.argv[2] || 'expA';
  const N = +(process.argv[3] || 240);

  if (mode === 'expA_top5' || mode === 'expA_rand' || mode === 'expA_apex') {
    const isTop5 = mode === 'expA_top5';
    const isRand = mode === 'expA_rand';
    const jobs = isTop5 ? makeTop5Jobs(N, 200000) : (isRand ? makeRandomJobs(N, 300000) : makeApexJobs(N, 400000));
    const tag = isTop5 ? 'top5' : (isRand ? 'rand' : 'apex');

    const variants = isTop5 || isRand ? [
      { name: 'S2_base_G1.0',       flags: {},            cfg: { POWER_G: 1.0 } },
      { name: 'S1_pure_G1.0',       flags: PURE_S1_FLAGS, cfg: { POWER_G: 1.0 } },
      { name: 'S2_G1.5',            flags: {},            cfg: { POWER_G: 1.5 } },
      { name: 'S2_G2.0',            flags: {},            cfg: { POWER_G: 2.0 } },
      { name: 'S2_G3.0',            flags: {},            cfg: { POWER_G: 3.0 } }
    ] : [
      { name: 'S2_base_G1.0',       flags: {},            cfg: { POWER_G: 1.0 } },
      { name: 'S2_G1.5',            flags: {},            cfg: { POWER_G: 1.5 } },
      { name: 'S2_G2.0',            flags: {},            cfg: { POWER_G: 2.0 } },
      { name: 'S2_G3.0',            flags: {},            cfg: { POWER_G: 3.0 } },
      { name: 'S2_G2.0_hub0.75',    flags: {},            cfg: { POWER_G: 2.0, HUB_MOBILITY_W: 0.75 } }
    ];

    console.log(`\n=== ${mode.toUpperCase()} (${N} games, min-3 rule) ===`);
    const base = await runBatch(jobs, variants[0].flags, variants[0].cfg);
    summarize(variants[0].name, base, null, tag);
    for (const v of variants.slice(1)) {
      const r = await runBatch(jobs, v.flags, v.cfg);
      summarize(v.name, r, base, tag);
    }
  } else if (mode === 'expA_hub') {
    // Test hub weight interaction with best G + compare vs S1_pure_G
    const bestG = +(process.argv[4] || 2.0);
    const jobsTop5 = makeTop5Jobs(N, 200000);
    const jobsRand = makeRandomJobs(N, 300000);
    const variants = [
      { name: `S2_G${bestG}_hub1.25`, flags: {}, cfg: { POWER_G: bestG, HUB_MOBILITY_W: 1.25 } },
      { name: `S2_G${bestG}_hub0.75`, flags: {}, cfg: { POWER_G: bestG, HUB_MOBILITY_W: 0.75 } },
      { name: `S2_G${bestG}_noH3`,    flags: { H3_HUB_RETAL: false, H3_IN_1V1: false }, cfg: { POWER_G: bestG } },
      { name: `S1_pure_G${bestG}`,    flags: PURE_S1_FLAGS, cfg: { POWER_G: bestG } }
    ];
    console.log(`\n=== HUB INTERACTION Top-5 (${N}g, G=${bestG}) ===`);
    const b1 = await runBatch(jobsTop5, variants[0].flags, variants[0].cfg);
    summarize(variants[0].name, b1, null, 'top5');
    for (const v of variants.slice(1)) summarize(v.name, await runBatch(jobsTop5, v.flags, v.cfg), b1, 'top5');
    console.log(`\n=== HUB INTERACTION Random-5 (${N}g, G=${bestG}) ===`);
    const b2 = await runBatch(jobsRand, variants[0].flags, variants[0].cfg);
    summarize(variants[0].name, b2, null, 'rand');
    for (const v of variants.slice(1)) summarize(v.name, await runBatch(jobsRand, v.flags, v.cfg), b2, 'rand');
  } else if (mode === 'expB_top5' || mode === 'expB_rand') {
    const bestG = +(process.argv[4] || 2.0);
    const hubW = +(process.argv[5] || 1.25);
    const isTop5 = mode === 'expB_top5';
    const jobs = isTop5 ? makeTop5Jobs(N, 250000) : makeRandomJobs(N, 350000);
    const tag = isTop5 ? 'top5' : 'rand';
    const baseCfg = { POWER_G: bestG, HUB_MOBILITY_W: hubW };

    const variants = [
      { name: `BASE_G${bestG}_h${hubW}`,      flags: {},                    cfg: baseCfg },
      { name: '+MIN3_SIM',                    flags: { MIN3_SIM: true },    cfg: baseCfg },
      { name: '+LOOP_FIX (!broken)',          flags: { LOOP_FIX: true },    cfg: baseCfg },
      { name: '+LOOP_FIX_ALL (Claude)',       flags: { LOOP_FIX_ALL: true },cfg: baseCfg },
      { name: '+DICE_8',                      flags: {},                    cfg: { ...baseCfg, DICE_SAMPLES: 8 } },
      { name: '+DANGER_0.2',                  flags: {},                    cfg: { ...baseCfg, DANGER_W: 0.2 } },
      { name: '+DANGER_0.5',                  flags: {},                    cfg: { ...baseCfg, DANGER_W: 0.5 } }
    ];

    console.log(`\n=== ${mode.toUpperCase()} (${N} games, seeds ${isTop5 ? '250000+' : '350000+'}, min-3 rule) ===`);
    const base = await runBatch(jobs, variants[0].flags, variants[0].cfg);
    summarize(variants[0].name, base, null, tag);
    for (const v of variants.slice(1)) {
      const r = await runBatch(jobs, v.flags, v.cfg);
      summarize(v.name, r, base, tag);
    }
  } else if (mode === 'combo_top5' || mode === 'combo_rand') {
    const isTop5 = mode === 'combo_top5';
    const jobs = isTop5 ? makeTop5Jobs(N, 600000) : makeRandomJobs(N, 650000);
    const tag = isTop5 ? 'top5' : 'rand';
    const variants = [
      { name: 'C0_S2_old (G=1)',             flags: {},                                        cfg: { POWER_G: 1.0 } },
      { name: 'C1_G1.5+MIN3+LOOP',           flags: { MIN3_SIM: true, LOOP_FIX_ALL: true },    cfg: { POWER_G: 1.5 } },
      { name: 'C2_G2.0+MIN3+LOOP',           flags: { MIN3_SIM: true, LOOP_FIX_ALL: true },    cfg: { POWER_G: 2.0 } },
      { name: 'C3_C1+DANGER0.2',             flags: { MIN3_SIM: true, LOOP_FIX_ALL: true },    cfg: { POWER_G: 1.5, DANGER_W: 0.2 } },
      { name: 'C4_C1+DICE8',                 flags: { MIN3_SIM: true, LOOP_FIX_ALL: true },    cfg: { POWER_G: 1.5, DICE_SAMPLES: 8 } },
      { name: 'C5_C2+DANGER0.2+DICE8',       flags: { MIN3_SIM: true, LOOP_FIX_ALL: true },    cfg: { POWER_G: 2.0, DANGER_W: 0.2, DICE_SAMPLES: 8 } }
    ];
    console.log(`\n=== ${mode.toUpperCase()} (${N} games, seeds ${isTop5 ? '600000+' : '650000+'}, min-3 rule) ===`);
    const base = await runBatch(jobs, variants[0].flags, variants[0].cfg);
    summarize(variants[0].name, base, null, tag);
    for (const v of variants.slice(1)) {
      const r = await runBatch(jobs, v.flags, v.cfg);
      summarize(v.name, r, base, tag);
    }
  } else if (mode === 'combo_apex') {
    const jobs = makeApexJobs(N, 450000);
    const variants = [
      { name: 'C0_S2_old (G=1)',       flags: {},                                     cfg: { POWER_G: 1.0 } },
      { name: 'C1_G1.5+MIN3+LOOP',     flags: { MIN3_SIM: true, LOOP_FIX_ALL: true }, cfg: { POWER_G: 1.5 } },
      { name: 'C2_G2.0+MIN3+LOOP',     flags: { MIN3_SIM: true, LOOP_FIX_ALL: true }, cfg: { POWER_G: 2.0 } },
      { name: 'C3_C1+DANGER0.2',       flags: { MIN3_SIM: true, LOOP_FIX_ALL: true }, cfg: { POWER_G: 1.5, DANGER_W: 0.2 } },
      { name: 'C3b_C2+DANGER0.2',      flags: { MIN3_SIM: true, LOOP_FIX_ALL: true }, cfg: { POWER_G: 2.0, DANGER_W: 0.2 } }
    ];
    console.log(`\n=== COMBO_APEX (${N} games, seeds 450000+, min-3 rule) ===`);
    const base = await runBatch(jobs, variants[0].flags, variants[0].cfg);
    summarize(variants[0].name, base, null, 'apex');
    for (const v of variants.slice(1)) {
      const r = await runBatch(jobs, v.flags, v.cfg);
      summarize(v.name, r, base, 'apex');
    }
  } else if (mode === 'confirm_top5' || mode === 'confirm_rand' || mode === 'confirm_apex' || mode === 'confirm_3v3') {
    const cfgJson = JSON.parse(process.argv[4] || '{}');
    const cFlags = cfgJson.flags || {};
    const cCfg = cfgJson.cfg || {};
    const label = process.argv[5] || 'CANDIDATE';

    console.log(`\n=== HELD-OUT ${mode.toUpperCase()} (${N} games, min-3 rule) ===`);
    console.log('Candidate:', label, JSON.stringify({ flags: cFlags, cfg: cCfg }));

    if (mode === 'confirm_top5') {
      const jobs = makeTop5Jobs(N, 700000);
      const b = await runBatch(jobs, {}, {});
      summarize('Seer2_old (G=1)', b, null, 'top5');
      const s1 = await runBatch(jobs, PURE_S1_FLAGS, {});
      summarize('Seer1_pure (G=1)', s1, b, 'top5');
      const c = await runBatch(jobs, cFlags, cCfg);
      summarize(label, c, b, 'top5');
    } else if (mode === 'confirm_rand') {
      const jobs = makeRandomJobs(N, 800000);
      const b = await runBatch(jobs, {}, {});
      summarize('Seer2_old (G=1)', b, null, 'rand');
      const s1 = await runBatch(jobs, PURE_S1_FLAGS, {});
      summarize('Seer1_pure (G=1)', s1, b, 'rand');
      const c = await runBatch(jobs, cFlags, cCfg);
      summarize(label, c, b, 'rand');
    } else if (mode === 'confirm_apex') {
      const jobs = makeApexJobs(N, 900000);
      const b = await runBatch(jobs, {}, {});
      summarize('Seer2_old (G=1)', b, null, 'apex');
      const c = await runBatch(jobs, cFlags, cCfg);
      summarize(label, c, b, 'apex');
    } else if (mode === 'confirm_3v3') {
      const jobs = make3v3Jobs(Math.floor(N / 2), 950000);
      const b = await runBatch(jobs, {}, {});
      summarize('Seer2_old (G=1)', b, null, '3v3');
      const c = await runBatch(jobs, cFlags, cCfg);
      summarize(label, c, b, '3v3');
    }
  }
}

main().catch(e => { console.error(e); process.exit(1); });
