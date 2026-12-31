#!/usr/bin/env node
'use strict';

// 200-Entrant Clone-Shuffle FFA World Championship Simulator (WC #8,035 Classic Fixed WD)
// - 10 independent copies of each of the 20 bots = 200 entrants per Season
// - Same bot species CAN sit together at the same 6-player table (distinct copies)
// - 5-Round Elimination Format per Season (exact 178 six-player games/season):
//     R1 Qualifiers  : 200 entrants x 3 games = 100 games -> Top 72 advance
//     R2 Round of 72 :  72 entrants x 3 games =  36 games -> Top 36 advance
//     R3 Quarterfinal:  36 entrants x 4 games =  24 games -> Top 18 advance
//     R4 Semifinals  :  18 entrants x 4 games =  12 games -> Top  6 advance
//     R5 Grand Final :   6 entrants x 6 games =   6 games (exact P1..P6 cyclic rotation)
// - Tracks:
//     * Advancement funnel per bot (R72 / QF / SF / Finalist / Champion counts)
//     * Multi-copy Grand Finals (max & avg copies of each bot in Finals)
//     * Mirror-match interaction stats: per-copy Win%, WC Pts, Stalemate%, Combined Species Win%
//       broken down by k = 1, 2, 3, 4+ copies of the same bot at the same 6-player table!
// - Supports chunked checkpoint/resume (--minutes 14.5 --chunk-minutes 7.2) across all CPU cores.

const fs = require('fs');
const path = require('path');
const os = require('os');
const vm = require('vm');
const { Worker, isMainThread, parentPort } = require('worker_threads');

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

// ==================== WORKER THREAD ====================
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

  function simulateGame(entrants, seed) {
    // entrants: array of 6 { id, key }
    const rng = mulberry32(seed);
    const ctx = ctxObj.bigCtx(ctxObj.BIG.cl, []);
    ctx.baseAdj = ctx.adj.map(a => a.slice());
    const portals = FFA.initPortals(ctx, 'off', rng, null);
    const alliances = FFA.makeAlliances(6);
    const S = { o: new Int8Array(42).fill(-1), t: new Int16Array(42), c: new Int8Array(6), k: 0, cap: 0, mv: 0 };
    FFA.autoSetup(S, 6, ctx, clData.start, rng);

    let deck = ctx.live.map((t, n) => ({ t, s: n % 3 }));
    deck.push({ t: -1, s: 3 }, { t: -1, s: 3 });
    for (let i = deck.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [deck[i], deck[j]] = [deck[j], deck[i]]; }
    let discard = [];
    const hands = Array.from({ length: 6 }, () => []);
    const elimOrder = [];
    const bounties = new Int16Array(6);

    const drawCard = p => {
      if (!deck.length) {
        deck = discard; discard = [];
        for (let i = deck.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [deck[i], deck[j]] = [deck[j], deck[i]]; }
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
      bounties[killer]++;
      const stolen = hands[victim].length;
      if (stolen > 0) { hands[killer].push(...hands[victim]); hands[victim] = []; S.c[killer] = hands[killer].length; S.c[victim] = 0; }
      return stolen;
    };

    let win = null, r = 0;
    for (r = 0; r < MAX_ROUNDS; r++) {
      for (let p = 0; p < 6; p++) {
        if (!FFA.isAlive(S, p, ctx)) continue;
        const bot = FFA.getBot(entrants[p].key);
        S.mv = p; S.cap = 0;
        const opts = {
          nPlayers: 6, mode: 'dom', cards: 'fixed', roundIdx: r,
          portals, hands, alliances, alliancesOn: false,
          extra: r === 0 ? FFA.turnOrderBonus(6, p) : 0, rng, capSet: null, botKey: entrants[p].key
        };
        const checkWin = () => FFA.checkWinner(S, 6, ctx, opts);
        bot.playTurn(S, p, ctx, opts, {
          bbBattle: safeBBBattle, attack: safeAttack, doTrade, onEliminate, checkWin, isCap: () => false
        });
        for (let q = 0; q < 6; q++) if (q !== p && !elimOrder.includes(q) && !FFA.isAlive(S, q, ctx)) elimOrder.push(q);
        win = checkWin();
        if (win) break;
        if (S.cap) drawCard(p);
      }
      if (win) break;
    }

    const rounds = win ? (r + 1) : MAX_ROUNDS;
    const ranks = new Float64Array(6);
    const pts = new Float64Array(6);
    for (let k = 0; k < elimOrder.length; k++) {
      const seat = elimOrder[k], rk = 6 - k;
      ranks[seat] = rk; pts[seat] = WC_PTS[rk - 1];
    }
    if (win) {
      ranks[win.winner] = 1; pts[win.winner] = WC_PTS[0];
    } else {
      const alive = [];
      for (let q = 0; q < 6; q++) if (!elimOrder.includes(q)) alive.push(q);
      let sp = 0, sr = 0;
      for (let k = 1; k <= alive.length; k++) { sp += WC_PTS[k - 1]; sr += k; }
      for (const q of alive) { ranks[q] = sr / alive.length; pts[q] = sp / alive.length; }
    }
    return {
      entrants,
      winnerSeat: win ? win.winner : -1,
      stalemate: !win,
      rounds,
      ranks: Array.from(ranks),
      pts: Array.from(pts),
      bounties: Array.from(bounties)
    };
  }

  parentPort.on('message', msg => {
    if (msg.type === 'batch') {
      parentPort.postMessage({ type: 'done', results: msg.jobs.map(j => simulateGame(j.entrants, j.seed)) });
    }
  });
  return;
}

// ==================== MAIN COORDINATOR ====================
const args = process.argv.slice(2);
function getArg(flag, def) {
  const idx = args.indexOf(flag);
  return idx >= 0 && idx + 1 < args.length ? parseFloat(args[idx + 1]) : def;
}
const TOTAL_MINUTES = getArg('--minutes', 14.5);
const CHUNK_MINUTES = getArg('--chunk-minutes', 7.3);
const MAX_SEASONS = getArg('--max-seasons', 999);
const RESET = args.includes('--reset');
const NUM_WORKERS = Math.max(1, Math.min(os.cpus().length, getArg('--workers', os.cpus().length)));
const CKPT_PATH = path.join(ROOT, 'results/clone_wc_ckpt.json');

const botsDoc = JSON.parse(fs.readFileSync(path.join(ROOT, 'bots.json'), 'utf8'));
const BOT_KEYS = botsDoc.bots.map(b => b.key);
const BOT_META = Object.fromEntries(botsDoc.bots.map(b => [b.key, b]));

function shuffle(a, rng) {
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

// Schedule N entrants x G games each into (N*G/6) tables of 6 distinct entrants with balanced seat positions
function scheduleRound(entrants, gamesPerEntrant, rng) {
  const N = entrants.length;
  const totalSlots = N * gamesPerEntrant;
  if (totalSlots % 6 !== 0) throw new Error(`N*G=${totalSlots} not divisible by 6`);
  const numTables = totalSlots / 6;

  // Build slot pool with each entrant appearing gamesPerEntrant times, then pack into numTables distinct-entrant tables
  for (let attempt = 0; attempt < 60; attempt++) {
    const tables = Array.from({ length: numTables }, () => []);
    const usedInTable = Array.from({ length: numTables }, () => new Set());
    let ok = true;
    // Assign round-by-round (g = 0..gamesPerEntrant-1)
    const seatCounts = new Map(entrants.map(e => [e.id, [0, 0, 0, 0, 0, 0]]));
    for (let g = 0; g < gamesPerEntrant; g++) {
      const order = shuffle(entrants.slice(), rng);
      for (const e of order) {
        // Pick an open table not already containing entrant e (note: OTHER copies of same bot key ARE allowed!)
        let bestT = -1, bestScore = 1e9;
        for (let t = 0; t < numTables; t++) {
          if (tables[t].length >= 6 || usedInTable[t].has(e.id)) continue;
          const sc = tables[t].length + rng() * 0.4;
          if (sc < bestScore) { bestScore = sc; bestT = t; }
        }
        if (bestT < 0) { ok = false; break; }
        tables[bestT].push(e);
        usedInTable[bestT].add(e.id);
      }
      if (!ok) break;
    }
    if (ok && tables.every(t => t.length === 6)) {
      // Shuffle seat order inside each table so P1..P6 is randomized per game
      return tables.map(t => shuffle(t, rng));
    }
  }
  throw new Error('Failed to schedule round tables');
}

async function runPoolBatch(workers, jobs) {
  const chunks = Array.from({ length: workers.length }, () => []);
  jobs.forEach((j, idx) => chunks[idx % workers.length].push(j));
  const promises = workers.map((w, idx) => new Promise((resolve, reject) => {
    if (!chunks[idx].length) return resolve([]);
    const onMsg = msg => {
      if (msg.type === 'done') { w.off('message', onMsg); w.off('error', onErr); resolve(msg.results); }
    };
    const onErr = err => { w.off('message', onMsg); w.off('error', onErr); reject(err); };
    w.on('message', onMsg);
    w.on('error', onErr);
    w.postMessage({ type: 'batch', jobs: chunks[idx] });
  }));
  return (await Promise.all(promises)).flat();
}

function createEmptyState() {
  const species = {};
  for (const k of BOT_KEYS) {
    species[k] = {
      key: k,
      name: BOT_META[k].name,
      shortName: BOT_META[k].shortName,
      tier: BOT_META[k].tier,
      // Advancement funnel (summed across seasons; 10 copies start each season)
      r72: 0, qf36: 0, sf18: 0, finals: 0, champs: 0,
      maxInOneFinal: 0,
      finalsWithMultiCopy: 0, // seasons where >=2 copies of this bot reached the 6p Final
      // Overall game stats across all rounds
      games: 0, wins: 0, ptsSum: 0, stalemates: 0, bounties: 0,
      // Mirror-interaction buckets by k = number of copies of THIS bot at the table (1, 2, 3, 4 = 4+)
      byCopies: {
        1: { tables: 0, seats: 0, wins: 0, ptsSum: 0, stalemates: 0 },
        2: { tables: 0, seats: 0, wins: 0, ptsSum: 0, stalemates: 0 },
        3: { tables: 0, seats: 0, wins: 0, ptsSum: 0, stalemates: 0 },
        4: { tables: 0, seats: 0, wins: 0, ptsSum: 0, stalemates: 0 }
      }
    };
  }
  return {
    seasonsDone: 0,
    totalGames: 0,
    totalStalemates: 0,
    elapsedMs: 0,
    seedVal: 500000,
    species,
    seasonLogs: [] // summary of each Season's Grand Final + champion + setup code
  };
}

function recordGameAnalytics(st, res) {
  st.totalGames++;
  if (res.stalemate) st.totalStalemates++;

  // Count how many copies of each bot species are at this table
  const counts = {};
  for (const e of res.entrants) counts[e.key] = (counts[e.key] || 0) + 1;

  // Increment table-level mirror stats once per distinct species present at the table
  for (const [k, cnt] of Object.entries(counts)) {
    const bucket = st.species[k].byCopies[Math.min(4, cnt)];
    bucket.tables++;
    if (res.stalemate) bucket.stalemates++;
  }

  for (let s = 0; s < 6; s++) {
    const k = res.entrants[s].key;
    const sp = st.species[k];
    const cnt = counts[k];
    const bucket = sp.byCopies[Math.min(4, cnt)];
    sp.games++;
    sp.ptsSum += res.pts[s];
    sp.bounties += res.bounties[s];
    if (res.stalemate) sp.stalemates++;
    else if (res.winnerSeat === s) sp.wins++;

    bucket.seats++;
    bucket.ptsSum += res.pts[s];
    if (!res.stalemate && res.winnerSeat === s) bucket.wins++;
  }
}

async function runOneSeason(st, workers, seasonIdx) {
  const rng = mulberry32(900000 + seasonIdx * 104729);
  // Create 200 entrants: 10 copies of each of the 20 bots
  let pool = [];
  for (const k of BOT_KEYS) {
    for (let c = 1; c <= 10; c++) pool.push({ id: `${k}#${c}`, key: k });
  }

  const ROUNDS = [
    { name: 'R1', gamesEach: 3, cutTo: 72, funnelKey: 'r72' },
    { name: 'R2', gamesEach: 3, cutTo: 36, funnelKey: 'qf36' },
    { name: 'QF', gamesEach: 4, cutTo: 18, funnelKey: 'sf18' },
    { name: 'SF', gamesEach: 4, cutTo: 6,  funnelKey: 'finals' }
  ];

  for (const rd of ROUNDS) {
    const tables = scheduleRound(pool, rd.gamesEach, rng);
    const jobs = tables.map(entrants => ({ entrants, seed: st.seedVal++ }));
    const results = await runPoolBatch(workers, jobs);

    // Score each entrant in this round (WC Pts -> Wins -> Bounties -> Avg Rank)
    const scores = new Map(pool.map(e => [e.id, { e, pts: 0, wins: 0, bounties: 0, rankSum: 0, tb: rng() }]));
    for (const res of results) {
      recordGameAnalytics(st, res);
      for (let s = 0; s < 6; s++) {
        const sc = scores.get(res.entrants[s].id);
        sc.pts += res.pts[s];
        sc.bounties += res.bounties[s];
        sc.rankSum += res.ranks[s];
        if (!res.stalemate && res.winnerSeat === s) sc.wins++;
      }
    }
    const ranked = [...scores.values()].sort((a, b) =>
      (b.pts - a.pts) || (b.wins - a.wins) || (b.bounties - a.bounties) || (a.rankSum - b.rankSum) || (b.tb - a.tb)
    );
    pool = ranked.slice(0, rd.cutTo).map(x => x.e);
    for (const e of pool) st.species[e.key][rd.funnelKey]++;
  }

  // Track multi-copy presence in this Season's 6-player Grand Final
  const finalCounts = {};
  for (const e of pool) finalCounts[e.key] = (finalCounts[e.key] || 0) + 1;
  for (const [k, cnt] of Object.entries(finalCounts)) {
    if (cnt > st.species[k].maxInOneFinal) st.species[k].maxInOneFinal = cnt;
    if (cnt >= 2) st.species[k].finalsWithMultiCopy++;
  }

  // R5 Grand Final: 6-game exact cyclic seat rotation among the 6 Finalists!
  const baseFinal = shuffle(pool.slice(), rng);
  const finalJobs = [];
  for (let rot = 0; rot < 6; rot++) {
    finalJobs.push({ entrants: baseFinal.map((_, i) => baseFinal[(i + rot) % 6]), seed: st.seedVal++ });
  }
  const finalResults = await runPoolBatch(workers, finalJobs);
  const fScores = new Map(baseFinal.map(e => [e.id, { e, pts: 0, wins: 0, bounties: 0, rankSum: 0, tb: rng() }]));
  let finalStales = 0;
  for (const res of finalResults) {
    recordGameAnalytics(st, res);
    if (res.stalemate) finalStales++;
    for (let s = 0; s < 6; s++) {
      const sc = fScores.get(res.entrants[s].id);
      sc.pts += res.pts[s];
      sc.bounties += res.bounties[s];
      sc.rankSum += res.ranks[s];
      if (!res.stalemate && res.winnerSeat === s) sc.wins++;
    }
  }
  const fRanked = [...fScores.values()].sort((a, b) =>
    (b.pts - a.pts) || (b.wins - a.wins) || (b.bounties - a.bounties) || (a.rankSum - b.rankSum) || (b.tb - a.tb)
  );
  const champ = fRanked[0];
  st.species[champ.e.key].champs++;
  st.seasonsDone++;

  const lineupKeys = fRanked.map(x => x.e.key);
  const summary = {
    season: st.seasonsDone,
    championId: champ.e.id,
    championKey: champ.e.key,
    championPts: Number(champ.pts.toFixed(1)),
    championWins: champ.wins,
    finalStales,
    finalists: fRanked.map(x => ({ id: x.e.id, key: x.e.key, pts: Number(x.pts.toFixed(1)), wins: x.wins })),
    maxCopiesInFinal: Math.max(...Object.values(finalCounts)),
    speciesBreakdown: finalCounts,
    setupCode: 'wc8035:' + lineupKeys.join(',')
  };
  st.seasonLogs.push(summary);
  return summary;
}

function buildReport(st) {
  const S = Math.max(1, st.seasonsDone);
  const rows = BOT_KEYS.map(k => {
    const sp = st.species[k];
    const g = Math.max(1, sp.games);
    const b1 = sp.byCopies[1], b2 = sp.byCopies[2], b3 = sp.byCopies[3], b4 = sp.byCopies[4];
    const rate = b => b.seats ? (b.wins / b.seats) * 100 : null;
    const pts = b => b.seats ? b.ptsSum / b.seats : null;
    const stale = b => b.tables ? (b.stalemates / b.tables) * 100 : null;
    return {
      ...sp,
      winPct: (sp.wins / g) * 100,
      avgPts: sp.ptsSum / g,
      stalePct: (sp.stalemates / g) * 100,
      avgFinalsPerSeason: sp.finals / S,
      finalistRatePct: (sp.finals / (S * 10)) * 100,
      champPct: (sp.champs / S) * 100,
      r1Win: rate(b1), r2Win: rate(b2), r3Win: rate(b3), r4Win: rate(b4),
      r1Pts: pts(b1), r2Pts: pts(b2), r3Pts: pts(b3), r4Pts: pts(b4),
      r1Stale: stale(b1), r2Stale: stale(b2), r3Stale: stale(b3), r4Stale: stale(b4),
      n1: b1.seats, n2: b2.seats, n3: b3.seats, n4: b4.seats,
      t2: b2.tables, t3: b3.tables, t4: b4.tables
    };
  }).sort((a, b) => (b.champs - a.champs) || (b.finals - a.finals) || (b.sf18 - a.sf18) || (b.avgPts - a.avgPts));

  const fmt = (v, suf) => v === null ? '—' : v.toFixed(1) + (suf || '');
  const md = [];
  md.push('# 200-Entrant Clone-Shuffle FFA World Championship — Classic WC `#8,035`');
  md.push('');
  md.push(`**Generated:** ${new Date().toISOString()}  `);
  md.push(`**Compute Time:** ${(st.elapsedMs / 60000).toFixed(1)} minutes across ${NUM_WORKERS} CPU workers  `);
  md.push(`**Seasons Completed:** **${st.seasonsDone}** (${st.totalGames.toLocaleString()} total 6-player games · 178 games/season)`);
  md.push('');
  md.push('## Format & Rules (WC `#8,035` Classic Fixed WD)');
  md.push('- **Entrants per Season:** **10 independent copies of each of the 20 bots = 200 entrants** (`bot#1`..`bot#10`).');
  md.push('- **Mirror Matches Allowed:** Different copies of the same bot can be drawn into the same 6-player table in any round — including the Grand Final.');
  md.push('- **Elimination Funnel per Season (178 games):** `R1` (200×3g = 100g → Top 72) → `R2` (72×3g = 36g → Top 36) → `QF` (36×4g = 24g → Top 18) → `SF` (18×4g = 12g → Top 6) → **Grand Final** (6 finalists × 6-game cyclic P1–P6 series).');
  md.push('- **Advancement Scoring:** Official Friends of Risk WC Placement Points (`12/10/8/6/4/2`, split evenly among survivors on Round-125 stalemate), tiebroken by Wins → Bounties → Avg Rank.');
  md.push('');
  md.push('---');
  md.push('');
  md.push(`## 1. Championship Advancement Funnel (${st.seasonsDone} Seasons · ${st.seasonsDone * 10} Copies Entered per Bot)`);
  md.push('');
  md.push('| Rank | Bot | Titles | Finals Seats | Avg/Final | Max in 1 Final | Multi-Copy Finals | SF (18) | QF (36) | R2 (72) | Overall Win% | WC Pts |');
  md.push('|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|');
  rows.forEach((r, i) => {
    md.push(`| **${i + 1}** | **${r.name}** (\`${r.key}\`) | **${r.champs}** (${r.champPct.toFixed(1)}%) | **${r.finals}** | ${r.avgFinalsPerSeason.toFixed(2)} | ${r.maxInOneFinal} | ${r.finalsWithMultiCopy}/${st.seasonsDone} | ${r.sf18} | ${r.qf36} | ${r.r72} | ${r.winPct.toFixed(1)}% | ${r.avgPts.toFixed(2)} |`);
  });
  md.push('');
  md.push('---');
  md.push('');
  md.push('## 2. Same-Bot Mirror Interaction: What Happens When Copies Meet at the Same Table?');
  md.push('Per-copy **Win %** (and **Table Stalemate %**) when `k = 1` (solo), `k = 2` (pair), `k = 3` (trio), or `k = 4+` copies of the same bot share a 6-player table:');
  md.push('');
  md.push('| Bot | 1 Copy Win% (n) | 2 Copies Win%/copy (t) | 3 Copies Win%/copy (t) | 4+ Copies Win%/copy (t) | 1-Copy Stale% | 2-Copy Stale% | 3+-Copy Stale% |');
  md.push('|---|---:|---:|---:|---:|---:|---:|---:|');
  rows.forEach(r => {
    const t3p = r.t3 + r.t4;
    const st3p = t3p ? ((r.byCopies[3].stalemates + r.byCopies[4].stalemates) / t3p) * 100 : null;
    md.push(`| **${r.name}** (\`${r.key}\`) | ${fmt(r.r1Win, '%')} (${r.n1}) | ${fmt(r.r2Win, '%')} (${r.t2}) | ${fmt(r.r3Win, '%')} (${r.t3}) | ${fmt(r.r4Win, '%')} (${r.t4}) | ${fmt(r.r1Stale, '%')} | ${fmt(r.r2Stale, '%')} | ${fmt(st3p, '%')} |`);
  });
  md.push('');
  md.push('*(Note: "2 Copies Win%/copy" is the win rate of ONE individual copy when 2 copies share a table — so combined species win rate is 2× that number. If 2-copy Win%/copy drops sharply below 1-copy Win%, the copies cannibalize each other; if Stale% jumps at 2–3+ copies, mirror tables deadlock!)*');
  md.push('');
  md.push('---');
  md.push('');
  md.push('## 3. All Season Grand Finals (with Pasteable Setup Codes)');
  md.push('');
  md.push('| Season | Champion | Pts (Wins) | Finalists Lineup | Max Same-Bot | Setup Code |');
  md.push('|---:|---|---:|---|---:|---|');
  for (const s of st.seasonLogs) {
    const lineup = s.finalists.map(f => `${f.id} (${f.pts}pt)`).join(', ');
    md.push(`| **S${s.season}** | **${s.championId}** | ${s.championPts} (${s.championWins}W) | ${lineup} | ${s.maxCopiesInFinal}× | \`${s.setupCode}\` |`);
  }
  md.push('');
  return { md: md.join('\n'), rows };
}

function saveCkpt(st) {
  fs.mkdirSync(path.join(ROOT, 'results'), { recursive: true });
  const tmp = CKPT_PATH + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(st));
  fs.renameSync(tmp, CKPT_PATH);
}

async function main() {
  const chunkStart = Date.now();
  const totalBudgetMs = TOTAL_MINUTES * 60 * 1000;
  const chunkBudgetMs = CHUNK_MINUTES * 60 * 1000;

  let st;
  if (!RESET && fs.existsSync(CKPT_PATH)) {
    st = JSON.parse(fs.readFileSync(CKPT_PATH, 'utf8'));
    console.log(`Resuming Clone-Shuffle WC: ${st.seasonsDone} seasons (${st.totalGames} games), elapsed=${(st.elapsedMs / 60000).toFixed(2)}m/${TOTAL_MINUTES}m`);
  } else {
    st = createEmptyState();
    console.log(`Starting fresh 200-Entrant Clone-Shuffle WC (${TOTAL_MINUTES}m total, ${CHUNK_MINUTES}m/chunk, ${NUM_WORKERS} workers)...`);
  }

  const workers = Array.from({ length: NUM_WORKERS }, () => new Worker(__filename));
  const baseElapsedMs = st.elapsedMs;
  const chunkEl = () => Date.now() - chunkStart;
  const totalEl = () => baseElapsedMs + chunkEl();

  while (st.seasonsDone < MAX_SEASONS && totalEl() < totalBudgetMs && chunkEl() < chunkBudgetMs) {
    const s = await runOneSeason(st, workers, st.seasonsDone + 1);
    const el = totalEl();
    const breakdown = Object.entries(s.speciesBreakdown).sort((a, b) => b[1] - a[1]).map(([k, c]) => c > 1 ? `${c}×${k}` : k).join(', ');
    console.log(`[Season ${String(s.season).padStart(2)}] ${(el / 60000).toFixed(1)}m | ${st.totalGames}g | Champ: ${s.championId} (${s.championPts}pt/${s.championWins}W) | Final: [${breakdown}] | Stales: ${s.finalStales}/6`);
    st.elapsedMs = el;
    saveCkpt(st);
  }

  for (const w of workers) await w.terminate();
  st.elapsedMs = totalEl();
  saveCkpt(st);

  if (st.seasonsDone < MAX_SEASONS && st.elapsedMs < totalBudgetMs) {
    console.log(`CLONE_WC_PAUSED seasons=${st.seasonsDone} games=${st.totalGames} elapsed=${(st.elapsedMs / 60000).toFixed(2)}m/${TOTAL_MINUTES}m`);
    return;
  }

  const { md, rows } = buildReport(st);
  const jsonOut = path.join(ROOT, 'results/tournament_clone_wc.json');
  const mdOut = path.join(ROOT, 'docs/CLONE_SHUFFLE_WC_RESULTS.md');
  fs.writeFileSync(jsonOut, JSON.stringify({ ...st, summaryRows: rows }, null, 2));
  fs.writeFileSync(mdOut, md);
  console.log(`\nCLONE_WC_COMPLETE! ${st.seasonsDone} seasons (${st.totalGames} games) in ${(st.elapsedMs / 60000).toFixed(2)}m.`);
  console.log(`Saved JSON -> ${jsonOut}\nSaved Report -> ${mdOut}`);
}

main().catch(err => { console.error(err); process.exit(1); });
