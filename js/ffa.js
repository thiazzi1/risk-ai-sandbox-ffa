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
      name: 'WC 2026 — Classic Fixed WD (6p)',
      forId: 8035,
      map: 'cl',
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
      const bTot0 = opts.ledger ? boardTotalTroops(S, ctx) : 0;
      const bInc0 = (opts.ledger && prevOwner >= 0) ? incomeN(S, prevOwner, ctx, opts.capSet) : 0;
      const won = deps.attack(S, f, w, rng);
      if (opts.ledger && prevOwner >= 0) {
        const bKilled = won ? d0 : Math.max(0, d0 - S.t[w]);
        const bInc1 = isAlive(S, prevOwner, ctx) ? incomeN(S, prevOwner, ctx, opts.capSet) : 0;
        recordAttackKarma(opts.ledger, p, prevOwner, bKilled, Math.max(0, bInc0 - bInc1), bTot0, false);
      }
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

  // ---------- Shared Public Karma Ledger & Single-Roll Combat ----------
  // Publicly observable record of what actor A did to victim B on A's own turn:
  //   delta = (B_troops_killed + B_income_denied) / max(20, board_troops_at_time)
  // Maintains both a permanent (non-fading) balance and a recent (decayed) tally.
  function boardTotalTroops(S, ctx) {
    let tot = 0;
    for (const i of ctx.live) tot += S.t[i];
    return tot;
  }

  // Public Risk: GD emote vocabulary (purely public / allied signals, zero hidden info)
  const EMOTES = {
    alliance_req:    { icon: '🤝', label: 'Alliance?' },
    alliance_accept: { icon: '🤝', label: 'Allied' },
    alliance_break:  { icon: '💔', label: 'Break alliance' },
    fist_bump:       { icon: '🤜', label: 'Good neighbor' },
    attack_target:   { icon: '🎯', label: 'Attack' },
    thumbs_up:       { icon: '👍', label: 'Yes' },
    thumbs_down:     { icon: '👎', label: 'No' },
    frown:           { icon: '😠', label: 'Warning' },
    furious:         { icon: '🤬', label: 'Final warning' },
    gg:              { icon: '🏳️', label: 'Good game' },
    victory:         { icon: '🏆', label: 'Stop leader!' },
    cards:           { icon: '🃏', label: 'Card block' },
    attack_me:       { icon: '🛡️', label: 'Take card here' },
    dab:             { icon: '😎', label: '69!' },
    // From a game between six grandmasters (docs/EMOTES.md). Seer 9 and people use these; older bots take no notice of them
    angry:           { icon: '😡', label: 'Angry' },
    heart:           { icon: '❤️', label: 'Heart' },
    thanks:          { icon: '🙏', label: 'Thanks!' },
    well_played:     { icon: '👏', label: 'Well played!' },
    oops:            { icon: '😬', label: 'Oooops!' },
    really:          { icon: '🤨', label: 'Really?' },
    cry:             { icon: '😭', label: 'Crying' },
    good_luck:       { icon: '🍀', label: 'Good luck!' },
    good_game:       { icon: '🤝', label: 'Good game!' },
    // From the players' own emote guide (docs/EMOTES.md). Seer 10 and people use these
    surprise:        { icon: '😮', label: 'Did you see that?' },
    bored:           { icon: '😴', label: 'Bored' },
    sorry:           { icon: '🙇', label: 'Sorry, I need to attack you' }
  };
  // Ally chat: you can only send these to someone you're allied with, and only they see them. Everything else is said to the whole table
  const ALLY_ONLY = new Set(['attack_target', 'attack_me', 'sorry', 'thumbs_up', 'thumbs_down', 'heart']);
  const canSee = (e, q) => !ALLY_ONLY.has(e.type) || e.to < 0 || e.to === q || e.from === q;
  // Two or three emotes in a row that mean something together. The order matters
  const PHRASES = {
    together:   ['attack_target', 'thumbs_up', 'thumbs_down'],   // shall we attack X together?
    or_else:    ['attack_target', 'sorry'],                      // help me with X or I'll attack you
    passing:    ['sorry', 'attack_target'],                      // I have to come through you to get to X
    through_me: ['attack_me', 'attack_target'],                  // you can come through me to get to X
    break_back: ['sorry', 'attack_me']                           // I have to break your bonus, feel free to break mine
  };
  function emitPhrase(L, round, from, to, key, target) {
    const parts = PHRASES[key]; if (!parts) return emitEmote(L, round, from, to, key, target);
    let first = null;
    parts.forEach((type, i) => { const ev = emitEmote(L, round, from, to, type, type === 'attack_target' ? target : type === 'attack_me' ? from : to); if (ev) { ev.ph = { k: key, i, n: parts.length, target }; if (!first) first = ev; } });
    return first;
  }
  // What people said lately, newest first, with the combinations put together. It works the same whether a bot or a person sent them
  function recentMessages(L, round, maxAge, viewer) {
    const by = {}, out = [];
    for (const e of recentEmotes(L, round, maxAge).reverse()) if (viewer === undefined || canSee(e, viewer)) (by[e.from + ':' + e.round] = by[e.from + ':' + e.round] || []).push(e);
    for (const k in by) {
      const a = by[k];
      for (let i = 0; i < a.length;) {
        const key = Object.keys(PHRASES).find(x => PHRASES[x].every((type, j) => a[i + j] && a[i + j].type === type));
        if (!key) { out.push(a[i++]); continue; }
        const run = a.slice(i, i + PHRASES[key].length), about = run.find(e => e.type === 'attack_target'), to = run.find(e => e.to >= 0);
        out.push({ round: a[i].round, from: a[i].from, to: to ? to.to : -1, type: key, target: about ? about.target : -1 }); i += run.length;
      }
    }
    return out.sort((x, y) => y.round - x.round);
  }

  function createSocial(n) {
    const nn = n * n;
    return {
      unprovoked: new Float64Array(nn),      // decayed unprovoked harm A -> B (had easier alt or broke bonus)
      forced: new Float64Array(nn),          // decayed forced-card harm A -> B (no easier non-bonus alt)
      unprovokedBreaks: new Float64Array(nn),// decayed bonus breaks where A had an easier alt
      forcedBreaks: new Float64Array(nn),    // decayed bonus breaks when A was truly boxed in
      passiveStreak: new Int16Array(n),      // consecutive turns player p made 0 attacks
      activeStreak: new Int16Array(n),       // consecutive turns player p attacked
      lastAttacked: new Int8Array(n).fill(-1), // last victim p attacked
      fedBlocked: new Float64Array(nn),      // decayed count of A attacking a card-blocked player B (leaking cards)
      frozenRounds: 0,                       // consecutive rounds with no bonus break or elimination
      roundEvents: 0,                        // breaks + elims in current round
      curRound: 0,
      turnHadAtk: 0,
      emotes: [],                            // recent public/allied emotes: { round, from, to, type, target }
      dabbed69: new Uint8Array(n)            // whether player already dabbed on a 69 stack this game
    };
  }

  function cloneSocial(sc) {
    if (!sc) return undefined;
    return {
      unprovoked: Float64Array.from(sc.unprovoked),
      forced: Float64Array.from(sc.forced),
      unprovokedBreaks: Float64Array.from(sc.unprovokedBreaks),
      forcedBreaks: Float64Array.from(sc.forcedBreaks),
      passiveStreak: Int16Array.from(sc.passiveStreak),
      activeStreak: Int16Array.from(sc.activeStreak),
      lastAttacked: Int8Array.from(sc.lastAttacked),
      fedBlocked: Float64Array.from(sc.fedBlocked),
      frozenRounds: sc.frozenRounds,
      roundEvents: sc.roundEvents,
      curRound: sc.curRound,
      turnHadAtk: sc.turnHadAtk,
      emotes: sc.emotes.slice(),
      dabbed69: Uint8Array.from(sc.dabbed69)
    };
  }

  function emitEmote(L, round, from, to, type, target) {
    if (!L || !L.social || !EMOTES[type]) return null;
    const ev = { round: round || 0, from, to: to === undefined ? -1 : to, type, target: target === undefined ? -1 : target };
    // Avoid exact duplicate spam on same round
    const list = L.social.emotes;
    for (let i = list.length - 1; i >= Math.max(0, list.length - 12); i--) {
      const e = list[i];
      if (e.round === ev.round && e.from === ev.from && e.to === ev.to && e.type === ev.type && e.target === ev.target) return null;
    }
    list.push(ev); L.social.sent = (L.social.sent || 0) + 1;      // a running count: the list itself only keeps the last 80
    if (list.length > 80) list.splice(0, list.length - 80);
    return ev;
  }

  function recentEmotes(L, round, maxAge) {
    if (!L || !L.social) return [];
    const cut = (round || 0) - (maxAge || 4);
    const out = [];
    const list = L.social.emotes;
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i].round < cut) break;
      out.push(list[i]);
    }
    return out;
  }

  function createLedger(nPlayers) {
    const n = Math.max(2, nPlayers || 6);
    const nn = n * n;
    return {
      n,
      perm: new Float64Array(nn),          // permanent normalized harm A -> B
      recent: new Float64Array(nn),        // decayed recent-turns harm A -> B
      lastTurn: new Float64Array(nn),      // harm A -> B on A's most recent turn
      attacks: new Int32Array(nn),         // total attack/roll actions A -> B
      slowRolls: new Int32Array(nn),       // total slow-roll actions A -> B
      recentSlow: new Float64Array(nn),    // decayed recent slow rolls A -> B
      lastTurnSlow: new Int16Array(nn),    // slow rolls A -> B on A's most recent turn
      breaks: new Int32Array(nn),          // continent-break / >=2 income-denial events A -> B
      recentBreaks: new Float64Array(nn),  // decayed recent breaks A -> B
      rawTroops: new Int32Array(nn),       // cumulative raw troops of B killed by A
      rawInc: new Int32Array(nn),          // cumulative raw income of B denied by A
      turnsActed: new Int16Array(n),       // turns started by each player
      // What the neural net watches (public too): troops killed and bonuses broken, fading 20% a turn, and each player's style
      seen: { hit: new Float64Array(nn), brk: new Float64Array(nn), sty: new Float64Array(n * 4), kills: 0, caps: 0, att: 0 },
      // Public social intent & emote record (additive, zero effect on Alpha 1/2 or Seer 1-6)
      social: createSocial(n),
      // Slow-moving public facts for Alpha 3: each player's share at the start of every round, turns since a card, and land swapped back and forth
      track: { past: [], dry: new Int16Array(n), loop: new Float64Array(nn), took: {}, round: -1, work: new Float64Array(nn), began: new Float64Array(nn), cont: [] }
    };
  }
  function cloneTrack(t) { return t && { past: t.past.slice(), dry: t.dry.slice(), loop: t.loop.slice(), took: Object.assign({}, t.took), round: t.round, work: t.work && t.work.slice(), began: t.began && t.began.slice(), cont: (t.cont || []).map(c => Object.assign({}, c)) }; }
  // Call at the start of every turn; it does its work once a round.
  function watchRound(L, S, ctx, round) {
    const t = L && L.track; if (!t || round <= t.round) return; t.round = round;
    const n = L.n, e = Array.from({ length: n }, (_, q) => { let s = 0; for (const i of ctx.live) if (S.o[i] === q) s += S.t[i]; return s ? s + incomeN(S, q, ctx, null) + 2.5 * S.c[q] : 0; }), T = e.reduce((a, b) => a + b, 0) || 1;
    // Who holds each bonus, since which round, and who had it before (until when)
    ctx.conts.forEach((c, ci) => { const o = c.bonus && c.m.length ? S.o[c.m[0]] : -1, q = o >= 0 && c.m.every(i => S.o[i] === o) ? o : -1, z = t.cont[ci] || (t.cont[ci] = { q: -1, since: round, prev: -1, until: -99 }); if (q !== z.q) { if (z.q >= 0) { z.prev = z.q; z.until = round; } z.q = q; z.since = round; } });
    t.past.push(e.map(x => x / T)); for (let i = 0; i < n * n; i++) { t.loop[i] *= 0.85; t.work[i] *= 0.85; t.began[i] *= 0.85; }
  }

  // Helper: is player `v` currently card-blocked / boxed-in (no adjacent enemy territory with <= 3 troops)?
  function isPlayerBoxedIn(S, v, ctx) {
    let anyOwned = false;
    for (const i of ctx.live) {
      if (S.o[i] !== v) continue;
      anyOwned = true;
      if (S.t[i] < 2) continue;
      for (const nb of ctx.adj[i]) {
        if (S.o[nb] >= 0 && S.o[nb] !== v && S.t[nb] <= 3) return false;
      }
    }
    return anyOwned;
  }

  // Wrap every battle and slow roll: const k = watchStart(...); <the battle>; watchEnd(k). Call watchTurnEnd when a player's turn is over.
  function watchStart(L, S, ctx, f, w) {
    if (!L || !L.seen) return null;
    const p = S.o[f], d = S.o[w]; let lost = 0;
    for (const c of ctx.conts) if (c.bonus && c.m.length && c.m.includes(w) && c.m.every(i => S.o[i] === d)) lost += c.bonus;
    // Public intent check (did actor p have an easier non-bonus alternative besides hitting d?)
    let hadEasierAlt = false, victimWasBoxed = false, totBoard = 0;
    if (L.social && p >= 0 && d >= 0 && p !== d) {
      const targetD = S.t[w];
      const maxEasy = Math.max(2, targetD);
      for (const i of ctx.live) {
        totBoard += S.t[i];
        if (S.o[i] !== p || S.t[i] < 2 || hadEasierAlt) continue;
        for (const u of ctx.adj[i]) {
          const ou = S.o[u];
          if (ou < 0 || ou === p || (ou === d && lost === 0)) continue;
          if (S.t[u] > maxEasy) continue;
          let uBrk = false;
          for (const c of ctx.conts) if (c.bonus && c.m.length && c.m.includes(u) && c.m.every(x => S.o[x] === ou)) { uBrk = true; break; }
          if (!uBrk) { hadEasierAlt = true; break; }
        }
      }
      victimWasBoxed = isPlayerBoxedIn(S, d, ctx);
    }
    return { L, S, ctx, f, tf: S.t[f], w, p, d, t: S.t[w], lost, hadEasierAlt, victimWasBoxed, totBoard };
  }
  function watchEnd(k) {
    if (!k || k.d < 0 || k.p < 0) return;
    const won = k.S.o[k.w] === k.p, s = k.L.seen, n = k.L.n, i = k.p * n + k.d, kills = k.t - (won ? 0 : k.S.t[k.w]);
    s.hit[i] += kills; s.kills += kills; s.att++; if (won) { s.caps++; s.brk[i] += k.lost; }
    const tr = k.L.track;
    // work[a*n+b] = troops killed plus lost in fights between a and b, attacking or defending; began = only the fights a started (both fade each round)
    if (tr && k.p !== k.d) { const w = Math.max(0, kills) + Math.max(0, k.tf - k.S.t[k.f] - (won ? k.S.t[k.w] : 0)); tr.work[i] += w; tr.work[k.d * n + k.p] += w; tr.began[i] += w; }
    if (tr && won && k.p !== k.d) { const o = tr.took[k.w]; if (o && o[0] === k.d && o[1] === k.p && tr.round - o[2] <= 8) { tr.loop[i]++; tr.loop[k.d * n + k.p]++; } tr.took[k.w] = [k.p, k.d, tr.round]; }
    const sc = k.L.social;
    if (sc && k.p !== k.d) {
      sc.turnHadAtk = 1;
      sc.lastAttacked[k.p] = k.d;
      const norm = Math.max(20, k.totBoard || 1);
      const delta = (Math.max(0, kills) + (won ? k.lost : 0)) / norm;
      const forcedCard = (!k.hadEasierAlt && k.lost === 0 && k.t <= 2);
      if (forcedCard) {
        sc.forced[i] += delta;
      } else {
        sc.unprovoked[i] += delta * (k.hadEasierAlt ? 1.15 : 0.85);
      }
      if (won && k.lost >= 2) {
        sc.roundEvents++;
        if (k.hadEasierAlt) sc.unprovokedBreaks[i] += 1;
        else sc.forcedBreaks[i] += 1;
      }
      if (won && k.ctx && !isAlive(k.S, k.d, k.ctx)) sc.roundEvents += 2;
      // Did actor leak a cheap capture to a previously card-blocked player?
      if (k.victimWasBoxed && k.ctx && isAlive(k.S, k.d, k.ctx) && !isPlayerBoxedIn(k.S, k.d, k.ctx)) {
        sc.fedBlocked[i] += 1;
      }
    }
  }
  function watchTurnEnd(L, p, S, ctx) {
    if (!L || !L.seen || p < 0) return;
    if (L.track) { const got = S.cap || L.track.card === p; L.track.dry[p] = got ? 0 : L.track.dry[p] + 1; L.track.card = -1; }   // the page clears S.cap before this, so it notes the card in track.card
    const s = L.seen; let big = 0, tot = 0;
    for (const i of ctx.live) if (S.o[i] === p) { tot += S.t[i]; big = Math.max(big, S.t[i]); }
    [s.kills, s.caps, s.att ? 0 : 1, tot ? big / tot : 0].forEach((v, j) => { s.sty[p * 4 + j] = 0.7 * s.sty[p * 4 + j] + 0.3 * v; });
    const sc = L.social;
    if (sc && p < L.n) {
      if (s.att === 0 && !sc.turnHadAtk) {
        sc.passiveStreak[p]++;
        sc.activeStreak[p] = 0;
      } else {
        sc.passiveStreak[p] = 0;
        sc.activeStreak[p]++;
      }
      sc.turnHadAtk = 0;
    }
  }

  function cloneLedger(L) {
    if (!L) return null;
    return {
      n: L.n,
      perm: Float64Array.from(L.perm),
      recent: Float64Array.from(L.recent),
      lastTurn: Float64Array.from(L.lastTurn),
      attacks: Int32Array.from(L.attacks),
      slowRolls: Int32Array.from(L.slowRolls),
      recentSlow: Float64Array.from(L.recentSlow),
      lastTurnSlow: Int16Array.from(L.lastTurnSlow),
      breaks: Int32Array.from(L.breaks),
      recentBreaks: Float64Array.from(L.recentBreaks),
      seen: L.seen ? Object.assign({}, L.seen, { hit: L.seen.hit.slice(), brk: L.seen.brk.slice(), sty: L.seen.sty.slice() }) : undefined,
      social: cloneSocial(L.social),
      track: cloneTrack(L.track),
      rawTroops: Int32Array.from(L.rawTroops),
      rawInc: Int32Array.from(L.rawInc),
      turnsActed: Int16Array.from(L.turnsActed)
    };
  }

  function beginTurnKarma(L, actor, roundIdx) {
    if (!L || actor < 0 || actor >= L.n) return;
    const n = L.n;
    L.turnsActed[actor]++;
    if (L.seen) { const s = L.seen; s.kills = s.caps = s.att = 0; for (let b = 0; b < n; b++) { s.hit[actor * n + b] *= 0.8; s.brk[actor * n + b] *= 0.8; } }
    const base = actor * n;
    for (let b = 0; b < n; b++) {
      const idx = base + b;
      L.recent[idx] *= 0.72;       // half-life ~2.1 turns ("last few turns")
      L.recentSlow[idx] *= 0.65;
      L.recentBreaks[idx] *= 0.65;
      L.lastTurn[idx] = 0;
      L.lastTurnSlow[idx] = 0;
    }
    const sc = L.social;
    if (sc) {
      sc.turnHadAtk = 0;
      for (let b = 0; b < n; b++) {
        const idx = base + b;
        sc.unprovoked[idx] *= 0.74;
        sc.forced[idx] *= 0.65;
        sc.unprovokedBreaks[idx] *= 0.72;
        sc.forcedBreaks[idx] *= 0.60;
        sc.fedBlocked[idx] *= 0.75;
      }
      // Track global frozen-board streak across rounds
      const rNow = (typeof roundIdx === 'number') ? roundIdx : Math.floor((L.turnsActed[actor] - 1));
      if (rNow > sc.curRound) {
        if (sc.roundEvents === 0) sc.frozenRounds++;
        else sc.frozenRounds = 0;
        sc.roundEvents = 0;
        sc.curRound = rNow;
      }
    }
  }

  function recordAttackKarma(L, actor, victim, troopsKilled, incDenied, boardTroops, isSlowRoll) {
    if (!L || actor < 0 || victim < 0 || actor === victim || actor >= L.n || victim >= L.n) return;
    const n = L.n;
    const idx = actor * n + victim;
    const kT = troopsKilled > 0 ? troopsKilled : 0;
    const kI = incDenied > 0 ? incDenied : 0;
    const norm = Math.max(20, boardTroops || 1);
    const delta = (kT + kI) / norm;
    L.perm[idx] += delta;
    L.recent[idx] += delta;
    L.lastTurn[idx] += delta;
    L.attacks[idx] += 1;
    L.rawTroops[idx] += kT;
    L.rawInc[idx] += kI;
    if (isSlowRoll) {
      L.slowRolls[idx] += 1;
      L.recentSlow[idx] += 1;
      L.lastTurnSlow[idx] += 1;
    }
    if (kI >= 2) {
      L.breaks[idx] += 1;
      L.recentBreaks[idx] += 1;
      if (L.social) L.social.roundEvents++;
    }
  }

  // Direct karma from ego's perspective:
  //   positive = `other` hurt `me` more than `me` hurt `other` (`other` owes `me`)
  //   negative = `me` hurt `other` more than `other` hurt `me` (`me` owes `other`)
  function karmaDirectPerm(L, me, other) {
    if (!L || me < 0 || other < 0 || me === other || me >= L.n || other >= L.n) return 0;
    return L.perm[other * L.n + me] - L.perm[me * L.n + other];
  }

  function karmaDirectRecent(L, me, other) {
    if (!L || me < 0 || other < 0 || me === other || me >= L.n || other >= L.n) return 0;
    return L.recent[other * L.n + me] - L.recent[me * L.n + other];
  }

  // How much `other` has spent attacking `me`'s alive rivals (excluding `me` and `other`)
  function karmaRivalWork(L, me, other, aliveArr, usePerm) {
    if (!L || me < 0 || other < 0 || me === other) return 0;
    const arr = usePerm ? L.perm : L.recent;
    const base = other * L.n;
    let sum = 0;
    for (let i = 0; i < aliveArr.length; i++) {
      const r = aliveArr[i];
      if (r !== me && r !== other) sum += arr[base + r];
    }
    return sum;
  }

  // Second-hand karma: how much `other` is pulling weight against `me`'s rivals vs average rival.
  //   positive = hitting my rivals more than average (favourable / active ally)
  //   negative = free-riding / turtling while others fight (unfavourable)
  function karmaSecondHand(L, me, other, aliveArr, usePerm) {
    if (!L || !aliveArr || aliveArr.length < 3) return 0;
    let sumAll = 0, cnt = 0, mine = 0;
    for (let i = 0; i < aliveArr.length; i++) {
      const q = aliveArr[i];
      if (q === me) continue;
      const w = karmaRivalWork(L, me, q, aliveArr, usePerm);
      if (q === other) mine = w;
      sumAll += w;
      cnt++;
    }
    return cnt > 0 ? (mine - sumAll / cnt) : 0;
  }

  // Exact single-roll combat matching rollOnce in ui.js (up to 3 attacker dice vs 2, or 3 on capital).
  // Mutates S.t[f], S.t[w] (and S.o[w], S.t[w], S.t[f] on capture). Returns roll breakdown.
  function rollDiceOnce(S, f, w, isCapW, rng) {
    const rand = rng || Math.random;
    const ad = Math.min(3, S.t[f] - 1);
    const dd = Math.min(isCapW ? 3 : 2, S.t[w]);
    if (ad <= 0 || dd <= 0) return { won: false, ad: 0, dd: 0, A: [], D: [], la: 0, ld: 0 };
    const A = new Array(ad);
    const D = new Array(dd);
    for (let i = 0; i < ad; i++) A[i] = 1 + ((rand() * 6) | 0);
    for (let i = 0; i < dd; i++) D[i] = 1 + ((rand() * 6) | 0);
    A.sort((x, y) => y - x);
    D.sort((x, y) => y - x);
    let la = 0, ld = 0;
    const pairs = ad < dd ? ad : dd;
    for (let k = 0; k < pairs; k++) {
      if (A[k] > D[k]) ld++;
      else la++;
    }
    S.t[f] -= la;
    S.t[w] -= ld;
    let won = false;
    if (S.t[w] <= 0) {
      won = true;
      const surv = S.t[f] - 1;
      S.o[w] = S.o[f];
      S.t[w] = surv;
      S.t[f] = 1;
    }
    return { won, ad, dd, A, D, la, ld };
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
    boardTotalTroops,
    createLedger,
    cloneLedger,
    beginTurnKarma,
    watchStart, watchEnd, watchTurnEnd, watchRound,
    recordAttackKarma,
    EMOTES, PHRASES, ALLY_ONLY, canSee, emitEmote, emitPhrase, recentEmotes, recentMessages, isPlayerBoxedIn,
    karmaDirectPerm,
    karmaDirectRecent,
    karmaRivalWork,
    karmaSecondHand,
    rollDiceOnce,
    basicDraftPick,
    basicPlaceTroops,
    basicCapPick,
    shouldBotTrade,
    basicBotTurn
  };
});
