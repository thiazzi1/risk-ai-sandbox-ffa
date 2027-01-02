#!/usr/bin/env node
'use strict';

// Fast smoke test verifying all 20 reconstructed FFA bots on official
// WC 2026 Classic Fixed World Domination (#8,035) rules.
// Checks legality, card conservation, speed, and behavioral signatures without long win-rate sims.

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const ROOT = path.resolve(__dirname, '..');
const engineCode = fs.readFileSync(path.join(ROOT, 'js/engine.js'), 'utf8');
const ctxObj = { console, Math, Int8Array, Int16Array, Int32Array, Uint8Array, Float64Array, Float32Array, Set, Map, Array, Object, Number };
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
require(path.join(ROOT, 'js/net_ffa.js'));

const botsJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'bots.json'), 'utf8'));
const clData = JSON.parse(fs.readFileSync(path.join(ROOT, 'maps/cl.json'), 'utf8'));
ctxObj.registerMapData(clData);
vm.runInContext('KEYS = BIG.cl.keys; NT = KEYS.length;', ctxObj);

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// 1. Verify every bot in bots.json is registered with full interface
assert.strictEqual(botsJson.bots.length, 41, `Expected 41 bots in bots.json, found ${botsJson.bots.length}`);
for (const b of botsJson.bots) {
  const impl = FFA.BOTS[b.key];
  assert(impl, `Bot "${b.key}" missing from FFA.BOTS registry`);
  assert.strictEqual(typeof impl.playTurn, 'function', `Bot "${b.key}" missing playTurn`);
  assert.strictEqual(typeof impl.draftPick, 'function', `Bot "${b.key}" missing draftPick`);
  assert.strictEqual(typeof impl.placeTroops, 'function', `Bot "${b.key}" missing placeTroops`);
  assert.strictEqual(typeof impl.capPick, 'function', `Bot "${b.key}" missing capPick`);
}
console.log(`Registry check PASSED: all ${botsJson.bots.length} bots registered.`);

// 2. Run 15 fast 6-player Classic Fixed WD (#8,035) smoke matches covering all 41 bots
const TABLES = [
  { name: 'Table 1 (Tier 0-1)', seats: ['neutral', 'stinky', 'angry', 'communist', 'shaft', 'smg'], seed: 101 },
  { name: 'Table 2 (Tier 2A)',  seats: ['bort', 'quo', 'killbot', 'yura', 'totalrisk', 'aminian'], seed: 202 },
  { name: 'Table 3 (Tier 2-3)', seats: ['aiparam', 'mars', 'reaper', 'mpmix', 'master', 'basic'], seed: 303 },
  { name: 'Table 4 (Tier 3-4 Showcase)', seats: ['mars', 'reaper', 'mpmix', 'master', 'dad', 'ultimate'], seed: 404 },
  { name: 'Table 5 (Seer 3 + Seer 2 + Seer 1 vs Top 3)', seats: ['seer3', 'seer2', 'seer1', 'reaper', 'killbot', 'dad'], seed: 505 },
  { name: 'Table 6 (Seer 4 + Seer 3 vs 4 Dip Peers)', seats: ['seer4', 'seer3', 's3_grudge', 's3_bully', 's3_table', 's3_snowballer'], seed: 606 },
  { name: 'Table 7 (5 Training Sparring Bots + Reaper)', seats: ['blitz', 'mcts_rollout', 'nomad', 'coalition', 'fortress', 'reaper'], seed: 707 },
  { name: 'Table 8 (Alpha 1 vs Seer 4 + Reaper)', seats: ['alpha1', 'seer4', 'seer4', 'seer3', 'reaper', 'blitz'], seed: 808 },
  { name: 'Table 9 (Alpha 2 vs Seer 4 + Blitz)', seats: ['seer4', 'alpha2', 'seer4', 'seer3', 'reaper', 'blitz'], seed: 909 },
  { name: 'Table 10 (Seer 5 vs Alpha 1 + Seer 4)', seats: ['seer5', 'alpha1', 'seer5', 'seer4', 'reaper', 'blitz'], seed: 1010 },
  { name: 'Table 11 (Seer 6 vs Alpha 2 + Seer 5 + Seer 4)', seats: ['seer6', 'alpha2', 'seer6', 'seer5', 'seer4', 'reaper'], seed: 1111 },
  { name: 'Table 12 (Seer 7 Diplomat GM vs Seer 6 + Seer 4 + Nomad)', seats: ['seer7', 'seer7', 'seer6', 'seer4', 'seer3', 'nomad'], seed: 1212 },
  { name: 'Table 13 (Alpha 3 vs Seer 7 + Seer 6)', seats: ['alpha3', 'seer7', 'alpha3', 'seer7', 'seer6', 'seer4'], seed: 1313 },
  { name: 'Table 14 (Seer 8 vs Alpha 3 + Seer 7)', seats: ['seer8', 'alpha3', 'seer8', 'seer7', 'seer8', 'nomad'], seed: 1414 },
  { name: 'Table 15 (Seer 9 vs Seer 8 + Alpha 3)', seats: ['seer9', 'seer8', 'seer9', 'alpha3', 'seer9', 'seer7'], seed: 1515 },
  { name: 'Table 16 (Seer 10 vs Seer 9 + Alpha 3)', seats: ['seer10', 'seer9', 'seer10', 'alpha3', 'seer10', 'seer8'], seed: 1616 }
];

const stats = {};
for (const b of botsJson.bots) stats[b.key] = { turns: 0, ms: 0, attacks: 0, deploys: 0, fortifies: 0, trades: 0, elims: 0 };

for (const tbl of TABLES) {
  const rng = mulberry32(tbl.seed);
  const ctx = ctxObj.bigCtx(ctxObj.BIG.cl, []);
  ctx.baseAdj = ctx.adj.map(a => a.slice());
  const portals = FFA.initPortals(ctx, 'off', rng, null);
  const alliances = FFA.makeAlliances(6);
  const ledger = FFA.createLedger(6);
  const S = { o: new Int8Array(42).fill(-1), t: new Int16Array(42), c: new Int8Array(6), k: 0, cap: 0, mv: 0 };
  FFA.autoSetup(S, 6, ctx, clData.start, rng);

  let deck = ctx.live.map((t, n) => ({ t, s: n % 3 }));
  deck.push({ t: -1, s: 3 }, { t: -1, s: 3 });
  for (let i = deck.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [deck[i], deck[j]] = [deck[j], deck[i]]; }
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
  const onEliminate = (killer, victim) => {
    const stolen = hands[victim].length;
    if (stolen > 0) { hands[killer].push(...hands[victim]); hands[victim] = []; S.c[killer] = hands[killer].length; S.c[victim] = 0; }
    return stolen;
  };

  let win = null, round = 0;
  while (!win && round < 120) {
    for (let p = 0; p < 6; p++) {
      if (!FFA.isAlive(S, p, ctx)) continue;
      const key = tbl.seats[p];
      const bot = FFA.getBot(key);
      FFA.watchRound(ledger, S, ctx, round);
      FFA.beginTurnKarma(ledger, p, round);
      S.mv = p; S.cap = 0;
      const st = stats[key];
      let turnAttacks = 0;
      const rec = (type) => {
        if (type === 'attack' || type === 'roll') { st.attacks++; turnAttacks++; }
        else if (type === 'deploy') st.deploys++;
        else if (type === 'fortify') st.fortifies++;
        else if (type === 'trade') st.trades++;
        else if (type === 'elim') st.elims++;
      };
      const opts = {
        nPlayers: 6, mode: 'dom', cards: 'fixed', roundIdx: round,
        portals, hands, alliances, alliancesOn: true, ledger,
        extra: round === 0 ? FFA.turnOrderBonus(6, p) : 0, rng, capSet: null, botKey: key
      };
      const checkWin = () => FFA.checkWinner(S, 6, ctx, opts);
      const watched = fn => (S1, f, w, ...x) => { const k = FFA.watchStart(ledger, S1, ctx, f, w), y = fn(S1, f, w, ...x); FFA.watchEnd(k); return y; };   // what Alpha 1 watches
      const t0 = performance.now();
      bot.playTurn(S, p, ctx, opts, {
        bbBattle: ctxObj.bbBattle, attack: watched(ctxObj.attack), rollOnce: watched(FFA.rollDiceOnce),
        doTrade, onEliminate, checkWin, isCap: () => false, rec
      });
      st.ms += (performance.now() - t0);
      FFA.watchTurnEnd(ledger, p, S, ctx);
      st.turns++;

      // Behavioral sanity checks
      if (key === 'neutral') assert.strictEqual(turnAttacks, 0, 'Neutral bot must never attack');

      // Invariant checks: card conservation & valid board state
      let held = 0;
      for (let q = 0; q < 6; q++) held += hands[q].length;
      assert.strictEqual(deck.length + discard.length + held, 44, `Card conservation failed after ${key}`);
      for (const i of ctx.live) {
        assert(S.o[i] >= 0 && S.o[i] < 6, `Invalid owner ${S.o[i]} after ${key}`);
        assert(S.t[i] >= 1 && Number.isInteger(S.t[i]), `Invalid troops ${S.t[i]} after ${key}`);
      }

      win = checkWin();
      if (win) break;
      if (S.cap) drawCard(p);
    }
    if (!win) round++;
  }
  const winLabel = win ? `${tbl.seats[win.winner]} (Round ${round + 1})` : `Reached cap (${round} rounds)`;
  console.log(`  ${tbl.name}: finished -> Winner = ${winLabel}`);
}

console.log('\nPer-bot smoke metrics (Classic #8,035):');
for (const b of botsJson.bots) {
  const s = stats[b.key];
  assert(s.turns > 0, `Bot ${b.key} never took a turn!`);
  const avgMs = (s.ms / s.turns).toFixed(2);
  const attPerT = (s.attacks / s.turns).toFixed(1);
  console.log(`  ${b.key.padEnd(10)} | turns=${String(s.turns).padStart(3)} | avg=${avgMs.padStart(5)}ms | att/t=${attPerT.padStart(4)} | fort=${String(s.fortifies).padStart(2)} | trades=${String(s.trades).padStart(2)} | elims=${s.elims}`);
}
console.log(`\nALL ${botsJson.bots.length} BOTS SMOKE TEST PASSED!`);
