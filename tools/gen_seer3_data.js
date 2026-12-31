#!/usr/bin/env node
'use strict';

// 4-core PFSP Mixed-League Data Generator for Seer 3 DeepSets-PL Value Core.
// Uses SEER3.updateHMM + SEER3.extractFeatures directly so train/serve features have ZERO skew!
// Binary Frame layout (788 bytes, 4-byte aligned):
//   int32 gameId, aliveMask, tiedTopAlive, nAliveOrder
//   int32 aliveOrder[6]
//   float32 turnWeight, realizedFoR[6], featSeat[168], featGlob[12]

const fs = require('fs');
const path = require('path');
const os = require('os');
const vm = require('vm');
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');

const ROOT = path.resolve(__dirname, '..');
const MAX_ROUNDS = 125;
const WC_PTS = [12, 10, 8, 6, 4, 2];
const FRAME_BYTES = 788;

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

  if (workerData.weightsB64) {
    SEER3.loadDeepSetsWeights(workerData.weightsB64);
    SEER3.FLAGS.S3_DEEPSETS = true;
    SEER3.warmupJIT();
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

  const outChunks = [];
  let totalFrames = 0, stalemates = 0;

  for (const job of workerData.jobs) {
    const { seats, seed, gameId } = job;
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

    const captured = []; // { round, aliveMask, featSeat, featGlob }
    let win = null, round = 0;
    for (round = 0; round < MAX_ROUNDS; round++) {
      // Update shared HMM perspective once per round (using seat 0 or first alive seat)
      let hmmRef = 0;
      for (let q = 0; q < 6; q++) if (FFA.isAlive(S, q, ctx)) { hmmRef = q; break; }
      SEER3.updateHMM(S, hmmRef, ctx, { nPlayers: 6, roundIdx: round });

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

        // Play turn first, then sample post-turn board state (matching Seer leaf evaluation timing!)
        bot.playTurn(S, p, ctx, opts, {
          bbBattle: safeBBBattle, attack: safeAttack, doTrade, onEliminate, checkWin, isCap: () => false
        });
        for (let q = 0; q < 6; q++) {
          if (q !== p && !elimOrder.includes(q) && !FFA.isAlive(S, q, ctx)) elimOrder.push(q);
        }
        win = checkWin();
        if (win) break;
        if (S.cap) drawCard(p);

        // Count alive
        let aliveCnt = 0;
        for (let q = 0; q < 6; q++) if (FFA.isAlive(S, q, ctx)) aliveCnt++;
        if (aliveCnt >= 2) {
          // Sample ~10-16 spaced frames per game with richer density in midgame & 2-4p endgames
          const pSample = aliveCnt <= 3 ? 0.35 : (aliveCnt === 4 ? 0.22 : (round >= 2 ? 0.14 : 0.08));
          if (rng() < pSample) {
            const fsA = new Float32Array(6 * 28);
            const fgA = new Float32Array(12);
            const am = SEER3.extractFeatures(S, p, null, null, ctx, opts, fsA, fgA);
            captured.push({ round, aliveMask: am, fsA, fgA });
          }
        }
      }
      if (win) break;
    }

    const totalRounds = win ? (round + 1) : MAX_ROUNDS;
    if (!win) stalemates++;

    // Full game finish order: [1st, 2nd, ..., 6th]
    // Top bucket: if win, [win.winner] (tiedTop = 1); if stalemate, all survivors (tiedTop = survivors.length)
    const survivors = [];
    if (win) {
      survivors.push(win.winner);
    } else {
      for (let q = 0; q < 6; q++) if (!elimOrder.includes(q)) survivors.push(q);
    }
    const tiedTop = survivors.length;
    const fullOrder = survivors.concat(elimOrder.slice().reverse()); // 1st..6th
    const realizedFoR = new Float32Array(6);
    for (let k = 0; k < elimOrder.length; k++) {
      const seat = elimOrder[k];
      const rank = 6 - k;
      realizedFoR[seat] = WC_PTS[rank - 1];
    }
    let sP = 0;
    for (let r = 1; r <= tiedTop; r++) sP += WC_PTS[r - 1];
    for (const q of survivors) realizedFoR[q] = sP / tiedTop;

    // Cap per game to 16 evenly subsampled frames to avoid long-game dominance
    let chosen = captured;
    if (captured.length > 16) {
      chosen = [];
      for (let i = 0; i < 16; i++) chosen.push(captured[Math.floor((i + 0.5) * captured.length / 16)]);
    }

    if (chosen.length) {
      const buf = Buffer.allocUnsafe(chosen.length * FRAME_BYTES);
      const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
      let off = 0;
      for (const fr of chosen) {
        // Filter fullOrder to seats alive in this frame
        const aliveOrd = [];
        for (const q of fullOrder) if (fr.aliveMask & (1 << q)) aliveOrd.push(q);
        // Count how many of aliveOrd are in the top tied bucket
        let tiedInFrame = 0;
        for (const q of survivors) if (fr.aliveMask & (1 << q)) tiedInFrame++;
        if (tiedInFrame < 1) tiedInFrame = 1;

        const wTurn = 0.25 + 0.75 * Math.min(1.0, (fr.round + 1) / Math.max(1, totalRounds));

        dv.setInt32(off, gameId, true); off += 4;
        dv.setInt32(off, fr.aliveMask, true); off += 4;
        dv.setInt32(off, tiedInFrame, true); off += 4;
        dv.setInt32(off, aliveOrd.length, true); off += 4;
        for (let i = 0; i < 6; i++) { dv.setInt32(off, i < aliveOrd.length ? aliveOrd[i] : -1, true); off += 4; }
        dv.setFloat32(off, wTurn, true); off += 4;
        for (let i = 0; i < 6; i++) { dv.setFloat32(off, realizedFoR[i], true); off += 4; }
        for (let i = 0; i < 168; i++) { dv.setFloat32(off, fr.fsA[i], true); off += 4; }
        for (let i = 0; i < 12; i++) { dv.setFloat32(off, fr.fgA[i], true); off += 4; }
      }
      outChunks.push(buf);
      totalFrames += chosen.length;
    }
  }

  parentPort.postMessage({ buf: Buffer.concat(outChunks), frames: totalFrames, stalemates });
  return;
}

// ==================== MAIN THREAD ====================

const ALL_BOTS = JSON.parse(fs.readFileSync(path.join(ROOT, 'bots.json'), 'utf8'))
  .bots.map(b => b.key).filter(k => k !== 'seer3');
const ELITES = ['seer3', 'seer2', 'seer1', 'reaper', 'dad', 'killbot', 'ultimate', 'aiparam'];

function sampleSeats(rng, idx) {
  const pick = arr => arr[Math.floor(rng() * arr.length)];
  const shuf = arr => {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    return a;
  };
  const r = rng();
  let seats;
  if (r < 0.30) {
    // 30% Elite league (1-2 Seer3 + top elites)
    seats = ['seer3', ...shuf(ELITES.filter(k => k !== 'seer3')).slice(0, 5)];
  } else if (r < 0.55) {
    // 25% Multi-Seer / Seer3 mirror tables (prevents collapse & sharpens 2-3p peer endgames!)
    const nS3 = rng() < 0.45 ? 6 : (rng() < 0.5 ? 3 : 2);
    seats = [];
    for (let i = 0; i < nS3; i++) seats.push('seer3');
    while (seats.length < 6) seats.push(pick(['seer2', 'seer1', 'reaper', 'killbot', 'dad', 'aiparam']));
  } else if (r < 0.75) {
    // 20% Random-6 mixed field
    seats = ['seer3', ...shuf(ALL_BOTS).slice(0, 5)];
  } else if (r < 0.90) {
    // 15% Turtle / stalemate probe lobbies (Shaft/Neutral + Seers/elites)
    const nT = rng() < 0.5 ? 2 : 1;
    seats = ['seer3'];
    for (let i = 0; i < nT; i++) seats.push(rng() < 0.65 ? 'shaft' : 'neutral');
    while (seats.length < 6) seats.push(pick(['seer2', 'reaper', 'killbot', 'dad', 'aiparam', 'ultimate']));
  } else {
    // 10% Brawler / rusher probe lobbies
    const nB = rng() < 0.5 ? 2 : 1;
    seats = ['seer3'];
    for (let i = 0; i < nB; i++) seats.push(rng() < 0.5 ? 'angry' : 'basic');
    while (seats.length < 6) seats.push(pick(['seer2', 'reaper', 'killbot', 'dad', 'aiparam', 'smg']));
  }
  return shuf(seats);
}

async function main() {
  const nGames = +(process.argv[2] || 1500);
  const outPath = process.argv[3] || '/tmp/seer3_data_g1.bin';
  const baseSeed = +(process.argv[4] || 5000000);
  const weightsFile = process.argv[5] || '';
  const weightsB64 = weightsFile && fs.existsSync(weightsFile) ? fs.readFileSync(weightsFile, 'utf8').trim() : '';

  const rng = mulberry32(baseSeed);
  const jobs = [];
  for (let i = 0; i < nGames; i++) {
    jobs.push({ gameId: baseSeed + i, seed: baseSeed + i * 131 + 7, seats: sampleSeats(rng, i) });
  }

  const nWorkers = Math.min(os.cpus().length, 4);
  const buckets = Array.from({ length: nWorkers }, () => []);
  jobs.forEach((j, idx) => buckets[idx % nWorkers].push(j));

  console.log(`Generating ${nGames} mixed-league games across ${nWorkers} workers -> ${outPath} ...`);
  const t0 = Date.now();
  const res = await Promise.all(buckets.map(b => new Promise((resolve, reject) => {
    const w = new Worker(__filename, { workerData: { jobs: b, weightsB64 } });
    w.on('message', resolve);
    w.on('error', reject);
  })));

  const totalBuf = Buffer.concat(res.map(r => Buffer.from(r.buf)));
  const totalFrames = res.reduce((s, r) => s + r.frames, 0);
  const totalStale = res.reduce((s, r) => s + r.stalemates, 0);
  fs.writeFileSync(outPath, totalBuf);
  const dt = (Date.now() - t0) / 1000;
  console.log(`Done in ${dt.toFixed(1)}s: ${totalFrames} frames (${(totalBuf.length / 1048576).toFixed(2)} MB), stalemates=${totalStale}/${nGames} (${(100 * totalStale / nGames).toFixed(1)}%)`);
}

main().catch(e => { console.error(e); process.exit(1); });
