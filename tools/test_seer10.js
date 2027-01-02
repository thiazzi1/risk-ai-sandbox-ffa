#!/usr/bin/env node
'use strict';

// Seer 10: each behaviour from the plan gets a board where it should happen and one where it shouldn't.
// node tools/test_seer10.js

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const engineCode = fs.readFileSync(path.join(ROOT, 'js/engine.js'), 'utf8');
const ctxObj = { console, Math, Int8Array, Int16Array, Int32Array, Uint8Array, Float64Array, Float32Array, Set, Map, Array, Object, Number };
vm.createContext(ctxObj);
vm.runInContext(engineCode, ctxObj, { filename: 'js/engine.js' });
ctxObj.BIG = vm.runInContext('BIG', ctxObj);

const FFA = require(path.join(ROOT, 'js/ffa.js'));
require(path.join(ROOT, 'js/bots.js'));
require(path.join(ROOT, 'js/seer3.js'));
require(path.join(ROOT, 'js/seer3_dip.js'));
require(path.join(ROOT, 'js/finisher.js'));
const SEER10 = require(path.join(ROOT, 'js/seer10.js'));

const clData = JSON.parse(fs.readFileSync(path.join(ROOT, 'maps/cl.json'), 'utf8'));
ctxObj.registerMapData(clData);
vm.runInContext('KEYS = BIG.cl.keys; NT = KEYS.length;', ctxObj);

// Territory lookup by key or name
const KEY_IDX = {};
clData.keys.forEach((k, i) => { KEY_IDX[k] = i; KEY_IDX[clData.name[k]] = i; });
function T(k) {
  if (KEY_IDX[k] === undefined) throw new Error('Unknown territory: ' + k);
  return KEY_IDX[k];
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Create a clean Classic 6p board state + ctx + ledger + deps for controlled scenario testing
function makeHarness(seed = 42, nP = 6) {
  const rng = mulberry32(seed);
  const ctx = ctxObj.bigCtx(ctxObj.BIG.cl, []);
  ctx.baseAdj = ctx.adj.map(a => a.slice());
  const portals = FFA.initPortals(ctx, 'off', rng, null);
  const alliances = FFA.makeAlliances(nP);
  const ledger = FFA.createLedger(nP);
  const S = { o: new Int8Array(42).fill(-1), t: new Int16Array(42), c: new Int8Array(nP), k: 0, cap: 0, mv: 0 };
  const hands = Array.from({ length: nP }, () => []);
  const events = [];

  const watched = fn => (S1, f, w, ...x) => { const k = FFA.watchStart(ledger, S1, ctx, f, w), y = fn(S1, f, w, ...x); FFA.watchEnd(k); return y; };
  const deps = {
    bbBattle: (a, d, isCap, r) => ctxObj.bbBattle(a, d, isCap, r),
    isCap: () => false,
    attack: watched(ctxObj.attack),
    rollOnce: watched(FFA.rollDiceOnce),
    doTrade: (p, idx) => {
      const cs = idx.map(i => hands[p][i]);
      const spot = FFA.bonusSpot(cs, S, p);
      const v = FFA.setValue(cs, 'fixed', S.k);
      hands[p] = hands[p].filter((_, i) => !idx.includes(i));
      S.k++; S.c[p] = hands[p].length;
      if (spot >= 0) S.t[spot] += 2;
      return { v, spot, cs };
    },
    onEliminate: (killer, victim) => {
      const st = hands[victim].length;
      hands[killer].push(...hands[victim]); hands[victim] = [];
      S.c[killer] = hands[killer].length; S.c[victim] = 0;
      return st;
    },
    checkWin: () => FFA.checkWinner(S, nP, ctx, { mode: 'dom', capSet: new Set() }),
    rec: (type, a, b, c, d, e, f) => events.push({ type, a, b, c, d, e, f })
  };

  function setCont(contName, owner, troops = 1) {
    const ct = ctx.conts.find(x => x.name === contName);
    if (!ct) throw new Error('Unknown cont ' + contName);
    for (const u of ct.m) { S.o[u] = owner; S.t[u] = troops; }
  }
  function setT(key, owner, troops) {
    const u = T(key);
    S.o[u] = owner; S.t[u] = troops;
  }
  function runTurn(seat, roundIdx, extraOpts = {}) {
    events.length = 0;
    const ownerBefore = S.o.slice();
    const troopsBefore = S.t.slice();
    FFA.beginTurnKarma(ledger, seat, roundIdx);
    S.mv = seat; S.cap = 0;
    const bot = FFA.getBot('seer10');
    const opts = Object.assign({
      nPlayers: nP, mode: 'dom', cards: 'fixed', capSet: new Set(), portals,
      alliancesOn: true, alliances, ledger, roundIdx, turnIdx: roundIdx * nP + seat,
      hands, rng, botKey: 'seer10',
      seats: Array(nP).fill('human')
    }, extraOpts);
    bot.playTurn(S, seat, ctx, opts, deps);
    FFA.watchTurnEnd(ledger, seat, S, ctx);

    // Summarize actions taken by `seat`
    const deploys = events.filter(e => e.type === 'deploy');
    const attacks = events.filter(e => e.type === 'attack');
    const rolls = events.filter(e => e.type === 'roll');
    const fortifies = events.filter(e => e.type === 'fortify');
    const hitByOwner = {};
    const slowByOwner = {};
    const blitzByOwner = {};
    const attackedTerrs = [];
    for (const ev of attacks) {
      const ow = ownerBefore[ev.b];
      hitByOwner[ow] = (hitByOwner[ow] || 0) + (ev.d || 1);
      blitzByOwner[ow] = (blitzByOwner[ow] || 0) + 1;
      attackedTerrs.push({ kind: 'blitz', f: ev.a, w: ev.b, ow, d0: ev.d });
    }
    for (const ev of rolls) {
      const ow = ownerBefore[ev.b];
      hitByOwner[ow] = (hitByOwner[ow] || 0) + 1;
      slowByOwner[ow] = (slowByOwner[ow] || 0) + 1;
      attackedTerrs.push({ kind: 'roll', f: ev.a, w: ev.b, ow });
    }
    const world = SEER10.getWorldSnapshot(ctx, seat);
    return { deploys, attacks, rolls, fortifies, hitByOwner, slowByOwner, blitzByOwner, attackedTerrs, world, ownerBefore, troopsBefore, emotes: ledger.social.emotes.filter(e => e.round === roundIdx && e.from === seat) };
  }

  return { S, ctx, ledger, alliances, hands, rng, deps, setCont, setT, runTurn };
}

// Helper: populate a realistic balanced mid-game 6p Classic map
// P0: South America (+2), P1: Africa (+3), P2: Europe (+5), P3: North America (+5), P4: Australia (+2), P5: Asia nomad
function setupStandardMidgame(H, stackSize = 50) {
  H.setCont('South America', 0, 1);
  H.setCont('Africa', 1, 1);
  H.setCont('Europe', 2, 1);
  H.setCont('North America', 3, 1);
  H.setCont('Australia', 4, 1);
  H.setCont('Asia', 5, 2);
  H.setT('cl_VZ', 0, stackSize);
  H.setT('cl_NA', 1, stackSize);
  H.setT('cl_UK', 2, stackSize);
  H.setT('cl_CA', 3, stackSize);
  H.setT('cl_SM', 4, stackSize);
  H.setT('cl_IN', 5, stackSize);
  // Give Asia border card-taking lanes (1s) so everyone has peaceful non-bonus cards
  H.setT('cl_ME', 5, 1);
  H.setT('cl_CH', 5, 1);
  H.setT('cl_KM', 5, 1);
  H.setT('cl_AF', 5, 1);
  H.setT('cl_UR', 5, 1);
}

const results = [];
function runTest(id, title, fn) {
  try {
    const detail = fn();
    results.push({ id, title, pass: true, detail });
    console.log(`  [PASS] ${id}: ${title} — ${detail}`);
  } catch (err) {
    results.push({ id, title, pass: false, detail: err.message });
    console.log(`  [FAIL] ${id}: ${title} — ${err.message}`);
  }
}


const SEEDS = 12, ci = (H, n) => H.ctx.conts.findIndex(c => c.name === n), owns = (H, n, q) => H.ctx.conts[ci(H, n)].m.every(u => H.S.o[u] === q);
const need = (ok, msg) => { if (!ok) throw new Error(msg); };
// Someone takes a territory from seat 0, recorded the way the real game records it
function taken(H, by, f, w, left, keep, round) {
  FFA.beginTurnKarma(H.ledger, by, round); H.S.mv = by;
  const k = FFA.watchStart(H.ledger, H.S, H.ctx, T(f), T(w)), d = H.S.t[T(w)]; H.S.o[T(w)] = by; H.S.t[T(w)] = left; H.S.t[T(f)] = keep; FFA.watchEnd(k);
  FFA.recordAttackKarma(H.ledger, by, 0, d, 2, FFA.boardTotalTroops(H.S, H.ctx), false); FFA.watchTurnEnd(H.ledger, by, H.S, H.ctx);
}
// Seat 0 holds South America with one stack, then seat 1 comes in from Africa
function broken(seed, mine, parked) {
  const H = makeHarness(seed); setupStandardMidgame(H, 40); H.setT('cl_VZ', 0, mine);
  H.runTurn(0, 9);                                       // a normal turn, so it knows South America is its own
  for (const u of H.ctx.conts[ci(H, 'South America')].m) { H.S.o[u] = 0; H.S.t[u] = 1; } H.setT('cl_VZ', 0, mine); H.setT('cl_BR', 0, 1); H.setT('cl_NA', 1, parked + 20);
  taken(H, 1, 'cl_NA', 'cl_BR', parked, 20, 9);
  return H;
}
const count = f => { let n = 0; for (let s = 1; s <= SEEDS; s++) n += f(s) ? 1 : 0; return n; };

runTest('A1', 'Bonus broken, they left a 1: take it back', () => { const n = count(s => { const H = broken(s, 70, 1); H.runTurn(0, 10); return owns(H, 'South America', 0); }); need(n >= SEEDS - 1, `${n}/${SEEDS}`); return `${n}/${SEEDS}`; });
runTest('A2', 'Bonus broken, they parked 10 by my 70: take it back', () => { const n = count(s => { const H = broken(s, 70, 10); H.runTurn(0, 10); return owns(H, 'South America', 0); }); need(n >= SEEDS - 1, `${n}/${SEEDS}`); return `${n}/${SEEDS}`; });
runTest('A3', 'They moved 70 in against my 60: no war', () => { const n = count(s => { const H = broken(s, 60, 70); const r = H.runTurn(0, 10); return r.world.snap.chosenTag !== 'S10_KAMIKAZE' && (r.blitzByOwner[1] || 0) > 0 && r.attackedTerrs.some(a => a.kind === 'blitz' && a.d0 >= 50); }); need(n === 0, `charged the 70 in ${n}/${SEEDS}`); return `never, apart from the rare deliberate kamikaze`; });

// Six players with equal troops; seat 1 only ever takes a single 1, the others fight each other
function table(H, rounds, idle, size, fight) {
  const S = H.S, ctx = H.ctx, L = H.ledger;
  for (let r = 0; r < rounds; r++) {
    FFA.watchRound(L, S, ctx, r);
    const clash = (a, b, kill, lose) => { const t = L.track; t.work[a * 6 + b] += kill + lose; t.work[b * 6 + a] += kill + lose; t.began[a * 6 + b] += kill + lose; };
    if (fight) { clash(2, 3, 5, 4); clash(3, 2, 4, 4); clash(4, 5, 5, 4); clash(5, 4, 4, 4); }
    if (idle) clash(1, 5, 1, 0);
    for (let q = 0; q < 6; q++) { FFA.beginTurnKarma(L, q, r); FFA.watchTurnEnd(L, q, S, ctx); }
    if (r >= 4) H.look(r);
  }
}
function quiet(seed, size1, fight) {
  const H = makeHarness(seed); setupStandardMidgame(H, 40); H.setT('cl_NA', 1, size1);
  H.look = r => { const c = { o: H.S.o.slice(), t: H.S.t.slice() }; H.last = H.runTurn(0, r); H.S.o.set(c.o); H.S.t.set(c.t); H.hands[0].length = 0; H.S.c[0] = 0; H.ledger.track.work.fill(0, 0, 6); };
  table(H, 11, true, size1, fight); H.S.o[0] = H.S.o[0]; return H;
}
runTest('B1', 'Big stack taking single cards while the others fight: spotted as a free rider', () => { const H = quiet(3, 75, true), z = H.last.world.snap; need(z.siege === 1, `siege=${z.siege}, free=${z.free.map(x => x.toFixed(2))}`); return `free=${z.free[1].toFixed(2)}`; });
runTest('B2', 'Same, but nobody is fighting: not a free rider', () => { const z = quiet(3, 75, false).last.world.snap; need(z.siege < 0, `siege=${z.siege}`); return 'left alone'; });
runTest('B3', 'Small player keeping out of it: not a free rider', () => { const z = quiet(3, 8, true).last.world.snap; need(z.siege !== 1, `siege=${z.siege}`); return 'left alone'; });
runTest('B4', 'In a siege: leaves the others\' bonuses alone', () => { let n = 0; for (let s = 1; s <= 6; s++) { const H = quiet(s, 75, true), r = H.last; need(r.world.snap.siege === 1, 'no siege'); for (const c of ['Europe', 'North America', 'Australia']) if (r.attackedTerrs.some(a => a.ow !== 1 && H.ctx.conts[ci(H, c)].m.includes(a.w))) n++; } need(n === 0, `broke ${n}`); return '0 broken in 6'; });

runTest('C1', 'Nobody\'s share moving for ten rounds: gets bored', () => { const z = quiet(5, 40, false).last.world.snap; need(z.bored > 0.25, `bored=${z.bored}`); return `bored=${z.bored.toFixed(2)}`; });
runTest('C2', 'Shares moving: not bored', () => {
  const H = makeHarness(5); setupStandardMidgame(H, 30); let z;
  for (let r = 0; r < 11; r++) { H.setT('cl_UK', 2, 30 + 9 * r); FFA.watchRound(H.ledger, H.S, H.ctx, r); if (r >= 5) { const o = H.S.o.slice(), t = H.S.t.slice(); z = H.runTurn(0, r).world.snap; H.S.o.set(o); H.S.t.set(t); } }
  need(z.bored < 0.1, `bored=${z.bored}`); return `bored=${z.bored.toFixed(2)}`;
});

function trust(seed, size) { const H = makeHarness(seed); setupStandardMidgame(H, 40); H.setT('cl_NA', 1, size); H.setT('cl_BR', 0, 2); let z; for (let r = 3; r < 9; r++) { for (let q = 1; q < 6; q++) { FFA.beginTurnKarma(H.ledger, q, r); FFA.watchTurnEnd(H.ledger, q, H.S, H.ctx); } const o = H.S.o.slice(), t = H.S.t.slice(); z = H.runTurn(0, r).world.snap; H.S.o.set(o); H.S.t.set(t); } return z; }
runTest('D1', 'Leaving me alone only earns trust if they could have hurt me', () => { const a = trust(7, 40), b = trust(7, 2); need(a.savvy[1] > b.savvy[1] + 0.05 && a.goodwill[1] > b.goodwill[1] + 0.05, `able ${a.savvy[1].toFixed(2)}, harmless ${b.savvy[1].toFixed(2)}`); return `able ${a.savvy[1].toFixed(2)}, harmless ${b.savvy[1].toFixed(2)}`; });

// Fair share: seat 3 holds North America, and sometimes Europe as well, on the same troops as everyone else
function fair(seed, both) {
  const H = makeHarness(seed); setupStandardMidgame(H, 40); H.setT('cl_BR', 1, 30); H.setT('cl_AR', 4, 25); H.setT('cl_PE', 1, 25); H.setT('cl_CA', 3, 1); H.setT('cl_GR', 3, 40); H.setCont('Europe', both ? 3 : 2, 1); H.setT(both ? 'cl_ME' : 'cl_UK', 2, 40); if (both) H.setT('cl_UK', 3, 3);
  let r; for (let k = 2; k < 12; k++) { const o = H.S.o.slice(), t = H.S.t.slice(); r = H.runTurn(0, k); H.S.o.set(o); H.S.t.set(t); H.hands[0].length = 0; H.S.c[0] = 0; }   // ten turns without a bonus of my own
  return r.attackedTerrs.some(a => a.ow === 3);
}
runTest('E1', 'Breaks someone holding two big bonuses on average troops more than someone holding one', () => { const a = count(s => fair(s, true)), b = count(s => fair(s, false)); need(a >= b + 4, `two ${a}/${SEEDS}, one ${b}/${SEEDS}`); return `two ${a}/${SEEDS}, one ${b}/${SEEDS}`; });


// ---- New in Seer 10 ----
// A 10 set in hand (three different symbols, none of the land mine)
const SET10 = H => { H.hands[0].length = 0; [0, 1, 2].forEach(s => H.hands[0].push({ t: T('cl_EA'), s })); H.S.c[0] = 3; };
runTest('F1', 'Both ways into my bonus well guarded: keeps a 10 set back', () => { const n = count(s => { const H = makeHarness(s); setupStandardMidgame(H, 40); H.setT('cl_VZ', 0, 45); H.setT('cl_BR', 0, 45); SET10(H); H.runTurn(0, 9); return H.S.k === 0; }); need(n >= 9, `kept ${n}/${SEEDS}`); return `kept ${n}/${SEEDS}`; });
runTest('F2', 'A knock-out it can only make with the set: cashes it', () => {
  const n = count(s => { const H = makeHarness(s); setupStandardMidgame(H, 40); H.setCont('Australia', 5, 1); H.setT('cl_SM', 5, 20); H.setCont('South America', 0, 1); H.setT('cl_VZ', 0, 20); H.setT('cl_CA', 4, 17); H.hands[4].push({ t: 0, s: 0 }, { t: 1, s: 0 }, { t: 2, s: 1 }, { t: 3, s: 1 }); H.S.c[4] = 4; SET10(H); H.runTurn(0, 9); return H.S.k > 0; });
  need(n >= SEEDS - 2, `cashed ${n}/${SEEDS}`); return `cashed ${n}/${SEEDS}`; });

// Seat 1 is stuck in South America with 14, and every way out is mine. Their home is Africa
function stuck(seed) {
  const H = makeHarness(seed); setupStandardMidgame(H, 40); H.setT('cl_VZ', 0, 50); H.setT('cl_BR', 0, 6); H.setT('cl_PE', 0, 2); H.setT('cl_AR', 1, 14); H.ally = on => FFA.setAllied(H.alliances, 0, 1, on); H.ally(true); return H;
}
const said = (r, type, to) => r.emotes.some(e => (e.ph ? e.ph.k === type : e.type === type) && (to === undefined || e.to === to));
runTest('G1', 'Someone boxed in where I want them out: offers a road instead of hitting them', () => { let hits = 0; const n = count(s => { const H = stuck(s), r = H.runTurn(0, 6); if (r.hitByOwner[1]) hits++; return (said(r, 'through_me', 1) || said(r, 'attack_me', 1)) && H.S.t[T('cl_BR')] <= 6; }); need(n >= SEEDS - 3 && hits <= 3, `offered ${n}/${SEEDS}, hit ${hits}`); return `offered ${n}/${SEEDS}, hit ${hits}`; });
// Now I'm the one in the way: 14 of mine in their South America, next to my own Africa
function inTheWay(seed, ask) {
  const H = makeHarness(seed); setupStandardMidgame(H, 40); H.setCont('Africa', 0, 1); H.setT('cl_NA', 0, 30); H.setCont('South America', 1, 1); H.setT('cl_VZ', 1, 40); H.setT('cl_BR', 0, 14); H.setT('cl_AR', 1, 10);
  if (ask) FFA.emitEmote(H.ledger, 5, 1, 0, 'sorry', 0);
  const r = H.runTurn(0, 6); r.left = H.S.o[T('cl_BR')] !== 0 || H.S.t[T('cl_BR')] <= 3; r.pushed = r.hitByOwner[1] > 0; r.yes = said(r, 'thumbs_up', 1); return r;
}
runTest('G2', 'Asked nicely to leave their continent: leaves, more than when nobody asks', () => { const a = count(s => { const r = inTheWay(s, true); return r.left && !r.pushed; }), b = count(s => { const r = inTheWay(s, false); return r.left && !r.pushed; }); need(a >= SEEDS / 2 && a > b, `asked ${a}/${SEEDS}, not asked ${b}/${SEEDS}`); return `asked ${a}/${SEEDS}, not asked ${b}/${SEEDS}`; });

runTest('H1', 'Combinations are read in order, whoever sent them', () => {
  const L = FFA.createLedger(6); FFA.emitEmote(L, 3, 1, -1, 'attack_target', 4); FFA.emitEmote(L, 3, 1, 2, 'sorry', 2); FFA.emitEmote(L, 3, 2, 1, 'sorry', 1); FFA.emitEmote(L, 3, 2, -1, 'attack_target', 4);
  FFA.emitEmote(L, 3, 3, -1, 'attack_target', 4); FFA.emitEmote(L, 3, 3, 0, 'thumbs_up', 0); FFA.emitEmote(L, 3, 3, 0, 'thumbs_down', 0); FFA.emitEmote(L, 3, 5, 0, 'thumbs_up', 0);
  const m = q => FFA.recentMessages(L, 3, 2).filter(x => x.from === q).map(x => x.type + x.target).join(); const got = [1, 2, 3, 5].map(m).join(' '); need(got === 'or_else4 passing4 together4 thumbs_up0', got); return got; });
runTest('H2', 'A fist bump gets one back from a good neighbour, not from someone it is at odds with', () => {
  const f = bad => count(s => { const H = bad ? broken(s, 70, 10) : makeHarness(s); if (!bad) setupStandardMidgame(H, 40); FFA.emitEmote(H.ledger, 9, 1, 0, 'fist_bump', 0); return said(H.runTurn(0, 10), 'fist_bump', 1); });
  const a = f(false), b = f(true); need(a >= SEEDS - 3 && b === 0, `good ${a}, bad ${b}`); return `good neighbour ${a}/${SEEDS}, broke my bonus ${b}/${SEEDS}`; });
runTest('H3', 'An agreed bonus deal holds', () => { const H = makeHarness(4); setupStandardMidgame(H, 40); let brk = 0, d = 0; for (let r = 5; r < 11; r++) { const o = H.S.o.slice(), t = H.S.t.slice(); FFA.emitEmote(H.ledger, r - 1, 1, 0, 'fist_bump', 0); const x = H.runTurn(0, r); if (x.world.snap.deals.includes(1)) { d++; if (x.attackedTerrs.some(a => a.ow === 1)) brk++; } H.S.o.set(o); H.S.t.set(t); H.hands[0].length = 0; H.S.c[0] = 0; } need(d >= 3 && !brk, `deal on ${d} turns, broken ${brk}`); return `${d} turns with a deal, none broken`; });
runTest('H4', '"Shall we attack X together?": yes only if it means it', () => { let yes = 0, lie = 0; for (let s = 1; s <= SEEDS; s++) { const H = makeHarness(s); setupStandardMidgame(H, 40); H.setT('cl_CA', 3, s > 6 ? 40 : 3); FFA.setAllied(H.alliances, 0, 1, true); FFA.emitPhrase(H.ledger, 5, 1, 0, 'together', 3); const r = H.runTurn(0, 6); if (said(r, 'thumbs_up', 1)) { yes++; if (!r.hitByOwner[3] && r.world.snap.goal !== 3) lie++; } } need(yes >= 1 && !lie, `yes ${yes}, not meant ${lie}`); return `yes ${yes}/${SEEDS}, none empty`; });
runTest('H5', 'Broke my bonus but said sorry when I had too much: less anger than without it', () => {
  const lv = sorry => { let n = 0; for (let s = 1; s <= SEEDS; s++) { const H = makeHarness(s); setupStandardMidgame(H, 40); H.setCont('North America', 0, 1); H.setT('cl_CA', 0, 20); H.runTurn(0, 9); H.setCont('South America', 0, 1); H.setCont('North America', 0, 1); H.setT('cl_VZ', 0, 20); H.setT('cl_NA', 1, 40); if (sorry) FFA.emitPhrase(H.ledger, 9, 1, 0, 'break_back', 0); taken(H, 1, 'cl_NA', 'cl_BR', 10, 20, 9); n += H.runTurn(0, 10).world.snap.goodwill[1]; } return n / SEEDS; };
  const a = lv(true), b = lv(false); need(a > b + 0.1, `sorry ${a.toFixed(2)}, nothing ${b.toFixed(2)}`); return `goodwill ${a.toFixed(2)} against ${b.toFixed(2)}`; });

// A long quiet game with two big neighbours: slow rolls happen here
function quietTable(seed, allies) {
  const H = makeHarness(seed); setupStandardMidgame(H, 60); H.rows = []; if (allies) for (const q of [1, 2, 4]) FFA.setAllied(H.alliances, 0, q, true);
  for (let r = 2; r < 16; r++) { FFA.watchRound(H.ledger, H.S, H.ctx, r); const o = H.S.o.slice(), t = H.S.t.slice(); if (r % 3 === 0) FFA.recordAttackKarma(H.ledger, 1, 0, 8, 2, FFA.boardTotalTroops(H.S, H.ctx), false); H.rows.push(H.runTurn(0, r)); H.S.o.set(o); H.S.t.set(t); H.hands[0].length = 0; H.S.c[0] = 0; }
  return H;
}
runTest('I1', 'Ally chat: nobody else sees it, and it never goes to someone who is not an ally', () => {
  const L = FFA.createLedger(6); FFA.emitPhrase(L, 3, 1, 2, 'together', 4); FFA.emitEmote(L, 3, 1, 2, 'heart', 2); FFA.emitEmote(L, 3, 1, 2, 'fist_bump', 2);
  const seen = q => FFA.recentMessages(L, 3, 2, q).map(x => x.type).sort().join('+'); need(seen(2) === 'fist_bump+heart+together' && seen(4) === 'fist_bump', `ally ${seen(2)}, others ${seen(4)}`);
  let stray = 0, sent = 0; for (let s = 1; s <= SEEDS; s++) { const H = stuck(s); H.ally(s % 2 === 0); const r = H.runTurn(0, 6); for (const e of r.emotes) if (FFA.ALLY_ONLY.has(e.type)) { sent++; if (!(e.to >= 0 && FFA.isAllied(H.alliances, 0, e.to))) stray++; } }
  need(sent > 0 && !stray, `sent ${sent}, stray ${stray}`); return `${sent} private messages, all to an ally`; });
runTest('I2', 'Someone in my way who is not an ally: asks them to move where everyone can hear', () => { const n = count(s => { const H = stuck(s); H.ally(false); return said(H.runTurn(0, 6), 'thanks', 1); }); need(n >= SEEDS - 3, `${n}/${SEEDS}`); return `${n}/${SEEDS}`; });

runTest('I3', 'A slow roll always comes with a word about it, whether or not it has allies', () => {
  let n = 0, quiet = 0; for (let s = 1; s <= 3 * SEEDS; s++) { const H = quietTable(s, s % 2); for (const r of H.rows) if (r.rolls.length) { n++; const at = r.attackedTerrs.find(a => a.kind === 'roll').ow; if (!r.emotes.some(e => e.target === at || e.to === at || e.type === 'bored' || e.type === 'fist_bump')) quiet++; } }
  need(n >= 5 && !quiet, `${n} slow rolls, ${quiet} silent`); return `${n} slow rolls, none silent`; });

// A whole game of six, everyone allied with everyone to begin with
function wholeGame(seed) {
  const H = makeHarness(seed); setupStandardMidgame(H, 25 + 5 * (seed % 4)); H.rows = []; for (let a = 0; a < 6; a++) for (let b = 0; b < a; b++) FFA.setAllied(H.alliances, a, b, true);
  for (let r = 2; r < 40; r++) { FFA.watchRound(H.ledger, H.S, H.ctx, r); for (let q = 0; q < 6; q++) if (FFA.isAlive(H.S, q, H.ctx)) { H.hands[q].length = 0; H.S.c[q] = 0; const mates = [0, 1, 2, 3, 4, 5].filter(x => x !== q && FFA.isAlive(H.S, x, H.ctx) && FFA.isAllied(H.alliances, q, x)), x = H.runTurn(q, r); x.mates = mates; H.rows.push(x); } }
  return H;
}
runTest('I4', 'What it says with a slow roll fits the reason', () => {
  const ok = { 'in the way': ['sorry', 'thanks', 'frown', 'angry', 'furious', 'good_game'], 'free riding': ['bored', 'together', 'attack_target'], 'running away with it': ['victory', 'together', 'attack_target'], 'time to get someone out': ['together', 'attack_target', 'bored'], 'picking a side': ['together', 'attack_target', 'fist_bump'], 'a job for everyone': ['together', 'attack_target'], 'broke its bonus': ['frown', 'angry', 'furious', 'good_game'], 'keeps hitting it': ['frown', 'angry', 'furious', 'good_game'], 'getting too close': ['frown', 'angry', 'furious'] };
  const seen = {}; let bad = 0, missed = 0; for (let s = 1; s <= 6; s++) { const H = wholeGame(s); for (const r of H.rows) { const at = r.rolls.length ? r.attackedTerrs.find(a => a.kind === 'roll').ow : -1;
    for (const e of r.emotes) if (e.why) { const k = e.why.replace(/ in [A-Z].*/, ''), ty = e.ph ? e.ph.k : e.type; seen[k] = (seen[k] || 0) + 1; if (ok[k] && !ok[k].includes(ty)) bad++; }
    const told = r.emotes.filter(e => e.why && e.to >= 0 && (e.type === 'attack_target') && e.target === at).map(e => e.to); if (told.length && r.mates.some(q => q !== at && !told.includes(q))) missed++; } }
  need(!bad && !missed && Object.keys(seen).length >= 4, `wrong ${bad}, allies missed ${missed}, ${JSON.stringify(seen)}`); return JSON.stringify(seen); });

const passed = results.filter(r => r.pass).length;
console.log(`\nSummary: ${passed}/${results.length} passed.`);
if (passed !== results.length) process.exit(1);
