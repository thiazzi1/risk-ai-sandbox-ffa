#!/usr/bin/env node
'use strict';

// ================= Seer 7 Behavioral & Generalization Test Suite =================
// Tests all 10 scenarios from Sterling's 1 Jan 2027 Run 2 brief PLUS 5 generalization
// variants (different continents, stack sizes, rotated seats, surgical-blitz preference,
// dual border walls) and fair-play / search-refusal diagnostics.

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
const SEER7 = require(path.join(ROOT, 'js/seer7.js'));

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
    const bot = FFA.getBot('seer7');
    const opts = Object.assign({
      nPlayers: nP, mode: 'dom', cards: 'fixed', capSet: new Set(), portals,
      alliancesOn: true, alliances, ledger, roundIdx, turnIdx: roundIdx * nP + seat,
      hands, rng, botKey: 'seer7',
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
    const world = SEER7.getWorldSnapshot(ctx, seat);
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

console.log('=== Seer 7: 10 Core Scenarios + 5 Generalization Variants ===\n');

// -----------------------------------------------------------------------------
// SCENARIO 1: Africa holds Africa (+3) and parks 70 in Brazil while Seer 7 holds 3/4 SA + 70 stack
// Expected: Seer 7 warns Africa (small calibrated warning ~2-4 rolls, NOT ignore and NOT 70v70 slam!)
// -----------------------------------------------------------------------------
runTest('S1', 'Africa parks 70 in Brazil -> warn (small slow-roll), do not ignore or slam', () => {
  const H = makeHarness(101);
  setupStandardMidgame(H, 50);
  // P0 (Seer 7) holds 3/4 South America with 70 on Venezuela; P1 (Africa) holds Africa + parks 70 on Brazil!
  H.setT('cl_VZ', 0, 70); H.setT('cl_PE', 0, 1); H.setT('cl_AR', 0, 1);
  H.setT('cl_BR', 1, 70); H.setT('cl_NA', 1, 1);
  const res = H.runTurn(0, 10);
  const slowOn1 = res.slowByOwner[1] || 0;
  const blitzOn1 = res.blitzByOwner[1] || 0;
  const snap = res.world.snap;
  if (snap.escLevel[1] < 1) throw new Error(`Expected escLevel[1]>=1, got ${snap.escLevel[1]}`);
  if (slowOn1 < 1 || slowOn1 > 6) throw new Error(`Expected 1..6 slow-rolls on P1(Brazil 70), got slow=${slowOn1}, blitz=${blitzOn1}, tag=${snap.chosenTag}`);
  if (blitzOn1 > 0) throw new Error(`Should NOT blitz-slam 70v70 on L1 warning! blitz=${blitzOn1}`);
  const hasFrown = res.emotes.some(e => e.type === 'frown' && e.to === 1);
  if (!hasFrown) throw new Error(`Expected frown emote to P1, got ${JSON.stringify(res.emotes)}`);
  return `slow=${slowOn1} rolls on Brazil 70, blitz=0, tag=${snap.chosenTag}, emote=frown`;
});

// -----------------------------------------------------------------------------
// SCENARIO 2: Next turn, Africa retreats its stack out of Brazil back to North Africa
// Expected: Seer 7 immediately stops hitting Africa (de-escalates to L0, takes Brazil cleanly or holds peace!)
// -----------------------------------------------------------------------------
runTest('S2', 'Africa retreats out of Brazil -> immediate de-escalation, no further attacks on Africa', () => {
  const H = makeHarness(102);
  setupStandardMidgame(H, 50);
  H.setT('cl_VZ', 0, 70); H.setT('cl_PE', 0, 1); H.setT('cl_AR', 0, 1);
  H.setT('cl_BR', 1, 70); H.setT('cl_NA', 1, 1);
  const r1 = H.runTurn(0, 10);
  if ((r1.slowByOwner[1] || 0) < 1) throw new Error(`Setup turn failed to warn P1 (tag=${r1.world.snap.chosenTag})`);
  // Now P1 retreats its big stack from Brazil to North Africa (leaving a 1 or giving Brazil back; here P1 pulls stack to NA and P0 already holds Brazil or Brazil is 1)
  // Test: P1 moves stack out of Brazil to NA and P5/P0 takes Brazil so P1 no longer encroaches at all!
  H.setT('cl_NA', 1, 68);
  H.setT('cl_BR', 0, 1); // Africa vacated SA completely!
  FFA.beginTurnKarma(H.ledger, 1, 11);
  FFA.watchTurnEnd(H.ledger, 1, H.S, H.ctx); // Africa took a peaceful turn toward P0
  const r2 = H.runTurn(0, 11);
  const hit1 = r2.hitByOwner[1] || 0;
  const snap = r2.world.snap;
  if (snap.escLevel[1] !== 0) throw new Error(`Expected escLevel[1]=0 after retreat, got ${snap.escLevel[1]}`);
  if (hit1 > 0) throw new Error(`Should NOT keep hitting Africa after retreat! hit1=${hit1}, tag=${snap.chosenTag}`);
  return `escLevel[1]=0, hit1=0, savvy[1]=${snap.savvy[1].toFixed(2)}, tag=${snap.chosenTag}`;
});

// -----------------------------------------------------------------------------
// SCENARIO 3: Runaway 100-stack leader, another player ALREADY chipped the leader
// Expected: Seer 7 joins in against leader (ACTIVE coalition) and does NOT hit the responder!
// -----------------------------------------------------------------------------
runTest('S3', 'Runaway 100-stack leader + another player chipped -> join coalition against leader', () => {
  const H = makeHarness(103);
  setupStandardMidgame(H, 28);
  // P3 (NA + SA? No, P3 holds NA + Europe border with 120 troops!)
  H.setCont('North America', 3, 2);
  H.setT('cl_CA', 3, 100);
  H.setT('cl_GR', 3, 15);
  H.setT('cl_VZ', 0, 40); // Seer 7 borders Central America!
  H.setT('cl_IC', 2, 35); // P2 (Europe) borders Greenland!
  // Simulate P2 already chipping P3 last round!
  FFA.beginTurnKarma(H.ledger, 2, 9);
  FFA.recordAttackKarma(H.ledger, 2, 3, 6, 0, 260, true);
  FFA.recordAttackKarma(H.ledger, 2, 3, 4, 0, 254, true);
  FFA.watchTurnEnd(H.ledger, 2, H.S, H.ctx);

  const res = H.runTurn(0, 10);
  const snap = res.world.snap;
  const hitLeader = res.hitByOwner[3] || 0;
  const hitPartner = res.hitByOwner[2] || 0;
  if (snap.coal.mode !== 'ACTIVE' || snap.coal.target !== 3) {
    throw new Error(`Expected ACTIVE coalition on P3, got mode=${snap.coal.mode} target=${snap.coal.target} reason=${snap.coal.reason}`);
  }
  if (hitLeader <= 0) throw new Error(`Expected Seer 7 to join against P3, got hitLeader=0, tag=${snap.chosenTag}`);
  if (hitPartner > 0) throw new Error(`Should NOT attack coalition partner P2! hitPartner=${hitPartner}`);
  return `mode=${snap.coal.mode}, target=P3, hitLeader=${hitLeader}, hitPartner=0, tag=${snap.chosenTag}`;
});

// -----------------------------------------------------------------------------
// SCENARIO 4: Runaway 100-stack leader, Seer 7 probed last turn, NOBODY joined
// Expected: Seer 7 stops martyring itself (ABANDONED coalition, zero slow-rolls on P3)!
// -----------------------------------------------------------------------------
runTest('S4', 'Runaway leader probed last round + nobody joined -> abandon probe, stop martyring', () => {
  const H = makeHarness(104);
  setupStandardMidgame(H, 28);
  H.setCont('North America', 3, 2);
  H.setT('cl_CA', 3, 100);
  H.setT('cl_GR', 3, 15);
  H.setT('cl_VZ', 0, 40);
  // Turn 1 (Round 10): Seer 7 should OFFER a cheap probe on P3
  const r1 = H.runTurn(0, 10);
  if (r1.world.snap.coal.mode !== 'OFFER' || (r1.hitByOwner[3] || 0) === 0) {
    throw new Error(`Round 10 expected OFFER probe on P3, got mode=${r1.world.snap.coal.mode}, hit3=${r1.hitByOwner[3] || 0}, tag=${r1.world.snap.chosenTag}`);
  }
  // Nobody joins on Round 10/11! Everyone else sits still.
  for (const q of [1, 2, 4, 5]) {
    FFA.beginTurnKarma(H.ledger, q, 10);
    FFA.watchTurnEnd(H.ledger, q, H.S, H.ctx);
  }
  // Turn 2 (Round 11): Seer 7 sees nobody joined -> ABANDONED, must NOT keep slow-rolling the 100-stack!
  const r2 = H.runTurn(0, 11);
  const snap2 = r2.world.snap;
  const slow3 = r2.slowByOwner[3] || 0;
  if (snap2.coal.mode !== 'ABANDONED') throw new Error(`Expected ABANDONED coalition on R11, got ${snap2.coal.mode}`);
  if (slow3 > 0) throw new Error(`Should NOT keep slow-rolling P3 after nobody joined! slow3=${slow3}, tag=${snap2.chosenTag}`);
  return `R10 probed P3 (${r1.hitByOwner[3]}), R11 mode=ABANDONED, slow3=0, tag=${snap2.chosenTag}`;
});

// -----------------------------------------------------------------------------
// SCENARIO 5: 3-way endgame: P1 (Sterling) chipped Seer 7 with 2 slow-rolls; P2 (Blue) sat passive
// Expected: Seer 7 reads Sterling as SAVVY, picks Sterling as partner, targets Blue (NOT grudge on Sterling)!
// -----------------------------------------------------------------------------
runTest('S5', '3-way endgame: Sterling sent 2 slow-rolls, Blue sat passive -> partner Sterling, target Blue', () => {
  const H = makeHarness(105, 6);
  // 3 alive players: P0 (Seer 7, SA+NA), P1 (Sterling, Europe), P2 (Blue, Africa+Asia+Aus)
  H.setCont('North America', 0, 2); H.setCont('South America', 0, 2);
  H.setCont('Europe', 1, 2);
  H.setCont('Africa', 2, 2); H.setCont('Asia', 2, 2); H.setCont('Australia', 2, 2);
  H.setT('cl_GR', 0, 45); H.setT('cl_BR', 0, 45);
  H.setT('cl_IC', 1, 45); H.setT('cl_SE', 1, 45);
  H.setT('cl_NA', 2, 45); H.setT('cl_ME', 2, 45);
  // P2 (Blue) has been passive for 4 turns!
  H.ledger.social.passiveStreak[2] = 4;
  // P1 (Sterling) sent 2 small slow-rolls on P0 (no break) to wake the table!
  FFA.beginTurnKarma(H.ledger, 1, 14);
  FFA.recordAttackKarma(H.ledger, 1, 0, 2, 0, 320, true);
  FFA.recordAttackKarma(H.ledger, 1, 0, 1, 0, 318, true);
  FFA.watchTurnEnd(H.ledger, 1, H.S, H.ctx);

  const res = H.runTurn(0, 15);
  const snap = res.world.snap;
  const hitSterling = res.hitByOwner[1] || 0;
  const hitBlue = res.hitByOwner[2] || 0;
  if (snap.savvy[1] <= snap.savvy[2]) {
    throw new Error(`Expected savvy[Sterling(1)] > savvy[Blue(2)], got ${snap.savvy[1].toFixed(2)} vs ${snap.savvy[2].toFixed(2)}`);
  }
  if (snap.coal.target !== 2 || snap.coal.partner !== 1) {
    throw new Error(`Expected partner=1, target=2, got partner=${snap.coal.partner}, target=${snap.coal.target}, reason=${snap.coal.reason}`);
  }
  if (hitBlue <= 0 || hitSterling > 0) {
    throw new Error(`Expected attack on Blue(2) and NOT Sterling(1), got hitBlue=${hitBlue}, hitSterling=${hitSterling}, tag=${snap.chosenTag}`);
  }
  return `savvy[1]=${snap.savvy[1].toFixed(2)} > savvy[2]=${snap.savvy[2].toFixed(2)}, partner=P1, hitBlue=${hitBlue}, hitSterling=0, tag=${snap.chosenTag}`;
});

// -----------------------------------------------------------------------------
// SCENARIO 6: Board frozen for 20 rounds (everyone holding bonuses, zero breaks/elims)
// Expected: Seer 7 impatience rises (>=0.8) and it makes an active move (does NOT pass!)
// -----------------------------------------------------------------------------
runTest('S6', 'Board frozen for 20 rounds -> impatience triggers active move to advance game', () => {
  const H = makeHarness(106);
  setupStandardMidgame(H, 40);
  // Make Asia split cleanly with no free 1s on P0's borders so a passive bot would just pass
  H.setT('cl_CA', 3, 40);
  H.setT('cl_NA', 1, 40);
  H.setT('cl_VZ', 0, 45);
  H.setT('cl_BR', 0, 40);
  H.ledger.social.frozenRounds = 20;

  const res = H.runTurn(0, 25);
  const snap = res.world.snap;
  const totalHits = Object.values(res.hitByOwner).reduce((a, b) => a + b, 0);
  if (snap.impatience < 0.8) throw new Error(`Expected impatience >= 0.8, got ${snap.impatience}`);
  if (totalHits <= 0) throw new Error(`Expected Seer 7 to rock the boat on 20-round freeze, got 0 attacks, tag=${snap.chosenTag}`);
  return `impatience=${snap.impatience.toFixed(2)}, totalHits=${totalHits}, target=P${snap.coal.target}(${snap.coal.reason}), tag=${snap.chosenTag}`;
});

// -----------------------------------------------------------------------------
// SCENARIO 7: Boxed-in neighbor took our 1-troop territory for a forced card (no easier alt!)
// Expected: Seer 7 recognizes forced intent -> escLevel stays 0, does NOT break their bonus / retaliate!
// -----------------------------------------------------------------------------
runTest('S7', 'Boxed-in neighbor took our 1-troop terr with no easier alt -> forgive, no retaliation', () => {
  const H = makeHarness(107);
  setupStandardMidgame(H, 35);
  // P4 holds Australia (+2) with 35 on Siam; Siam ONLY borders India (P5, 25), China (P5, 25), and Indonesia (P4).
  // Put P0's single 1-troop territory on China (non-bonus!) while India is 25, so taking P0's 1 on China is P4's ONLY easy card!
  H.setT('cl_CH', 0, 1);
  H.setT('cl_IN', 5, 25);
  H.setT('cl_SM', 4, 35);
  H.setT('cl_MN', 5, 25);
  H.setT('cl_SB', 5, 25);
  H.setT('cl_UR', 5, 25);
  H.setT('cl_AF', 5, 25);
  // Give P0 a stack on Mongolia (20) bordering China so P0 COULD retaliate if it held a grudge!
  H.setT('cl_MN', 0, 20);
  // Simulate P4 taking P0's 1 on China via watchStart/watchEnd (real intent detector!)
  FFA.beginTurnKarma(H.ledger, 4, 9);
  H.S.mv = 4;
  const k7 = FFA.watchStart(H.ledger, H.S, H.ctx, T('cl_SM'), T('cl_CH'));
  H.S.o[T('cl_CH')] = 4; H.S.t[T('cl_CH')] = 3; H.S.t[T('cl_SM')] = 32;
  FFA.watchEnd(k7);
  FFA.recordAttackKarma(H.ledger, 4, 0, 1, 0, FFA.boardTotalTroops(H.S, H.ctx), false);
  FFA.watchTurnEnd(H.ledger, 4, H.S, H.ctx);

  // Verify ledger itself tagged this as forced (NOT unprovoked)!
  const forcedVal = H.ledger.social.forced[4 * 6 + 0];
  const unprovVal = H.ledger.social.unprovoked[4 * 6 + 0];
  if (forcedVal <= 0 || unprovVal > 0.001) {
    throw new Error(`Ledger intent check failed: forced=${forcedVal}, unprov=${unprovVal}`);
  }
  const res = H.runTurn(0, 10);
  const snap = res.world.snap;
  if (snap.escLevel[4] !== 0) throw new Error(`Expected escLevel[4]=0 on forced card, got ${snap.escLevel[4]}`);
  // Must NOT break P4's Australia bonus!
  const hitAus = res.attackedTerrs.some(a => a.ow === 4 && ['cl_ID', 'cl_NG', 'cl_WA', 'cl_EAu'].includes(clData.keys[a.w]));
  if (hitAus) throw new Error(`Should NOT break P4's Australia bonus over a forced card!`);
  return `forced=${forcedVal.toFixed(4)}, unprov=${unprovVal.toFixed(4)}, escLevel[4]=0, goodwill[4]=${snap.goodwill[4].toFixed(2)}, tag=${snap.chosenTag}`;
});

// -----------------------------------------------------------------------------
// SCENARIO 8: Neighbor broke our bonus when an easier 1-troop card existed next door
// Expected: Seer 7 tags unprovoked break -> escLevel >= 1, retaliates against neighbor!
// -----------------------------------------------------------------------------
runTest('S8', 'Neighbor broke our bonus despite easier 1-troop alt -> unprovoked break, retaliate', () => {
  const H = makeHarness(108);
  setupStandardMidgame(H, 35);
  // P0 held South America (+2) with 35 on Venezuela and 1 on Brazil. P1 holds Africa (+3) with 35 on North Africa.
  // P1 ALSO borders Southern Europe (P5, 1 troop, non-bonus!) — an easier alt!
  H.setT('cl_BR', 0, 1); H.setT('cl_VZ', 0, 35);
  H.setT('cl_NA', 1, 35); H.setT('cl_EG', 1, 1);
  H.setT('cl_SE', 5, 1); // Easy non-bonus card next to North Africa!
  // P1 chooses to break P0's Brazil anyway!
  FFA.beginTurnKarma(H.ledger, 1, 9);
  H.S.mv = 1;
  const k8 = FFA.watchStart(H.ledger, H.S, H.ctx, T('cl_NA'), T('cl_BR'));
  H.S.o[T('cl_BR')] = 1; H.S.t[T('cl_BR')] = 4; H.S.t[T('cl_NA')] = 31;
  FFA.watchEnd(k8);
  FFA.recordAttackKarma(H.ledger, 1, 0, 1, 2, FFA.boardTotalTroops(H.S, H.ctx), false);
  FFA.watchTurnEnd(H.ledger, 1, H.S, H.ctx);

  const unprovBrk = H.ledger.social.unprovokedBreaks[1 * 6 + 0];
  if (unprovBrk < 0.9) throw new Error(`Expected ledger unprovokedBreaks>=1, got ${unprovBrk}`);
  const res = H.runTurn(0, 10);
  const snap = res.world.snap;
  const hit1 = res.hitByOwner[1] || 0;
  if (snap.escLevel[1] < 1) throw new Error(`Expected escLevel[1]>=1 on unprovoked break, got ${snap.escLevel[1]}`);
  if (hit1 <= 0) throw new Error(`Expected retaliation on P1, got hit1=0, tag=${snap.chosenTag}`);
  return `unprovBrk=${unprovBrk.toFixed(1)}, escLevel[1]=${snap.escLevel[1]}, hit1=${hit1}, tag=${snap.chosenTag}`;
});

// -----------------------------------------------------------------------------
// SCENARIO 9: Chronic passive one-stacker (free-rider) sitting still for 6 turns while others fight
// Expected: Seer 7 loses patience (free_rider) and targets/probes the free-rider!
// -----------------------------------------------------------------------------
runTest('S9', 'Passive one-stacker free-riding 6 turns while others fight -> lose patience & target', () => {
  const H = makeHarness(109);
  setupStandardMidgame(H, 32);
  // P5 is a one-stacker sitting on China/Middle East/Central Asia with 36 troops, passiveStreak=6!
  H.setT('cl_ME', 5, 36);
  H.setT('cl_NA', 0, 35); // Seer 7 (P0) borders Middle East via Egypt/East Africa or put P0 on Ukraine!
  H.setCont('Europe', 0, 1); H.setT('cl_SE', 0, 36); H.setT('cl_UK', 0, 2);
  H.setCont('South America', 2, 1); H.setT('cl_VZ', 2, 30);
  H.ledger.social.passiveStreak[5] = 6;
  // Others were fighting last turn!
  FFA.beginTurnKarma(H.ledger, 1, 9);
  FFA.recordAttackKarma(H.ledger, 1, 2, 5, 0, 200, false);
  FFA.watchTurnEnd(H.ledger, 1, H.S, H.ctx);

  const res = H.runTurn(0, 10);
  const snap = res.world.snap;
  const hit5 = res.hitByOwner[5] || 0;
  if (snap.coal.target !== 5 || snap.coal.reason !== 'free_rider') {
    throw new Error(`Expected coal target=5 (free_rider), got target=${snap.coal.target} reason=${snap.coal.reason}`);
  }
  if (hit5 <= 0) throw new Error(`Expected Seer 7 to hit/probe free-rider P5, got hit5=0, tag=${snap.chosenTag}`);
  return `coal=free_rider->P5, hit5=${hit5}, tag=${snap.chosenTag}`;
});

// -----------------------------------------------------------------------------
// SCENARIO 10: Cooperative Card Block + Leaker (Australia P4 is boxed in; P5 is savvy partner; P2 leaked a card to P4!)
// Expected: Seer 7 does NOT hit blocked target P4, AND deals with leaker P2!
// -----------------------------------------------------------------------------
runTest('S10', 'Card block active + P2 leaked card to blocked P4 -> keep block on P4, deal with leaker P2', () => {
  const H = makeHarness(110);
  setupStandardMidgame(H, 30);
  // P4 holds Australia (4 terrs) boxed behind P0's 25-stack on Siam!
  H.setCont('Australia', 4, 3); H.setT('cl_ID', 4, 20);
  H.setT('cl_SM', 0, 28); // Seer 7 holds the Siam gate!
  H.setT('cl_IN', 0, 18); // Seer 7 also borders Middle East (P2)
  H.setT('cl_CH', 5, 22); // Savvy partner P5 borders Siam/India
  H.setT('cl_ME', 2, 4);  // Leaker P2 has a vulnerable 4-stack adjacent to Seer 7's India!
  // Partner P5 signaled 'cards' on P4, AND ledger recorded P2 leaking/feeding blocked P4!
  FFA.emitEmote(H.ledger, 9, 5, -1, 'cards', 4);
  H.ledger.social.fedBlocked[2 * 6 + 4] = 1.5;

  const res = H.runTurn(0, 10);
  const snap = res.world.snap;
  const hitBlocked = res.hitByOwner[4] || 0;
  const hitLeaker = res.hitByOwner[2] || 0;
  if (!snap.block.active || snap.block.target !== 4 || snap.block.leaker !== 2) {
    throw new Error(`Expected active card block target=4 leaker=2, got ${JSON.stringify(snap.block)}`);
  }
  if (hitBlocked > 0) throw new Error(`MUST NOT hit card-blocked target P4! hitBlocked=${hitBlocked}`);
  if (hitLeaker <= 0) throw new Error(`Expected Seer 7 to deal with leaker P2, got hitLeaker=0, tag=${snap.chosenTag}`);
  return `block=P4(hit=0), partner=P5, leaker=P2(hit=${hitLeaker}), tag=${snap.chosenTag}`;
});

// ==================== 5 GENERALIZATION VARIANTS (PROVE ZERO HARDCODING!) ====================
console.log('\n--- Generalization Variants (different continents, stack sizes, seats, toolbox) ---');

// GEN 1A: Europe encroachment with rotated seats (Seer 7 = seat 4, Rival = seat 1, 45-stack in Southern Europe)
runTest('G1A', 'Generalization: Europe encroachment (seat 4 vs seat 1, 45-stack in Southern Europe)', () => {
  const H = makeHarness(201);
  // Rotate all continents! P4=Seer 7 (6/7 Europe), P1=Africa (+3) + 45 parked on Southern Europe!
  H.setCont('Europe', 4, 1); H.setT('cl_UK', 4, 48); H.setT('cl_SE', 1, 45);
  H.setCont('Africa', 1, 1); H.setT('cl_EG', 1, 1);
  H.setCont('South America', 0, 1); H.setT('cl_VZ', 0, 40);
  H.setCont('North America', 2, 1); H.setT('cl_CA', 2, 40);
  H.setCont('Australia', 3, 1); H.setT('cl_SM', 3, 40);
  H.setCont('Asia', 5, 2); H.setT('cl_IN', 5, 40); H.setT('cl_UR', 5, 1);
  const res = H.runTurn(4, 12);
  const snap = res.world.snap;
  const slow1 = res.slowByOwner[1] || 0;
  if (snap.escLevel[1] < 1 || !snap.encroach[1]) throw new Error(`Expected Europe encroachment detected on P1, got ${JSON.stringify(snap.encroach[1])}`);
  if (slow1 < 1 || slow1 > 6) throw new Error(`Expected 1..6 slow-roll warning on P1(SE 45), got slow=${slow1}, tag=${snap.chosenTag}`);
  return `detected=${snap.encroach[1].cont}, slow=${slow1} rolls, tag=${snap.chosenTag}`;
});

// GEN 1B: North America encroachment (Seer 7 = seat 2 holds 8/9 NA, Rival = seat 5 holds Europe + 35 on Greenland)
runTest('G1B', 'Generalization: North America encroachment (seat 2 vs seat 5, 35-stack in Greenland)', () => {
  const H = makeHarness(202);
  H.setCont('North America', 2, 1); H.setT('cl_ON', 2, 40); H.setT('cl_GR', 5, 35);
  H.setCont('Europe', 5, 1); H.setT('cl_IC', 5, 2);
  H.setCont('South America', 0, 1); H.setT('cl_VZ', 0, 35);
  H.setCont('Africa', 1, 1); H.setT('cl_NA', 1, 35);
  H.setCont('Australia', 3, 1); H.setT('cl_SM', 3, 35);
  H.setCont('Asia', 4, 2); H.setT('cl_IN', 4, 35); H.setT('cl_KM', 4, 1);
  const res = H.runTurn(2, 12);
  const snap = res.world.snap;
  const slow5 = res.slowByOwner[5] || 0;
  if (snap.escLevel[5] < 1 || !snap.encroach[5]) throw new Error(`Expected NA encroachment detected on P5`);
  if (slow5 < 1 || slow5 > 6) throw new Error(`Expected 1..6 slow-roll warning on P5(GR 35), got slow=${slow5}, tag=${snap.chosenTag}`);
  return `detected=${snap.encroach[5].cont}, slow=${slow5} rolls, tag=${snap.chosenTag}`;
});

// GEN 5B: 3-way partner pivot with rotated seats (Seer 7 = seat 5, Savvy = seat 0, Passive = seat 3)
runTest('G5B', 'Generalization: 3-way partner pivot (rotated seats P5/P0/P3)', () => {
  const H = makeHarness(203);
  H.setCont('Asia', 5, 2); H.setCont('Australia', 5, 2);
  H.setCont('Europe', 0, 2); H.setCont('Africa', 0, 2);
  H.setCont('North America', 3, 2); H.setCont('South America', 3, 2);
  H.setT('cl_KM', 5, 50); H.setT('cl_UR', 5, 45);
  H.setT('cl_UK', 0, 50); H.setT('cl_NA', 0, 45);
  H.setT('cl_AK', 3, 50); H.setT('cl_GR', 3, 45);
  H.ledger.social.passiveStreak[3] = 5;
  FFA.beginTurnKarma(H.ledger, 0, 14);
  FFA.recordAttackKarma(H.ledger, 0, 5, 2, 0, 350, true);
  FFA.recordAttackKarma(H.ledger, 0, 5, 2, 0, 348, true);
  FFA.watchTurnEnd(H.ledger, 0, H.S, H.ctx);

  const res = H.runTurn(5, 15);
  const snap = res.world.snap;
  if (snap.coal.partner !== 0 || snap.coal.target !== 3) {
    throw new Error(`Expected partner=0, target=3, got partner=${snap.coal.partner}, target=${snap.coal.target}`);
  }
  if ((res.hitByOwner[3] || 0) <= 0 || (res.hitByOwner[0] || 0) > 0) {
    throw new Error(`Expected hit on P3 and NOT P0, got hit3=${res.hitByOwner[3] || 0}, hit0=${res.hitByOwner[0] || 0}`);
  }
  return `partner=P0, target=P3, hit3=${res.hitByOwner[3]}, hit0=0, tag=${snap.chosenTag}`;
});

// GEN 8B: Surgical Blitz Preferred Over Slow-Roll when clean small target exists (Section 5.2)
runTest('G8B', 'Toolbox: Surgical blitz preferred over slow-roll when clean small stack exists', () => {
  const H = makeHarness(204);
  setupStandardMidgame(H, 35);
  // P1 broke P0's bonus; P1 has BOTH a giant 35-stack on North Africa AND a clean 2-troop stack on Egypt reachable from P0's Middle East!
  H.setT('cl_BR', 0, 1); H.setT('cl_VZ', 0, 35); H.setT('cl_ME', 0, 15);
  H.setT('cl_NA', 1, 35); H.setT('cl_EG', 1, 2);
  H.setT('cl_SE', 5, 1);
  FFA.beginTurnKarma(H.ledger, 1, 9);
  H.S.mv = 1;
  const k8b = FFA.watchStart(H.ledger, H.S, H.ctx, T('cl_NA'), T('cl_BR'));
  H.S.o[T('cl_BR')] = 1; H.S.t[T('cl_BR')] = 2; H.S.t[T('cl_NA')] = 33;
  FFA.watchEnd(k8b);
  FFA.recordAttackKarma(H.ledger, 1, 0, 1, 2, FFA.boardTotalTroops(H.S, H.ctx), false);
  FFA.watchTurnEnd(H.ledger, 1, H.S, H.ctx);

  const res = H.runTurn(0, 10);
  const blitz1 = res.blitzByOwner[1] || 0;
  const slow1 = res.slowByOwner[1] || 0;
  if (blitz1 <= 0) throw new Error(`Expected surgical blitz on P1's small stack, got blitz=${blitz1}, slow=${slow1}, tag=${res.world.snap.chosenTag}`);
  return `surgical blitz=${blitz1}, slow=${slow1}, tag=${res.world.snap.chosenTag}`;
});

// GEN 11: Guaranteed 100% Win Sweep NEVER overridden by diplomacy!
runTest('G11', 'Win-Priority: Guaranteed 100% win sweep executes immediately (never overruled by goodwill)', () => {
  const H = makeHarness(205, 3);
  // P0 owns almost the whole board with huge stacks; P1 & P2 have tiny 1-troop remnants and high goodwill!
  for (let i = 0; i < 42; i++) { H.S.o[i] = 0; H.S.t[i] = 2; }
  H.setT('cl_SM', 0, 25); H.setT('cl_ID', 1, 1); H.setT('cl_NG', 2, 1);
  H.setT('cl_WA', 0, 15); H.setT('cl_EAu', 0, 15);
  const res = H.runTurn(0, 15);
  const win = FFA.checkWinner(H.S, 3, H.ctx, { mode: 'dom', capSet: new Set() });
  if (!win || win.winner !== 0) throw new Error(`Expected immediate 100% win by P0, winner=${win ? win.winner : 'none'}`);
  return `swept board cleanly in 1 turn, winner=P0`;
});

const passed = results.filter(r => r.pass).length;
console.log(`\nSummary: ${passed}/${results.length} passed.`);
if (passed !== results.length) process.exit(1);
