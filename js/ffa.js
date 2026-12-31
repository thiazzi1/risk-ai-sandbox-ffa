// ================= FFA Rules Engine, Portals, Fixed/Prog/Expo Cards & Basic FFA Bot =================
// Works in both browser (window.FFA) and Node.js (module.exports) for headless simulation tests.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(root);
  else root.FFA = factory(root);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  // 6 high-contrast player palettes (mapped to CSS custom properties in styles.css)
  const PLAYERS = [
    { id: 0, key: 'blue',   name: 'Blue',   cls: 'p0', fill: 'var(--t0)', circ: 'var(--c0)', ink: 'var(--p0)' },
    { id: 1, key: 'red',    name: 'Red',    cls: 'p1', fill: 'var(--t1)', circ: 'var(--c1)', ink: 'var(--p1)' },
    { id: 2, key: 'green',  name: 'Green',  cls: 'p2', fill: 'var(--t2)', circ: 'var(--c2)', ink: 'var(--p2)' },
    { id: 3, key: 'yellow', name: 'Yellow', cls: 'p3', fill: 'var(--t3)', circ: 'var(--c3)', ink: 'var(--p3)' },
    { id: 4, key: 'purple', name: 'Purple', cls: 'p4', fill: 'var(--t4)', circ: 'var(--c4)', ink: 'var(--p4)' },
    { id: 5, key: 'orange', name: 'Orange', cls: 'p5', fill: 'var(--t5)', circ: 'var(--c5)', ink: 'var(--p5)' }
  ];

  // Official tournament presets (see docs/FFA_WORLD_CHAMPIONSHIP_SETTINGS.md)
  const PRESETS = {
    wc26_s1_jv: {
      id: 'wc26_s1_jv',
      name: 'WC S1 2026 — Jules Verne (6p 70% Fixed Unstable)',
      forId: 13049,
      map: 'mi',
      players: 6,
      mode: 'dom70',
      blizz: '0',
      fog: 'off',
      portals: 'unstable',
      deal: 'auto',
      cards: 'fixed',
      timer: '60',
      alliances: 'on',
      bot: 'basic'
    },
    wc26_classic: {
      id: 'wc26_classic',
      name: 'WC 2026 — Standard Fixed WD (6p)',
      forId: 8035,
      map: 'sw',
      players: 6,
      mode: 'dom',
      blizz: '0',
      fog: 'off',
      portals: 'off',
      deal: 'auto',
      cards: 'fixed',
      timer: '60',
      alliances: 'on',
      bot: 'basic'
    }
  };

  // Standard Risk: Global Domination starting troops per player count
  function startTroops(nPlayers, mapStart, liveCount) {
    const table = { 2: mapStart || 40, 3: 35, 4: 30, 5: 25, 6: 20 };
    const base = table[nPlayers] || Math.max(15, 50 - nPlayers * 5);
    const minPerPlayer = liveCount ? Math.ceil(liveCount / nPlayers) : 1;
    return Math.max(base, minPerPlayer);
  }

  // Round-1 turn-order compensation bonus in Risk: Global Domination
  function turnOrderBonus(nPlayers, seatIdx) {
    const tables = {
      2: [0, 3],
      3: [0, 1, 2],
      4: [0, 0, 1, 2],
      5: [0, 0, 0, 1, 2],
      6: [0, 0, 0, 1, 2, 3]
    };
    const t = tables[nPlayers];
    return t && seatIdx >= 0 && seatIdx < t.length ? t[seatIdx] : 0;
  }

  // 70% Domination territory target (matches Friends of Risk: ceil(live * 0.7), e.g., 42 -> 30)
  function dom70Target(liveCount) {
    return Math.ceil(liveCount * 0.7);
  }

  // Card sets & values (Fixed / Progressive / Exponential)
  function isSet(cs) {
    if (!cs || cs.length !== 3) return false;
    if (cs.some(c => c.s === 3)) return true;
    const a = cs[0].s, b = cs[1].s, c = cs[2].s;
    return (a === b && b === c) || (a !== b && b !== c && a !== c);
  }

  function fixedSetValue(cs) {
    if (!isSet(cs)) return 0;
    const nw = [];
    for (let i = 0; i < 3; i++) if (cs[i].s !== 3) nw.push(cs[i].s);
    if (nw.length <= 1) return 10; // 2+ wilds complete one of each
    if (nw.length === 2) return nw[0] !== nw[1] ? 10 : [4, 6, 8][nw[0]];
    if (nw[0] === nw[1] && nw[1] === nw[2]) return [4, 6, 8][nw[0]];
    return 10;
  }

  const EXPO_SEQ = [4, 6, 8, 10, 15, 20, 30, 40, 60, 80, 120, 160, 240, 320, 480, 640];
  function progTradeVal(k) {
    return k < 5 ? [4, 6, 8, 10, 12][k] : 15 + 5 * (k - 5);
  }
  function expoTradeVal(k) {
    if (k < EXPO_SEQ.length) return EXPO_SEQ[k];
    return Math.min(9999, Math.round(EXPO_SEQ[EXPO_SEQ.length - 1] * Math.pow(1.5, k - EXPO_SEQ.length + 1)));
  }

  function setValue(cs, cardMode, tradeCount) {
    if (!isSet(cs)) return 0;
    if (cardMode === 'fixed') return fixedSetValue(cs);
    if (cardMode === 'expo') return expoTradeVal(tradeCount);
    return progTradeVal(tradeCount);
  }

  function bonusSpot(cs, S, p) {
    for (const c of cs) if (c.t >= 0 && S.o[c.t] === p) return c.t;
    return -1;
  }

  function bestSet(hand, S, p, cardMode, tradeCount) {
    let best = null, bs = -1e9;
    const n = hand.length;
    for (let a = 0; a < n; a++) {
      for (let b = a + 1; b < n; b++) {
        for (let c = b + 1; c < n; c++) {
          const cs = [hand[a], hand[b], hand[c]];
          if (!isSet(cs)) continue;
          const v = setValue(cs, cardMode, tradeCount);
          const ownBon = bonusSpot(cs, S, p) >= 0 ? 1 : 0;
          const wilds = (cs[0].s === 3 ? 1 : 0) + (cs[1].s === 3 ? 1 : 0) + (cs[2].s === 3 ? 1 : 0);
          const sc = v * 20 + ownBon * 6 - wilds * 3;
          if (sc > bs) { bs = sc; best = [a, b, c]; }
        }
      }
    }
    return best;
  }

  // ---------- Portals (Stable & Unstable) ----------
  function portalCount(liveCount) {
    return Math.max(2, Math.min(5, Math.round(liveCount / 8)));
  }

  // Choose k live territories that are pairwise non-adjacent on baseAdj
  function pickPortals(baseAdj, live, count, rng, excludeSet) {
    const pool0 = live.filter(i => !excludeSet || !excludeSet.has(i));
    let best = [];
    for (let attempt = 0; attempt < 40; attempt++) {
      const a = pool0.slice();
      for (let i = a.length - 1; i > 0; i--) {
        const j = (rng() * (i + 1)) | 0;
        const tmp = a[i]; a[i] = a[j]; a[j] = tmp;
      }
      const picked = [];
      const blocked = new Set();
      for (const t of a) {
        if (blocked.has(t)) continue;
        picked.push(t);
        blocked.add(t);
        for (const nb of baseAdj[t]) blocked.add(nb);
        if (picked.length >= count) break;
      }
      if (picked.length > best.length) best = picked;
      if (best.length >= count) break;
    }
    return best.sort((x, y) => x - y);
  }

  function initPortals(ctx, mode, rng, excludeSet) {
    if (!ctx.baseAdj) ctx.baseAdj = ctx.adj.map(a => a.slice());
    const ps = { mode: mode || 'off', nodes: [], open: false, round: 0 };
    if (ps.mode === 'stable' || ps.mode === 'unstable') {
      ps.nodes = pickPortals(ctx.baseAdj, ctx.live, portalCount(ctx.live.length), rng, excludeSet);
      ps.open = true; // Round 1 starts with active portals
    }
    syncPortalAdj(ctx, ps);
    return ps;
  }

  // Advance Unstable Portals at the start of a new round (roundIdx = 0, 1, 2, ...).
  // Odd roundIdx (Round 2, 4, 6...) -> relocate & CLOSED (warning).
  // Even roundIdx (Round 3, 5, 7...) -> OPEN in those locations.
  // Returns 'moved_closed' | 'opened' | null.
  function updatePortalsForRound(ctx, ps, roundIdx, rng, excludeSet) {
    if (!ps || ps.mode !== 'unstable' || ps.round === roundIdx) return null;
    ps.round = roundIdx;
    if (roundIdx % 2 === 1) {
      ps.nodes = pickPortals(ctx.baseAdj, ctx.live, portalCount(ctx.live.length), rng, excludeSet);
      ps.open = false;
      syncPortalAdj(ctx, ps);
      return 'moved_closed';
    } else {
      ps.open = true;
      syncPortalAdj(ctx, ps);
      return 'opened';
    }
  }

  function syncPortalAdj(ctx, ps) {
    if (!ctx.baseAdj) ctx.baseAdj = ctx.adj.map(a => a.slice());
    const n = ctx.baseAdj.length;
    ctx.adj = new Array(n);
    for (let i = 0; i < n; i++) ctx.adj[i] = ctx.baseAdj[i].slice();
    if (ps && ps.open && ps.nodes.length >= 2) {
      for (let i = 0; i < ps.nodes.length; i++) {
        const a = ps.nodes[i];
        for (let j = 0; j < ps.nodes.length; j++) {
          if (i === j) continue;
          const b = ps.nodes[j];
          if (!ctx.adj[a].includes(b)) ctx.adj[a].push(b);
        }
      }
    }
  }

  function isPortalLink(ctx, ps, f, t) {
    if (!ps || !ps.open || !ctx.baseAdj) return false;
    return ps.nodes.includes(f) && ps.nodes.includes(t) && !ctx.baseAdj[f].includes(t);
  }

  // ---------- N-Player Board Helpers ----------
  function countPlayer(S, p, ctx) {
    let terr = 0, tr = 0;
    for (const i of ctx.live) {
      if (S.o[i] === p) { terr++; tr += S.t[i]; }
    }
    return [terr, tr];
  }

  function alivePlayers(S, nPlayers, ctx) {
    const out = [];
    for (let p = 0; p < nPlayers; p++) {
      for (const i of ctx.live) { if (S.o[i] === p) { out.push(p); break; } }
    }
    return out;
  }

  function isAlive(S, p, ctx) {
    for (const i of ctx.live) if (S.o[i] === p) return true;
    return false;
  }

  function enemyNbrN(S, i, p, ctx) {
    for (const w of ctx.adj[i]) if (S.o[w] >= 0 && S.o[w] !== p) return true;
    return false;
  }

  function connectedN(S, a, b, p, ctx) {
    if (a === b) return true;
    const seen = new Uint8Array(S.o.length);
    seen[a] = 1;
    const q = [a];
    for (let qi = 0; qi < q.length; qi++) {
      const v = q[qi];
      for (const w of ctx.adj[v]) {
        if (seen[w] || S.o[w] !== p) continue;
        if (w === b) return true;
        seen[w] = 1;
        q.push(w);
      }
    }
    return false;
  }

  function incomeN(S, p, ctx, capSet) {
    let c = 0;
    for (const i of ctx.live) if (S.o[i] === p) c++;
    if (c === 0) return 0;
    let r = Math.max(3, Math.floor(c / 3));
    for (const ct of ctx.conts) {
      if (!ct.m.length) continue;
      let all = true;
      for (const i of ct.m) if (S.o[i] !== p) { all = false; break; }
      if (all) r += ct.bonus;
    }
    if (capSet) for (const k of capSet) if (S.o[k] === p) r += 2;
    return r;
  }

  // Check if any player has met a victory condition.
  // Returns { winner, how } or null.
  function checkWinner(S, nPlayers, ctx, opts) {
    const al = alivePlayers(S, nPlayers, ctx);
    if (al.length === 1) return { winner: al[0], how: 'elimination' };
    if (opts.mode === 'dom70') {
      const target = opts.target70 || dom70Target(ctx.live.length);
      for (const p of al) {
        if (countPlayer(S, p, ctx)[0] >= target) return { winner: p, how: 'dom70' };
      }
    }
    if (opts.mode === 'caps' && opts.capSet && opts.capSet.size > 0 && opts.roundIdx >= 3) {
      let owner = -2;
      for (const k of opts.capSet) {
        const o = S.o[k];
        if (owner === -2) owner = o;
        else if (o !== owner) { owner = -1; break; }
      }
      if (owner >= 0) return { winner: owner, how: 'capitals' };
    }
    return null;
  }

  // Auto-deal territories evenly and auto-place starting troops (Risk GD "Auto" placement)
  function autoSetup(S, nPlayers, ctx, mapStart, rng) {
    const live = ctx.live.slice();
    for (let i = live.length - 1; i > 0; i--) {
      const j = (rng() * (i + 1)) | 0;
      const tmp = live[i]; live[i] = live[j]; live[j] = tmp;
    }
    S.o.fill(-1);
    S.t.fill(0);
    const byP = Array.from({ length: nPlayers }, () => []);
    for (let i = 0; i < live.length; i++) {
      const p = i % nPlayers;
      const t = live[i];
      S.o[t] = p;
      S.t[t] = 1;
      byP[p].push(t);
    }
    const perP = startTroops(nPlayers, mapStart, live.length);
    for (let p = 0; p < nPlayers; p++) {
      const owned = byP[p];
      let rem = Math.max(0, perP - owned.length);
      while (rem > 0) {
        const t = owned[(rng() * owned.length) | 0];
        S.t[t]++;
        rem--;
      }
    }
    return perP;
  }

  // Semi-auto deal: random territories with 1 troop each (players place remaining troops)
  function semiDeal(S, nPlayers, ctx, rng) {
    const live = ctx.live.slice();
    for (let i = live.length - 1; i > 0; i--) {
      const j = (rng() * (i + 1)) | 0;
      const tmp = live[i]; live[i] = live[j]; live[j] = tmp;
    }
    S.o.fill(-1);
    S.t.fill(0);
    for (let i = 0; i < live.length; i++) {
      const p = i % nPlayers;
      S.o[live[i]] = p;
      S.t[live[i]] = 1;
    }
  }

  // ---------- Alliances Helper ----------
  function makeAlliances(nPlayers) {
    const a = [];
    for (let i = 0; i < nPlayers; i++) a.push(new Uint8Array(nPlayers));
    return a;
  }
  function isAllied(alliances, a, b) {
    return !!(alliances && a >= 0 && b >= 0 && a !== b && alliances[a] && alliances[a][b]);
  }
  function setAllied(alliances, a, b, val) {
    if (!alliances || a === b || a < 0 || b < 0) return;
    alliances[a][b] = alliances[b][a] = val ? 1 : 0;
  }

  // ---------- Basic FFA Bot ----------
  // Sensible, fast heuristic bot that supports 2-6 players, 70% Domination, World Domination,
  // Capitals, Fixed/Progressive/Exponential cards, Unstable/Stable Portals, mid-turn elimination
  // trades, and Alliances.
  function basicDraftPick(S, p, ctx, freeSet, rng) {
    // Score free territories: prefer completing/blocking continents & decent connectivity
    let best = -1, bs = -1e9;
    for (const i of freeSet) {
      let sc = (ctx.bc ? ctx.bc[i] : 0) * 0.2 + (rng ? rng() * 0.05 : 0);
      for (const ct of ctx.conts) {
        if (!ct.m.includes(i)) continue;
        let mine = 0, fr = 0, other = 0;
        const owners = new Set();
        for (const t of ct.m) {
          if (freeSet.has(t)) fr++;
          else if (S.o[t] === p) mine++;
          else if (S.o[t] >= 0) { other++; owners.add(S.o[t]); }
        }
        if (fr === 1 && mine === ct.m.length - 1) sc += 50 + ct.bonus * 5; // complete bonus
        else if (fr === 1 && owners.size === 1) sc += 40 + ct.bonus * 4;   // block rival bonus
        else if (other === 0 && mine > 0) sc += 10 + mine * 3 + ct.bonus;
        else if (other === 0) sc += ct.bonus * 0.8;
      }
      for (const w of ctx.adj[i]) if (S.o[w] === p) sc += 2.5;
      if (sc > bs) { bs = sc; best = i; }
    }
    return best;
  }

  function basicPlaceTroops(S, p, ctx, pool, rng) {
    const owned = ctx.live.filter(i => S.o[i] === p);
    if (!owned.length || pool <= 0) return [];
    const front = owned.filter(i => enemyNbrN(S, i, p, ctx));
    const cands = front.length ? front : owned;
    // Pick 1-2 best border territories (near incomplete own continents or high degree)
    const scored = cands.map(i => {
      let sc = (ctx.adj[i].length) * 0.8 + (rng ? rng() * 0.5 : 0);
      for (const ct of ctx.conts) {
        if (!ct.m.includes(i)) continue;
        const mine = ct.m.filter(t => S.o[t] === p).length;
        sc += (mine / Math.max(1, ct.m.length)) * (ct.bonus + 3);
      }
      return [sc, i];
    }).sort((a, b) => b[0] - a[0]);
    const placements = [];
    if (scored.length === 1 || pool <= 4) {
      S.t[scored[0][1]] += pool;
      placements.push([scored[0][1], pool]);
    } else {
      const a = Math.ceil(pool * 0.65), b = pool - a;
      S.t[scored[0][1]] += a;
      S.t[scored[1][1]] += b;
      placements.push([scored[0][1], a], [scored[1][1], b]);
    }
    return placements;
  }

  function basicCapPick(S, p, ctx) {
    let best = -1, bs = -1;
    for (const i of ctx.live) {
      if (S.o[i] !== p) continue;
      const s = S.t[i] * 2 + ctx.adj[i].length + (ctx.bc ? ctx.bc[i] * 0.1 : 0);
      if (s > bs) { bs = s; best = i; }
    }
    return best;
  }

  function shouldBotTrade(hand, S, p, ctx, opts) {
    const bs = bestSet(hand, S, p, opts.cards, S.k);
    if (!bs) return null;
    if (hand.length >= 5) return bs;
    const cs = bs.map(i => hand[i]);
    const val = setValue(cs, opts.cards, S.k);
    if (opts.cards === 'fixed') {
      if (val >= 10) return bs;
      if (val >= 8 && hand.length >= 4) return bs;
      if (val >= 6 && hand.length >= 4 && countPlayer(S, p, ctx)[1] <= 12) return bs;
      // Trade early if close to 70% win
      if (opts.mode === 'dom70') {
        const target = opts.target70 || dom70Target(ctx.live.length);
        if (countPlayer(S, p, ctx)[0] >= target - 8) return bs;
      }
      return null;
    }
    // Progressive / Exponential: trade on 4+ or if trade value is large relative to board
    if (hand.length >= 4 || val >= 10) return bs;
    return null;
  }

  // Score candidate front territories for deploying troops
  function scoreDeploySpots(S, p, ctx, opts) {
    const nP = opts.nPlayers;
    const terrCount = new Int16Array(nP);
    const troopCount = new Int32Array(nP);
    for (const i of ctx.live) {
      const o = S.o[i];
      if (o >= 0 && o < nP) { terrCount[o]++; troopCount[o] += S.t[i]; }
    }
    let leader = -1, leadT = -1;
    for (let q = 0; q < nP; q++) {
      if (q !== p && terrCount[q] > leadT) { leadT = terrCount[q]; leader = q; }
    }
    const target70 = opts.mode === 'dom70' ? (opts.target70 || dom70Target(ctx.live.length)) : 999;

    // Identify continents held by opponents or nearly held by p
    const contInfo = ctx.conts.map(ct => {
      let mine = 0, owner = -2;
      for (const i of ct.m) {
        if (S.o[i] === p) mine++;
        if (owner === -2) owner = S.o[i];
        else if (owner !== S.o[i]) owner = -1;
      }
      return { ct, mine, missing: ct.m.length - mine, fullOwner: owner };
    });

    const owned = ctx.live.filter(i => S.o[i] === p);
    const front = owned.filter(i => enemyNbrN(S, i, p, ctx));
    const cands = front.length ? front : owned;

    return cands.map(i => {
      let sc = Math.min(S.t[i], 30) * 0.45 + (opts.rng ? opts.rng() * 0.5 : 0);
      if (opts.portals && opts.portals.open && opts.portals.nodes.includes(i)) sc += 3;
      let weakestEnemy = 999;
      for (const w of ctx.adj[i]) {
        const ow = S.o[w];
        if (ow < 0 || ow === p) continue;
        if (S.t[w] < weakestEnemy) weakestEnemy = S.t[w];
        const allied = opts.alliancesOn && isAllied(opts.alliances, p, ow);
        const mult = allied && terrCount[ow] < Math.floor(target70 * 0.75) ? 0.25 : 1;
        // Prefer spots adjacent to weak enemies or elimination targets
        if (S.t[w] <= 2) sc += 3 * mult;
        if (terrCount[ow] <= 3) sc += (10 + (opts.hands ? opts.hands[ow].length * 5 : 0)) * mult;
        if (ow === leader && leadT >= Math.floor(target70 * 0.65)) sc += 12;
        // Check if w belongs to a continent we can complete or break
        for (const ci of contInfo) {
          if (!ci.ct.m.includes(w)) continue;
          if (ci.missing <= 2 && ci.missing > 0) sc += (14 + ci.ct.bonus * 3) / ci.missing * mult;
          if (ci.fullOwner === ow && ow >= 0) sc += (10 + ci.ct.bonus * 2.5) * mult;
        }
      }
      // Guard own held continent entrance
      for (const ci of contInfo) {
        if (ci.fullOwner === p && ci.ct.m.includes(i)) sc += 4 + ci.ct.bonus * 1.2;
      }
      if (weakestEnemy < 999) sc += 4 / Math.sqrt(weakestEnemy);
      return [sc, i];
    }).sort((a, b) => b[0] - a[0]);
  }

  // Run one complete bot turn for player p.
  // deps: { bbBattle, attack, doTrade, onEliminate, checkWin, isCap, rec }
  function basicBotTurn(S, p, ctx, opts, deps) {
    const rng = opts.rng || Math.random;
    const nP = opts.nPlayers;
    const target70 = opts.mode === 'dom70' ? (opts.target70 || dom70Target(ctx.live.length)) : 999;
    const rec = deps.rec || null;
    const isCap = deps.isCap || (() => false);

    // 1. Optional or forced card trade at start of turn
    let extra = opts.extra || 0;
    if (opts.hands) {
      let guard = 0;
      while (guard++ < 4) {
        const bs = shouldBotTrade(opts.hands[p], S, p, ctx, opts);
        if (!bs) break;
        const r = deps.doTrade(p, bs);
        extra += r.v;
        rec && rec('trade', r.spot, -1, r.v, 0, true, r);
        if (opts.hands[p].length < 5) break;
      }
    }

    // 2. Deploy reinforcements
    const baseInc = incomeN(S, p, ctx, opts.capSet);
    const totalDeploy = baseInc + extra;
    const deployTroops = amount => {
      if (amount <= 0) return;
      const spots = scoreDeploySpots(S, p, ctx, opts);
      if (!spots.length) return;
      // Concentrate on best spot (or split 75/25 if large deploy and 2 strong spots)
      if (spots.length >= 2 && amount >= 8 && spots[1][0] >= spots[0][0] * 0.85) {
        const a = Math.ceil(amount * 0.75), b = amount - a;
        S.t[spots[0][1]] += a;
        rec && rec('deploy', spots[0][1], -1, a);
        S.t[spots[1][1]] += b;
        rec && rec('deploy', spots[1][1], -1, b);
      } else {
        S.t[spots[0][1]] += amount;
        rec && rec('deploy', spots[0][1], -1, amount);
      }
    };
    deployTroops(totalDeploy);

    // 3. Attack phase
    let attacksMade = 0;
    let wonGame = false;
    while (attacksMade < 80) {
      const winNow = deps.checkWin ? deps.checkWin() : checkWinner(S, nP, ctx, opts);
      if (winNow) { wonGame = true; break; }

      // Tally player territories & find leader
      const terrCount = new Int16Array(nP);
      for (const i of ctx.live) { const o = S.o[i]; if (o >= 0 && o < nP) terrCount[o]++; }
      const myTerr = terrCount[p];
      let leader = -1, leadT = -1;
      for (let q = 0; q < nP; q++) if (q !== p && terrCount[q] > leadT) { leadT = terrCount[q]; leader = q; }
      const aliveCnt = terrCount.reduce((acc, v) => acc + (v > 0 ? 1 : 0), 0);

      // Continent state
      const contFull = new Map();
      const contMine = new Map();
      for (const ct of ctx.conts) {
        let m = 0, fo = -2;
        for (const i of ct.m) {
          if (S.o[i] === p) m++;
          if (fo === -2) fo = S.o[i];
          else if (fo !== S.o[i]) fo = -1;
        }
        contFull.set(ct, fo);
        contMine.set(ct, m);
      }

      let best = null, bestSc = -1e9;
      for (const f of ctx.live) {
        if (S.o[f] !== p || S.t[f] < 2) continue;
        const a = S.t[f] - 1;
        for (const w of ctx.adj[f]) {
          const ow = S.o[w];
          if (ow < 0 || ow === p) continue;
          const d = S.t[w];
          const cap = isCap(w);
          const bp = deps.bbBattle(a, d, cap).p;

          // Check strategic motives
          let completes = false, breaks = false, contBonus = 0;
          for (const ct of ctx.conts) {
            if (!ct.m.includes(w)) continue;
            if (contMine.get(ct) === ct.m.length - 1) { completes = true; contBonus = Math.max(contBonus, ct.bonus); }
            if (contFull.get(ct) === ow && ow >= 0) { breaks = true; contBonus = Math.max(contBonus, ct.bonus); }
          }
          const isKill = terrCount[ow] === 1;
          const isWinningMove = (opts.mode === 'dom70' && myTerr + 1 >= target70) || (aliveCnt === 2 && isKill);
          const isNearWin = opts.mode === 'dom70' && myTerr >= target70 - 5;
          const needCard = !S.cap;
          const allied = opts.alliancesOn && isAllied(opts.alliances, p, ow) && aliveCnt > 2;

          // Minimum acceptable win odds
          let minP = 0.78;
          if (isWinningMove) minP = 0.40;
          else if (isKill && opts.hands && opts.hands[ow].length >= 2) minP = 0.62;
          else if (completes || (breaks && ow === leader)) minP = 0.68;
          else if (isNearWin) minP = 0.64;
          else if (needCard) minP = 0.60;
          else if (d === 1 && a >= 3) minP = 0.72;

          if (allied && !isWinningMove && !(ow === leader && leadT >= Math.floor(target70 * 0.75))) {
            minP = Math.max(minP, 0.96); // avoid betraying allies unless overwhelming / leader / winning
          }
          if (bp < minP) continue;
          // Don't burn a medium stack on a poor troop-trade unless high priority
          if (!isWinningMove && !needCard && !completes && !breaks && !isKill && !isNearWin && a < d * 1.45 && d > 1) continue;

          let sc = bp * 25 - d * 1.5 + Math.min(a, 20) * 0.25;
          if (isWinningMove) sc += 200;
          if (completes) sc += 30 + contBonus * 5;
          if (breaks) sc += (ow === leader ? 28 : 16) + contBonus * 3;
          if (isKill) sc += 28 + (opts.hands ? opts.hands[ow].length * 14 : 0);
          else if (terrCount[ow] <= 3 && opts.hands && opts.hands[ow].length >= 3) sc += 14;
          if (needCard && d <= 2) sc += 15;
          if (isNearWin && d <= 2) sc += 18;
          if (opts.portals && opts.portals.open && opts.portals.nodes.includes(w)) sc += 3;
          if (allied && !isWinningMove) sc -= 35;
          sc += rng() * 0.5;

          if (sc > bestSc) { bestSc = sc; best = [f, w, a, d]; }
        }
      }

      if (!best) break;
      const [f, w, a0, d0] = best;
      const prevOwner = S.o[w];
      const viaPortal = isPortalLink(ctx, opts.portals, f, w);
      const won = deps.attack(S, f, w, rng);
      attacksMade++;
      if (won) {
        S.cap = 1;
        // Move-in troop split: keep troops where they border enemies
        const surv = S.t[w];
        const mn = Math.min(3, surv);
        if (surv > mn) {
          const fEnemy = enemyNbrN(S, f, p, ctx);
          const wEnemy = enemyNbrN(S, w, p, ctx);
          let moveIn = surv;
          if (fEnemy && !wEnemy) moveIn = mn;
          else if (fEnemy && wEnemy) {
            // Check if f is an entrance to a held continent
            let fHeld = false;
            for (const ct of ctx.conts) {
              if (ct.m.includes(f) && ct.m.every(x => S.o[x] === p)) { fHeld = true; break; }
            }
            if (fHeld && surv >= 6) moveIn = Math.max(mn, surv - Math.min(3, Math.floor(surv / 3)));
          }
          if (moveIn !== surv) {
            S.t[w] = moveIn;
            S.t[f] = 1 + (surv - moveIn);
          }
        }
      }
      rec && rec('attack', f, w, a0, d0, won, { portal: viaPortal, prevOwner });

      // Handle elimination & card spoils
      if (won && prevOwner >= 0 && !isAlive(S, prevOwner, ctx)) {
        const stolen = deps.onEliminate ? deps.onEliminate(p, prevOwner) : 0;
        rec && rec('elim', w, -1, prevOwner, stolen, true);
        const winAfter = deps.checkWin ? deps.checkWin() : checkWinner(S, nP, ctx, opts);
        if (winAfter) { wonGame = true; break; }
        // Forced mid-turn trade if now holding 5+ cards
        if (opts.hands) {
          let g2 = 0;
          while (opts.hands[p].length >= 5 && g2++ < 4) {
            const bs = bestSet(opts.hands[p], S, p, opts.cards, S.k);
            if (!bs) break;
            const r = deps.doTrade(p, bs);
            rec && rec('trade', r.spot, -1, r.v, 0, true, r);
            deployTroops(r.v);
          }
        }
      }

      // Stop if won immediately
      const winAfterAtk = deps.checkWin ? deps.checkWin() : checkWinner(S, nP, ctx, opts);
      if (winAfterAtk) { wonGame = true; break; }
    }

    if (wonGame) return;

    // 4. Fortify phase: move largest trapped interior stack to the best connected border
    let bigInt = -1, bigT = 1;
    for (const i of ctx.live) {
      if (S.o[i] === p && S.t[i] > bigT && !enemyNbrN(S, i, p, ctx)) {
        bigT = S.t[i];
        bigInt = i;
      }
    }
    if (bigInt >= 0) {
      // BFS to find all connected friendly borders
      const seen = new Uint8Array(S.o.length);
      seen[bigInt] = 1;
      const q = [bigInt];
      const borders = [];
      for (let qi = 0; qi < q.length; qi++) {
        const v = q[qi];
        for (const w of ctx.adj[v]) {
          if (seen[w] || S.o[w] !== p) continue;
          seen[w] = 1;
          q.push(w);
          if (enemyNbrN(S, w, p, ctx)) borders.push(w);
        }
      }
      if (borders.length) {
        let bestDest = borders[0], bestSc = -1e9;
        for (const d of borders) {
          let sc = S.t[d] * 0.3;
          for (const ct of ctx.conts) {
            if (ct.m.includes(d) && ct.m.every(x => S.o[x] === p)) sc += 10 + ct.bonus * 2;
          }
          if (opts.portals && opts.portals.open && opts.portals.nodes.includes(d)) sc += 4;
          for (const nb of ctx.adj[d]) if (S.o[nb] >= 0 && S.o[nb] !== p) sc += 1.5;
          if (sc > bestSc) { bestSc = sc; bestDest = d; }
        }
        const mv = S.t[bigInt] - 1;
        if (mv > 0) {
          const viaPortal = isPortalLink(ctx, opts.portals, bigInt, bestDest);
          S.t[bestDest] += mv;
          S.t[bigInt] = 1;
          rec && rec('fortify', bigInt, bestDest, mv, 0, true, { portal: viaPortal });
        }
      }
    }
  }

  // Pluggable per-seat bot registry so different FFA bots can play against each other
  const BOTS = {};
  function registerBot(key, impl) { BOTS[key] = impl; }
  function getBot(key) { return BOTS[key] || BOTS.basic; }
  registerBot('basic', {
    key: 'basic',
    name: 'Basic FFA Bot',
    shortName: 'Basic',
    draftPick: basicDraftPick,
    placeTroops: basicPlaceTroops,
    capPick: basicCapPick,
    playTurn: basicBotTurn
  });

  return {
    PLAYERS,
    PRESETS,
    BOTS,
    registerBot,
    getBot,
    startTroops,
    turnOrderBonus,
    dom70Target,
    isSet,
    fixedSetValue,
    progTradeVal,
    expoTradeVal,
    setValue,
    bonusSpot,
    bestSet,
    portalCount,
    pickPortals,
    initPortals,
    updatePortalsForRound,
    syncPortalAdj,
    isPortalLink,
    countPlayer,
    alivePlayers,
    isAlive,
    enemyNbrN,
    connectedN,
    incomeN,
    checkWinner,
    autoSetup,
    semiDeal,
    makeAlliances,
    isAllied,
    setAllied,
    basicDraftPick,
    basicPlaceTroops,
    basicCapPick,
    shouldBotTrade,
    basicBotTurn
  };
});
