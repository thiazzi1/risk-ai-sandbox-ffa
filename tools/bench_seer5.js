#!/usr/bin/env node
'use strict';

// Multi-core Diagnostic & Paired Ablation Harness: Seer 5 (and Seer 4 baseline) vs Alpha 1
// Supports:
//   node tools/bench_seer5.js <mode> <N> <seed> <botKey> [flagsJSON] [cfgJSON]
// Modes:
//   1v5   : 1x <botKey> vs 5x alpha1 (all 6 seats rotated)
//   2v4   : 2x <botKey> vs 4x alpha1 (balanced seat placements)
//   3v3   : 3x <botKey> vs 3x alpha1 (balanced seat placements)
//   mix   : 1x <botKey> + 1x seer4 + 4x alpha1 (direct head-to-head in identical games!)
//   top5  : 1x <botKey> vs Top-5 [reaper, aiparam, dad, killbot, ultimate] (general strength check)
//   diag  : runs 1v5 + 2v4 + 3v3 diagnostic sweep with rich behavioral telemetry

const fs = require('fs');
const path = require('path');
const os = require('os');
const vm = require('vm');
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');

const ROOT = path.resolve(__dirname, '..');
const MAX_ROUNDS = 125;
const WC_PTS = [12, 10, 8, 6, 4, 2];
const TOP5 = ['reaper', 'aiparam', 'dad', 'killbot', 'ultimate'];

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
  require(path.join(ROOT, 'js/sparring_bots.js'));
  require(path.join(ROOT, 'js/seer1.js'));
  require(path.join(ROOT, 'js/seer2.js'));
  require(path.join(ROOT, 'js/seer3.js'));
  require(path.join(ROOT, 'js/seer3_dip.js'));
  if (fs.existsSync(path.join(ROOT, 'js/seer5.js'))) {
    const S5 = require(path.join(ROOT, 'js/seer5.js'));
    if (workerData.flags && S5 && S5.S5_FLAGS) Object.assign(S5.S5_FLAGS, workerData.flags);
    if (workerData.cfg && S5 && S5.S5_CFG) Object.assign(S5.S5_CFG, workerData.cfg);
  }
  require(path.join(ROOT, 'js/finisher.js'));
  if (fs.existsSync('/tmp/fast_lin.node')) {
    const { fastLin } = require('/tmp/fast_lin.node');
    globalThis.__FAST_LIN = fastLin;
    const netSrc = fs.readFileSync(path.join(ROOT, 'js/net_ffa.js'), 'utf8').replace(
      /function lin\(l, x, n\) \{[\s\S]*?return y;\n  \}/,
      'function lin(l, x, n) { const y = new Float32Array(n * l.o); return globalThis.__FAST_LIN(l.W, l.b, x, y, n, l.i, l.o); }'
    );
    const mod = { exports: {} };
    new Function('require', 'module', 'exports', '__dirname', netSrc)(
      p => require(p.startsWith('./') ? path.join(ROOT, 'js', p.slice(2)) : p),
      mod, mod.exports, path.join(ROOT, 'js')
    );
  } else {
    require(path.join(ROOT, 'js/net_ffa.js'));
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
      const sa = Math.max(1, Math.round(a * sc));
      const sd = Math.max(1, Math.round(d * sc));
      const r = rawBB(sa, sd, false);
      let u = rng();
      for (let i = sa; i >= 1; i--) {
        u -= r.w[i];
        if (u <= 0) {
          S.o[t] = S.o[f];
          S.t[t] = Math.min(a, Math.max(1, Math.round(i / sc)));
          S.t[f] = 1;
          return true;
        }
      }
      for (let j = 1; j <= sd; j++) {
        u -= r.l[j];
        if (u <= 0) {
          S.t[f] = 1;
          S.t[t] = Math.min(d, Math.max(1, Math.round(j / sc)));
          return false;
        }
      }
      if (r.p >= 0.5) { S.o[t] = S.o[f]; S.t[t] = Math.max(1, Math.round(a * 0.5)); S.t[f] = 1; return true; }
      S.t[f] = 1; S.t[t] = Math.max(1, Math.round(d * 0.5)); return false;
    }
    return rawAttack(S, f, t, rng);
  }

  function simGame(job) {
    const { seats, seed, focusKey } = job;
    const rng = mulberry32(seed);
    const nP = seats.length;
    const ctx = ctxObj.bigCtx(ctxObj.BIG.cl, []);
    ctx.baseAdj = ctx.adj.map(a => a.slice());
    const portals = FFA.initPortals(ctx, 'off', rng, null);
    const alliances = FFA.makeAlliances(nP);
    const S = { o: new Int8Array(42).fill(-1), t: new Int16Array(42), c: new Int8Array(nP), k: 0, cap: 0, mv: 0 };
    FFA.autoSetup(S, nP, ctx, clData.start, rng);

    let deck = ctx.live.map((t, n) => ({ t, s: n % 3 }));
    deck.push({ t: -1, s: 3 }, { t: -1, s: 3 });
    for (let i = deck.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [deck[i], deck[j]] = [deck[j], deck[i]];
    }
    let discard = [];
    const hands = Array.from({ length: nP }, () => []);
    const ledger = FFA.createLedger(nP);
    const elimOrder = [];

    // Diagnostics
    const turns = new Int32Array(nP);
    const ms = new Float64Array(nP);
    const zeroAtkTurns = new Int32Array(nP);
    const atkCnt = new Int32Array(nP);
    const slowCnt = new Int32Array(nP);
    const contTurns = new Int32Array(nP);
    const bonSum = new Float64Array(nP);
    const maxStackSum = new Float64Array(nP);
    const totalTrSum = new Float64Array(nP);
    let winWasTurtle = 0;

    const drawCard = p => {
      if (!deck.length) {
        deck = discard; discard = [];
        for (let i = deck.length - 1; i > 0; i--) {
          const j = Math.floor(rng() * (i + 1));
          [deck[i], deck[j]] = [deck[j], deck[i]];
        }
      }
      if (deck.length) { hands[p].push(deck.pop()); S.c[p] = hands[p].length; }
    };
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
    const onEliminate = (killer, victim) => {
      if (!elimOrder.includes(victim)) elimOrder.push(victim);
      const stolen = hands[victim].length;
      if (stolen > 0) {
        hands[killer].push(...hands[victim]);
        hands[victim] = [];
        S.c[killer] = hands[killer].length;
        S.c[victim] = 0;
      }
      return stolen;
    };

    let win = null, rounds = 0;
    for (let r = 0; r < MAX_ROUNDS; r++) {
      rounds = r + 1;
      for (let p = 0; p < nP; p++) {
        if (!FFA.isAlive(S, p, ctx)) continue;
        const bot = FFA.getBot(seats[p]);
        FFA.beginTurnKarma(ledger, p);
        S.mv = p; S.cap = 0;

        let maxSt = 0, totTr = 0, heldB = 0;
        for (const u of ctx.live) if (S.o[u] === p) { totTr += S.t[u]; if (S.t[u] > maxSt) maxSt = S.t[u]; }
        for (const ct of ctx.conts) if (ct.bonus > 0 && ct.m.length && ct.m.every(u => S.o[u] === p)) heldB += ct.bonus;
        maxStackSum[p] += maxSt;
        totalTrSum[p] += Math.max(1, totTr);
        if (heldB > 0) { contTurns[p]++; bonSum[p] += heldB; }

        const opts = {
          nPlayers: nP, mode: 'dom', cards: 'fixed', roundIdx: r,
          portals, hands, alliances, alliancesOn: false, ledger,
          extra: r === 0 ? FFA.turnOrderBonus(nP, p) : 0,
          rng, capSet: null, botKey: seats[p]
        };
        const checkWin = () => FFA.checkWinner(S, nP, ctx, opts);
        let turnAtks = 0;
        const rec = (type) => {
          if (type === 'attack') { atkCnt[p]++; turnAtks++; }
          else if (type === 'roll') { slowCnt[p]++; turnAtks++; }
        };

        const t0 = performance.now();
        const watched = fn => (S1, f, w, ...x) => {
          const k = FFA.watchStart(ledger, S1, ctx, f, w);
          const y = fn(S1, f, w, ...x);
          FFA.watchEnd(k);
          return y;
        };
        bot.playTurn(S, p, ctx, opts, {
          bbBattle: safeBBBattle, attack: watched(safeAttack), rollOnce: watched(FFA.rollDiceOnce),
          doTrade, onEliminate, checkWin, isCap: () => false, rec
        });
        ms[p] += performance.now() - t0;
        turns[p]++;
        if (turnAtks === 0) zeroAtkTurns[p]++;
        FFA.watchTurnEnd(ledger, p, S, ctx);

        for (let q = 0; q < nP; q++) {
          if (q !== p && !elimOrder.includes(q) && !FFA.isAlive(S, q, ctx)) elimOrder.push(q);
        }
        win = checkWin();
        if (win) break;
        if (S.cap) drawCard(p);
      }
      if (win) break;
    }

    const winner = win ? win.winner : -1;
    const stale = winner < 0 ? 1 : 0;
    const pts = new Float64Array(nP);
    const ranks = new Float64Array(nP);
    if (winner >= 0) {
      pts[winner] = WC_PTS[0]; ranks[winner] = 1;
      for (let i = 0; i < elimOrder.length; i++) {
        pts[elimOrder[i]] = WC_PTS[nP - 1 - i];
        ranks[elimOrder[i]] = nP - i;
      }
      if (zeroAtkTurns[winner] / Math.max(1, turns[winner]) >= 0.35) winWasTurtle = 1;
    } else {
      for (let i = 0; i < elimOrder.length; i++) {
        pts[elimOrder[i]] = WC_PTS[nP - 1 - i];
        ranks[elimOrder[i]] = nP - i;
      }
      const surv = [];
      for (let p = 0; p < nP; p++) if (!elimOrder.includes(p)) surv.push(p);
      let remPts = 0, remR = 0;
      for (let k = 0; k < surv.length; k++) { remPts += WC_PTS[k]; remR += (k + 1); }
      for (const p of surv) { pts[p] = remPts / surv.length; ranks[p] = remR / surv.length; }
    }

    let fWin = 0, fTop2 = 0, fPts = 0, fSeats = 0, fMs = 0, fTurns = 0, fCont = 0, fBon = 0, fSlow = 0, fZero = 0, fAtk = 0;
    let aWin = 0, aTurns = 0, aZero = 0, aCont = 0, aConc = 0, aSeats = 0, aMs = 0;
    let s4Win = 0;
    for (let p = 0; p < nP; p++) {
      if (seats[p] === focusKey) {
        fSeats++;
        if (winner === p) fWin = 1;
        if (ranks[p] <= 2.01) fTop2++;
        fPts += pts[p]; fMs += ms[p]; fTurns += turns[p]; fCont += contTurns[p]; fBon += bonSum[p];
        fSlow += slowCnt[p]; fZero += zeroAtkTurns[p]; fAtk += atkCnt[p];
      }
      if (seats[p] === 'alpha1') {
        aSeats++;
        if (winner === p) aWin = 1;
        aTurns += turns[p]; aZero += zeroAtkTurns[p]; aCont += contTurns[p];
        aConc += maxStackSum[p] / Math.max(1, totalTrSum[p]); aMs += ms[p];
      }
      if (seats[p] === 'seer4' && winner === p) s4Win = 1;
    }

    return {
      idx: job.idx, fWin, fWinPerSeat: fWin / Math.max(1, fSeats), fTop2: fTop2 / Math.max(1, fSeats),
      fPts: fPts / Math.max(1, fSeats), fMs, fTurns, fCont, fBon, fSlow: fSlow / Math.max(1, fSeats),
      fZero, fAtk, aWin, aTurns, aZero, aCont, aConc: aConc / Math.max(1, aSeats), aMs, s4Win,
      stale, rounds, winWasTurtle
    };
  }

  const out = workerData.jobs.map(j => simGame(j));
  parentPort.postMessage(out);
  process.exit(0);
}

function makeJobs(mode, focusKey, N, baseSeed) {
  const jobs = [];
  for (let g = 0; g < N; g++) {
    const seed = baseSeed + g * 17;
    const rng = mulberry32(seed ^ 0x517cc1b7);
    let seats;
    if (mode === '1v5') {
      const seat = g % 6;
      seats = ['alpha1', 'alpha1', 'alpha1', 'alpha1', 'alpha1'];
      seats.splice(seat, 0, focusKey);
    } else if (mode === '2v4') {
      seats = [focusKey, focusKey, 'alpha1', 'alpha1', 'alpha1', 'alpha1'];
      for (let i = 5; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [seats[i], seats[j]] = [seats[j], seats[i]]; }
    } else if (mode === '3v3') {
      seats = [focusKey, focusKey, focusKey, 'alpha1', 'alpha1', 'alpha1'];
      for (let i = 5; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [seats[i], seats[j]] = [seats[j], seats[i]]; }
    } else if (mode === 'mix') {
      seats = [focusKey, 'seer4', 'alpha1', 'alpha1', 'alpha1', 'alpha1'];
      for (let i = 5; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [seats[i], seats[j]] = [seats[j], seats[i]]; }
    } else if (mode === 'top5') {
      const seat = g % 6;
      const rot = Math.floor(g / 6) % 5;
      const opp = TOP5.slice(rot).concat(TOP5.slice(0, rot));
      seats = opp.slice(0, seat).concat([focusKey], opp.slice(seat));
    } else {
      throw new Error('Unknown mode: ' + mode);
    }
    jobs.push({ idx: g, seats, seed, focusKey });
  }
  return jobs;
}

function runBatch(jobs, flags, cfg) {
  const nW = Math.min(4, os.cpus().length, jobs.length);
  const buckets = Array.from({ length: nW }, () => []);
  jobs.forEach((j, i) => buckets[i % nW].push(j));
  return Promise.all(buckets.map(b => new Promise((resolve, reject) => {
    const w = new Worker(__filename, { workerData: { jobs: b, flags, cfg } });
    w.on('message', resolve);
    w.on('error', reject);
  }))).then(parts => {
    const flat = new Array(jobs.length);
    for (const part of parts) for (const r of part) flat[r.idx] = r;
    return flat;
  });
}

function summarize(label, rows, baseRows) {
  const N = rows.length;
  let fW = 0, fWps = 0, fT2 = 0, fPts = 0, st = 0, rds = 0, fMs = 0, fT = 0, fC = 0, fB = 0, fSl = 0, fZ = 0, fAtk = 0;
  let aW = 0, aT = 0, aZ = 0, aC = 0, aConc = 0, aMs = 0, s4W = 0, turtW = 0;
  for (const r of rows) {
    fW += r.fWin; fWps += r.fWinPerSeat; fT2 += r.fTop2; fPts += r.fPts; st += r.stale; rds += r.rounds;
    fMs += r.fMs; fT += r.fTurns; fC += r.fCont; fB += r.fBon; fSl += r.fSlow; fZ += r.fZero; fAtk += r.fAtk;
    aW += r.aWin; aT += r.aTurns; aZ += r.aZero; aC += r.aCont; aConc += r.aConc; aMs += r.aMs; s4W += r.s4Win; turtW += r.winWasTurtle;
  }
  const p = fW / N, ci = 1.96 * Math.sqrt(p * (1 - p) / N) * 100;
  let diffStr = '';
  if (baseRows && baseRows.length >= N) {
    let ds = 0, dq = 0, ps = 0;
    for (let i = 0; i < N; i++) { const d = rows[i].fWin - baseRows[i].fWin; ds += d; dq += d * d; ps += rows[i].fPts - baseRows[i].fPts; }
    const m = ds / N, dci = 1.96 * Math.sqrt(Math.max(0, dq / N - m * m) / N) * 100;
    diffStr = ` | Δ=${m >= 0 ? '+' : ''}${(m * 100).toFixed(1)}±${dci.toFixed(1)}pp (${ps / N >= 0 ? '+' : ''}${(ps / N).toFixed(2)}pt)`;
  }
  console.log(
    `${label.padEnd(20)} N=${String(N).padStart(3)} | Win=${(p * 100).toFixed(1).padStart(5)}±${ci.toFixed(1)}% (seat=${(fWps / N * 100).toFixed(1)}%)${diffStr} | ` +
    `Pts=${(fPts / N).toFixed(2)} | Stale=${(st / N * 100).toFixed(1)}% | R=${(rds / N).toFixed(1)} | ` +
    `fCont=${(fC / Math.max(1, fT) * 100).toFixed(0)}% fBon=${(fB / Math.max(1, fT)).toFixed(1)} fSlow=${(fSl / N).toFixed(1)} fAtk=${(fAtk / Math.max(1, fT)).toFixed(2)} ${(fMs / Math.max(1, fT)).toFixed(1)}ms | ` +
    `A1: zeroAtk=${(aZ / Math.max(1, aT) * 100).toFixed(0)}% cont=${(aC / Math.max(1, aT) * 100).toFixed(0)}% maxSt=${(aConc / N * 100).toFixed(0)}% turtWin=${(turtW / N * 100).toFixed(0)}% ${(aMs / Math.max(1, aT)).toFixed(1)}ms` +
    (s4W ? ` | S4=${(s4W / N * 100).toFixed(1)}%` : '')
  );
}

(async () => {
  const mode = process.argv[2] || 'diag';
  const N = parseInt(process.argv[3] || '120', 10);
  const seed = parseInt(process.argv[4] || '9100000', 10);
  const botKey = process.argv[5] || 'seer4';
  const flags = process.argv[6] ? JSON.parse(process.argv[6]) : null;
  const cfg = process.argv[7] ? JSON.parse(process.argv[7]) : null;
  const outPath = process.argv[8] || '';
  const basePath = process.argv[9] || '';

  if (mode === 'diag') {
    for (const m of ['1v5', '2v4', '3v3']) {
      const t0 = Date.now();
      const rows = await runBatch(makeJobs(m, botKey, N, seed + (m === '1v5' ? 0 : m === '2v4' ? 10000 : 20000)), flags, cfg);
      summarize(`${botKey} ${m}`, rows, null);
      if (outPath) fs.writeFileSync(`${outPath}_${m}.json`, JSON.stringify(rows));
      console.log(`   (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
    }
  } else {
    const t0 = Date.now();
    const rows = await runBatch(makeJobs(mode, botKey, N, seed), flags, cfg);
    const baseRows = basePath && fs.existsSync(basePath) ? JSON.parse(fs.readFileSync(basePath, 'utf8')) : null;
    summarize(`${botKey} ${mode}`, rows, baseRows);
    if (outPath) fs.writeFileSync(outPath, JSON.stringify(rows));
    console.log(`   (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
  }
})();
