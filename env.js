#!/usr/bin/env node
'use strict';
// FFA game host. Plays 6-player games with the sandbox's own rules and bots, and asks Python for the neural net's decisions.
//   node env.js serve <repo>                                    talks to Python over stdin/stdout (used by league.py)
//   node env.js gen <repo> <expert> <games> <seed> <out.bin>    records an expert's games as labelled decisions
//   node env.js meta <repo> <out.json>                          map, bonuses and battle odds for net.py
// Every record is REC int16s; the layout is in L below and in net.py. Keep the two in step.
const { surePlan, certain } = require('./finisher.js');
const fs = require('fs'), path = require('path'), vm = require('vm'), Module = require('module');
const [, , MODE, REPO_ARG, ...ARGS] = process.argv;
const REPO = path.resolve(REPO_ARG);
const MIN_IN = +(process.env.MIN_IN || 3);          // troops that must move into a capture (the human rule)
const NP = 6, MAXN = 42, REC = 880;
const L = { slot: 0, seat: 1, kind: 2, round: 3, R: 4, a: 5, mn: 6, f: 7, w: 8, cap: 9, k: 10, setv: 11, pol: 12,
  la: 13, lb: 14, lc: 15, game: 16, win: 17, force: 18, o: 24, t: 66, ht: 108, cards: 150, hand: 156, hit: 160, brk: 196, sty: 232,
  kp: 256, kr: 292, kl: 328, kb: 364, ks: 400,
  // Seer 7's book, kept the same way for the net's own seat. Per player: goodwill, do they get it, warning level, why, where they encroach, joined in, turns without an attack, turns without a card, share now minus 5 and 10 rounds ago
  gw: 440, sav: 446, esc: 452, why: 458, enc: 464, resp: 470, pas: 476, dry: 482, s5: 488, s10: 494,
  cm: 500, ct: 501, cr: 502, cp: 503, bt: 504, bp: 505, bl: 506, imp: 507, fro: 508, gate: 510,      // team-up: how, target, why, partner. Card block: target, partner, leaker. Impatience, frozen rounds, block gates
  un: 520, fo: 556, ub: 592, fe: 628, ef: 664, ew: 700, ea: 736, ec: 772, em: 808, lo: 844 };        // [from][to]: needless harm, forced harm, needless bonus breaks, fed a blocked player; emotes (friendly, warning, attack this one, block this one, take a card here); land swapped back and forth   // grudge record [from][to]: all game, recent, last turn, bonus breaks, slow rolls
const K = { trade: 0, deploy: 1, attack: 2, movein: 3, fortify: 4, end: 9 };

// ---------- load the sandbox ----------
const origJs = Module._extensions['.js'];
Module._extensions['.js'] = function (m, f) {
  if (path.basename(f) === 'seer7.js') {               // only to be able to put a seat's memory back after a what-if turn
    const s = fs.readFileSync(f, 'utf8'), n = s.replace(/return \{\s*DEFAULT_TEMPER,/, 'return { worldOf: (c, q) => { const b = WORLD_CACHE.get(c); return b && b[q]; }, DEFAULT_TEMPER,');
    if (n === s) throw new Error('seer7.js has changed: cannot reach its memory');
    return m._compile(n, f);
  }
  if (path.basename(f) === 'bots.js') {
    let s = fs.readFileSync(f, 'utf8');
    const n = s.replace(/const minIn = Math\.min\(S\.t\[w\], \d+\);/, `const minIn = Math.min(S.t[w], ${MIN_IN});`);
    if (!/const minIn = Math\.min\(S\.t\[w\], \d+\);/.test(s)) process.stderr.write('WARNING: move-in rule line not found in bots.js; check MIN_IN\n');
    return m._compile(n, f);
  }
  return origJs(m, f);
};
const C = { console, Math, Int8Array, Int16Array, Int32Array, Uint8Array, Float64Array, Float32Array, Set, Map, Array, Object, Number, Date };
vm.createContext(C);
vm.runInContext(fs.readFileSync(REPO + '/js/engine.js', 'utf8'), C, { filename: 'engine.js' });
C.BIG = vm.runInContext('BIG', C);
const MAPKEY = process.env.MAP || 'cl';
const mapData = JSON.parse(fs.readFileSync(`${REPO}/maps/${MAPKEY}.json`, 'utf8'));
C.registerMapData(mapData);
vm.runInContext(`KEYS=BIG[${JSON.stringify(MAPKEY)}].keys;NT=KEYS.length;`, C);
const FFA = require(REPO + '/js/ffa.js'), BOTS = require(REPO + '/js/bots.js');
for (const f of fs.readdirSync(REPO + '/js').filter(f => /^(seer|sparring|nemesis|pool).*\.js$/.test(f)).sort()) require(REPO + '/js/' + f);
// an unknown bot silently plays as Basic, so refuse to start unless every listed bot is really there
for (const b of JSON.parse(fs.readFileSync(REPO + '/bots.json')).bots) if (!/^alpha/.test(b.key) && (!FFA.BOTS[b.key] || FFA.BOTS[b.key].key !== b.key)) throw new Error('bot listed in bots.json but not loaded: ' + b.key);
// Seer 7 with different tempers: one personality, different fuse lengths. They know nothing about each other.
const S7 = require(REPO + '/js/seer7.js'), TEMPERS = JSON.parse(fs.readFileSync(path.join(__dirname, 'tempers.json')));
for (const k in TEMPERS) S7.makeTemper(k, k, k, TEMPERS[k]);
const BOOK = S7.buildSeer7Config({});                  // the book and the emotes for the net's own seats: the same code Seer 7 uses, fed with the net's real moves
const REASON = { runaway_leader: 1, three_way_partner: 2, free_rider: 3, advance_game: 4 }, CMODE = { OFFER: 1, ACTIVE: 2, ABANDONED: 3 }, WHY = { encroach: 1, break: 2, hit: 3, retal: 3 };
const newCtx = () => { const c = C.bigCtx(C.BIG[MAPKEY], []); c.baseAdj = c.adj.map(a => a.slice()); return c; };
const N = newCtx().adj.length;
if (N > MAXN) throw new Error('map too big for the record layout');

// Every battle up to 160 against 160, worked out once at the start, each from the smaller ones after one roll. Before, each was rebuilt from scratch.
if (process.env.FAST_ODDS !== '0') vm.runInContext(`(() => {
  const M = 160, at = Array.from({ length: M + 1 }, () => new Array(M + 1));
  for (let A = 1; A <= M; A++) for (let D = 1; D <= M; D++) {
    const w = new Float64Array(A + 1), l = new Float64Array(D + 1);
    for (const [i, j, q] of RP_OF(Math.min(3, A), Math.min(2, D))) {
      const a = A - i, d = D - j;
      if (a <= 0) l[d] += q; else if (d <= 0) w[a] += q;
      else { const x = at[a][d], u = x.w, v = x.l; for (let k = 1; k <= a; k++) w[k] += q * u[k]; for (let k = 1; k <= d; k++) l[k] += q * v[k]; }
    }
    at[A][D] = E.BC[A + ',' + D] = { w, l };
  }
})()`.replace('RP_OF(Math.min(3, A), Math.min(2, D))', 'STEPS[Math.min(3, A) + "," + Math.min(2, D)]').replace('const M = 160', 'const STEPS = ' + JSON.stringify(stepOdds()) + ', M = 160'), C);
function stepOdds() {                                  // read the engine's own one-roll odds off battles of 1-3 against 1-2 dice
  const out = {}, dice = (n, f) => { const r = []; for (let c = 0; c < 6 ** n; c++) { let x = c, v = []; for (let k = 0; k < n; k++) { v.push(x % 6); x = Math.floor(x / 6); } f(v.sort((p, q) => q - p)); } };
  for (let r = 1; r <= 3; r++) for (let s = 1; s <= 2; s++) { const m = {}; dice(r, a => dice(s, d => { let la = 0, ld = 0; for (let k = 0; k < Math.min(r, s); k++) a[k] > d[k] ? ld++ : la++; m[la + ',' + ld] = (m[la + ',' + ld] || 0) + 1; })); out[r + ',' + s] = Object.entries(m).map(([k, n]) => [...k.split(',').map(Number), n / 6 ** (r + s)]); }
  return out;
}
function bb(a, d, cap) {
  if (a <= 160 && d <= 160) return C.bbBattle(a, d, cap);
  const sc = 160 / Math.max(a, d), sa = Math.max(1, Math.round(a * sc)), sd = Math.max(1, Math.round(d * sc)), r = C.bbBattle(sa, sd, cap);
  const w = new Float64Array(a + 1), l = new Float64Array(d + 1);
  for (let i = 1; i <= sa; i++) if (r.w[i]) w[Math.min(a, Math.max(1, Math.round(i / sc)))] += r.w[i];
  for (let j = 1; j <= sd; j++) if (r.l[j]) l[Math.min(d, Math.max(1, Math.round(j / sc)))] += r.l[j];
  return { w, l, p: r.p };
}
function battle(S, f, w, rng) {                       // one Balanced Blitz battle, all of f's movable troops
  const a = S.t[f] - 1, d = S.t[w], r = bb(a, d, false); let u = rng();
  for (let i = a; i >= 1; i--) { u -= r.w[i] || 0; if (u <= 0) { S.o[w] = S.o[f]; S.t[w] = i; S.t[f] = 1; return true; } }
  for (let j = 1; j <= d; j++) { u -= r.l[j] || 0; if (u <= 0) { S.t[f] = 1; S.t[w] = j; return false; } }
  if (r.p >= 0.5) { S.o[w] = S.o[f]; S.t[w] = 1; S.t[f] = 1; return true; } S.t[f] = 1; S.t[w] = d; return false;
}
const mul = s => () => { s |= 0; s = s + 0x6D2B79F5 | 0; let t = Math.imul(s ^ s >>> 15, 1 | s); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };

// ---------- choices shared with net.py ----------
// deploy and fortify amounts: 1, 2, 3, a quarter, half, three quarters, all
const chunk = (c, R) => Math.max(1, Math.min(R, Math.floor([1, 2, 3, R / 4, R / 2, 3 * R / 4, R][c] + 0.5)));
const biggestChunk = (n, R) => { let b = 0, bv = 0; for (let c = 6; c >= 0; c--) { const v = chunk(c, R); if (v <= n && v > bv) { b = c; bv = v; } } return b; };
const nearestChunk = (n, R) => { let b = 6, bd = 1e9; for (let c = 6; c >= 0; c--) { const d = Math.abs(chunk(c, R) - n); if (d < bd) { bd = d; b = c; } } return b; };
// move-in: minimum, a quarter, half, three quarters, all, all but 1, all but 2
const moveAmt = (c, a, mn) => c < 5 ? mn + Math.round([0, .25, .5, .75, 1][c] * (a - mn)) : Math.max(mn, a - (c - 4));
const nearestMove = (n, a, mn) => { let b = 4, bd = 1e9; for (const c of [4, 0, 2, 5, 6, 1, 3]) { const d = Math.abs(moveAmt(c, a, mn) - n); if (d < bd) { bd = d; b = c; } } return b; };
// spend wild cards last when an equal set exists
function bestSet(hand, S, p, k) {
  let best = null, bs = -1e9;
  for (let a = 0; a < hand.length; a++) for (let b = a + 1; b < hand.length; b++) for (let c = b + 1; c < hand.length; c++) {
    const cs = [hand[a], hand[b], hand[c]]; if (!FFA.isSet(cs)) continue;
    const v = FFA.setValue(cs, 'fixed', k) + (FFA.bonusSpot(cs, S, p) >= 0 ? 2 : 0) - 2.6 * cs.filter(x => x.s === 3).length;
    if (v > bs) { bs = v; best = [a, b, c]; }
  }
  return best;
}
const setVal = (hand, S, p, k) => { const b = bestSet(hand, S, p, k); if (!b) return 0; const cs = b.map(i => hand[i]); return FFA.setValue(cs, 'fixed', k) + (FFA.bonusSpot(cs, S, p) >= 0 ? 2 : 0); };

// ---------- one game ----------
const heldBy = (S, ct) => { const o = S.o[ct.m[0]]; for (const i of ct.m) if (S.o[i] !== o) return -1; return o; };
const legalAttack = (S, p, ctx) => ctx.live.some(f => S.o[f] === p && S.t[f] >= 2 && ctx.adj[f].some(w => S.o[w] >= 0 && S.o[w] !== p));
const legalFort = (S, p, ctx) => ctx.live.some(f => S.o[f] === p && S.t[f] >= 2 && ctx.adj[f].some(w => S.o[w] === p));

class Game {
  constructor(job, slot, sink) {
    this.job = job; this.slot = slot; this.sink = sink; this.rng = mul(job.seed); this.ctx = newCtx();
    const st = job.start, rng = this.rng, ctx = this.ctx;
    this.S = { o: new Int8Array(N).fill(-1), t: new Int16Array(N), c: new Int8Array(NP), k: 0, cap: 0, mv: 0 };
    this.portals = FFA.initPortals(ctx, 'off', rng, null); this.alliances = FFA.makeAlliances(NP);
    this.hands = Array.from({ length: NP }, () => []); this.round = 0; this.first = 0;
    this.deck = ctx.live.map((t, n) => ({ t, s: n % 3 })); this.deck.push({ t: -1, s: 3 }, { t: -1, s: 3 }); this.disc = [];
    if (st) {
      this.S.o.set(st.o); this.S.t.set(st.t); this.S.k = st.k; this.round = st.round; this.first = st.p; this.hands = st.hands.map(h => h.map(c => ({ t: c.t, s: c.s })));
      this.hands.forEach((h, q) => { this.S.c[q] = h.length; for (const c of h) { const j = this.deck.findIndex(x => x.t === c.t && x.s === c.s); if (j >= 0) this.deck.splice(j, 1); } });
    } else FFA.autoSetup(this.S, NP, ctx, mapData.start, rng);
    this.startRound = this.round; this.shuffle(this.deck);
    this.loop = new Float64Array(36); this.took = {}; this.dry = new Int16Array(NP); this.past = []; this.tl = new Float64Array(48); this.owed = Array.from({ length: NP }, () => new Set()); this.rolls = 0; this.forced = 0; this.broken = 0;
    this.ledger = FFA.createLedger(NP); this.out = []; this.elim = []; this.errors = 0;
    for (let q = 0; q < NP; q++) if (!FFA.isAlive(this.S, q, ctx)) this.elim.push(q);
  }
  shuffle(a) { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(this.rng() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } }
  draw(p) { if (!this.deck.length) { this.deck = this.disc; this.disc = []; this.shuffle(this.deck); } if (this.deck.length) { this.hands[p].push(this.deck.pop()); this.S.c[p] = this.hands[p].length; } }
  // past: the running records (who hit whom, grudges) as they stood at the moment of the decision. Never what came after it, or the answer leaks into the question.
  record(kind, p, S, hands, x, past) {                // x: {R,a,mn,f,w,pol,label:[a,b,c]}
    const { ledger: G, loop } = past || this, { hit, brk, sty } = G.seen;
    const r = new Int16Array(REC); r[L.slot] = this.slot; r[L.seat] = p; r[L.kind] = kind; r[L.round] = this.round; r[L.R] = x.R || 0; r[L.a] = x.a || 0; r[L.mn] = x.mn || 0;
    r[L.f] = x.f === undefined ? -1 : x.f; r[L.w] = x.w === undefined ? -1 : x.w; r[L.cap] = S.cap; r[L.k] = S.k; r[L.setv] = setVal(hands[p], S, p, S.k); r[L.pol] = x.pol || 0;
    const lb = x.label || [-9, -9, -9]; r[L.la] = lb[0]; r[L.lb] = lb[1] === undefined ? -9 : lb[1]; r[L.lc] = lb[2] === undefined ? -9 : lb[2]; r[L.game] = this.job.id & 32767; r[L.win] = -9;
    for (let i = 0; i < MAXN; i++) { r[L.o + i] = i < N ? S.o[i] : -1; r[L.t + i] = i < N ? S.t[i] : 0; }
    for (const c of hands[p]) { if (c.t >= 0) r[L.ht + c.t] = 1; r[L.hand + c.s]++; }
    for (let q = 0; q < NP; q++) r[L.cards + q] = hands[q].length;
    for (let i = 0; i < 36; i++) { r[L.hit + i] = Math.min(30000, Math.round(hit[i] * 10)); r[L.brk + i] = Math.min(30000, Math.round(brk[i] * 10)); }
    const cl = v => Math.min(30000, Math.round(v));
    for (let i = 0; i < 36; i++) { r[L.kp + i] = cl(G.perm[i] * 2000); r[L.kr + i] = cl(G.recent[i] * 2000); r[L.kl + i] = cl(G.lastTurn[i] * 2000); r[L.kb + i] = cl(G.recentBreaks[i] * 100); r[L.ks + i] = cl(G.recentSlow[i] * 100); }
    for (let i = 0; i < 24; i++) r[L.sty + i] = Math.min(30000, Math.round(sty[i] * 100));
    const W = S7.getWorldSnapshot(this.ctx, p), w = W && W.snap && W.snap.round === this.round ? W.snap : null, sc = G.social;
    for (let q = 0; q < NP; q++) { r[L.enc + q] = -1; r[L.pas + q] = sc.passiveStreak[q]; r[L.dry + q] = this.dry[q]; r[L.s5 + q] = this.moved(q, 5); r[L.s10 + q] = this.moved(q, 10); }
    for (const k of ['ct', 'cp', 'bt', 'bp', 'bl']) r[L[k]] = -1; for (let i = 0; i < 8; i++) r[L.gate + i] = -1; r[L.fro] = sc.frozenRounds;
    if (w) {
      for (let q = 0; q < NP; q++) { r[L.gw + q] = Math.round(w.goodwill[q] * 1000); r[L.sav + q] = Math.round(w.savvy[q] * 1000); r[L.esc + q] = w.escLevel[q]; r[L.why + q] = w.escLevel[q] ? WHY[w.warnReason[q]] || 0 : 0; if (w.encroach[q]) r[L.enc + q] = w.encroach[q].spot; }
      const c = w.coal, b = w.block; r[L.imp] = Math.round(w.impatience * 1000);
      if (c && c.target >= 0) { r[L.cm] = CMODE[c.mode] || 0; r[L.ct] = c.target; r[L.cr] = REASON[c.reason] || 0; r[L.cp] = c.partner; for (const q of c.responders || []) r[L.resp + q] = 1; }
      if (b && b.active) { r[L.bt] = b.target; r[L.bp] = b.partner; r[L.bl] = b.leaker; (b.gates || []).slice(0, 8).forEach((g, i) => { r[L.gate + i] = g; }); }
    }
    for (let i = 0; i < 36; i++) { r[L.un + i] = cl(sc.unprovoked[i] * 2000); r[L.fo + i] = cl(sc.forced[i] * 2000); r[L.ub + i] = cl(sc.unprovokedBreaks[i] * 100); r[L.fe + i] = cl(sc.fedBlocked[i] * 100); r[L.lo + i] = cl(loop[i] * 100); }
    for (const e of FFA.recentEmotes(G, this.round, 3)) {     // a player's own emotes from this very turn are left out: they would give away what it is about to do
      if (e.from === p && e.round === this.round) continue; const to = e.to >= 0 ? [e.to] : [0, 1, 2, 3, 4, 5], a = e.from * NP;
      if (e.type === 'fist_bump' || e.type === 'thumbs_up') for (const q of to) r[L.ef + a + q] = 1;
      else if (e.type === 'attack_me') for (const q of to) r[L.em + a + q] = 1;
      else if (e.type === 'frown' || e.type === 'furious' || e.type === 'gg') for (const q of to) r[L.ew + a + q] = Math.max(r[L.ew + a + q], e.type === 'frown' ? 1 : e.type === 'furious' ? 2 : 3);
      else if (e.target >= 0 && (e.type === 'attack_target' || e.type === 'victory')) r[L.ea + a + e.target] = 1;
      else if (e.target >= 0 && e.type === 'cards') r[L.ec + a + e.target] = 1;
    }
    return r;
  }
  // is anyone getting anywhere? each player's share of the game now, against n rounds ago
  moved(q, n) { const h = this.past, a = h[h.length - 1], b = h[h.length - 1 - n]; return a && b ? Math.round((a[q] - b[q]) * 1000) : 0; }
  newRound() {
    const e = Array.from({ length: NP }, (_, q) => { let t = 0; for (const i of this.ctx.live) if (this.S.o[i] === q) t += this.S.t[i]; return t ? t + FFA.incomeN(this.S, q, this.ctx, null) + 2.5 * this.hands[q].length : 0; }), T = e.reduce((a, b) => a + b, 0);
    this.past.push(e.map(x => x / T)); for (let i = 0; i < 36; i++) this.loop[i] *= 0.85;
  }
  // how each seat behaves, counted the same way for every kind of player: turns, turns without an attack, needless bonus breaks made, suffered, answered next turn, turns begun holding a bonus, slow rolls, biggest stack's share
  tally(p, st, ub0) {
    const T = this.tl, a = p * 8, hit = new Set(st.hits.map(h => h[4])), ub = this.ledger.social.unprovokedBreaks; if (!st.hits.length) T[a + 1]++;
    for (const q of this.owed[p]) if (FFA.isAlive(this.S, q, this.ctx) || hit.has(q)) { T[a + 3]++; if (hit.has(q)) T[a + 4]++; } this.owed[p].clear();
    for (let q = 0; q < NP; q++) { const n = Math.round(ub[p * NP + q] - ub0[q]); if (n > 0) { T[a + 2] += n; this.owed[q].add(p); } }
    T[a + 6] += st.hits.filter(h => h[2] === 'SLOW').length; let big = 0, tot = 0; for (const i of this.ctx.live) if (this.S.o[i] === p) { tot += this.S.t[i]; big = Math.max(big, this.S.t[i]); } T[a + 7] += tot ? big / tot : 0;
  }
  // the same land going back and forth between the same two players
  swapped(p, d, u) { const k = this.took[u]; if (k && k[0] === d && k[1] === p && this.round - k[2] <= 8) { this.loop[p * NP + d]++; this.loop[d * NP + p]++; } this.took[u] = [p, d, this.round]; }
  deps(p, S, hands, live, st, hooks) {                // live=false: a private copy, so nothing leaks into the real game
    const g = this, ctx = this.ctx;
    return {
      bbBattle: bb, isCap: () => false, checkWin: () => FFA.checkWinner(S, NP, ctx, st.opts),
      attack(S1, f, w, rng) {
        const d = S1.o[w], k = FFA.watchStart(g.ledger, S1, ctx, f, w), won = battle(S1, f, w, rng); FFA.watchEnd(k);
        st.hits.push([f, w, true, 0, d]); if (won) g.swapped(p, d, w);
        if (hooks) { hooks.surv = won ? S1.t[w] : 0; hooks.ad = MIN_IN; }
        return won;
      },
      rollOnce(S1, f, w, cap, rng) {                    // one throw of the real dice (a slow roll)
        const d = S1.o[w], k = FFA.watchStart(g.ledger, S1, ctx, f, w), r = FFA.rollDiceOnce(S1, f, w, cap, rng); FFA.watchEnd(k);
        st.hits.push([f, w, 'SLOW', 1, d]); if (live) g.rolls++; if (r.won) g.swapped(p, d, w);
        if (hooks) { hooks.surv = r.won ? S1.t[w] : 0; hooks.ad = r.ad; }
        return r;
      },
      doTrade(q, idx) {
        const cs = idx.map(i => hands[q][i]), spot = FFA.bonusSpot(cs, S, q), v = FFA.setValue(cs, 'fixed', S.k);
        hands[q] = hands[q].filter((_, i) => !idx.includes(i)); if (live) g.disc.push(...cs); S.k++; S.c[q] = hands[q].length; if (spot >= 0) S.t[spot] += 2; return { v, spot, cs };
      },
      onEliminate(k, v) {
        const n = hands[v].length; hands[k].push(...hands[v]); hands[v] = []; S.c[k] = hands[k].length; S.c[v] = 0;
        if (live && !g.elim.includes(v)) g.elim.push(v); return n;
      }
    };
  }
  opts(p, hands, rng, key) {
    return { nPlayers: NP, mode: 'dom', cards: 'fixed', roundIdx: this.round, portals: this.portals, hands, alliances: this.alliances, alliancesOn: false,
      extra: this.round === 0 ? FFA.turnOrderBonus(NP, p) : 0, rng, capSet: null, botKey: key, ledger: this.ledger };
  }
  // Run a bot's turn and turn everything it does into labelled decisions
  expertTurn(p, key, S, hands, live, st, rng) {
    const g = this, ctx = this.ctx, out = this.out, hooks = {}; const opts = this.opts(p, hands, rng, key); st.opts = opts;
    const d = this.deps(p, S, hands, live, st, hooks);
    let R = FFA.incomeN(S, p, ctx, null) + opts.extra, pS, pH, phase = 0, pP;
    const snap = () => { pP = { ledger: FFA.cloneLedger(g.ledger), loop: g.loop.slice() }; pS = { o: S.o.slice(), t: S.t.slice(), cap: S.cap, k: S.k }; pH = hands.map(h => h.slice()); };
    const emit = (kind, X, H, x, label) => out.push(g.record(kind, p, X, H, Object.assign({ label }, x), kind === K.movein ? null : pP));   // a move-in is decided after its battle
    const hold = () => { if (phase === 0) { phase = 1; if (pH[p].length < 5 && bestSet(pH[p], pS, p, pS.k)) emit(K.trade, pS, pH, { R }, [0]); } };
    const stop = () => { if (phase < 2) { hold(); phase = 2; if (legalAttack(pS, p, ctx)) emit(K.attack, pS, pH, {}, [-1, -1]); } };
    snap();
    d.rec = (type, f, w, x) => {
      if (type === 'trade') { if (phase === 0 && pH[p].length < 5) emit(K.trade, pS, pH, { R }, [1]); R += x; }
      else if (type === 'deploy' && x > 0) {
        hold(); let left = x; const T = { o: pS.o, t: pS.t.slice(), cap: pS.cap, k: pS.k };
        while (left > 0 && R > 0) { const c = biggestChunk(left, R), n = chunk(c, R); emit(K.deploy, T, pH, { R }, [f, c]); T.t[f] += n; left -= n; R -= n; }
      } else if (type === 'attack' || type === 'roll') {
        hold(); emit(K.attack, pS, pH, {}, [f, w, type === 'roll' ? 1 : 0]);
        if (S.o[w] === p) { const a = S.t[w] + S.t[f] - 1, mn = Math.min(hooks.ad, hooks.surv); if (a > mn) { const T = { o: S.o, t: S.t.slice(), cap: 1, k: S.k }; T.t[w] = a; T.t[f] = 1; emit(K.movein, T, pH, { a, mn, f, w }, [nearestMove(S.t[w], a, mn)]); } }
      } else if (type === 'fortify' && x > 0) { stop(); phase = 3; emit(K.fortify, pS, pH, {}, [f, w, nearestChunk(x, pS.t[f] - 1)]); }
      snap();
    };
    FFA.getBot(key).playTurn(S, p, ctx, opts, d);
    snap();
    if (!d.checkWin()) { stop(); if (phase < 3 && legalFort(pS, p, ctx)) emit(K.fortify, pS, pH, {}, [-1, -1]); }
  }
  *netTurn(p, pol, st) {
    const S = this.S, ctx = this.ctx, g = this, opts = this.opts(p, this.hands, this.rng, 'net'); st.opts = opts; const d = this.deps(p, S, this.hands, true, st, null);
    let R = FFA.incomeN(S, p, ctx, null) + opts.extra, bs; const H = this.hands;
    const ask = (kind, x) => this.record(kind, p, S, H, Object.assign({ pol }, x));
    // the finisher: when the game can be won this turn for certain, the net must take it. The moves are still shown to the net as its own, marked `force`, so it learns them.
    let plan = null; const look = r => plan || !this.job.finish ? plan : (plan = surePlan(S, p, r, ctx, bb));
    const must = (kind, x, label) => { const r = ask(kind, Object.assign({ label }, x)); r[L.force] = 1; g.forced++; return r; };
    const deploy = function* () {
      if (look(R)) {                                    // place what the plan needs; anything extra (cards from a kill) goes where the next attack starts
        let todo = plan.deploys; plan.deploys = []; if (!todo.length) todo = [[plan.steps[0].f, R]];
        for (const [i, n] of todo) for (let left = Math.min(n, R); left > 0;) { const c = biggestChunk(left, R), m = chunk(c, R); yield must(K.deploy, { R }, [i, c]); S.t[i] += m; R -= m; left -= m; }
      }
      for (let n = 0; R > 0; n++) { const [i, c] = yield ask(K.deploy, { R }); if (S.o[i] !== p) throw new Error('illegal deploy'); const m = n >= 11 ? R : chunk(c, R); S.t[i] += m; R -= m; }
    };
    while (H[p].length >= 5 && (bs = bestSet(H[p], S, p, S.k))) R += d.doTrade(p, bs).v;
    while (!look(R) && (bs = bestSet(H[p], S, p, S.k))) { const sure = this.job.finish && surePlan(S, p, R + FFA.setValue(bs.map(i => H[p][i]), 'fixed', S.k), ctx, bb), [y] = yield sure ? must(K.trade, { R }, [1, -1, -1]) : ask(K.trade, { R }); if (y !== 1) break; R += d.doTrade(p, bs).v; }
    yield* deploy();
    for (let n = 0; n < (plan ? 300 : 120) && legalAttack(S, p, ctx); n++) {
      const step = look(0) ? plan.steps.shift() : null;
      let f, w, one; if (step) { yield must(K.attack, {}, [step.f, step.w, 0]); f = step.f; w = step.w; one = 0; } else [f, w, one] = yield ask(K.attack, {}); if (f < 0) break;
      if (S.o[f] !== p || S.t[f] < 2 || S.o[w] === p || S.o[w] < 0 || !ctx.adj[f].includes(w)) throw new Error('illegal attack');
      const ow = S.o[w], d0 = S.t[w], tot0 = FFA.boardTotalTroops(S, ctx), inc0 = FFA.incomeN(S, ow, ctx, null);
      let won, res = 0, least = MIN_IN;
      if (one === 1) { const r = d.rollOnce(S, f, w, false, this.rng); won = r.won; least = r.ad; }
      else { const maxA = S.t[f] - 1, commit = step ? Math.min(maxA, step.commit) : BOTS.optimalBlitzCommit(maxA, S.t[w], false, bb); res = maxA - commit;
        S.t[f] = commit + 1; won = d.attack(S, f, w, this.rng); S.t[f] += res; }
      const inc1 = FFA.isAlive(S, ow, ctx) ? FFA.incomeN(S, ow, ctx, null) : 0;      // the net's attacks go on the public record like anyone else's
      FFA.recordAttackKarma(this.ledger, p, ow, won ? d0 : d0 - S.t[w], Math.max(0, inc0 - inc1), tot0, one === 1);
      if (!won) { if (step) { plan = null; g.broken++; } continue; } S.cap = 1;
      const surv = S.t[w], a = surv + res, mn = Math.min(least, surv); S.t[w] = a; S.t[f] = 1;
      if (step) {                                       // leave behind exactly what this territory's later attacks need
        const later = plan.steps.filter(x => x.f === f).reduce((t, x) => t + x.commit + Math.max(0, x.send - certain(S.t[x.w], bb).s), 0), m = Math.max(mn, Math.min(a, a - later));
        if (a > mn) yield must(K.movein, { a, mn, f, w }, [nearestMove(m, a, mn)]); S.t[w] = m; S.t[f] = 1 + a - m;
      } else if (a > mn) { const [c] = yield ask(K.movein, { a, mn, f, w }); const m = moveAmt(c, a, mn); S.t[w] = m; S.t[f] = 1 + a - m; }
      if (!FFA.isAlive(S, ow, ctx)) {
        d.onEliminate(p, ow); if (d.checkWin()) return;
        if (H[p].length >= 5) { while (H[p].length >= 5 && (bs = bestSet(H[p], S, p, S.k))) R += d.doTrade(p, bs).v; yield* deploy(); }
      }
    }
    if (legalFort(S, p, ctx)) {
      const [f, w, c] = yield ask(K.fortify, {});
      if (f >= 0) { if (S.o[f] !== p || S.o[w] !== p || !FFA.connectedN(S, f, w, p, ctx)) throw new Error('illegal fortify'); const m = chunk(c, S.t[f] - 1); S.t[f] -= m; S.t[w] += m; }
    }
  }
  *play() {
    const { S, ctx, job } = this, cap = job.maxRounds || 200; let win = null, snaps = null;
    outer: for (; this.round < cap; this.round++, this.first = 0) { this.newRound(); for (let p = this.first; p < NP; p++) {
      if (!FFA.isAlive(S, p, ctx)) continue;
      const c = job.seats[p]; S.mv = p; S.cap = 0;
      if (job.snap && this.round >= 2 && this.rng() < job.snap) (snaps = snaps || []).push({ o: [...S.o], t: [...S.t], k: S.k, round: this.round, p, hands: this.hands.map(h => h.slice()) });
      FFA.beginTurnKarma(this.ledger, p, this.round);
      const st = { hits: [], opts: null }, ub0 = this.ledger.social.unprovokedBreaks.slice(p * NP, p * NP + NP); this.tl[p * 8]++; if (ctx.conts.some(c => c.m.length && c.bonus && heldBy(S, c) === p)) this.tl[p * 8 + 5]++;
      if (c.startsWith('net:')) {
        const O = this.opts(p, this.hands, this.rng, 'net'), S0 = { o: S.o.slice(), t: S.t.slice(), c: S.c.slice(), k: S.k, cap: 0, mv: p }; BOOK.onTurnStart(S, p, ctx, O);
        if (job.shadow) {                              // what would the expert have done here? (its dice and board are private copies)
          const S2 = { o: S.o.slice(), t: S.t.slice(), c: S.c.slice(), k: S.k, cap: 0, mv: p };
          const real = [this.ledger, this.loop, this.took], W = S7.worldOf(ctx, p), W0 = structuredClone(W); this.ledger = FFA.cloneLedger(this.ledger); this.loop = this.loop.slice(); this.took = Object.assign({}, this.took);
          try { this.expertTurn(p, job.shadow, S2, this.hands.map(h => h.slice()), false, { hits: [] }, mul((this.rng() * 2 ** 31) | 0)); } catch (e) { if (!this.errors++) process.stderr.write(`what-if ${job.shadow}: ${e.stack}\n`); }
          [this.ledger, this.loop, this.took] = real; Object.assign(W, W0);
        }
        yield* this.netTurn(p, +c.slice(4), st);
        // remember the warnings and offers it really made, and send the emotes that match them (never one without the move)
        const seen = new Set(), hits = st.hits.filter(h => h[2] === 'SLOW' || (!seen.has(h[1]) && seen.add(h[1])));
        if (FFA.isAlive(S, p, ctx)) BOOK.onPlanChosen(S0, p, { tag: 'net', attacks: hits }, null, ctx, O);
      } else if (job.label === c) this.expertTurn(p, c, S, this.hands, true, st, this.rng);
      else {
        const opts = this.opts(p, this.hands, this.rng, c); st.opts = opts;
        try { FFA.getBot(c).playTurn(S, p, ctx, opts, this.deps(p, S, this.hands, true, st, null)); } catch (e) { if (!this.errors++) process.stderr.write(`bot ${c}: ${e.stack}\n`); }
      }
      FFA.watchTurnEnd(this.ledger, p, S, ctx); this.dry[p] = S.cap ? 0 : this.dry[p] + 1; this.tally(p, st, ub0);
      for (let q = 0; q < NP; q++) if (!this.elim.includes(q) && !FFA.isAlive(S, q, ctx)) this.elim.push(q);
      win = FFA.checkWinner(S, NP, ctx, { nPlayers: NP, mode: 'dom' }); if (win) break outer;
      if (S.cap) this.draw(p);
    } }
    const e = new Int16Array(REC); e[L.slot] = this.slot; e[L.kind] = K.end; e[L.win] = win ? win.winner : -1; e[L.round] = this.round; e[L.game] = job.id & 32767; e[L.a] = this.errors; e[L.R] = this.rolls; e[L.mn] = this.forced; e[L.f] = this.broken;
    for (let i = 0; i < 48; i++) e[L.hit + i] = Math.min(30000, Math.round(this.tl[i] * (i % 8 === 7 ? 100 : 1)));
    const alive = []; for (let q = 0; q < NP; q++) if (!this.elim.includes(q)) alive.push(q);
    this.elim.forEach((q, i) => { e[L.o + q] = NP - i; }); alive.forEach(q => { e[L.o + q] = win ? 1 : 1; if (!win) e[L.t + q] = 1; });
    for (const r of this.out) r[L.win] = job.shadow ? -2 : win ? win.winner : -1;   // -2: a what-if board, so the real winner says nothing about it
    this.snaps = snaps; return e;
  }
}

// ---------- modes ----------
if (MODE === 'meta') {
  const ctx = newCtx(), M = 100, T = n => Array.from({ length: M + 1 }, () => new Array(M + 1).fill(n)), P = T(0), ES = T(0), ED = T(0), WS = T(0);
  for (let a = 0; a <= M; a++) for (let d = 0; d <= M; d++) {
    if (d < 1) { P[a][d] = 1; ES[a][d] = a; continue; } if (a < 1) { ED[a][d] = d; continue; }
    const c = BOTS.optimalBlitzCommit(a, d, false, bb), b = bb(c, d, false); let ew = 0, pw = 0, el = 0, pl = 0, ws = 0;
    for (let i = 1; i <= c; i++) { const q = b.w[i] || 0; if (q > 0 && !ws) ws = i; ew += i * q; pw += q; } for (let j = 1; j <= d; j++) { const q = b.l[j] || 0; el += j * q; pl += q; }
    const f = x => +x.toFixed(4); P[a][d] = f(b.p); ES[a][d] = f(pw ? ew / pw + a - c : 0); ED[a][d] = f(pl ? el / pl : 0); WS[a][d] = ws ? ws + a - c : 0;
  }
  // win chance if every throw is a slow roll (real dice): often better than blitz in small fights
  const D6 = (na, nd) => { const c = {}; const go = (A, D) => { if (A.length < na) { for (let x = 1; x < 7; x++) go(A.concat(x), D); return; } if (D.length < nd) { for (let x = 1; x < 7; x++) go(A, D.concat(x)); return; } const a = A.slice().sort((x, y) => y - x), d = D.slice().sort((x, y) => y - x); let l = 0; for (let i = 0; i < Math.min(na, nd); i++) if (a[i] > d[i]) l++; c[l] = (c[l] || 0) + 1 / 6 ** (na + nd); }; go([], []); return c; };
  const RT = {}; for (let a = 1; a < 4; a++) for (let d = 1; d < 3; d++) RT[a + '' + d] = D6(a, d); const TP = T(0);
  for (let a = 0; a <= M; a++) for (let d = 0; d <= M; d++) { if (!d) { TP[a][d] = 1; continue; } if (!a) continue; const na = Math.min(3, a), nd = Math.min(2, d), k = Math.min(na, nd), c = RT[na + '' + nd]; let v = 0; for (const l in c) v += c[l] * TP[a - (k - l)][d - l]; TP[a][d] = v; }
  for (const r of TP) for (let i = 0; i <= M; i++) r[i] = +r[i].toFixed(4);
  fs.writeFileSync(ARGS[0], JSON.stringify({ TP, N, adj: ctx.adj, conts: ctx.conts.filter(c => c.m.length && c.bonus).map(c => ({ m: c.m, bonus: c.bonus, name: c.name })), P, ES, ED, WS, REC, L, MIN_IN }));
} else if (MODE === 'gen') {
  const [expert, games, seed, out] = [ARGS[0], +ARGS[1], +ARGS[2], ARGS[3]], keys = JSON.parse(fs.readFileSync(REPO + '/bots.json')).bots.map(b => b.key).filter(k => !/^alpha/.test(k)).concat(Object.keys(TEMPERS)).filter(k => k !== expert && (process.env.POOL ? process.env.POOL.split(',').includes(k) : k !== 'neutral') && !(process.env.HOLDOUT || '').split(',').includes(k));
  if (!FFA.getBot(expert) || FFA.getBot(expert).key !== expert) throw new Error('no such bot: ' + expert);
  const strong = (process.env.STRONG || 'seer3,seer2,s3_snowballer,s3_table,s3_grudge,s3_bully,seer1,blitz,coalition,nomad,mcts_rollout,fortress,blitz,coalition,nomad,reaper,killbot').split(',').filter(k => keys.includes(k));
  const KEEP = +(process.env.KEEP || 1);                // keep a random share of the moves: more different games for the same memory
  const fd = fs.openSync(out, 'w'), sf = fs.openSync(out.replace(/\.bin$/, '') + '.starts.jsonl', 'w'), rng = mul(seed); let n = 0, wins = 0, seats = 0, errs = 0; const t0 = Date.now();
  for (let i = 0; i < games; i++) {
    // 1 to 6 copies of the expert; the rest mostly strong bots, sometimes anyone, so it is seen in many kinds of table
    const ne = 1 + Math.floor(rng() * 6), s = []; for (let q = 0; q < NP; q++) { const pool = rng() < 0.65 ? strong : keys; s.push(q < ne ? expert : pool[Math.floor(rng() * pool.length)]); }
    for (let a = 5; a > 0; a--) { const b = Math.floor(rng() * (a + 1)); [s[a], s[b]] = [s[b], s[a]]; }
    const g = new Game({ id: i, seed: seed + i * 7919, seats: s, label: expert, snap: 0.02, maxRounds: +(process.env.MAX_ROUNDS || 200) }, 0), it = g.play(); const r = it.next(); const e = r.value;
    for (const x of g.out) if (rng() < KEEP) { fs.writeSync(fd, Buffer.from(x.buffer)); n++; } if (g.snaps) for (const x of g.snaps) fs.writeSync(sf, JSON.stringify(x) + '\n');
    seats += ne; if (e[L.win] >= 0 && s[e[L.win]] === expert) wins++; errs += g.errors;
  }
  console.log(JSON.stringify({ out, games, decisions: n, expertWinsPerSeat: +(wins / seats).toFixed(3), errors: errs, seconds: Math.round((Date.now() - t0) / 1000) }));
} else if (MODE === 'replay') {
  // Does the net see exactly what the recording says the expert saw? Record a game, play the expert's moves through the net's own seat, and compare every input.
  // Replays part ways when an amount is rounded; until then nothing at all may differ.
  const diff = {}; let cmp = 0, by = {}; const [expert, games] = [ARGS[0], +ARGS[1]], kn = Object.keys(K), skip = new Set([L.la, L.lb, L.lc, L.win, L.pol, L.slot]);
  const field = k => Object.keys(L).reduce((b, x) => L[x] <= k && (b === null || L[x] > L[b]) ? x : b, null);
  for (let g = 0; g < games; g++) {
    const seats = [expert, 'reaper', 'blitz', 'seer3', 'killbot', 's3_grudge'], q = g % 6; [seats[0], seats[q]] = [seats[q], seats[0]];
    const A = new Game({ id: g, seed: g * 37 + 11, seats, label: expert, maxRounds: 60 }, 0); A.play().next();
    const B = new Game({ id: g, seed: g * 37 + 11, seats: seats.map((x, i) => i === q ? 'net:0' : x), maxRounds: 60 }, 0), it = B.play(); let r = it.next(), i = 0;
    for (; !r.done && A.out[i]; i++) {
      const x = r.value, y = A.out[i]; if (x[L.kind] !== y[L.kind]) break; let same = true; for (let k = L.o; k < L.ht; k++) if (x[k] !== y[k]) { same = false; break; } if (!same) break;
      cmp++; by[kn[y[L.kind]]] = (by[kn[y[L.kind]]] || 0) + 1; for (let k = 0; k < REC; k++) if (!skip.has(k) && x[k] !== y[k]) { const n = kn[y[L.kind]] + ':' + field(k); diff[n] = (diff[n] || 0) + 1; }
      r = it.next([y[L.la], y[L.lb], y[L.lc]]);
    }
  }
  console.log('replay: decisions compared', cmp, JSON.stringify(by), 'inputs that differ', JSON.stringify(diff)); if (cmp < 100 || Object.entries(diff).some(([k, v]) => v > Math.max(6, cmp / (L[k.split(':')[1]] >= L.gw ? 20 : 500)))) process.exit(1);   // the book may differ a little: Seer 7 notes what it planned, the net's seat notes what it did   // a handful differ: the expert traded a different set of cards
} else if (MODE === 'serve') {
  const rd = n => { const b = Buffer.alloc(n); let o = 0; while (o < n) { let k = 0; try { k = fs.readSync(0, b, o, n - o, null); } catch (e) { if (e.code === 'EAGAIN') continue; throw e; } if (!k) process.exit(0); o += k; } return b; };
  const wr = b => { let o = 0; while (o < b.length) { try { o += fs.writeSync(1, b, o); } catch (e) { if (e.code !== 'EAGAIN') throw e; } } };
  const send = rs => { const h = Buffer.alloc(4); h.writeInt32LE(rs.length); wr(Buffer.concat([h, ...rs.map(r => Buffer.from(r.buffer))])); };
  const starts = process.env.STARTS && fs.existsSync(process.env.STARTS) ? fs.readFileSync(process.env.STARTS, 'utf8').split('\n').filter(Boolean) : [];
  for (;;) {
    const msg = JSON.parse(rd(rd(4).readInt32LE(0)).toString()), jobs = msg.jobs, conc = msg.concurrency || 32; let nj = 0; const slots = [], fd = msg.shadowOut ? fs.openSync(msg.shadowOut, 'w') : 0;
    const finished = [];
    if (msg.stream) {                                // never-ending play: each finished game is replaced at once, so nothing waits for the slowest game
      const q = jobs, slots = Array.from({ length: conc }, (_, i) => ({ i }));
      const step = (s, act) => { for (;;) { if (!s.g) { if (!q.length) return null; const j = Object.assign({}, msg.common, q.shift()); if (j.startIdx !== undefined && starts.length) j.start = JSON.parse(starts[j.startIdx % starts.length]); s.g = new Game(j, s.i); s.it = s.g.play(); act = undefined; } const r = s.it.next(act); if (!r.done) return r.value; finished.push(r.value); s.g = null; } };
      let pend = []; const fill = () => { for (const s of slots) if (!s.g && q.length) { const r = step(s); if (r) pend.push([s, r]); } }; fill();
      for (;;) {
        send(finished.splice(0).concat(pend.map(x => x[1]))); const k = rd(4).readInt32LE(0); if (k < 0) process.exit(0); if (k) q.push(...JSON.parse(rd(k).toString()));
        const a = pend.length ? rd(pend.length * 6) : null, was = pend; pend = []; was.forEach(([s], i) => { const r = step(s, [a.readInt16LE(i * 6), a.readInt16LE(i * 6 + 2), a.readInt16LE(i * 6 + 4)]); if (r) pend.push([s, r]); }); fill();
      }
    }
    const advance = (s, act) => {                    // run a game until it needs the net; when it ends, start the next job in the slot
      for (;;) {
        if (!s.g) { if (nj >= jobs.length) return null; const j = Object.assign({}, msg.common, jobs[nj++]); if (j.startIdx !== undefined && starts.length) j.start = JSON.parse(starts[j.startIdx % starts.length]); s.g = new Game(j, s.i); s.it = s.g.play(); act = undefined; }
        const r = s.it.next(act); if (!r.done) return r.value;
        if (fd) for (const x of s.g.out) fs.writeSync(fd, Buffer.from(x.buffer));
        finished.push(r.value); s.g = null;
      }
    };
    let pend = []; for (let i = 0; i < Math.min(conc, jobs.length); i++) { const s = { i }; slots.push(s); const r = advance(s); if (r) pend.push([s, r]); }
    while (pend.length) {
      const fin = finished.splice(0); send(fin.concat(pend.map(x => x[1])));
      const a = rd(pend.length * 6), nx = []; pend.forEach(([s], i) => { const r = advance(s, [a.readInt16LE(i * 6), a.readInt16LE(i * 6 + 2), a.readInt16LE(i * 6 + 4)]); if (r) nx.push([s, r]); }); pend = nx;
    }
    send(finished.splice(0)); if (fd) fs.closeSync(fd); const h = Buffer.alloc(4); h.writeInt32LE(-1); wr(h);
  }
} else throw new Error('mode?');
