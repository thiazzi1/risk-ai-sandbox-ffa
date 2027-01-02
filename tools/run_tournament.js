#!/usr/bin/env node
'use strict';

// Multi-threaded, seat-balanced 6-player FFA Tournament Harness
// Ruleset: Official Risk FFA World Championship #8,035 — Classic Fixed World Domination (6p)
//   - Map: Classic (42 territories, 83 connections)
//   - Cards: Fixed (4/6/8/10 + +2 owned bonus + mandatory mid-turn elimination trade at 5+)
//   - Dice: Balanced Blitz
//   - Fortification: Single Connected Fortification
//   - Placement: Auto (20 start troops + Round-1 turn-order bonus +0/+0/+0/+1/+2/+3)
//   - Portals: Off, Blizzards: Off, Stalemate cap: 100 rounds (FoR split-placement scoring)
//
// Two-stage structure within a target wall-clock time budget:
//   Stage 1 (~77% of budget): Full 20-Bot Grand League in seat-balanced 20-game waves
//                            (every bot plays 6 games/wave: once in each seat P1..P6!)
//   Stage 2 (~23% of budget): Top-6 Championship Finals in exact 6-game cyclic seat rotations.

const fs = require('fs');
const path = require('path');
const os = require('os');
const vm = require('vm');
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');

const ROOT = path.resolve(__dirname, '..');
const MAX_ROUNDS = 125;
const WC_PTS = [12, 10, 8, 6, 4, 2]; // Official Friends of Risk FFA WC placement points

// Deterministic PRNG (Mulberry32)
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
  require(path.join(ROOT, 'js/sparring_bots.js'));
  require(path.join(ROOT, 'js/seer1.js'));
  require(path.join(ROOT, 'js/seer2.js'));
  require(path.join(ROOT, 'js/seer3.js'));
  require(path.join(ROOT, 'js/seer3_dip.js'));
  require(path.join(ROOT, 'js/finisher.js'));
  require(path.join(ROOT, 'js/seer5.js'));
  require(path.join(ROOT, 'js/seer6.js'));
  require(path.join(ROOT, 'js/seer7.js'));
  require(path.join(ROOT, 'js/seer8.js'));
  require(path.join(ROOT, 'js/seer9.js'));
  require(path.join(ROOT, 'js/seer10.js'));

  const clData = JSON.parse(fs.readFileSync(path.join(ROOT, 'maps/cl.json'), 'utf8'));
  ctxObj.registerMapData(clData);
  vm.runInContext('KEYS = BIG.cl.keys; NT = KEYS.length;', ctxObj);

  // Safe wrapper for bbBattle & attack on extreme stalemate stacks (>160) so workers never stall
  const rawBB = ctxObj.bbBattle;
  const rawAttack = ctxObj.attack;
  let bbCalls = 0;

  function safeBBBattle(a, d, cap) {
    if (++bbCalls > 250000) {
      bbCalls = 0;
      vm.runInContext('BBC.clear();', ctxObj);
    }
    if (a > 160 || d > 160) {
      const sc = 160 / Math.max(a, d);
      const sa = Math.max(1, Math.round(a * sc));
      const sd = Math.max(1, Math.round(d * sc));
      const r = rawBB(sa, sd, cap);
      // Reconstruct light scaled wrapper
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

  function simulateGame(seats, seed) {
    const rng = mulberry32(seed);
    const ctx = ctxObj.bigCtx(ctxObj.BIG.cl, []);
    ctx.baseAdj = ctx.adj.map(a => a.slice());
    const portals = FFA.initPortals(ctx, 'off', rng, null);
    const alliances = FFA.makeAlliances(6);
    const S = { o: new Int8Array(42).fill(-1), t: new Int16Array(42), c: new Int8Array(6), k: 0, cap: 0, mv: 0 };
    FFA.autoSetup(S, 6, ctx, clData.start, rng);

    let deck = ctx.live.map((t, n) => ({ t, s: n % 3 }));
    deck.push({ t: -1, s: 3 }, { t: -1, s: 3 });
    for (let i = deck.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [deck[i], deck[j]] = [deck[j], deck[i]];
    }
    let discard = [];
    const hands = Array.from({ length: 6 }, () => []);
    const elimOrder = []; // seat indices in order of elimination (first out = 6th place)
    const elimRound = new Int16Array(6).fill(-1);
    const bounties = new Int16Array(6);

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

    let currentRound = 0;
    const onEliminate = (killer, victim) => {
      if (!elimOrder.includes(victim)) {
        elimOrder.push(victim);
        elimRound[victim] = currentRound + 1;
      }
      bounties[killer]++;
      const stolen = hands[victim].length;
      if (stolen > 0) {
        hands[killer].push(...hands[victim]);
        hands[victim] = [];
        S.c[killer] = hands[killer].length;
        S.c[victim] = 0;
      }
      return stolen;
    };

    let win = null;
    const ledger = FFA.createLedger(6);
    for (currentRound = 0; currentRound < MAX_ROUNDS; currentRound++) {
      for (let p = 0; p < 6; p++) {
        if (!FFA.isAlive(S, p, ctx)) continue;
        const bot = FFA.getBot(seats[p]);
        FFA.beginTurnKarma(ledger, p);
        S.mv = p; S.cap = 0;
        const opts = {
          nPlayers: 6, mode: 'dom', cards: 'fixed', roundIdx: currentRound,
          portals, hands, alliances, alliancesOn: false, ledger,
          extra: currentRound === 0 ? FFA.turnOrderBonus(6, p) : 0,
          rng, capSet: null, botKey: seats[p]
        };
        const checkWin = () => FFA.checkWinner(S, 6, ctx, opts);
        bot.playTurn(S, p, ctx, opts, {
          bbBattle: safeBBBattle, attack: safeAttack, rollOnce: FFA.rollDiceOnce,
          doTrade, onEliminate, checkWin, isCap: () => false
        });
        // Ensure any player eliminated without triggering callback is recorded
        for (let q = 0; q < 6; q++) {
          if (q !== p && !elimOrder.includes(q) && !FFA.isAlive(S, q, ctx)) {
            elimOrder.push(q);
            elimRound[q] = currentRound + 1;
          }
        }
        win = checkWin();
        if (win) break;
        if (S.cap) drawCard(p);
      }
      if (win) break;
    }

    const roundsPlayed = win ? (currentRound + 1) : MAX_ROUNDS;
    const ranks = new Float64Array(6); // 1..6 (fractional average on stalemate split)
    const pts = new Float64Array(6);
    const stalemate = !win;

    // Assign placements for eliminated players: first out = 6th (2 pts), second out = 5th (4 pts), etc.
    for (let k = 0; k < elimOrder.length; k++) {
      const seat = elimOrder[k];
      const rank = 6 - k;
      ranks[seat] = rank;
      pts[seat] = WC_PTS[rank - 1];
    }

    if (win) {
      ranks[win.winner] = 1;
      pts[win.winner] = WC_PTS[0];
      elimRound[win.winner] = roundsPlayed;
    } else {
      // Stalemate: surviving players split remaining WC placement points evenly (official FoR rule)
      // Also compute secondary tiebreak order by troops+terrs for pairwise Elo
      const alive = [];
      for (let q = 0; q < 6; q++) if (!elimOrder.includes(q)) alive.push(q);
      const startRank = 1;
      const endRank = alive.length;
      let sumPts = 0, sumRank = 0;
      for (let r = startRank; r <= endRank; r++) { sumPts += WC_PTS[r - 1]; sumRank += r; }
      const avgPts = sumPts / Math.max(1, alive.length);
      const avgRank = sumRank / Math.max(1, alive.length);
      for (const q of alive) {
        ranks[q] = avgRank;
        pts[q] = avgPts;
        elimRound[q] = MAX_ROUNDS;
      }
    }

    return {
      seats,
      winnerSeat: win ? win.winner : -1,
      stalemate,
      rounds: roundsPlayed,
      ranks: Array.from(ranks),
      pts: Array.from(pts),
      bounties: Array.from(bounties),
      survRound: Array.from(elimRound)
    };
  }

  parentPort.on('message', msg => {
    if (msg.type === 'batch') {
      const results = msg.jobs.map(j => simulateGame(j.seats, j.seed));
      parentPort.postMessage({ type: 'done', results });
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
const TOTAL_MINUTES = getArg('--minutes', 43);
const CHUNK_MINUTES = getArg('--chunk-minutes', 8.5);
const NUM_WORKERS = Math.max(1, Math.min(os.cpus().length, getArg('--workers', os.cpus().length)));
const RESET_CKPT = args.includes('--reset');
const CKPT_PATH = path.join(ROOT, 'results/tournament_ckpt.json');
const STAGE1_FRAC = 0.68;  // ~29.2 min Stage 1 (20-Bot Grand League)
const STAGE2A_FRAC = 0.84; // ~6.9 min Stage 2A (Top-6 Win-Rate Finals)
// Remaining 16% (~6.9 min) -> Stage 2B (Top-6 FoR WC Points Finals)

const botsDoc = JSON.parse(fs.readFileSync(path.join(ROOT, 'bots.json'), 'utf8'));
const BOT_KEYS = botsDoc.bots.map(b => b.key);
const BOT_META = Object.fromEntries(botsDoc.bots.map(b => [b.key, b]));
assertBots(BOT_KEYS);

function assertBots(keys) {
  if (keys.length !== 20) throw new Error(`Expected 20 bots, got ${keys.length}`);
}

// Generate a perfectly seat-balanced wave of 20 games (each of 20 bots plays exactly ONCE in each seat 0..5!)
function buildBalancedWave(keys, pairCounts, rng) {
  const N = keys.length;
  for (let attempt = 0; attempt < 40; attempt++) {
    const games = Array.from({ length: N }, () => new Array(6).fill(-1));
    const usedInGame = Array.from({ length: N }, () => new Set());
    const s0 = keys.map((_, i) => i);
    for (let i = N - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [s0[i], s0[j]] = [s0[j], s0[i]]; }
    for (let g = 0; g < N; g++) { games[g][0] = s0[g]; usedInGame[g].add(s0[g]); }

    let ok = true;
    for (let seat = 1; seat < 6; seat++) {
      const botsOrder = keys.map((_, i) => i);
      for (let i = N - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [botsOrder[i], botsOrder[j]] = [botsOrder[j], botsOrder[i]]; }
      const gameTaken = new Uint8Array(N);
      for (const b of botsOrder) {
        let bestG = -1, bestCost = 1e9;
        for (let g = 0; g < N; g++) {
          if (gameTaken[g] || usedInGame[g].has(b)) continue;
          let cost = rng() * 0.5;
          for (const prev of usedInGame[g]) cost += pairCounts[b][prev];
          if (cost < bestCost) { bestCost = cost; bestG = g; }
        }
        if (bestG < 0) { ok = false; break; }
        gameTaken[bestG] = 1;
        games[bestG][seat] = b;
        usedInGame[bestG].add(b);
      }
      if (!ok) break;
    }
    if (ok) {
      for (let g = 0; g < N; g++) {
        for (let a = 0; a < 6; a++) {
          for (let b = a + 1; b < 6; b++) {
            pairCounts[games[g][a]][games[g][b]]++;
            pairCounts[games[g][b]][games[g][a]]++;
          }
        }
      }
      return games.map(row => row.map(idx => keys[idx]));
    }
  }
  throw new Error('Failed to construct balanced wave');
}

function createTracker(keys) {
  const m = {};
  for (const k of keys) {
    m[k] = {
      key: k,
      name: BOT_META[k].name,
      shortName: BOT_META[k].shortName,
      tier: BOT_META[k].tier,
      games: 0,
      wins: 0,
      top2: 0,
      top3: 0,
      last6: 0,
      stalemates: 0,
      ptsSum: 0,
      rankSum: 0,
      bountySum: 0,
      survRoundSum: 0,
      elo: 1500,
      seatGames: [0, 0, 0, 0, 0, 0],
      seatWins: [0, 0, 0, 0, 0, 0]
    };
  }
  return {
    bots: m,
    keys,
    totalGames: 0,
    totalStalemates: 0,
    totalRounds: 0,
    seatWins: [0, 0, 0, 0, 0, 0]
  };
}

function recordResult(tr, res) {
  tr.totalGames++;
  tr.totalRounds += res.rounds;
  if (res.stalemate) tr.totalStalemates++;
  else tr.seatWins[res.winnerSeat]++;

  for (let s = 0; s < 6; s++) {
    const b = tr.bots[res.seats[s]];
    b.games++;
    b.seatGames[s]++;
    b.ptsSum += res.pts[s];
    b.rankSum += res.ranks[s];
    b.bountySum += res.bounties[s];
    b.survRoundSum += res.survRound[s];
    if (res.stalemate) {
      b.stalemates++;
    } else {
      if (res.winnerSeat === s) { b.wins++; b.seatWins[s]++; }
      if (res.ranks[s] <= 2) b.top2++;
      if (res.ranks[s] <= 3) b.top3++;
      if (res.ranks[s] === 6) b.last6++;
    }
  }

  // Pairwise Multi-Player Elo (15 pairs per 6-player match, K = 4)
  const K = 4.0;
  const deltas = new Float64Array(6);
  for (let i = 0; i < 6; i++) {
    for (let j = i + 1; j < 6; j++) {
      const bi = tr.bots[res.seats[i]], bj = tr.bots[res.seats[j]];
      const ei = 1 / (1 + Math.pow(10, (bj.elo - bi.elo) / 400));
      let si = 0.5;
      if (res.ranks[i] < res.ranks[j]) si = 1.0;
      else if (res.ranks[i] > res.ranks[j]) si = 0.0;
      const d = K * (si - ei);
      deltas[i] += d;
      deltas[j] -= d;
    }
  }
  for (let s = 0; s < 6; s++) tr.bots[res.seats[s]].elo += deltas[s];
}

function wilson95(wins, n) {
  if (!n) return [0, 0];
  const z = 1.96, p = wins / n;
  const denom = 1 + (z * z) / n;
  const center = (p + (z * z) / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p) + (z * z) / (4 * n)) / n)) / denom;
  return [Math.max(0, center - half) * 100, Math.min(1, center + half) * 100];
}

function rankedRows(tr, sortBy) {
  const rows = tr.keys.map(k => {
    const b = tr.bots[k];
    const g = Math.max(1, b.games);
    const [ciLo, ciHi] = wilson95(b.wins, b.games);
    return {
      key: b.key,
      name: b.name,
      shortName: b.shortName,
      tier: b.tier,
      games: b.games,
      wins: b.wins,
      winPct: (b.wins / g) * 100,
      ciLo, ciHi,
      avgPts: b.ptsSum / g,
      avgRank: b.rankSum / g,
      top2Pct: (b.top2 / g) * 100,
      top3Pct: (b.top3 / g) * 100,
      last6Pct: (b.last6 / g) * 100,
      stalePct: (b.stalemates / g) * 100,
      bountiesPerGame: b.bountySum / g,
      avgSurvRound: b.survRoundSum / g,
      elo: b.elo,
      seatWinPct: b.seatGames.map((sg, idx) => sg ? (b.seatWins[idx] / sg) * 100 : 0)
    };
  });
  if (sortBy === 'pts') {
    return rows.sort((a, b) => (b.avgPts - a.avgPts) || (b.winPct - a.winPct) || (b.elo - a.elo));
  }
  return rows.sort((a, b) => (b.winPct - a.winPct) || (b.avgPts - a.avgPts) || (b.elo - a.elo));
}

function formatTable(rows, title) {
  const lines = [];
  lines.push(`\n=== ${title} ===`);
  lines.push(
    'Rk | Bot                        | Tier | Games | Win% (95% CI)      | WC Pts | AvgRk | Top2% | Last% | Elim/G | Stale% | Elo'
  );
  lines.push('-'.repeat(124));
  rows.forEach((r, idx) => {
    const tierShort = (r.tier || '').split(' ')[1] ? 'T' + r.tier.split(' ')[1] : 'T?';
    const ci = `${r.winPct.toFixed(1).padStart(5)}% [${r.ciLo.toFixed(1)}-${r.ciHi.toFixed(1)}]`;
    lines.push(
      `${String(idx + 1).padStart(2)} | ${r.name.padEnd(26)} | ${tierShort.padEnd(4)} | ${String(r.games).padStart(5)} | ${ci.padEnd(18)} | ${r.avgPts.toFixed(2).padStart(6)} | ${r.avgRank.toFixed(2).padStart(5)} | ${r.top2Pct.toFixed(1).padStart(5)} | ${r.last6Pct.toFixed(1).padStart(5)} | ${r.bountiesPerGame.toFixed(2).padStart(6)} | ${r.stalePct.toFixed(1).padStart(6)} | ${Math.round(r.elo)}`
    );
  });
  return lines.join('\n');
}

function mdTable(rows) {
  const lines = [];
  lines.push('| Rank | Bot | Tier | Games | Win % | 95% CI | WC Pts | Avg Rank | Top-2 % | 6th % | Bounties/G | Stale % | Elo |');
  lines.push('|---:|---|---|---:|---:|---|---:|---:|---:|---:|---:|---:|---:|');
  rows.forEach((r, i) => {
    const tShort = r.tier.replace(/ · .*/, '');
    lines.push(`| **${i + 1}** | **${r.name}** (\`${r.key}\`) | ${tShort} | ${r.games} | **${r.winPct.toFixed(1)}%** | ${r.ciLo.toFixed(1)}–${r.ciHi.toFixed(1)}% | **${r.avgPts.toFixed(2)}** | ${r.avgRank.toFixed(2)} | ${r.top2Pct.toFixed(1)}% | ${r.last6Pct.toFixed(1)}% | ${r.bountiesPerGame.toFixed(2)} | ${r.stalePct.toFixed(1)}% | ${Math.round(r.elo)} |`);
  });
  return lines.join('\n');
}

function buildMarkdownReport(s1, s2a, s2b, meta) {
  const r1Win = rankedRows(s1, 'win');
  const r1Pts = rankedRows(s1, 'pts');
  const r2a = s2a ? rankedRows(s2a, 'win') : null;
  const r2b = s2b ? rankedRows(s2b, 'pts') : null;
  const totalG = s1.totalGames + (s2a ? s2a.totalGames : 0) + (s2b ? s2b.totalGames : 0);
  const md = [];
  md.push('# Classic FFA Bot Tournament Results — WC 2026 `#8,035`');
  md.push('');
  md.push(`**Generated:** ${new Date().toISOString()}  `);
  md.push(`**Total Compute Time:** ${(meta.elapsedSec / 60).toFixed(1)} minutes across ${meta.workers} CPU workers  `);
  md.push(`**Total 6-Player Games Simulated:** **${totalG.toLocaleString()}** (${s1.totalGames.toLocaleString()} Grand League${s2a ? ' + ' + s2a.totalGames.toLocaleString() + ' Win-Rate Finals' : ''}${s2b ? ' + ' + s2b.totalGames.toLocaleString() + ' WC-Points Finals' : ''})`);
  md.push('');
  md.push('## Standardized Ruleset (Identical Across Every Game)');
  md.push('- **Event Reference:** Risk FFA World Championship 2026 Qualifiers & Round 1 (`#8,035`)');
  md.push('- **Map:** Classic (`42` territories, `83` connections: NA `+5`, SA `+2`, EU `+5`, AF `+3`, AS `+7`, AU `+2`)');
  md.push('- **Format:** 6 distinct bots per table · World Domination · Auto placement (`20` start troops + Round-1 turn-order bonus `+0/+0/+0/+1/+2/+3`)');
  md.push('- **Cards & Combat:** Fixed (`4/6/8/10` + `+2` owned bonus + forced mid-turn elimination trade at 5+ cards) · Balanced Blitz · Single Connected Fortification · Portals Off · Blizzards Off');
  md.push(`- **Stalemate Rule:** Games still running at Round ${MAX_ROUNDS} split remaining official Friends of Risk WC placement points (\`12/10/8/6/4/2\`) evenly among surviving bots.`);
  md.push('- **Exact Seat Balance:** Every Stage 1 wave gives each of the 20 bots exact equal games in P1–P6; every Finals block runs all 6 cyclic seat rotations.');
  md.push('');
  md.push('---');
  md.push('');
  md.push(`## Stage 1 — 20-Bot Grand League Ranked by Win Rate (${s1.totalGames.toLocaleString()} Games, ${r1Win[0].games} Games/Bot)`);
  const dec1 = Math.max(1, s1.totalGames - s1.totalStalemates);
  md.push(`- **Decisive Games:** ${s1.totalGames - s1.totalStalemates} (${(((s1.totalGames - s1.totalStalemates) / Math.max(1, s1.totalGames)) * 100).toFixed(1)}%) · **Stalemates (R${MAX_ROUNDS}):** ${s1.totalStalemates} (${((s1.totalStalemates / Math.max(1, s1.totalGames)) * 100).toFixed(1)}%) · **Avg Rounds:** ${(s1.totalRounds / Math.max(1, s1.totalGames)).toFixed(1)}`);
  md.push(`- **Seat Win Balance (P1..P6):** ${s1.seatWins.map((w, i) => `P${i + 1}=${((w / dec1) * 100).toFixed(1)}%`).join(' · ')}`);
  md.push('');
  md.push(mdTable(r1Win));
  md.push('');
  md.push('### Stage 1 — Ranked by Official FoR WC Placement Points (`12/10/8/6/4/2`)');
  md.push('*(Shows how survival/turtle bots like Communist & Shaft score high placement points despite low win rates.)*');
  md.push('');
  md.push(mdTable(r1Pts));
  if (s2a && r2a) {
    md.push('');
    md.push('---');
    md.push('');
    md.push(`## Stage 2A — Top-6 Winners' Finals (${s2a.totalGames.toLocaleString()} Direct Head-to-Head Games)`);
    md.push('Top 6 **Win-Rate** bots from Stage 1 competing directly at the same 6-player table (exact cyclic P1–P6 seat rotations):');
    const dec2a = Math.max(1, s2a.totalGames - s2a.totalStalemates);
    md.push(`- **Decisive Games:** ${s2a.totalGames - s2a.totalStalemates} (${(((s2a.totalGames - s2a.totalStalemates) / Math.max(1, s2a.totalGames)) * 100).toFixed(1)}%) · **Stalemates:** ${s2a.totalStalemates} (${((s2a.totalStalemates / Math.max(1, s2a.totalGames)) * 100).toFixed(1)}%) · **Avg Rounds:** ${(s2a.totalRounds / Math.max(1, s2a.totalGames)).toFixed(1)}`);
    md.push(`- **Seat Win Balance:** ${s2a.seatWins.map((w, i) => `P${i + 1}=${((w / dec2a) * 100).toFixed(1)}%`).join(' · ')}`);
    md.push('');
    md.push(mdTable(r2a));
  }
  if (s2b && r2b) {
    md.push('');
    md.push('---');
    md.push('');
    md.push(`## Stage 2B — Top-6 WC Points Finals (${s2b.totalGames.toLocaleString()} Direct Head-to-Head Games)`);
    md.push('Top 6 **FoR WC Placement Points** bots from Stage 1 competing directly at one table (exact cyclic P1–P6 seat rotations):');
    const dec2b = Math.max(1, s2b.totalGames - s2b.totalStalemates);
    md.push(`- **Decisive Games:** ${s2b.totalGames - s2b.totalStalemates} (${(((s2b.totalGames - s2b.totalStalemates) / Math.max(1, s2b.totalGames)) * 100).toFixed(1)}%) · **Stalemates:** ${s2b.totalStalemates} (${((s2b.totalStalemates / Math.max(1, s2b.totalGames)) * 100).toFixed(1)}%) · **Avg Rounds:** ${(s2b.totalRounds / Math.max(1, s2b.totalGames)).toFixed(1)}`);
    md.push(`- **Seat Win Balance:** ${s2b.seatWins.map((w, i) => `P${i + 1}=${((w / dec2b) * 100).toFixed(1)}%`).join(' · ')}`);
    md.push('');
    md.push(mdTable(r2b));
  }
  md.push('');
  return md.join('\n');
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
  const nested = await Promise.all(promises);
  return nested.flat();
}

function saveCheckpoint(state) {
  fs.mkdirSync(path.join(ROOT, 'results'), { recursive: true });
  const tmp = CKPT_PATH + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(state));
  fs.renameSync(tmp, CKPT_PATH);
}

async function main() {
  const chunkStartMs = Date.now();
  const totalBudgetMs = TOTAL_MINUTES * 60 * 1000;
  const chunkBudgetMs = CHUNK_MINUTES * 60 * 1000;
  const stage1EndMs = totalBudgetMs * STAGE1_FRAC;
  const stage2aEndMs = totalBudgetMs * STAGE2A_FRAC;

  let st;
  if (!RESET_CKPT && fs.existsSync(CKPT_PATH)) {
    st = JSON.parse(fs.readFileSync(CKPT_PATH, 'utf8'));
    console.log(`Resuming checkpoint: stage=${st.stage}, elapsed=${(st.elapsedMs / 60000).toFixed(2)}m/${TOTAL_MINUTES}m, s1=${st.s1.totalGames}g, s2a=${st.s2a ? st.s2a.totalGames : 0}g, s2b=${st.s2b ? st.s2b.totalGames : 0}g`);
  } else {
    st = {
      stage: 'stage1',
      elapsedMs: 0,
      seedVal: 100000,
      schedSeed: 20261231,
      s1Waves: 0,
      s2aBlocks: 0,
      s2bBlocks: 0,
      pairCounts: Array.from({ length: 20 }, () => new Array(20).fill(0)),
      s1: createTracker(BOT_KEYS),
      winFinalists: null,
      ptsFinalists: null,
      s2a: null,
      s2b: null
    };
    console.log(`Starting fresh Classic WC #8,035 FFA Tournament (${TOTAL_MINUTES}m total, ${CHUNK_MINUTES}m/chunk, ${NUM_WORKERS} workers)...`);
  }

  const schedRng = mulberry32(st.schedSeed + st.seedVal);
  const workers = Array.from({ length: NUM_WORKERS }, () => new Worker(__filename));

  const chunkElapsed = () => Date.now() - chunkStartMs;
  const totalElapsed = () => st.elapsedMs + chunkElapsed();

  // ==================== STAGE 1: 20-BOT GRAND LEAGUE ====================
  if (st.stage === 'stage1') {
    const WAVES_PER_BATCH = 2; // 40 games per dispatch
    while (totalElapsed() < stage1EndMs && chunkElapsed() < chunkBudgetMs) {
      const jobs = [];
      for (let w = 0; w < WAVES_PER_BATCH; w++) {
        const wave = buildBalancedWave(BOT_KEYS, st.pairCounts, schedRng);
        for (const seats of wave) jobs.push({ seats, seed: st.seedVal++ });
        st.s1Waves++;
      }
      const results = await runPoolBatch(workers, jobs);
      for (const r of results) recordResult(st.s1, r);

      if (st.s1Waves % 10 === 0 || totalElapsed() >= stage1EndMs || chunkElapsed() >= chunkBudgetMs) {
        const el = totalElapsed();
        const gps = (st.s1.totalGames / Math.max(1, el / 1000)).toFixed(2);
        const top3 = rankedRows(st.s1, 'win').slice(0, 3).map(r => `${r.shortName}(${r.winPct.toFixed(1)}%)`).join(', ');
        console.log(`[Stage 1] ${(el / 60000).toFixed(1)}m | ${st.s1.totalGames} games (${st.s1Waves} waves, ${st.s1.bots[BOT_KEYS[0]].games}/bot) | ${gps} g/s | Top 3 Win%: ${top3}`);
      }
    }
    if (totalElapsed() >= stage1EndMs) {
      const s1Win = rankedRows(st.s1, 'win');
      const s1Pts = rankedRows(st.s1, 'pts');
      console.log(formatTable(s1Win, `Stage 1 Complete: 20-Bot Grand League by Win Rate (${st.s1.totalGames} games)`));
      console.log(formatTable(s1Pts, `Stage 1 Complete: 20-Bot Grand League by FoR WC Points (${st.s1.totalGames} games)`));
      st.winFinalists = s1Win.slice(0, 6).map(r => r.key);
      st.ptsFinalists = s1Pts.slice(0, 6).map(r => r.key);
      st.s2a = createTracker(st.winFinalists);
      st.stage = 'stage2a';
    }
  }

  // ==================== STAGE 2A: TOP-6 WIN-RATE FINALS ====================
  if (st.stage === 'stage2a' && chunkElapsed() < chunkBudgetMs) {
    const sameFinalists = st.winFinalists.slice().sort().join(',') === st.ptsFinalists.slice().sort().join(',');
    const targetEnd = sameFinalists ? totalBudgetMs : stage2aEndMs;
    const BLOCKS_PER_BATCH = 4; // 24 games (4 full cyclic rotations)
    while (totalElapsed() < targetEnd && chunkElapsed() < chunkBudgetMs) {
      const jobs = [];
      for (let b = 0; b < BLOCKS_PER_BATCH; b++) {
        const base = st.winFinalists.slice();
        for (let i = 5; i > 0; i--) { const j = Math.floor(schedRng() * (i + 1)); [base[i], base[j]] = [base[j], base[i]]; }
        for (let rot = 0; rot < 6; rot++) {
          jobs.push({ seats: base.map((_, idx) => base[(idx + rot) % 6]), seed: st.seedVal++ });
        }
        st.s2aBlocks++;
      }
      const results = await runPoolBatch(workers, jobs);
      for (const r of results) recordResult(st.s2a, r);

      if (st.s2aBlocks % 12 === 0 || totalElapsed() >= targetEnd || chunkElapsed() >= chunkBudgetMs) {
        const el = totalElapsed();
        const top3 = rankedRows(st.s2a, 'win').slice(0, 3).map(r => `${r.shortName}(${r.winPct.toFixed(1)}%)`).join(', ');
        console.log(`[Stage 2A Win Finals] ${(el / 60000).toFixed(1)}m | ${st.s2a.totalGames} games | Top 3: ${top3}`);
      }
    }
    if (totalElapsed() >= targetEnd) {
      console.log(formatTable(rankedRows(st.s2a, 'win'), `Stage 2A Complete: Top-6 Win-Rate Finals (${st.s2a.totalGames} games)`));
      if (sameFinalists) {
        st.stage = 'done';
      } else {
        st.s2b = createTracker(st.ptsFinalists);
        st.stage = 'stage2b';
      }
    }
  }

  // ==================== STAGE 2B: TOP-6 WC-POINTS FINALS ====================
  if (st.stage === 'stage2b' && chunkElapsed() < chunkBudgetMs) {
    const BLOCKS_PER_BATCH = 4;
    while (totalElapsed() < totalBudgetMs && chunkElapsed() < chunkBudgetMs) {
      const jobs = [];
      for (let b = 0; b < BLOCKS_PER_BATCH; b++) {
        const base = st.ptsFinalists.slice();
        for (let i = 5; i > 0; i--) { const j = Math.floor(schedRng() * (i + 1)); [base[i], base[j]] = [base[j], base[i]]; }
        for (let rot = 0; rot < 6; rot++) {
          jobs.push({ seats: base.map((_, idx) => base[(idx + rot) % 6]), seed: st.seedVal++ });
        }
        st.s2bBlocks++;
      }
      const results = await runPoolBatch(workers, jobs);
      for (const r of results) recordResult(st.s2b, r);

      if (st.s2bBlocks % 12 === 0 || totalElapsed() >= totalBudgetMs || chunkElapsed() >= chunkBudgetMs) {
        const el = totalElapsed();
        const top3 = rankedRows(st.s2b, 'pts').slice(0, 3).map(r => `${r.shortName}(${r.avgPts.toFixed(2)}pt/${r.winPct.toFixed(1)}%)`).join(', ');
        console.log(`[Stage 2B Pts Finals] ${(el / 60000).toFixed(1)}m | ${st.s2b.totalGames} games | Top 3: ${top3}`);
      }
    }
    if (totalElapsed() >= totalBudgetMs) {
      console.log(formatTable(rankedRows(st.s2b, 'pts'), `Stage 2B Complete: Top-6 WC-Points Finals (${st.s2b.totalGames} games)`));
      st.stage = 'done';
    }
  }

  for (const w of workers) await w.terminate();

  st.elapsedMs += chunkElapsed();
  saveCheckpoint(st);

  if (st.stage !== 'done') {
    console.log(`CHECKPOINT_PAUSED stage=${st.stage} elapsed=${(st.elapsedMs / 60000).toFixed(2)}m/${TOTAL_MINUTES}m s1=${st.s1.totalGames} s2a=${st.s2a ? st.s2a.totalGames : 0} s2b=${st.s2b ? st.s2b.totalGames : 0}`);
    return;
  }

  // Finalize JSON + Markdown report
  const elapsedSec = st.elapsedMs / 1000;
  const s1Win = rankedRows(st.s1, 'win');
  const s1Pts = rankedRows(st.s1, 'pts');
  const jsonOut = path.join(ROOT, 'results/tournament_classic_wc8035.json');
  const mdOut = path.join(ROOT, 'docs/CLASSIC_TOURNAMENT_RESULTS.md');
  const payload = {
    generated: new Date().toISOString(),
    settings: {
      preset: 'wc26_classic', forId: 8035, map: 'cl', players: 6, mode: 'dom',
      cards: 'fixed', portals: 'off', blizzards: 'off', placement: 'auto',
      dice: 'balanced_blitz', fortify: 'single_connected', maxRounds: MAX_ROUNDS
    },
    elapsedSec,
    workers: NUM_WORKERS,
    stage1: {
      totalGames: st.s1.totalGames,
      totalStalemates: st.s1.totalStalemates,
      avgRounds: st.s1.totalRounds / Math.max(1, st.s1.totalGames),
      seatWins: st.s1.seatWins,
      rankingsByWin: s1Win,
      rankingsByPts: s1Pts
    },
    stage2a_winFinals: {
      finalists: st.winFinalists,
      totalGames: st.s2a.totalGames,
      totalStalemates: st.s2a.totalStalemates,
      avgRounds: st.s2a.totalRounds / Math.max(1, st.s2a.totalGames),
      seatWins: st.s2a.seatWins,
      rankings: rankedRows(st.s2a, 'win')
    },
    stage2b_ptsFinals: st.s2b ? {
      finalists: st.ptsFinalists,
      totalGames: st.s2b.totalGames,
      totalStalemates: st.s2b.totalStalemates,
      avgRounds: st.s2b.totalRounds / Math.max(1, st.s2b.totalGames),
      seatWins: st.s2b.seatWins,
      rankings: rankedRows(st.s2b, 'pts')
    } : null
  };
  fs.writeFileSync(jsonOut, JSON.stringify(payload, null, 2));
  fs.writeFileSync(mdOut, buildMarkdownReport(st.s1, st.s2a, st.s2b, { elapsedSec, workers: NUM_WORKERS }));
  console.log(`\nTOURNAMENT_COMPLETE! Saved JSON -> ${jsonOut} and Report -> ${mdOut}`);
  console.log(`Total compute time: ${(elapsedSec / 60).toFixed(2)} minutes!`);
}

main().catch(err => { console.error(err); process.exit(1); });
