#!/usr/bin/env node
'use strict';

// Multi-core Strength & Behavioral Diversity Benchmark for the 5 Training Sparring Bots
// Measures:
//   1) Each sparring bot solo vs Classic Top-5 [reaper, aiparam, dad, killbot, ultimate] -> exact Elo (Basic=1000)
//   2) 6-player Sparring Arena [nomad, fortress, blitz, mcts_rollout, coalition, reaper] -> head-to-head + style metrics
//   3) Behavioral fingerprint: attacks/turn, continent-held turn %, max-stack concentration, slow rolls/g, elims/g, ms/turn

const fs = require('fs');
const path = require('path');
const os = require('os');
const vm = require('vm');
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');

const ROOT = path.resolve(__dirname, '..');
const MAX_ROUNDS = 125;
const WC_PTS = [12, 10, 8, 6, 4, 2];
const TOP5 = ['reaper', 'aiparam', 'dad', 'killbot', 'ultimate'];
const SPARRING = ['nomad', 'fortress', 'blitz', 'mcts_rollout', 'coalition'];
const S_TOP5 = 6.667; // exact Plackett-Luce sum strength of TOP5 anchored at Basic = 1000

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

  function simGame(seats, seed) {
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

    // Behavioral telemetry per seat
    const ms = new Float64Array(nP);
    const turns = new Int32Array(nP);
    const attacks = new Int32Array(nP);
    const slowRolls = new Int32Array(nP);
    const elims = new Int32Array(nP);
    const contTurns = new Int32Array(nP);
    const maxStackSum = new Float64Array(nP);
    const totalTroopSum = new Float64Array(nP);
    const trades = new Int32Array(nP);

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
      trades[p]++;
      if (spot >= 0) S.t[spot] += 2;
      return { v, spot, cs };
    };
    const onEliminate = (killer, victim) => {
      if (!elimOrder.includes(victim)) elimOrder.push(victim);
      elims[killer]++;
      const stolen = hands[victim].length;
      if (stolen > 0) {
        hands[killer].push(...hands[victim]);
        hands[victim] = [];
        S.c[killer] = hands[killer].length;
        S.c[victim] = 0;
      }
      return stolen;
    };

    let win = null, rounds = 0, stale = 0;
    for (let r = 0; r < MAX_ROUNDS; r++) {
      rounds = r + 1;
      for (let p = 0; p < nP; p++) {
        if (!FFA.isAlive(S, p, ctx)) continue;
        const bot = FFA.getBot(seats[p]);
        FFA.beginTurnKarma(ledger, p);
        S.mv = p; S.cap = 0;

        // Pre-turn behavioral snapshot
        let maxSt = 0, totTr = 0;
        for (const u of ctx.live) if (S.o[u] === p) { totTr += S.t[u]; if (S.t[u] > maxSt) maxSt = S.t[u]; }
        maxStackSum[p] += maxSt;
        totalTroopSum[p] += Math.max(1, totTr);
        let hasCont = false;
        for (const ct of ctx.conts) {
          if (ct.bonus > 0 && ct.m.length && ct.m.every(u => S.o[u] === p)) { hasCont = true; break; }
        }
        if (hasCont) contTurns[p]++;

        const opts = {
          nPlayers: nP, mode: 'dom', cards: 'fixed', roundIdx: r,
          portals, hands, alliances, alliancesOn: false, ledger,
          extra: r === 0 ? FFA.turnOrderBonus(nP, p) : 0,
          rng, capSet: null, botKey: seats[p]
        };
        const checkWin = () => FFA.checkWinner(S, nP, ctx, opts);
        const rec = (type) => {
          if (type === 'attack') attacks[p]++;
          else if (type === 'roll') slowRolls[p]++;
        };

        const t0 = performance.now();
        bot.playTurn(S, p, ctx, opts, {
          bbBattle: safeBBBattle, attack: safeAttack, rollOnce: FFA.rollDiceOnce,
          doTrade, onEliminate, checkWin, isCap: () => false, rec
        });
        ms[p] += performance.now() - t0;
        turns[p]++;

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
    const pts = new Float64Array(nP);
    if (winner >= 0) {
      pts[winner] = WC_PTS[0];
      for (let i = 0; i < elimOrder.length; i++) pts[elimOrder[i]] = WC_PTS[nP - 1 - i];
    } else {
      stale = 1;
      for (let i = 0; i < elimOrder.length; i++) pts[elimOrder[i]] = WC_PTS[nP - 1 - i];
      const surv = [];
      for (let p = 0; p < nP; p++) if (!elimOrder.includes(p)) surv.push(p);
      let remPts = 0;
      for (let k = 0; k < surv.length; k++) remPts += WC_PTS[k];
      const split = remPts / Math.max(1, surv.length);
      for (const p of surv) pts[p] = split;
    }

    return {
      seats, winner, stale, rounds,
      pts: Array.from(pts),
      ms: Array.from(ms), turns: Array.from(turns),
      attacks: Array.from(attacks), slowRolls: Array.from(slowRolls),
      elims: Array.from(elims), contTurns: Array.from(contTurns),
      conc: Array.from({ length: nP }, (_, i) => maxStackSum[i] / Math.max(1, totalTroopSum[i])),
      trades: Array.from(trades)
    };
  }

  const out = workerData.jobs.map(j => ({ idx: j.idx, res: simGame(j.seats, j.seed) }));
  parentPort.postMessage(out);
  process.exit(0);
}

// ==================== MAIN THREAD ====================
function runBatch(jobs) {
  const nW = Math.min(4, os.cpus().length, jobs.length);
  const buckets = Array.from({ length: nW }, () => []);
  jobs.forEach((j, i) => buckets[i % nW].push(j));
  return Promise.all(buckets.map(b => new Promise((resolve, reject) => {
    const w = new Worker(__filename, { workerData: { jobs: b } });
    w.on('message', resolve);
    w.on('error', reject);
  }))).then(parts => {
    const flat = new Array(jobs.length);
    for (const part of parts) for (const it of part) flat[it.idx] = it.res;
    return flat;
  });
}

(async () => {
  const nTop5 = parseInt(process.argv[2] || '120', 10);
  const nArena = parseInt(process.argv[3] || '180', 10);

  console.log(`=== 1. SOLO VS TOP-5 [reaper, aiparam, dad, killbot, ultimate] (N=${nTop5}/bot, true min-3) ===`);
  for (const bot of SPARRING) {
    const jobs = [];
    for (let g = 0; g < nTop5; g++) {
      const seat = g % 6;
      const rot = Math.floor(g / 6) % 5;
      const opp = TOP5.slice(rot).concat(TOP5.slice(0, rot));
      const seats = opp.slice(0, seat).concat([bot], opp.slice(seat));
      jobs.push({ idx: g, seats, seed: 8100000 + g * 17, seat });
    }
    const t0 = Date.now();
    const res = await runBatch(jobs);
    let wins = 0, pts = 0, stales = 0, atk = 0, slow = 0, elim = 0, cont = 0, conc = 0, turns = 0, ms = 0, rds = 0;
    for (let g = 0; g < nTop5; g++) {
      const r = res[g], s = jobs[g].seat;
      if (r.winner === s) wins++;
      pts += r.pts[s]; stales += r.stale; rds += r.rounds;
      atk += r.attacks[s]; slow += r.slowRolls[s]; elim += r.elims[s];
      cont += r.contTurns[s]; conc += r.conc[s]; turns += r.turns[s]; ms += r.ms[s];
    }
    const p = wins / nTop5;
    const ci = 1.96 * Math.sqrt(p * (1 - p) / nTop5) * 100;
    const pDec = p / Math.max(0.01, 1 - stales / nTop5);
    const elo = pDec > 0.001 && pDec < 0.999 ? Math.round(1000 + 400 * Math.log10(S_TOP5 * pDec / (1 - pDec))) : 0;
    console.log(
      `${bot.padEnd(13)} | Win=${(p*100).toFixed(1).padStart(5)}±${ci.toFixed(1)}% | Elo≈${String(elo).padStart(4)} | Pts=${(pts/nTop5).toFixed(2)} | Stale=${(stales/nTop5*100).toFixed(1)}% | ` +
      `atk/t=${(atk/Math.max(1,turns)).toFixed(2)} | cont%=${(cont/Math.max(1,turns)*100).toFixed(0).padStart(2)}% | maxSt=${(conc/nTop5*100).toFixed(0).padStart(2)}% | ` +
      `slow=${(slow/nTop5).toFixed(1)} | elim=${(elim/nTop5).toFixed(2)} | ${(ms/Math.max(1,turns)).toFixed(2)}ms/t (${((Date.now()-t0)/1000).toFixed(1)}s)`
    );
  }

  console.log(`\n=== 2. 6-PLAYER SPARRING ARENA [5 Sparring Bots + Reaper] (N=${nArena}, cyclic rotations) ===`);
  const line = SPARRING.concat(['reaper']);
  const arenaJobs = [];
  for (let g = 0; g < nArena; g++) {
    const rot = g % 6;
    const seats = line.slice(rot).concat(line.slice(0, rot));
    arenaJobs.push({ idx: g, seats, seed: 8200000 + g * 19 });
  }
  const tA = Date.now();
  const aRes = await runBatch(arenaJobs);
  const agg = {};
  for (const k of line) agg[k] = { w: 0, pts: 0, atk: 0, slow: 0, elim: 0, cont: 0, conc: 0, turns: 0, ms: 0 };
  let aStale = 0, aRds = 0;
  for (const r of aRes) {
    aStale += r.stale; aRds += r.rounds;
    for (let s = 0; s < 6; s++) {
      const k = r.seats[s], a = agg[k];
      if (r.winner === s) a.w++;
      a.pts += r.pts[s]; a.atk += r.attacks[s]; a.slow += r.slowRolls[s];
      a.elim += r.elims[s]; a.cont += r.contTurns[s]; a.conc += r.conc[s];
      a.turns += r.turns[s]; a.ms += r.ms[s];
    }
  }
  console.log(`Arena: Stale=${(aStale/nArena*100).toFixed(1)}% | Avg Rounds=${(aRds/nArena).toFixed(1)} (${((Date.now()-tA)/1000).toFixed(1)}s)`);
  for (const k of line) {
    const a = agg[k];
    const wp = a.w / nArena;
    const ci = 1.96 * Math.sqrt(wp * (1 - wp) / nArena) * 100;
    console.log(
      `  ${k.padEnd(13)} | Win=${(wp*100).toFixed(1).padStart(5)}±${ci.toFixed(1)}% | Pts=${(a.pts/nArena).toFixed(2)} | ` +
      `atk/t=${(a.atk/Math.max(1,a.turns)).toFixed(2)} | cont%=${(a.cont/Math.max(1,a.turns)*100).toFixed(0).padStart(2)}% | ` +
      `maxSt=${(a.conc/nArena*100).toFixed(0).padStart(2)}% | slow=${(a.slow/nArena).toFixed(1)} | elim=${(a.elim/nArena).toFixed(2)} | ${(a.ms/Math.max(1,a.turns)).toFixed(2)}ms/t`
    );
  }
})();
