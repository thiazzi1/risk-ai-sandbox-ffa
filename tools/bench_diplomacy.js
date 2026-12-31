#!/usr/bin/env node
'use strict';

// 4-Core Paired-Seed Diplomacy Benchmark Harness
// Supports:
//   - Calibrating the 4 diplomacy opponents (grudge, bully, table, snowballer)
//   - 1,000+ paired-game A/B comparisons between Seer 3 (baseline) and Seer 3 Diplomat (with per-step switches)
//   - Suites:
//       top5      : 1 focus bot vs Top-5 Finalists (reaper, aiparam, dad, killbot, ultimate)
//       rand5     : 1 focus bot vs Random-5 from the 20 non-Seer bots
//       dip5      : 1 focus bot vs [grudge, bully, table, snowballer, table]
//       snow_pack : 1 focus bot vs [snowballer, table, table, grudge, bully]
//       s3_dip    : Seer 3 variants playing each other!
//       mix1      : 1 focus + 5 Dip opponents (grudge, bully, table, snowballer, table)
//       mix2      : 2 focus + 4 Dip opponents (grudge, bully, table, snowballer)
//       mix3      : 3 focus + 3 Dip opponents (grudge, bully, snowballer)
//       mix6      : 6 focus (mirror) or 3 focus vs 3 seer3 (3v3 duel)
//       duel3v3   : 3 focus vs 3 seer3
//       apex_dip  : 1 focus + 1 seer3 + [grudge, bully, table, snowballer]
//
// Reports: win rate ±95% CI, paired delta vs baseline ±95% CI, WC points, Top-2%,
//          stalemate%, Snowballer win%, attacked-share on focus bot, slow rolls/game, ms/turn.

const fs = require('fs');
const path = require('path');
const os = require('os');
const vm = require('vm');
const { performance } = require('perf_hooks');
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
  require(path.join(ROOT, 'js/dip_opponents.js'));
  require(path.join(ROOT, 'js/seer1.js'));
  require(path.join(ROOT, 'js/seer2.js'));
  require(path.join(ROOT, 'js/seer3.js'));
  let SEER3D = null;
  const s3dPath = path.join(ROOT, 'js/seer3_dip.js');
  if (fs.existsSync(s3dPath)) {
    SEER3D = require(s3dPath);
    if (workerData.dipFlags) Object.assign(SEER3D.DIP_FLAGS, workerData.dipFlags);
    if (workerData.dipCfg) Object.assign(SEER3D.DIP_CFG, workerData.dipCfg);
  }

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
    const { seats, seed, idx, focusKey } = job;
    const rng = mulberry32(seed);
    const ctx = ctxObj.bigCtx(ctxObj.BIG.cl, []);
    ctx.baseAdj = ctx.adj.map(a => a.slice());
    const portals = FFA.initPortals(ctx, 'off', rng, null);
    const alliances = FFA.makeAlliances(6);
    const ledger = FFA.createLedger(6);
    const S = { o: new Int8Array(42).fill(-1), t: new Int16Array(42), c: new Int8Array(6), k: 0, cap: 0, mv: 0 };
    FFA.autoSetup(S, 6, ctx, clData.start, rng);

    let deck = ctx.live.map((t, n) => ({ t, s: n % 3 }));
    deck.push({ t: -1, s: 3 }, { t: -1, s: 3 });
    for (let i = deck.length - 1; i > 0; i--) { const j = (rng() * (i + 1)) | 0; [deck[i], deck[j]] = [deck[j], deck[i]]; }
    let discard = [];
    const hands = Array.from({ length: 6 }, () => []);
    const drawCard = p => {
      if (!deck.length) { deck = discard; discard = []; }
      if (deck.length) { hands[p].push(deck.pop()); S.c[p] = hands[p].length; }
    };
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
    let fMs = 0, fTurns = 0;
    for (round = 0; round < MAX_ROUNDS; round++) {
      for (let p = 0; p < 6; p++) {
        if (!FFA.isAlive(S, p, ctx)) continue;
        const key = seats[p];
        const bot = FFA.getBot(key);
        FFA.beginTurnKarma(ledger, p);
        S.mv = p; S.cap = 0;
        const opts = {
          nPlayers: 6, mode: 'dom', cards: 'fixed', roundIdx: round,
          portals, hands, alliances, alliancesOn: false, ledger,
          extra: round === 0 ? FFA.turnOrderBonus(6, p) : 0,
          rng, capSet: null, botKey: key
        };
        const checkWin = () => FFA.checkWinner(S, 6, ctx, opts);
        const t0 = key === focusKey ? performance.now() : 0;
        bot.playTurn(S, p, ctx, opts, {
          bbBattle: safeBBBattle, attack: safeAttack, rollOnce: FFA.rollDiceOnce,
          doTrade, onEliminate, checkWin, isCap: () => false
        });
        if (key === focusKey) { fMs += performance.now() - t0; fTurns++; }
        for (let q = 0; q < 6; q++) {
          if (q !== p && !elimOrder.includes(q) && !FFA.isAlive(S, q, ctx)) elimOrder.push(q);
        }
        win = checkWin();
        if (win) break;
        if (S.cap) drawCard(p);
      }
      if (win) break;
    }

    const pts = new Float64Array(6);
    const ranks = new Float64Array(6);
    for (let k = 0; k < elimOrder.length; k++) {
      const seat = elimOrder[k];
      ranks[seat] = 6 - k;
      pts[seat] = WC_PTS[5 - k];
    }
    if (win) {
      ranks[win.winner] = 1;
      pts[win.winner] = WC_PTS[0];
    } else {
      const surv = [];
      for (let p = 0; p < 6; p++) if (!elimOrder.includes(p)) surv.push(p);
      let sPts = 0, sRank = 0;
      for (let r = 1; r <= surv.length; r++) { sPts += WC_PTS[r - 1]; sRank += r; }
      for (const p of surv) { pts[p] = sPts / surv.length; ranks[p] = sRank / surv.length; }
    }

    // Aggregate metrics for focusKey seats + Snowballer + attack/slow-roll telemetry
    let fSeats = 0, fWin = 0, fTop2 = 0, fPts = 0, fAtkIn = 0, fDmgIn = 0, fSlowOut = 0;
    let snowWin = 0, s3Win = 0, totAtk = 0, totDmg = 0, totSlow = 0;
    for (let a = 0; a < 6; a++) {
      for (let b = 0; b < 6; b++) {
        if (a === b) continue;
        totAtk += ledger.attacks[a * 6 + b];
        totDmg += ledger.perm[a * 6 + b];
        totSlow += ledger.slowRolls[a * 6 + b];
      }
    }
    for (let s = 0; s < 6; s++) {
      if (seats[s] === focusKey) {
        fSeats++;
        if (win && win.winner === s) fWin++;
        if (ranks[s] <= 2.0) fTop2++;
        fPts += pts[s];
        for (let a = 0; a < 6; a++) {
          if (a !== s) {
            fAtkIn += ledger.attacks[a * 6 + s];
            fDmgIn += ledger.perm[a * 6 + s];
            fSlowOut += ledger.slowRolls[s * 6 + a];
          }
        }
      }
      if ((seats[s] === 'snowballer' || seats[s] === 's3_snowballer') && win && win.winner === s) snowWin++;
      if (seats[s] === 'seer3' && win && win.winner === s) s3Win++;
    }

    return {
      idx,
      fWin: fSeats > 0 ? fWin : 0,          // team/group win indicator (0 or 1)
      fWinPerSeat: fSeats > 0 ? fWin / fSeats : 0,
      fTop2: fSeats > 0 ? fTop2 / fSeats : 0,
      fPts: fSeats > 0 ? fPts / fSeats : 0,
      fAtkShare: (fSeats > 0 && totAtk > 0) ? (fAtkIn / fSeats) / (totAtk / 6) : 1.0, // 1.0 = average attack share
      fDmgShare: (fSeats > 0 && totDmg > 0) ? (fDmgIn / fSeats) / (totDmg / 6) : 1.0,
      fSlowOut: fSeats > 0 ? fSlowOut / fSeats : 0,
      totSlow,
      snowWin,
      s3Win,
      stale: win ? 0 : 1,
      rounds: win ? round + 1 : MAX_ROUNDS,
      fMs,
      fTurns
    };
  }

  parentPort.on('message', jobs => {
    const out = jobs.map(simGame);
    parentPort.postMessage(out);
  });
  return;
}

// ==================== MAIN THREAD ====================
const TOP5 = ['reaper', 'aiparam', 'dad', 'killbot', 'ultimate'];
const NON_SEER_20 = [
  'reaper', 'aiparam', 'dad', 'killbot', 'ultimate', 'master', 'mpmix', 'mars',
  'yura', 'bort', 'quo', 'aminian', 'totalrisk', 'communist', 'shaft', 'smg',
  'angry', 'basic', 'stinky', 'neutral'
];
const DIP5 = ['grudge', 'bully', 'table', 'snowballer', 'table'];
const DIP4 = ['grudge', 'bully', 'table', 'snowballer'];
const DIP3 = ['grudge', 'bully', 'snowballer'];
const S3_DIP5 = ['s3_grudge', 's3_bully', 's3_table', 's3_snowballer', 's3_table'];
const S3_DIP4 = ['s3_grudge', 's3_bully', 's3_table', 's3_snowballer'];
const S3_DIP3 = ['s3_grudge', 's3_bully', 's3_snowballer'];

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
      seats = opp.slice();
      seats.splice(seat, 0, focusKey);
    } else if (suite === 'rand5') {
      const pool = NON_SEER_20.slice();
      for (let i = pool.length - 1; i > 0; i--) { const j = (rng() * (i + 1)) | 0; [pool[i], pool[j]] = [pool[j], pool[i]]; }
      seats = pool.slice(0, 5);
      seats.splice(seat, 0, focusKey);
    } else if (suite === 'dip5') {
      const rot = Math.floor(g / 6) % 5;
      const opp = DIP5.slice(rot).concat(DIP5.slice(0, rot));
      seats = opp.slice();
      seats.splice(seat, 0, focusKey);
    } else if (suite === 's3_dip5') {
      // 1 focus bot vs 5 Seer-3-grade diplomacy bots!
      const rot = Math.floor(g / 6) % 5;
      const opp = S3_DIP5.slice(rot).concat(S3_DIP5.slice(0, rot));
      seats = opp.slice();
      seats.splice(seat, 0, focusKey);
    } else if (suite === 's3_snow') {
      const opp = ['s3_snowballer', 's3_table', 's3_table', 's3_grudge', 's3_bully'];
      const rot = Math.floor(g / 6) % 5;
      seats = opp.slice(rot).concat(opp.slice(0, rot));
      seats.splice(seat, 0, focusKey);
    } else if (suite === 's3_bully') {
      const opp = ['s3_bully', 's3_bully', 's3_grudge', 's3_table', 's3_snowballer'];
      const rot = Math.floor(g / 6) % 5;
      seats = opp.slice(rot).concat(opp.slice(0, rot));
      seats.splice(seat, 0, focusKey);
    } else if (suite === 's3_mix2') {
      const opp = S3_DIP4.slice();
      const s1 = g % 6, s2 = (s1 + 3) % 6;
      seats = new Array(6);
      seats[s1] = focusKey; seats[s2] = focusKey;
      let k = 0;
      for (let i = 0; i < 6; i++) if (!seats[i]) seats[i] = opp[k++];
    } else if (suite === 's3_mix3') {
      const opp = S3_DIP3.slice();
      const off = g % 2;
      seats = new Array(6);
      for (let i = 0; i < 6; i++) seats[i] = (i % 2 === off) ? focusKey : opp[Math.floor(i / 2)];
    } else if (suite === 's3_apex') {
      // 1 focus + 1 baseline seer3 + 4 Seer-3 diplomacy opponents (direct head-to-head!)
      const opp = S3_DIP4.slice();
      const s1 = g % 6, s2 = (s1 + 3) % 6;
      seats = new Array(6);
      seats[s1] = focusKey; seats[s2] = 'seer3';
      let k = 0;
      for (let i = 0; i < 6; i++) if (!seats[i]) seats[i] = opp[k++];
    } else if (suite === 'snow_focus') {
      const opp = ['snowballer', 'snowballer', 'table', 'grudge', 'bully'];
      const rot = Math.floor(g / 6) % 5;
      seats = opp.slice(rot).concat(opp.slice(0, rot));
      seats.splice(seat, 0, focusKey);
    } else if (suite === 'bully_focus') {
      const opp = ['bully', 'bully', 'grudge', 'table', 'snowballer'];
      const rot = Math.floor(g / 6) % 5;
      seats = opp.slice(rot).concat(opp.slice(0, rot));
      seats.splice(seat, 0, focusKey);
    } else if (suite === 'mix2') {
      // 2 focus bots + 4 dip opponents (balanced cyclic seat placement)
      const opp = DIP4.slice();
      const s1 = g % 6, s2 = (s1 + 3) % 6;
      seats = new Array(6);
      seats[s1] = focusKey; seats[s2] = focusKey;
      let k = 0;
      for (let i = 0; i < 6; i++) if (!seats[i]) seats[i] = opp[k++];
    } else if (suite === 'mix3') {
      const opp = DIP3.slice();
      const off = g % 2;
      seats = new Array(6);
      for (let i = 0; i < 6; i++) seats[i] = (i % 2 === off) ? focusKey : opp[Math.floor(i / 2)];
    } else if (suite === 'mix6') {
      seats = [focusKey, focusKey, focusKey, focusKey, focusKey, focusKey];
    } else if (suite === 'duel3v3') {
      const off = g % 2;
      seats = new Array(6);
      for (let i = 0; i < 6; i++) seats[i] = (i % 2 === off) ? focusKey : 'seer3';
    } else if (suite === 'apex_dip') {
      const opp = DIP4.slice();
      const s1 = g % 6, s2 = (s1 + 3) % 6;
      seats = new Array(6);
      seats[s1] = focusKey; seats[s2] = 'seer3';
      let k = 0;
      for (let i = 0; i < 6; i++) if (!seats[i]) seats[i] = opp[k++];
    } else {
      throw new Error('Unknown suite: ' + suite);
    }
    jobs.push({ seats, seed, idx: g, focusKey });
  }
  return jobs;
}

function runBatch(jobs, dipFlags, dipCfg, nWorkers) {
  return new Promise((resolve, reject) => {
    const nw = Math.min(nWorkers || os.cpus().length, jobs.length);
    const buckets = Array.from({ length: nw }, () => []);
    for (let i = 0; i < jobs.length; i++) buckets[i % nw].push(jobs[i]);
    const results = new Array(jobs.length);
    let done = 0;
    for (let w = 0; w < nw; w++) {
      const worker = new Worker(__filename, { workerData: { dipFlags, dipCfg } });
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
  let w = 0, wps = 0, t2 = 0, pts = 0, atk = 0, dmg = 0, slowO = 0, totSlow = 0, snow = 0, s3 = 0, stale = 0, rds = 0, ms = 0, turns = 0;
  for (const r of res) {
    w += r.fWin; wps += r.fWinPerSeat; t2 += r.fTop2; pts += r.fPts;
    atk += r.fAtkShare; dmg += r.fDmgShare; slowO += r.fSlowOut; totSlow += r.totSlow;
    snow += r.snowWin; s3 += r.s3Win; stale += r.stale; rds += r.rounds;
    ms += r.fMs; turns += r.fTurns;
  }
  const p = w / n;
  const ci = 1.96 * Math.sqrt(p * (1 - p) / n) * 100;
  return {
    n, winPct: 100 * p, ci, winPerSeatPct: 100 * wps / n,
    top2Pct: 100 * t2 / n, pts: pts / n,
    atkRel: atk / n, dmgRel: dmg / n,
    slowOut: slowO / n, totSlow: totSlow / n,
    snowWinPct: 100 * snow / n, s3WinPct: 100 * s3 / n,
    stalePct: 100 * stale / n, avgR: rds / n,
    msPerTurn: turns > 0 ? ms / turns : 0
  };
}

function pairedDiff(baseRes, testRes) {
  const n = Math.min(baseRes.length, testRes.length);
  let sum = 0, sumSq = 0;
  for (let i = 0; i < n; i++) {
    const d = (testRes[i].fWin - baseRes[i].fWin) * 100;
    sum += d; sumSq += d * d;
  }
  const mean = sum / n;
  const varD = Math.max(0, (sumSq / n) - mean * mean);
  const ci = 1.96 * Math.sqrt(varD / n);
  return { mean, ci };
}

function fmtLine(label, s, diff) {
  const dStr = diff ? ` | diff=${diff.mean >= 0 ? '+' : ''}${diff.mean.toFixed(1)}±${diff.ci.toFixed(1)}pp` : '';
  return `${label.padEnd(28)} | win=${s.winPct.toFixed(1)}±${s.ci.toFixed(1)}%${dStr} | pts=${s.pts.toFixed(2)} | snow=${s.snowWinPct.toFixed(1)}% | stale=${s.stalePct.toFixed(1)}% | atkIdx=${s.atkRel.toFixed(2)}x | slow=${s.slowOut.toFixed(1)} | R=${s.avgR.toFixed(1)} | ${s.msPerTurn.toFixed(1)}ms/t`;
}

async function main() {
  const args = process.argv.slice(2);
  const cmd = args[0] || 'calibrate';
  const nGames = parseInt(args[1] || '180', 10);
  const baseSeed = parseInt(args[2] || '2000000', 10);
  const flagsJson = args[3] ? JSON.parse(args[3]) : {};
  const cfgJson = args[4] ? JSON.parse(args[4]) : {};
  const tStart = performance.now();

  if (cmd === 'calibrate') {
    console.log(`=== Calibrating 4 Diplomacy Opponents (${nGames}g each, 4 cores) ===`);
    for (const bot of ['grudge', 'bully', 'table', 'snowballer']) {
      const jobs = makeJobs('top5', bot, nGames, baseSeed);
      const res = await runBatch(jobs, null, null);
      console.log(fmtLine(`${bot} vs Top-5`, summarize(res)));
    }
    const s3Dip = await runBatch(makeJobs('dip5', 'seer3', nGames, baseSeed + 50000), null, null);
    console.log(fmtLine('seer3 vs Dip-5', summarize(s3Dip)));
    const s3Snow = await runBatch(makeJobs('snow_focus', 'seer3', nGames, baseSeed + 100000), null, null);
    console.log(fmtLine('seer3 vs Snow-Pack', summarize(s3Snow)));
    const s3Bully = await runBatch(makeJobs('bully_focus', 'seer3', nGames, baseSeed + 150000), null, null);
    console.log(fmtLine('seer3 vs Bully-Pack', summarize(s3Bully)));
  } else if (cmd === 'ab') {
    const suite = args[1] || 'dip5';
    const n = parseInt(args[2] || '1000', 10);
    const seed = parseInt(args[3] || '3000000', 10);
    const fl = args[4] ? JSON.parse(args[4]) : {};
    const cf = args[5] ? JSON.parse(args[5]) : {};
    console.log(`=== Paired A/B: suite=${suite}, N=${n}, flags=${JSON.stringify(fl)}, cfg=${JSON.stringify(cf)} ===`);
    const baseJobs = makeJobs(suite, 'seer3', n, seed);
    const testJobs = makeJobs(suite, 'seer3dip', n, seed);
    const baseRes = await runBatch(baseJobs, null, null);
    const testRes = await runBatch(testJobs, fl, cf);
    const bs = summarize(baseRes);
    const ts = summarize(testRes);
    const df = pairedDiff(baseRes, testRes);
    console.log(fmtLine('Baseline (seer3)', bs));
    console.log(fmtLine('Test (seer3dip)', ts, df));
  } else if (cmd === 'single') {
    const suite = args[1] || 'duel3v3';
    const n = parseInt(args[2] || '1000', 10);
    const seed = parseInt(args[3] || '3000000', 10);
    const fl = args[4] ? JSON.parse(args[4]) : {};
    const cf = args[5] ? JSON.parse(args[5]) : {};
    const jobs = makeJobs(suite, 'seer3dip', n, seed);
    const res = await runBatch(jobs, fl, cf);
    const s = summarize(res);
    console.log(fmtLine(`seer3dip (${suite})`, s) + ` | s3Win=${s.s3WinPct.toFixed(1)}%`);
  }
  console.log(`Done in ${((performance.now() - tStart) / 1000).toFixed(1)}s`);
}

if (require.main === module) main().catch(e => { console.error(e); process.exit(1); });
