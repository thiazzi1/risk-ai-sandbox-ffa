// The finisher: can I win the whole game this turn for certain? If so, exactly how.
// "Certain" means every battle is a 100% Balanced Blitz win, counting only the survivors I'd have with the worst possible result each time.
(function (root) {
  'use strict';
  const SURE = 1 - 1e-9, caches = new WeakMap();
  // the fewest attackers that always beat d defenders, and how many of them are sure to survive
  function certain(d, bb) {
    let m = caches.get(bb); if (!m) caches.set(bb, m = new Map()); let r = m.get(d); if (r) return r;
    const ok = a => bb(a, d, false).p >= SURE; let lo = 0, hi = Math.max(2, d); while (!ok(hi)) { lo = hi; hi = Math.ceil(hi * 1.3) + 1; if (hi > 60 * d + 200) { m.set(d, r = { a: 1e9, s: 0 }); return r; } }
    while (hi - lo > 1) { const k = (lo + hi) >> 1; if (ok(k)) hi = k; else lo = k; }
    const w = bb(hi, d, false).w; let s = 1; while (s < hi && !(w[s] > 0)) s++; m.set(d, r = { a: hi, s }); return r;
  }
  // R: troops still to place. Returns null, or { deploys: [[territory, troops]], steps: [{ f, w, commit, send }] } in order.
  // send = the fewest troops that must end up on w; the rest stay on f for its later attacks.
  function surePlan(S, p, R, ctx, bb) {
    const foes = [], fronts = []; let mine = R, theirs = 0;
    for (const i of ctx.live) if (S.o[i] === p) { mine += S.t[i] - 1; if (S.t[i] + R >= 2 && ctx.adj[i].some(j => S.o[j] >= 0 && S.o[j] !== p)) fronts.push(i); } else if (S.o[i] >= 0) { foes.push(i); theirs += S.t[i]; }
    if (!foes.length || !fronts.length || mine < theirs + foes.length) return null;                 // quick no: a certain win always costs more than this
    fronts.sort((a, b) => S.t[b] - S.t[a]); const C = new Map(foes.map(i => [i, certain(S.t[i], bb)])); let best = null;
    const attempt = src => {
      // spread out from the chosen stacks, strongest first, so every enemy territory has one attacker
      const par = new Map(), kids = new Map(), order = []; let wave = src.slice(); for (const s of src) kids.set(s, []);
      const q = wave; for (let k = 0; k < q.length; k++) for (const w of ctx.adj[q[k]]) if (C.has(w) && !par.has(w)) { par.set(w, q[k]); kids.get(q[k]).push(w); kids.set(w, []); order.push(w); q.push(w); }
      if (order.length < foes.length) return;
      // a lone end territory goes to another of my stacks if that one can spare the troops
      const spare = new Map(); for (const f of fronts) if (!src.includes(f)) spare.set(f, S.t[f] - 1);
      for (let k = order.length - 1; k >= 0; k--) { const w = order[k]; if (kids.get(w).length) continue; for (const [f, v] of spare) if (v >= C.get(w).a && ctx.adj[w].includes(f)) { const a = kids.get(par.get(w)); a.splice(a.indexOf(w), 1); par.set(w, f); if (!kids.has(f)) kids.set(f, []); kids.get(f).push(w); spare.set(f, v - C.get(w).a); break; } }
      const need = new Map(), sum = v => kids.get(v).reduce((a, w) => a + need.get(w), 0);          // troops that must set off towards each territory
      for (let k = order.length - 1; k >= 0; k--) { const w = order[k], c = C.get(w); need.set(w, c.a + Math.max(0, 1 + sum(w) - c.s)); }
      const dep = []; let tot = 0; for (const [s, k] of kids) if (k.length && S.o[s] === p) { const d = sum(s) - (S.t[s] - 1); if (d > 0) { dep.push([s, d]); tot += d; } }
      if (tot > R || (best && tot >= best.tot)) return; best = { tot, kids, need, dep, sum };
    };
    const K = Math.min(6, fronts.length); for (const f of fronts.slice(0, 12)) { attempt([f]); if (best && !best.tot) break; } for (let k = 2; k <= K && !(best && !best.tot); k++) attempt(fronts.slice(0, k)); if (!best) attempt(fronts);
    if (!best) return null;
    const steps = [], roots = [...best.kids.keys()].filter(s => S.o[s] === p && best.kids.get(s).length), go = v => { for (const w of best.kids.get(v)) { steps.push({ f: v, w, commit: C.get(w).a, send: 1 + best.sum(w) }); go(w); } }; roots.forEach(go);
    const dep = best.dep.map(x => x.slice()), left = R - best.tot; if (left > 0) { const f = steps[0].f, d = dep.find(x => x[0] === f); if (d) d[1] += left; else dep.push([f, left]); }
    return { deploys: dep, steps };
  }
  const api = { surePlan, certain }; if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.FINISHER = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
