#!/usr/bin/env node
'use strict';

// Fast 5-Phase Action-Imitation Benchmark for Seer 6 against held-out Alpha 2 decisions (/tmp/a2_test.json)
// Usage: node tools/eval_seer6.js [/tmp/a2_test.json] [--errors]

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');
const ctxObj = {
  console, Math, Int8Array, Int16Array, Int32Array, Uint8Array, Float64Array, Float32Array,
  Set, Map, Array, Object, Number
};
vm.createContext(ctxObj);
vm.runInContext(fs.readFileSync(path.join(ROOT, 'js/engine.js'), 'utf8'), ctxObj, { filename: 'js/engine.js' });
ctxObj.BIG = vm.runInContext('BIG', ctxObj);

const FFA = require(path.join(ROOT, 'js/ffa.js'));
require(path.join(ROOT, 'js/bots.js'));
require(path.join(ROOT, 'js/finisher.js'));
const SEER6 = require(path.join(ROOT, 'js/seer6.js'));

const clData = JSON.parse(fs.readFileSync(path.join(ROOT, 'maps/cl.json'), 'utf8'));
ctxObj.registerMapData(clData);
vm.runInContext('KEYS = BIG.cl.keys; NT = KEYS.length;', ctxObj);
const ctx = ctxObj.bigCtx(ctxObj.BIG.cl, []);
ctx.baseAdj = ctx.adj.map(a => a.slice());

const rawBB = ctxObj.bbBattle;
let bbCalls = 0;
function safeBB(a, d, cap) {
  if (++bbCalls > 250000) { bbCalls = 0; vm.runInContext('BBC.clear();', ctxObj); }
  if (a > 160 || d > 160) {
    const sc = 160 / Math.max(a, d), sa = Math.max(1, Math.round(a * sc)), sd = Math.max(1, Math.round(d * sc));
    const r = rawBB(sa, sd, cap), w = new Float64Array(a + 1), l = new Float64Array(d + 1);
    for (let i = 1; i <= sa; i++) if (r.w[i]) w[Math.min(a, Math.max(1, Math.round(i / sc)))] += r.w[i];
    for (let j = 1; j <= sd; j++) if (r.l[j]) l[Math.min(d, Math.max(1, Math.round(j / sc)))] += r.l[j];
    return { w, l, p: r.p };
  }
  return rawBB(a, d, cap);
}

const chunk = (c, R) => Math.max(1, Math.min(R, Math.floor([1, 2, 3, R / 4, R / 2, 3 * R / 4, R][c] + 0.5)));
const moveAmt = (c, a, mn) => c < 5 ? mn + Math.round([0, .25, .5, .75, 1][c] * (a - mn)) : Math.max(mn, a - (c - 4));

const dataPath = process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : '/tmp/a2_test.json';
const showErrors = process.argv.includes('--errors');
const mIdx = process.argv.indexOf('--model');
if (mIdx >= 0 && process.argv[mIdx + 1]) {
  SEER6.loadModel(fs.readFileSync(process.argv[mIdx + 1], 'utf8').trim());
}
const samples = JSON.parse(fs.readFileSync(dataPath, 'utf8'));

function buildLedger(Lraw) {
  if (!Lraw) return null;
  const n = 6;
  return {
    n,
    perm: Float64Array.from(Lraw.perm),
    recent: Float64Array.from(Lraw.recent),
    lastTurn: Float64Array.from(Lraw.lastTurn),
    recentBreaks: Float64Array.from(Lraw.recentBreaks),
    recentSlow: Float64Array.from(Lraw.recentSlow),
    seen: Lraw.sty ? {
      sty: Float64Array.from(Lraw.sty),
      hit: Float64Array.from(Lraw.hit),
      brk: Float64Array.from(Lraw.brk)
    } : null
  };
}

const m = {
  tradeN: 0, tradeHit: 0,
  depN: 0, depTerrHit: 0, depExactHit: 0,
  atkN: 0, atkModeHit: 0, atkExactHit: 0, atkBothAct: 0, atkTargetHit: 0,
  atkConf: [[0,0,0],[0,0,0],[0,0,0]], // [trueMode][predMode]: 0=STOP, 1=BLITZ, 2=SLOW
  movN: 0, movExactHit: 0, movCloseHit: 0,
  fortN: 0, fortModeHit: 0, fortTerrHit: 0, fortExactHit: 0,
  fortConf: [[0,0],[0,0]]
};

const deps = { bbBattle: safeBB, isCap: () => false };
const t0 = performance.now();

for (const s of samples) {
  const S = { o: Int8Array.from(s.o), t: Int16Array.from(s.t), c: Int8Array.from(s.c), k: s.k, cap: s.cap, mv: s.p };
  const hands = s.cardsAll.map((cnt, q) => q === s.p ? s.hand.map(([t, sym]) => ({ t, s: sym })) : new Array(cnt).fill({ t: -1, s: 0 }));
  const opts = {
    nPlayers: 6, mode: 'dom', cards: 'fixed', roundIdx: s.round,
    hands, ledger: buildLedger(s.L), capSet: null, stepInTurn: s.step
  };

  if (s.kind === 0) {
    m.tradeN++;
    const pred = SEER6.decideTrade(S, s.p, s.x.R, ctx, opts, deps);
    if (pred === s.act[0]) m.tradeHit++;
  } else if (s.kind === 1) {
    m.depN++;
    const [pi, pc] = SEER6.decideDeploy(S, s.p, s.x.R, ctx, opts, deps);
    if (pi === s.act[0]) m.depTerrHit++;
    if (pi === s.act[0] && chunk(pc, s.x.R) === chunk(s.act[1], s.x.R)) m.depExactHit++;
  } else if (s.kind === 2) {
    m.atkN++;
    const [pf, pw, po] = SEER6.decideAttack(S, s.p, ctx, opts, deps);
    const [tf, tw, to] = s.act;
    const tMode = tf < 0 ? 0 : (to === 1 ? 2 : 1);
    const pMode = pf < 0 ? 0 : (po === 1 ? 2 : 1);
    m.atkConf[tMode][pMode]++;
    if (tMode === pMode) m.atkModeHit++;
    if (tf === pf && tw === pw && (tf < 0 || to === po)) m.atkExactHit++;
    if (tf >= 0 && pf >= 0) {
      m.atkBothAct++;
      if (tf === pf && tw === pw && to === po) m.atkTargetHit++;
    }
  } else if (s.kind === 3) {
    m.movN++;
    const pc = SEER6.decideMoveIn(S, s.p, s.x.f, s.x.w, s.x.a, s.x.mn, ctx, opts, deps);
    const tc = s.act[0];
    const pm = moveAmt(pc, s.x.a, s.x.mn), tm = moveAmt(tc, s.x.a, s.x.mn);
    if (pm === tm) m.movExactHit++;
    if (Math.abs(pm - tm) <= Math.max(1, Math.round(0.15 * (s.x.a - s.x.mn)))) m.movCloseHit++;
  } else if (s.kind === 4) {
    m.fortN++;
    const [pf, pw, pc] = SEER6.decideFortify(S, s.p, ctx, opts, deps);
    const [tf, tw, tc] = s.act;
    const tM = tf < 0 ? 0 : 1, pM = pf < 0 ? 0 : 1;
    m.fortConf[tM][pM]++;
    if (tM === pM) m.fortModeHit++;
    if (tf === pf && tw === pw) m.fortTerrHit++;
    if (tf === pf && tw === pw && (tf < 0 || chunk(pc, S.t[tf] - 1) === chunk(tc, S.t[tf] - 1))) m.fortExactHit++;
  }
}

const msTotal = performance.now() - t0;
const pct = (a, b) => (b ? (100 * a / b).toFixed(1) : '0.0').padStart(5) + '%';
const pTrade = m.tradeHit / Math.max(1, m.tradeN);
const pDep = m.depExactHit / Math.max(1, m.depN);
const pAtk = m.atkExactHit / Math.max(1, m.atkN);
const pMov = m.movExactHit / Math.max(1, m.movN);
const pFort = m.fortExactHit / Math.max(1, m.fortN);
const macro = 100 * (pTrade + pDep + pAtk + pMov + pFort) / 5;
const micro = 100 * (m.tradeHit + m.depExactHit + m.atkExactHit + m.movExactHit + m.fortExactHit) / samples.length;

console.log(`Seer 6 Imitation Eval (${path.basename(dataPath)}, N=${samples.length}, ${msTotal.toFixed(0)}ms = ${(msTotal / samples.length).toFixed(3)}ms/dec)`);
console.log(`  1. TRADE   (n=${String(m.tradeN).padStart(4)}): Exact=${pct(m.tradeHit, m.tradeN)}`);
console.log(`  2. DEPLOY  (n=${String(m.depN).padStart(4)}): Exact=${pct(m.depExactHit, m.depN)} | Terr=${pct(m.depTerrHit, m.depN)}`);
console.log(`  3. ATTACK  (n=${String(m.atkN).padStart(4)}): Exact=${pct(m.atkExactHit, m.atkN)} | Mode3=${pct(m.atkModeHit, m.atkN)} | Target|Act=${pct(m.atkTargetHit, m.atkBothAct)} (bothAct=${m.atkBothAct})`);
console.log(`  4. MOVE-IN (n=${String(m.movN).padStart(4)}): Exact=${pct(m.movExactHit, m.movN)} | Close15%=${pct(m.movCloseHit, m.movN)}`);
console.log(`  5. FORTIFY (n=${String(m.fortN).padStart(4)}): Exact=${pct(m.fortExactHit, m.fortN)} | Skip/Act=${pct(m.fortModeHit, m.fortN)} | Pair=${pct(m.fortTerrHit, m.fortN)}`);
console.log(`  >>> OVERALL: Macro5=${macro.toFixed(2)}% | Micro=${micro.toFixed(2)}%`);

if (showErrors) {
  console.log('\n  Attack 3x3 Confusion [true \\ pred] (STOP, BLITZ, SLOW):');
  ['STOP ', 'BLITZ', 'SLOW '].forEach((lbl, i) => console.log(`    ${lbl}: ${m.atkConf[i].map(x => String(x).padStart(5)).join(' ')}`));
  console.log('  Fortify 2x2 Confusion [true \\ pred] (SKIP, FORT):');
  ['SKIP ', 'FORT '].forEach((lbl, i) => console.log(`    ${lbl}: ${m.fortConf[i].map(x => String(x).padStart(5)).join(' ')}`));
}
