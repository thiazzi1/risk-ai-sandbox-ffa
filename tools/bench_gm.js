#!/usr/bin/env node
'use strict';
// Plays full 6-player games and writes each one's shape (knock-outs, troops on the board, how long bonuses last, emotes) to compare with real games.
// OUT=/tmp/games.jsonl W=2 node tools/bench_gm.js <games> <six seats> [first seed], then python3 tools/gm_shape.py /tmp/games.jsonl
const fs = require('fs'), path = require('path'), vm = require('vm'), os = require('os');
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');
const ROOT = path.resolve(__dirname, '..');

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
  const ctxObj = { console, Math, Int8Array, Int16Array, Int32Array, Uint8Array, Float64Array, Float32Array, Set, Map, Array, Object, Number };
  vm.createContext(ctxObj);
  vm.runInContext(engineCode, ctxObj, { filename: 'js/engine.js' });
  ctxObj.BIG = vm.runInContext('BIG', ctxObj);

  const FFA = require(path.join(ROOT, 'js/ffa.js'));
  require(path.join(ROOT, 'js/bots.js'));
  require(path.join(ROOT, 'js/sparring_bots.js'));
  require(path.join(ROOT, 'js/seer3.js'));
  require(path.join(ROOT, 'js/seer3_dip.js'));
  require(path.join(ROOT, 'js/finisher.js'));
  for (const f of ['seer5', 'seer6', 'seer7']) require(path.join(ROOT, `js/${f}.js`));
  const SEER8 = require(path.join(ROOT, 'js/seer8.js')); const SEER9 = require(path.join(ROOT, 'js/seer9.js')); const SEER10 = require(path.join(ROOT, 'js/seer10.js'));
  require(path.join(ROOT, 'js/net_ffa.js'));

  const clData = JSON.parse(fs.readFileSync(path.join(ROOT, 'maps/cl.json'), 'utf8'));
  ctxObj.registerMapData(clData);
  vm.runInContext('KEYS = BIG.cl.keys; NT = KEYS.length;', ctxObj);

  // Safe wrappers for large stacks (>160) so workers never stall on O(a*d) exact BB DP
  const rawBB = ctxObj.bbBattle;
  const rawAttack = ctxObj.attack;
  let bbCalls = 0;
  function safeBBBattle(a, d, cap) {
    if (++bbCalls > 200000) { bbCalls = 0; vm.runInContext('BBC.clear();', ctxObj); }
    if (a > 160 || d > 160) {
      const sc = 160 / Math.max(a, d);
      const sa = Math.max(1, Math.round(a * sc)), sd = Math.max(1, Math.round(d * sc));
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
      const sa = Math.max(1, Math.round(a * sc)), sd = Math.max(1, Math.round(d * sc));
      const r = rawBB(sa, sd, false);
      let u = rng();
      for (let i = sa; i >= 1; i--) { u -= r.w[i]; if (u <= 0) { S.o[t] = S.o[f]; S.t[t] = Math.min(a, Math.max(1, Math.round(i / sc))); S.t[f] = 1; return true; } }
      for (let j = 1; j <= sd; j++) { u -= r.l[j]; if (u <= 0) { S.t[f] = 1; S.t[t] = Math.min(d, Math.max(1, Math.round(j / sc))); return false; } }
      if (r.p >= 0.5) { S.o[t] = S.o[f]; S.t[t] = Math.max(1, Math.round(a * 0.5)); S.t[f] = 1; return true; }
      S.t[f] = 1; S.t[t] = Math.max(1, Math.round(d * 0.5)); return false;
    }
    return rawAttack(S, f, t, rng);
  }

  const { jobs } = workerData;
  for (const job of jobs) {
    const rng = mulberry32(job.seed);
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
    const elimOrder = [];
    const onEliminate = (killer, victim) => {
      elimOrder.push(victim);
      const stolen = hands[victim].length;
      if (stolen > 0) { hands[killer].push(...hands[victim]); hands[victim] = []; S.c[killer] = hands[killer].length; S.c[victim] = 0; }
      return stolen;
    };

    const seats = job.seats, B = {}, st = k => B[k] || (B[k] = { games: 0, wins: 0, turns: 0, ms: 0, held: 0, inc: 0, big: 0, none: 0, lost: 0, back3: 0, cheapLost: 0, cheapBack: 0, brk: 0, work: 0, burn: 0, got: 0, mid: 0, midHeld: 0, midBrk: 0, spells: 0, spellLen: 0, use: {}, died: 0 });
    for (const k of new Set(seats)) st(k).games += seats.filter(x => x === k).length;
    const holds = q => ctx.conts.map(c => !!c.bonus && c.m.length > 0 && c.m.every(i => S.o[i] === q));
    const end = Array(6).fill(null), want = Array.from({ length: 6 }, () => []), done = {}; let win = null, round = 0;
    const tot = () => { const t = Array(6).fill(0), n = Array(6).fill(0); for (const i of ctx.live) if (S.o[i] >= 0) { t[S.o[i]] += S.t[i]; n[S.o[i]]++; } return [t, n]; };
    const LOG = { turns: [], spells: [], kills: [], rounds: [] }; let prevB = null;
    const since = ctx.conts.map(() => null);   // who holds each bonus, and since when
    for (; !win && round < 200; round++) {
      FFA.watchRound(ledger, S, ctx, round);
      { const t = tot()[0], T = t.reduce((x, y) => x + y, 0), b = t.map(x => x / T); LOG.rounds.push([round, T, Math.max(...b), prevB ? b.reduce((x, y, i) => x + Math.abs(y - prevB[i]) / 2, 0) : 0, t.filter(x => x).length]); prevB = b; }
      for (let p = 0; p < 6; p++) {
        if (!FFA.isAlive(S, p, ctx)) continue;
        const key = seats[p], b = st(key); FFA.beginTurnKarma(ledger, p, round); S.mv = p; S.cap = 0;
        const h0 = holds(p); let acted = 0;
        if (round >= 3) { b.turns++; if (h0.some(x => x)) b.held++; b.inc += FFA.incomeN(S, p, ctx, null); }
        if (end[p]) end[p].forEach((x, ci) => { if (x && !h0[ci]) {
          const c = ctx.conts[ci], foe = c.m.filter(i => S.o[i] !== p).reduce((a, i) => a + S.t[i], 0), mine = Math.max(...ctx.live.map(i => S.o[i] === p ? S.t[i] : 0)) + FFA.incomeN(S, p, ctx, null);
          const cheap = foe * 3 <= mine; b.lost++; if (cheap) b.cheapLost++; want[p].push({ ci, till: round + 3, cheap });
        } });
        const opts = { nPlayers: 6, mode: 'dom', cards: 'fixed', roundIdx: round, turnIdx: round * 6 + p, portals, hands, alliances, alliancesOn: !!process.env.ALLY, ledger, extra: round === 0 ? FFA.turnOrderBonus(6, p) : 0, rng, capSet: null, botKey: key, seats };
        const checkWin = () => FFA.checkWinner(S, 6, ctx, opts), watched = fn => (S1, f, w, ...x) => { acted = 1; const k = FFA.watchStart(ledger, S1, ctx, f, w), y = fn(S1, f, w, ...x); if (k && round >= 5 && round <= 30) { b.burn += Math.max(0, k.t - (S1.o[w] === p ? 0 : S1.t[w])) + Math.max(0, k.tf - S1.t[f] - (S1.o[w] === p ? S1.t[w] : 0)); if (k.lost && S1.o[w] === p) b.midBrk++; } if (k && k.lost && S1.o[w] === p) b.brk++; FFA.watchEnd(k); return y; };
        const pre = tot(), al0 = pre[1].filter(x => x).length, inc0 = FFA.incomeN(S, p, ctx, null) + (round === 0 ? FFA.turnOrderBonus(6, p) : 0); let traded = 0; const el0 = elimOrder.length;
        const rolledAt = [0, -1]; const hs = FFA.bestSet(hands[p], S, p, 'fixed', S.k); if (hs && hands[p].length < 5) (LOG.sets = LOG.sets || []).push([key, FFA.setValue(hs.map(i => hands[p][i]), 'fixed', S.k), hands[p].length]); const hadSet = hs && hands[p].length < 5;
        const t0 = performance.now();
        FFA.getBot(key).playTurn(S, p, ctx, opts, { bbBattle: safeBBBattle, attack: watched(safeAttack), rollOnce: watched((S1, f, w, ...x) => { rolledAt[0]++; rolledAt[1] = S1.o[w]; return FFA.rollDiceOnce(S1, f, w, ...x); }), doTrade: (q, x) => { const y = doTrade(q, x); traded += y.v + (y.spot >= 0 ? 2 : 0); return y; }, onEliminate, checkWin, isCap: () => false, rec: () => {} });
        if (hadSet) LOG.sets[LOG.sets.length - 1].push(traded ? 1 : 0);
        if (rolledAt[0]) (LOG.slow = LOG.slow || []).push([key, rolledAt[0], rolledAt[1], ledger.social.emotes.some(e => e.from === p && e.round === round && (e.target === rolledAt[1] || e.to === rolledAt[1] || e.type === 'bored' || e.type === 'fist_bump')) ? 1 : 0]);
        { const post = tot(), sum = a => a.reduce((x, y) => x + y, 0); LOG.turns.push([round + 1, al0, inc0 + traded, sum(pre[0]) + inc0 + traded - sum(post[0]), post[1][p] - pre[1][p], acted, S.cap ? 1 : 0, sum(pre[0]), traded ? 1 : 0]); for (const v of elimOrder.slice(el0)) LOG.kills.push([round + 1, al0, pre[0][p], pre[0][v], sum(pre[0]), pre[0][p] + inc0 + traded - post[0][p], S.c[p]]); }
        const once = new Set(); for (const e of ledger.social.emotes) if (!e.cnt) { e.cnt = 1; const k = e.ph ? e.ph.k : e.type; if (e.why) (LOG.why = LOG.why || {})[k + ': ' + e.why.replace(/ in [A-Z].*/, '')] = (LOG.why[k + ': ' + e.why.replace(/ in [A-Z].*/, '')] || 0) + (once.has(k) ? 0 : 1); if (once.has(k)) continue; once.add(k); if (!e.ph || !e.ph.i) (LOG.em = LOG.em || {})[k] = (LOG.em[k] || 0) + 1; }   // a combination counts once
        b.ms += performance.now() - t0; FFA.watchTurnEnd(ledger, p, S, ctx);
        const h1 = holds(p); end[p] = h1;
        ctx.conts.forEach((c, ci) => { if (!c.bonus || !c.m.length) return; const o = S.o[c.m[0]], full = c.m.every(i => S.o[i] === o) ? o : -1, z = since[ci];
          if (z && z[0] !== full) { LOG.spells.push([z[1] + 1, round - z[1], z[2], al0, c.bonus, z[0] === p ? 1 : 0, ci, z[0]]); const a = st(seats[z[0]]); a.spells++; a.spellLen += round - z[1]; since[ci] = null; } if (full >= 0 && !since[ci]) since[ci] = [full, round, al0]; });
        if (round >= 5 && round <= 30) { b.mid++; b.got += FFA.incomeN(S, p, ctx, null) + (S.cap ? 2.7 : 0); b.midHeld += h1.filter(x => x).length; }
        want[p] = want[p].filter(x => { if (h1[x.ci]) { b.back3++; if (x.cheap) b.cheapBack++; return false; } return round < x.till; });
        if (round >= 3) { if (!acted) b.none++; let tot = 0, big = 0; for (const i of ctx.live) if (S.o[i] === p) { tot += S.t[i]; big = Math.max(big, S.t[i]); } b.big += big / Math.max(1, tot); }
        win = checkWin(); if (win) break; if (S.cap) drawCard(p);
      }
    }
    if (win) st(seats[win.winner]).wins++;
    seats.forEach((k, p) => { const u = (/^seer8/.test(k) && SEER8.getWorldSnapshot(ctx, p)) || (/^seer9/.test(k) && SEER9.getWorldSnapshot(ctx, p)) || (/^seer10/.test(k) && SEER10.getWorldSnapshot(ctx, p)); if (u) for (const t in u.use) st(k).use[t] = (st(k).use[t] || 0) + u.use[t]; });
    if (process.env.OUT) fs.appendFileSync(process.env.OUT, JSON.stringify(Object.assign(LOG, { stale: !win, len: round })) + '\n');
    parentPort.postMessage({ B, stale: !win, round });
  }
  process.exit(0);
} else {
  const N = +process.argv[2] || 12, base = process.argv[3].split(','), seed = +process.argv[4] || 1, W = Math.min(N, +process.env.W || 2), jobs = Array.from({ length: W }, () => []);
  for (let g = 0; g < N; g++) jobs[g % W].push({ seed: seed * 7919 + g * 104729, seats: base.map((_, i) => base[(i + g) % 6]) });
  const T = {}; let stale = 0, rounds = 0, n = 0, live = W;
  for (const j of jobs) new Worker(__filename, { workerData: { jobs: j } }).on('message', m => {
    n++; stale += m.stale; rounds += m.round;
    for (const k in m.B) { const a = T[k] || (T[k] = { use: {} }), b = m.B[k]; for (const x in b) if (x !== 'use') a[x] = (a[x] || 0) + b[x]; for (const t in b.use) a.use[t] = (a.use[t] || 0) + b.use[t]; }
  }).on('error', e => { console.error(e); process.exit(1); }).on('exit', () => {
    if (--live) return; const pc = (a, b) => b ? (100 * a / b).toFixed(0) + '%' : '-';
    console.log(`${n} games, average ${(rounds / n).toFixed(0)} rounds, ${stale} unfinished`);
    for (const k in T) { const a = T[k]; console.log(`${k}: won ${a.wins}/${a.games} seats | starts turn with a bonus ${pc(a.held, a.turns)} | income ${(a.inc / a.turns).toFixed(1)} | biggest stack ${pc(a.big, a.turns)} | no attack ${pc(a.none, a.turns)} | bonuses lost ${a.lost}, back within 3 turns ${pc(a.back3, a.lost)} (cheap ones ${a.cheapBack}/${a.cheapLost}) | breaks/turn ${(a.brk / a.turns).toFixed(2)} | a bonus lasts ${(a.spellLen / Math.max(1, a.spells)).toFixed(1)} rounds | rounds 5-30: destroys ${(a.burn / a.mid).toFixed(1)} troops a turn (both sides) and earns ${(a.got / a.mid).toFixed(1)}, a held bonus gets broken every ${(a.midHeld / Math.max(1, a.midBrk)).toFixed(1)} rounds | ${(a.ms / a.turns).toFixed(0)} ms`);
      const u = Object.entries(a.use).sort((x, y) => y[1] - x[1]), t = u.reduce((x, y) => x + y[1], 0); if (t) console.log('   moves: ' + u.map(([x, y]) => x + ' ' + pc(y, t)).join(', ')); }
  });
}
