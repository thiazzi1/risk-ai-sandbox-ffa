#!/usr/bin/env node
'use strict';

// Paired-Seed Step-by-Step Diplomacy Ablation Runner
// Reuses the exact same baseline simulation across all step configs on identical seeds,
// reporting win rate ±95% CI, paired diff ±95% CI, WC points, Snowballer win%,
// attacked index (1.00x = table average), slow rolls/game, stalemates%, and ms/turn.

const { performance } = require('perf_hooks');
const path = require('path');
const os = require('os');
const { Worker } = require('worker_threads');

const BENCH_WORKER = path.join(__dirname, 'bench_diplomacy.js');
const TOP5 = ['reaper', 'aiparam', 'dad', 'killbot', 'ultimate'];
const NON_SEER_20 = [
  'reaper', 'aiparam', 'dad', 'killbot', 'ultimate', 'master', 'mpmix', 'mars',
  'yura', 'bort', 'quo', 'aminian', 'totalrisk', 'communist', 'shaft', 'smg',
  'angry', 'basic', 'stinky', 'neutral'
];
const S3_DIP5 = ['s3_grudge', 's3_bully', 's3_table', 's3_snowballer', 's3_table'];
const S3_DIP4 = ['s3_grudge', 's3_bully', 's3_table', 's3_snowballer'];
const S3_DIP3 = ['s3_grudge', 's3_bully', 's3_snowballer'];

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeJobs(suite, focusKey, nGames, baseSeed) {
  const jobs = [];
  for (let g = 0; g < nGames; g++) {
    const seat = g % 6;
    const seed = baseSeed + g * 17;
    const rng = mulberry32(seed ^ 0x9e3779b9);
    let seats;
    if (suite === 'top5') {
      const rot = Math.floor(g / 6) % 5;
      const opp = TOP5.slice(rot).concat(TOP5.slice(0, rot));
      seats = opp.slice(); seats.splice(seat, 0, focusKey);
    } else if (suite === 'rand5') {
      const pool = NON_SEER_20.slice();
      for (let i = pool.length - 1; i > 0; i--) { const j = (rng() * (i + 1)) | 0; [pool[i], pool[j]] = [pool[j], pool[i]]; }
      seats = pool.slice(0, 5); seats.splice(seat, 0, focusKey);
    } else if (suite === 's3_dip5') {
      const rot = Math.floor(g / 6) % 5;
      const opp = S3_DIP5.slice(rot).concat(S3_DIP5.slice(0, rot));
      seats = opp.slice(); seats.splice(seat, 0, focusKey);
    } else if (suite === 's3_mix2') {
      const opp = S3_DIP4.slice();
      const s1 = g % 6, s2 = (s1 + 3) % 6;
      seats = new Array(6); seats[s1] = focusKey; seats[s2] = focusKey;
      let k = 0; for (let i = 0; i < 6; i++) if (!seats[i]) seats[i] = opp[k++];
    } else if (suite === 's3_mix3') {
      const opp = S3_DIP3.slice();
      const off = g % 2;
      seats = new Array(6);
      for (let i = 0; i < 6; i++) seats[i] = (i % 2 === off) ? focusKey : opp[Math.floor(i / 2)];
    } else if (suite === 's3_mix6') {
      seats = [focusKey, focusKey, focusKey, focusKey, focusKey, focusKey];
    } else if (suite === 's3_apex') {
      const opp = S3_DIP4.slice();
      const s1 = g % 6, s2 = (s1 + 3) % 6;
      seats = new Array(6); seats[s1] = focusKey; seats[s2] = 'seer3';
      let k = 0; for (let i = 0; i < 6; i++) if (!seats[i]) seats[i] = opp[k++];
    } else if (suite === 'duel3v3') {
      const off = g % 2;
      seats = new Array(6);
      for (let i = 0; i < 6; i++) seats[i] = (i % 2 === off) ? focusKey : 'seer3';
    } else {
      throw new Error('Unknown suite: ' + suite);
    }
    jobs.push({ seats, seed, idx: g, focusKey });
  }
  return jobs;
}

function runBatch(jobs, dipFlags, dipCfg) {
  return new Promise((resolve, reject) => {
    const nw = Math.min(os.cpus().length, jobs.length);
    const buckets = Array.from({ length: nw }, () => []);
    for (let i = 0; i < jobs.length; i++) buckets[i % nw].push(jobs[i]);
    const results = new Array(jobs.length);
    let done = 0;
    for (let w = 0; w < nw; w++) {
      const worker = new Worker(BENCH_WORKER, { workerData: { dipFlags, dipCfg } });
      worker.on('message', arr => {
        for (const r of arr) results[r.idx] = r;
        worker.terminate();
        if (++done === nw) resolve(results);
      });
      worker.on('error', reject);
      worker.postMessage(buckets[w]);
    }
  });
}

function summarize(res) {
  const n = res.length;
  let w = 0, wps = 0, t2 = 0, pts = 0, atk = 0, dmg = 0, slowO = 0, snow = 0, s3 = 0, stale = 0, rds = 0, ms = 0, turns = 0;
  for (const r of res) {
    w += r.fWin; wps += r.fWinPerSeat; t2 += r.fTop2; pts += r.fPts;
    atk += r.fAtkShare; dmg += r.fDmgShare; slowO += r.fSlowOut;
    snow += r.snowWin; s3 += r.s3Win; stale += r.stale; rds += r.rounds;
    ms += r.fMs; turns += r.fTurns;
  }
  const p = w / n;
  const ci = 1.96 * Math.sqrt(p * (1 - p) / n) * 100;
  return {
    n, winPct: 100 * p, ci, winPerSeatPct: 100 * wps / n,
    top2Pct: 100 * t2 / n, pts: pts / n,
    atkRel: atk / n, dmgRel: dmg / n,
    slowOut: slowO / n, snowWinPct: 100 * snow / n, s3WinPct: 100 * s3 / n,
    stalePct: 100 * stale / n, avgR: rds / n,
    msPerTurn: turns > 0 ? ms / turns : 0
  };
}

function pairedDiff(baseRes, testRes) {
  const n = Math.min(baseRes.length, testRes.length);
  let sum = 0, sumSq = 0, sumPts = 0;
  for (let i = 0; i < n; i++) {
    const d = (testRes[i].fWin - baseRes[i].fWin) * 100;
    sum += d; sumSq += d * d;
    sumPts += (testRes[i].fPts - baseRes[i].fPts);
  }
  const mean = sum / n;
  const varD = Math.max(0, (sumSq / n) - mean * mean);
  const ci = 1.96 * Math.sqrt(varD / n);
  return { mean, ci, dPts: sumPts / n };
}

function fmt(label, s, df, dtSec) {
  const dStr = df ? ` | diff=${df.mean >= 0 ? '+' : ''}${df.mean.toFixed(1)}±${df.ci.toFixed(1)}pp (${df.dPts >= 0 ? '+' : ''}${df.dPts.toFixed(2)}pt)` : '';
  return `${label.padEnd(24)} | win=${s.winPct.toFixed(1)}±${s.ci.toFixed(1)}%${dStr} | pts=${s.pts.toFixed(2)} | snow=${s.snowWinPct.toFixed(1)}% | stale=${s.stalePct.toFixed(1)}% | atk=${s.atkRel.toFixed(2)}x | slow=${s.slowOut.toFixed(1)} | R=${s.avgR.toFixed(1)} | ${s.msPerTurn.toFixed(1)}ms/t (${dtSec.toFixed(0)}s)`;
}

const fs = require('fs');

async function getBaseline(suite, nGames, baseSeed) {
  const cachePath = `/tmp/dip_base_${suite}_${nGames}_${baseSeed}.json`;
  if (fs.existsSync(cachePath)) {
    const cached = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
    console.log(fmt('Baseline (Seer 3 L0)*', summarize(cached), null, 0));
    return cached;
  }
  const t0 = performance.now();
  const baseRes = await runBatch(makeJobs(suite, 'seer3', nGames, baseSeed), null, null);
  fs.writeFileSync(cachePath, JSON.stringify(baseRes));
  console.log(fmt('Baseline (Seer 3 L0)', summarize(baseRes), null, (performance.now() - t0) / 1000));
  return baseRes;
}

async function runSuiteSteps(suite, nGames, baseSeed, steps, cfg) {
  console.log(`\n==================== ${suite.toUpperCase()} (N=${nGames}, seed=${baseSeed}) ====================`);
  const baseRes = await getBaseline(suite, nGames, baseSeed);
  for (const st of steps) {
    const ts = performance.now();
    const testRes = await runBatch(makeJobs(suite, 'seer3dip', nGames, baseSeed), st.flags, st.cfg || cfg || {});
    console.log(fmt(st.name, summarize(testRes), pairedDiff(baseRes, testRes), (performance.now() - ts) / 1000));
  }
}

async function main() {
  const mode = process.argv[2] || 'chunk';
  const suite = process.argv[3] || 's3_dip5';
  const N = parseInt(process.argv[4] || '180', 10);
  const seed = parseInt(process.argv[5] || '4000000', 10);

  if (mode === 'chunk') {
    const specList = JSON.parse(process.argv[6] || '[]');
    await runSuiteSteps(suite, N, seed, specList);
  } else if (mode === 'shard') {
    // Run a single shard and persist raw per-game JSON for exact 1,000-game paired merging
    const outPath = process.argv[6];
    const focusKey = process.argv[7] || 'seer3dip';
    const fl = process.argv[8] ? JSON.parse(process.argv[8]) : null;
    const cf = process.argv[9] ? JSON.parse(process.argv[9]) : null;
    const ts = performance.now();
    const res = await runBatch(makeJobs(suite, focusKey, N, seed), fl, cf);
    fs.writeFileSync(outPath, JSON.stringify(res));
    const sm = summarize(res);
    console.log(fmt(`${path.basename(outPath)} (${suite})`, sm, null, (performance.now() - ts) / 1000) + ` | s3Win=${sm.s3WinPct.toFixed(1)}% | w/seat=${sm.winPerSeatPct.toFixed(1)}%`);
  } else if (mode === 'merge') {
    // Merge base shards and compare against one or more test shard groups
    // args: merge <label> <base1,base2> <name1=t1,t2> <name2=...>
    const title = process.argv[3];
    const loadList = s => s.split(',').flatMap(p => JSON.parse(fs.readFileSync(p, 'utf8')));
    const baseRes = loadList(process.argv[4]);
    console.log(`\n==================== ${title} (N=${baseRes.length} paired games) ====================`);
    console.log(fmt('Baseline (Seer 3 L0)', summarize(baseRes), null, 0));
    for (let i = 5; i < process.argv.length; i++) {
      const [name, paths] = process.argv[i].split('=');
      const testRes = loadList(paths);
      console.log(fmt(name, summarize(testRes), pairedDiff(baseRes, testRes), 0));
    }
  } else if (mode === 'direct') {
    const label = process.argv[6] || 'Seer 3D';
    const fl = JSON.parse(process.argv[7] || '{}');
    const cf = JSON.parse(process.argv[8] || '{}');
    const ts = performance.now();
    const res = await runBatch(makeJobs(suite, 'seer3dip', N, seed), fl, cf);
    const sm = summarize(res);
    console.log(fmt(`${label} (${suite})`, sm, null, (performance.now() - ts) / 1000) + ` | s3Win=${sm.s3WinPct.toFixed(1)}% | w/seat=${sm.winPerSeatPct.toFixed(1)}%`);
  }
}

main().catch(e => { console.error(e); process.exit(1); });
