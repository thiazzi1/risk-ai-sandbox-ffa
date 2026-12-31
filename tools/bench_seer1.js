#!/usr/bin/env node
'use strict';

// Fast 4-core benchmark for Seer 1 on WC #8,035 Classic Fixed WD (6p).
// Runs:
//   Suite A: Seer 1 vs Top-5 Championship Finalists (Reaper, Killbot, D.A.D., Ultimate, AIParam)
//            in exact 6-seat cyclic rotations (default 120 games = 20 rotations).
//   Suite B: Seer 1 vs Random-5 from the 20-bot roster (default 120 games, balanced P1-P6).
//   Suite C: 2x Seer 1 Mirror test vs Reaper, Killbot, D.A.D., AIParam (60 games).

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
  const SEER1 = require(path.join(ROOT, 'js/seer1.js'));
  if (workerData.cfgOverrides) Object.assign(SEER1.CFG, workerData.cfgOverrides);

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
    let seerMs = 0, seerTurns = 0;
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
        const t0 = key === 'seer1' ? performance.now() : 0;
        bot.playTurn(S, p, ctx, opts, {
          bbBattle: safeBBBattle, attack: safeAttack, doTrade, onEliminate, checkWin, isCap: () => false
        });
        if (key === 'seer1') { seerMs += (performance.now() - t0); seerTurns++; }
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
    return { seats, winner: win ? win.winner : -1, stalemate: !win, rounds: roundsPlayed, ranks, pts, elimsBy: Array.from(elimsBy), seerMs, seerTurns };
  }

  const results = [];
  for (const job of workerData.jobs) results.push(simGame(job.seats, job.seed));
  parentPort.postMessage(results);
  return;
}

// ==================== MAIN THREAD ====================
async function runBatch(label, jobs, cfgOverrides) {
  const nWorkers = Math.min(os.cpus().length, 4, jobs.length);
  const buckets = Array.from({ length: nWorkers }, () => []);
  jobs.forEach((j, idx) => buckets[idx % nWorkers].push(j));
  const t0 = Date.now();
  const all = await Promise.all(buckets.map(b => new Promise((resolve, reject) => {
    const w = new Worker(__filename, { workerData: { jobs: b, cfgOverrides } });
    w.on('message', resolve);
    w.on('error', reject);
  })));
  const games = all.flat();
  const elapsed = (Date.now() - t0) / 1000;

  const byBot = {};
  let stalemates = 0, sumRounds = 0, seerMs = 0, seerTurns = 0;
  for (const g of games) {
    if (g.stalemate) stalemates++;
    sumRounds += g.rounds;
    seerMs += g.seerMs;
    seerTurns += g.seerTurns;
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

  console.log(`\n=== ${label} (${games.length} games in ${elapsed.toFixed(1)}s | Stalemates: ${(100 * stalemates / games.length).toFixed(1)}% | Avg rounds: ${(sumRounds / games.length).toFixed(1)} | Seer 1: ${(seerMs / Math.max(1, seerTurns)).toFixed(2)} ms/turn) ===`);
  const rows = Object.entries(byBot).sort((a, b) => (b[1].pts / b[1].g) - (a[1].pts / a[1].g));
  console.log('Bot        | Games |  Win% | Top2% |  6th% | AvgPts | AvgRank | Elim/g');
  console.log('-----------+-------+-------+-------+-------+--------+---------+-------');
  for (const [k, st] of rows) {
    console.log(
      `${k.padEnd(10)} | ${String(st.g).padStart(5)} | ${(100 * st.wins / st.g).toFixed(1).padStart(5)}% | ${(100 * st.top2 / st.g).toFixed(1).padStart(5)}% | ${(100 * st.sixth / st.g).toFixed(1).padStart(5)}% | ${(st.pts / st.g).toFixed(2).padStart(6)} | ${(st.rank / st.g).toFixed(2).padStart(7)} | ${(st.elims / st.g).toFixed(2).padStart(6)}`
    );
  }
  return { byBot, stalemates, games: games.length, msPerTurn: seerMs / Math.max(1, seerTurns) };
}

(async function main() {
  const args = process.argv.slice(2);
  const nGames = parseInt(args[0] || '120', 10);
  const cfgArg = args[1] ? JSON.parse(args[1]) : null;
  const botsJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'bots.json'), 'utf8'));
  const others = botsJson.bots.map(b => b.key).filter(k => k !== 'seer1');

  // Suite A: Seer 1 vs Top-5 Championship Finalists (cyclic P1-P6 rotations)
  const top6 = ['seer1', 'reaper', 'killbot', 'dad', 'ultimate', 'aiparam'];
  const jobsA = [];
  for (let i = 0; i < nGames; i++) {
    const rot = i % 6;
    const seats = top6.map((_, idx) => top6[(idx + rot) % 6]);
    jobsA.push({ seats, seed: 10000 + i });
  }
  await runBatch('Suite A: Seer 1 vs Top-5 Finalists (WC #8,035)', jobsA, cfgArg);

  // Suite B: Seer 1 vs Random-5 from the 20-bot field (seat-balanced P1-P6)
  const jobsB = [];
  const rng = mulberry32(77777);
  for (let i = 0; i < nGames; i++) {
    const pool = others.slice();
    for (let j = pool.length - 1; j > 0; j--) { const r = (rng() * (j + 1)) | 0; [pool[j], pool[r]] = [pool[r], pool[j]]; }
    const seats = pool.slice(0, 5);
    const seatIdx = i % 6;
    seats.splice(seatIdx, 0, 'seer1');
    jobsB.push({ seats, seed: 20000 + i });
  }
  await runBatch('Suite B: Seer 1 vs Random-5 Field (WC #8,035)', jobsB, cfgArg);

  // Suite C: 2x Seer 1 Mirror Test vs Reaper, Killbot, D.A.D., AIParam
  const mirror6 = ['seer1', 'reaper', 'killbot', 'seer1', 'dad', 'aiparam'];
  const jobsC = [];
  const nMirror = Math.max(36, Math.floor(nGames / 2));
  for (let i = 0; i < nMirror; i++) {
    const rot = i % 6;
    const seats = mirror6.map((_, idx) => mirror6[(idx + rot) % 6]);
    jobsC.push({ seats, seed: 30000 + i });
  }
  await runBatch('Suite C: 2x Seer 1 Mirror vs Top-4 (WC #8,035)', jobsC, cfgArg);

  // Suite D: 6x Seer 1 Full Mirror (check stalemate rate & seat balance)
  const jobsD = [];
  for (let i = 0; i < 30; i++) {
    jobsD.push({ seats: ['seer1', 'seer1', 'seer1', 'seer1', 'seer1', 'seer1'], seed: 40000 + i });
  }
  await runBatch('Suite D: 6x Seer 1 Full Mirror (WC #8,035)', jobsD, cfgArg);
})();
