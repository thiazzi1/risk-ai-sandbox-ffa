#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');

const ROOT = path.resolve(__dirname, '..');

// Load engine.js and ffa.js into a shared sandbox matching browser globals
const ctxObj = {
  console,
  Math,
  Date,
  Map,
  Set,
  Int8Array,
  Int16Array,
  Int32Array,
  Uint8Array,
  Float32Array,
  Float64Array,
  Array,
  Object,
  Number,
  String,
  Boolean,
  JSON,
  Error,
  isFinite
};
ctxObj.globalThis = ctxObj;
vm.createContext(ctxObj);
vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/engine.js'), 'utf8'), ctxObj, { filename: 'js/engine.js' });
vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/ffa.js'), 'utf8'), ctxObj, { filename: 'js/ffa.js' });

const FFA = ctxObj.FFA;
const miData = JSON.parse(fs.readFileSync(path.join(ROOT, 'maps/mi.json'), 'utf8'));
ctxObj.registerMapData(miData);
const BIG = vm.runInContext('BIG', ctxObj);
ctxObj.BIG = BIG;
vm.runInContext('KEYS = BIG.mi.keys; NT = KEYS.length;', ctxObj);
ctxObj.MAP = 'mi';

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ==================== 1. Unit tests for WC S1 2026 Jules Verne (#13,049) ====================
console.log('--- Unit Tests: WC S1 2026 Jules Verne (#13,049) ---');

const preset = FFA.PRESETS.wc26_s1_jv;
assert.strictEqual(preset.map, 'mi');
assert.strictEqual(preset.players, 6);
assert.strictEqual(preset.mode, 'dom70');
assert.strictEqual(preset.cards, 'fixed');
assert.strictEqual(preset.portals, 'unstable');
assert.strictEqual(preset.deal, 'auto');
assert.strictEqual(preset.blizz, '0');
assert.strictEqual(preset.timer, '60');
assert.strictEqual(preset.alliances, 'on');

const ctx0 = ctxObj.bigCtx(ctxObj.BIG.mi, []);
ctx0.baseAdj = ctx0.adj.map(a => a.slice());
assert.strictEqual(ctx0.live.length, 42, 'Jules Verne must have 42 live territories with blizzards off');
assert.strictEqual(FFA.dom70Target(ctx0.live.length), 30, '70% target on 42 territories must be 30');
assert.strictEqual(FFA.startTroops(6, miData.start, 42), 20, '6-player default start troops must be 20');
assert.deepStrictEqual([0,1,2,3,4,5].map(s => FFA.turnOrderBonus(6, s)), [0,0,0,1,2,3], '6-player R1 turn-order bonus');

// Fixed card trade values
assert.strictEqual(FFA.setValue([{s:0},{s:0},{s:0}], 'fixed', 0), 4, '3 Infantry = 4');
assert.strictEqual(FFA.setValue([{s:1},{s:1},{s:1}], 'fixed', 0), 6, '3 Cavalry = 6');
assert.strictEqual(FFA.setValue([{s:2},{s:2},{s:2}], 'fixed', 0), 8, '3 Artillery = 8');
assert.strictEqual(FFA.setValue([{s:0},{s:1},{s:2}], 'fixed', 0), 10, '1 of each = 10');
assert.strictEqual(FFA.setValue([{s:0},{s:1},{s:3}], 'fixed', 0), 10, 'Inf+Cav+Wild = 10');
assert.strictEqual(FFA.setValue([{s:0},{s:0},{s:3}], 'fixed', 0), 4, 'Inf+Inf+Wild = 4');
assert.strictEqual(FFA.setValue([{s:2},{s:2},{s:3}], 'fixed', 0), 8, 'Art+Art+Wild = 8');
assert.strictEqual(FFA.setValue([{s:3},{s:3},{s:0}], 'fixed', 0), 10, '2 Wilds + Inf = 10');
assert.strictEqual(FFA.setValue([{s:0},{s:0},{s:1}], 'fixed', 0), 0, 'Invalid set = 0');

// Auto placement test (6p x 20 troops = 120, 7 territories each)
const rng0 = mulberry32(42);
const S0 = { o: new Int8Array(42).fill(-1), t: new Int16Array(42), c: new Int8Array(6), k: 0, cap: 0, mv: 0 };
const perP = FFA.autoSetup(S0, 6, ctx0, miData.start, rng0);
assert.strictEqual(perP, 20);
let totTerr = 0, totTr = 0;
for (let p = 0; p < 6; p++) {
  const [c, tr] = FFA.countPlayer(S0, p, ctx0);
  assert.strictEqual(c, 7, `Seat ${p} should own 7 territories`);
  assert.strictEqual(tr, 20, `Seat ${p} should start with 20 troops`);
  totTerr += c; totTr += tr;
}
assert.strictEqual(totTerr, 42);
assert.strictEqual(totTr, 120);

// Unstable Portals test
const ps0 = FFA.initPortals(ctx0, 'unstable', rng0, null);
assert.strictEqual(ps0.nodes.length, 5, '42-territory map should spawn 5 portals');
assert.strictEqual(ps0.open, true, 'Round 1 portals start OPEN');
for (let i = 0; i < ps0.nodes.length; i++) {
  for (let j = i + 1; j < ps0.nodes.length; j++) {
    const a = ps0.nodes[i], b = ps0.nodes[j];
    assert.strictEqual(ctx0.baseAdj[a].includes(b), false, 'Portal nodes must be pairwise non-adjacent on base graph');
    assert.strictEqual(ctx0.adj[a].includes(b), true, 'Open portal nodes must be adjacent in active ctx.adj');
    assert.strictEqual(FFA.isPortalLink(ctx0, ps0, a, b), true);
  }
}

// Round 2: portals move & close
const evR2 = FFA.updatePortalsForRound(ctx0, ps0, 1, rng0, null);
assert.strictEqual(evR2, 'moved_closed');
assert.strictEqual(ps0.open, false);
assert.strictEqual(ps0.nodes.length, 5);
for (let i = 0; i < ps0.nodes.length; i++) {
  for (let j = i + 1; j < ps0.nodes.length; j++) {
    const a = ps0.nodes[i], b = ps0.nodes[j];
    assert.strictEqual(ctx0.adj[a].includes(b), false, 'Closed portals must NOT add adjacency');
    assert.strictEqual(FFA.isPortalLink(ctx0, ps0, a, b), false);
  }
}
const r2Nodes = ps0.nodes.slice();

// Round 3: same portals open
const evR3 = FFA.updatePortalsForRound(ctx0, ps0, 2, rng0, null);
assert.strictEqual(evR3, 'opened');
assert.strictEqual(ps0.open, true);
assert.deepStrictEqual(ps0.nodes, r2Nodes, 'Portals must open in the exact Round 2 preview locations');
assert.strictEqual(ctx0.adj[r2Nodes[0]].includes(r2Nodes[1]), true, 'Re-opened portals must restore adjacency');

// Pluggable bot registry test
assert.strictEqual(FFA.getBot('basic').key, 'basic');
assert.strictEqual(typeof FFA.getBot('basic').playTurn, 'function');
assert.strictEqual(FFA.getBot('unknown_key').key, 'basic', 'Unknown bot key should safely fall back to basic');
FFA.registerBot('test_dummy', { key: 'test_dummy', name: 'Dummy Bot', shortName: 'Dummy', playTurn: () => {} });
assert.strictEqual(FFA.getBot('test_dummy').key, 'test_dummy');
delete FFA.BOTS.test_dummy;

console.log('All unit tests PASSED!');

// ==================== 2. 6-Player Full Simulation Stress Test ====================
const NUM_GAMES = 60;
const MAX_ROUNDS = 120;
console.log(`\n--- Running ${NUM_GAMES} full 6-player games on Jules Verne (#13,049) ---`);

const winsBySeat = new Array(6).fill(0);
let dom70Wins = 0, elimWins = 0, stalled = 0;
let totalRounds = 0, totalPortalAttacks = 0, totalTrades = 0, totalElims = 0, totalMidTrades = 0;

for (let g = 0; g < NUM_GAMES; g++) {
  const rng = mulberry32(1000 + g * 7919);
  const ctx = ctxObj.bigCtx(ctxObj.BIG.mi, []);
  ctx.baseAdj = ctx.adj.map(a => a.slice());
  const portals = FFA.initPortals(ctx, 'unstable', rng, null);
  const alliances = FFA.makeAlliances(6);
  const S = { o: new Int8Array(42).fill(-1), t: new Int16Array(42), c: new Int8Array(6), k: 0, cap: 0, mv: 0 };
  FFA.autoSetup(S, 6, ctx, miData.start, rng);

  // Build standard 44-card deck (42 territory cards + 2 wilds)
  let deck = ctx.live.map((t, n) => ({ t, s: n % 3 }));
  deck.push({ t: -1, s: 3 }, { t: -1, s: 3 });
  for (let i = deck.length - 1; i > 0; i--) {
    const j = (rng() * (i + 1)) | 0;
    const tmp = deck[i]; deck[i] = deck[j]; deck[j] = tmp;
  }
  let discard = [];
  const hands = Array.from({ length: 6 }, () => []);

  const drawCard = p => {
    if (!deck.length) {
      deck = discard; discard = [];
      for (let i = deck.length - 1; i > 0; i--) {
        const j = (rng() * (i + 1)) | 0;
        const tmp = deck[i]; deck[i] = deck[j]; deck[j] = tmp;
      }
    }
    if (!deck.length) return;
    hands[p].push(deck.pop());
    S.c[p] = hands[p].length;
  };

  let inAttackPhase = false;
  const doTrade = (p, idx) => {
    const cs = idx.map(i => hands[p][i]);
    const spot = FFA.bonusSpot(cs, S, p);
    const v = FFA.setValue(cs, 'fixed', S.k);
    assert(v === 4 || v === 6 || v === 8 || v === 10, `Invalid fixed trade value: ${v}`);
    hands[p] = hands[p].filter((_, i) => !idx.includes(i));
    discard.push(...cs);
    S.k++;
    S.c[p] = hands[p].length;
    if (spot >= 0) S.t[spot] += 2;
    totalTrades++;
    if (inAttackPhase) totalMidTrades++;
    return { v, spot, cs };
  };

  const onEliminate = (killer, victim) => {
    totalElims++;
    const stolen = hands[victim].length;
    if (stolen > 0) {
      hands[killer].push(...hands[victim]);
      hands[victim] = [];
      S.c[killer] = hands[killer].length;
      S.c[victim] = 0;
    }
    return stolen;
  };

  let round = 0;
  let win = null;

  while (round < MAX_ROUNDS && !win) {
    if (round > 0) {
      const ev = FFA.updatePortalsForRound(ctx, portals, round, rng, null);
      if (round % 2 === 1) assert.strictEqual(ev, 'moved_closed');
      else assert.strictEqual(ev, 'opened');
    }

    for (let p = 0; p < 6; p++) {
      if (!FFA.isAlive(S, p, ctx)) continue;
      S.mv = p; S.cap = 0;
      const extra = round === 0 ? FFA.turnOrderBonus(6, p) : 0;
      inAttackPhase = false;
      const opts = {
        nPlayers: 6,
        mode: 'dom70',
        cards: 'fixed',
        target70: 30,
        capSet: null,
        roundIdx: round,
        portals,
        hands,
        alliances,
        alliancesOn: true,
        extra,
        rng
      };
      const checkWin = () => FFA.checkWinner(S, 6, ctx, opts);
      FFA.basicBotTurn(S, p, ctx, opts, {
        bbBattle: ctxObj.bbBattle,
        attack: ctxObj.attack,
        doTrade,
        onEliminate,
        checkWin,
        isCap: () => false,
        rec: (type, f, w, x, y, won, meta) => {
          if (type === 'attack') {
            inAttackPhase = true;
            if (meta && meta.portal) {
              assert.strictEqual(portals.open, true, 'Portal attack occurred while portals were closed!');
              totalPortalAttacks++;
            }
          }
        }
      });

      // Verify board invariants after every turn
      let cardsHeld = 0;
      for (let q = 0; q < 6; q++) cardsHeld += hands[q].length;
      assert.strictEqual(deck.length + discard.length + cardsHeld, 44, 'Card conservation violated');
      for (const i of ctx.live) {
        assert(S.o[i] >= 0 && S.o[i] < 6, `Invalid owner ${S.o[i]} on terr ${i}`);
        assert(S.t[i] >= 1 && Number.isInteger(S.t[i]), `Invalid troop count ${S.t[i]} on terr ${i}`);
      }

      win = checkWin();
      if (win) break;
      if (S.cap) drawCard(p);
    }
    if (!win) round++;
  }

  if (!win) {
    stalled++;
  } else {
    winsBySeat[win.winner]++;
    totalRounds += round + 1;
    if (win.how === 'dom70') {
      dom70Wins++;
      assert(FFA.countPlayer(S, win.winner, ctx)[0] >= 30, 'dom70 winner must own >= 30 territories');
    } else {
      elimWins++;
      assert.strictEqual(FFA.alivePlayers(S, 6, ctx).length, 1);
    }
  }
}

const finished = NUM_GAMES - stalled;
console.log(`Completed: ${finished}/${NUM_GAMES} games (stalled >${MAX_ROUNDS} rounds: ${stalled})`);
console.log(`Win types: 70% Domination = ${dom70Wins}, Elimination = ${elimWins}`);
console.log(`Avg rounds to finish: ${(totalRounds / Math.max(1, finished)).toFixed(1)}`);
console.log(`Wins by seat (1st..6th): ${winsBySeat.map((w, i) => `P${i + 1}=${w}`).join(', ')}`);
console.log(`Portal attacks: ${totalPortalAttacks} (${(totalPortalAttacks / NUM_GAMES).toFixed(1)}/game)`);
console.log(`Fixed card trades: ${totalTrades} (${(totalTrades / NUM_GAMES).toFixed(1)}/game), mid-turn elimination trades: ${totalMidTrades}`);
console.log(`Total eliminations: ${totalElims} (${(totalElims / NUM_GAMES).toFixed(1)}/game)`);

assert.strictEqual(stalled, 0, 'All 60 simulated games should finish within 120 rounds');
assert(totalPortalAttacks > 0, 'Unstable portals should be used in attacks');
assert(totalTrades > 0, 'Fixed card trades should occur');

// ==================== 3. Classic Map Graph & 20-Game 6p Fixed WD Test ====================
console.log('\n--- Classic Map Verification & 20-Game 6p Fixed WD Test ---');
const clData = JSON.parse(fs.readFileSync(path.join(ROOT, 'maps/cl.json'), 'utf8'));
ctxObj.registerMapData(clData);
const clCtx = ctxObj.bigCtx(ctxObj.BIG.cl, []);
assert.strictEqual(clCtx.live.length, 42, 'Classic map must have 42 territories');
assert.deepStrictEqual(clData.bonus, { 'North America': 5, 'South America': 2, 'Europe': 5, 'Africa': 3, 'Asia': 7, 'Australia': 2 });
assert.strictEqual(clData.links.length, 83, 'Classic map must have 83 connections');
// Verify graph is fully connected and symmetric, including Alaska <-> Kamchatka wrap
const akIdx = clData.keys.indexOf('cl_AK'), kmIdx = clData.keys.indexOf('cl_KM');
assert(clCtx.adj[akIdx].includes(kmIdx) && clCtx.adj[kmIdx].includes(akIdx), 'Alaska <-> Kamchatka wrap must be connected');
const seen = new Set([0]);
const q = [0];
while (q.length) {
  const u = q.shift();
  for (const v of clCtx.adj[u]) {
    assert(clCtx.adj[v].includes(u), `Asymmetric edge ${u}-${v}`);
    if (!seen.has(v)) { seen.add(v); q.push(v); }
  }
}
assert.strictEqual(seen.size, 42, 'Classic map graph must be a single connected component');

// Simulate 20 full 6-player Classic Fixed World Domination games
let clStalled = 0, clRounds = 0;
for (let g = 0; g < 20; g++) {
  const rng = mulberry32(5000 + g * 3571);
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
  while (!win && round < 140) {
    for (let p = 0; p < 6; p++) {
      if (!FFA.isAlive(S, p, ctx)) continue;
      S.mv = p; S.cap = 0;
      const opts = { nPlayers: 6, mode: 'dom', cards: 'fixed', roundIdx: round, portals, hands, alliances, alliancesOn: true, extra: round === 0 ? FFA.turnOrderBonus(6, p) : 0, rng, capSet: null };
      const checkWin = () => FFA.checkWinner(S, 6, ctx, opts);
      FFA.basicBotTurn(S, p, ctx, opts, { bbBattle: ctxObj.bbBattle, attack: ctxObj.attack, doTrade, onEliminate, checkWin, isCap: () => false });
      win = checkWin();
      if (win) break;
      if (S.cap) drawCard(p);
    }
    if (!win) round++;
  }
  if (!win) clStalled++;
  else clRounds += round + 1;
}
console.log(`Classic 6p Fixed WD: ${20 - clStalled}/20 finished (avg ${(clRounds / Math.max(1, 20 - clStalled)).toFixed(1)} rounds)`);
assert.strictEqual(clStalled, 0, 'All 20 Classic 6-player games should finish cleanly');

console.log('\nALL FFA TESTS PASSED!');
