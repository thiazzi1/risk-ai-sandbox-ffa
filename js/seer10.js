// ================= Seer 10 =================
// Seer 9, plus what was still missing from the grandmaster game and the players' own emote language (2 January 2027).
//   1. Cards: a set stays in hand unless the troops do more on the board now. Seer 9 cashed every 10 set on sight.
//   2. A way out: someone stuck in a continent it wants is asked to go, and given a road if they're boxed in. It also leaves when asked nicely, if it has no business there.
//   3. Emotes: the meanings people use, including two or three in a row that make a sentence. What they mean is read together with what the sender did that turn. docs/EMOTES.md
//   4. A fist bump is the bonus deal: leave mine alone and I'll leave yours. It counts once both have said it, and ends when either breaks it.
// Everything else is Seer 9's. Public information only: the board, the shared ledger, card counts, emotes and its own hand.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(
      require('./ffa.js'),
      require('./bots.js'),
      require('./seer3.js'),
      require('./seer3_dip.js'),
      require('./finisher.js')
    );
  } else {
    root.SEER10 = factory(root.FFA, root.FFA_BOTS, root.SEER3, root.SEER3_DIP, root.FINISHER);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (FFA, BOTS, SEER3, SEER3_DIP, FIN) {
  'use strict';

  const { isEnemyBorder, bbStats, optimalBlitzCommit } = BOTS;
  const { analyzeBoard } = SEER3_DIP;

  // Default balanced Grandmaster temperament (can be parameterized for diplomatic peer tests!)
  const DEFAULT_TEMPER = {
    name: 'Seer 10',
    initGoodwill: 0.25,      // starts friendly with everyone
    initSavvy: 0.50,         // neutral prior until tested
    warnSensitivity: 1.0,    // how quickly encroachment/breaks trigger L1 warning
    escalateRate: 1.0,       // how fast L1 -> L2 -> L3 escalates if ignored
    forgiveRate: 1.0,        // how fast goodwill recovers when peace holds
    impatienceStart: 8,      // frozen rounds before impatience begins rising
    impatienceFull: 20,      // frozen rounds for full boat-rocking urgency
    passengerPatience: 4,    // passive turns before losing patience with a 1-stack free-rider
    coalOfferBudget: 2,      // cheap initial coalition probe (rolls / troops)
    coalJoinBudget: 3,       // follow-up buildup when others join
    coalCooldown: 4,         // rounds before re-offering after an ignored probe
    wallGuardBias: 1.0,      // willingness to split-guard multi-gate bonuses vs untrusted neighbors
    cardBlockEnable: true,   // cooperative card blocking with savvy partners
    emotesEnable: true       // truthful Risk GD emote & alliance bus
  };

  // Per-(ctx, seat) personal diplomatic memory — strictly isolated per seat!
  const WORLD_CACHE = new WeakMap();
  function getWorld(ctx, seat, nP, round, temper) {
    let bySeat = WORLD_CACHE.get(ctx);
    if (!bySeat) { bySeat = new Array(8); WORLD_CACHE.set(ctx, bySeat); }
    let w = bySeat[seat];
    if (!w || round < w.lastRound || w.nP !== nP) {
      w = {
        nP,
        seat,
        lastRound: -1,
        goodwill: new Float64Array(nP).fill(temper.initGoodwill),
        savvy: new Float64Array(nP).fill(temper.initSavvy),
        escLevel: new Int8Array(nP),           // 0=peace, 1=warned, 2=escalated, 3=war
        warnRound: new Int16Array(nP).fill(-99),
        warnReason: new Array(nP).fill(''),
        encroachTurns: new Int16Array(nP),
        prevEncroach: new Uint8Array(nP),
        peaceTurns: new Int16Array(nP),        // consecutive peaceful turns while bordering us
        prevAttackedMe: new Float64Array(nP),  // snapshot of L.perm[q->p] last turn
        prevWarnedQ: new Uint8Array(nP),       // did we warn q on our last turn?
        lastEmoteRound: new Int16Array(nP + 1).fill(-99), // throttle emotes to human pace
        lastEmoteType: new Array(nP + 1).fill(''),
        coalState: {
          mode: 'NONE',                        // NONE | OFFER | ACTIVE | ABANDONED
          target: -1,
          reason: '',
          partner: -1,
          probedRound: -99,
          probedTarget: -1,
          responders: []
        },
        blockState: {
          active: false,
          target: -1,
          partner: -1,
          leaker: -1
        },
        impatience: 0,
        bored: 0, short: 0, free: new Float64Array(nP), siege: -1,
        heldEnd: null, lost: {}, kami: -1, goal: -1, asked: {}, news: [], held0: null, mine0: 0, alive0: nP, terr0: null, lastSaid: {}, wish: new Float64Array(nP), cross: new Float64Array(nP), use: {}, val: null, seed: 1,
        bumpOut: new Int16Array(nP).fill(-99), bumpIn: new Int16Array(nP).fill(-99), road: {}, leave: null, asks: [], put: null, pledge: {},
        lastSnap: null,                        // exposed for UI & test inspection
        diag: { turns: 0, dipIntents: 0, dipExecuted: 0, dipRefused: 0, warnings: 0, retreatsSeen: 0, coalOffers: 0, coalJoins: 0, coalDrops: 0, blockMoves: 0, leakResponses: 0, emotesSent: 0 }
      };
      bySeat[seat] = w;
    }
    return w;
  }

  // Ally chat: who I can say this to. Everything else goes to the table
  const isPrivate = type => !!FFA.PHRASES[type] || FFA.ALLY_ONLY.has(type);
  const canTell = (w, to, type) => !isPrivate(type) || (to >= 0 && !!w.ally && w.ally[to] === 1);
  function bestAlly(w, snap, not) { let b = -1; for (const q of snap.alive) if (q !== w.seat && q !== not && w.ally && w.ally[q] && (b < 0 || w.savvy[q] + 0.3 * w.goodwill[q] > w.savvy[b] + 0.3 * w.goodwill[b])) b = q; return b; }

  function sendEmoteThrottled(w, L, round, p, to, type, target, minGap) {
    if (!L || w.saidAt === round) return false;            // one thing a turn
    if (!canTell(w, to, type)) return false;
    const slot = (to >= 0 && to < w.nP) ? to : w.nP;
    const gap = round - w.lastEmoteRound[slot];
    if (w.lastEmoteType[slot] === type && gap < 2 * (minGap || 3)) return false;
    if (gap < 1 && w.lastEmoteType[slot] === type) return false;
    const ok = FFA.emitEmote(L, round, p, to, type, target);
    if (ok) {
      w.saidAt = round;
      w.lastEmoteRound[slot] = round;
      w.lastEmoteType[slot] = type;
      w.diag.emotesSent++;
    }
    return ok;
  }

  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }

  // ==================== FIRST-PRINCIPLES BOARD & SOCIAL DETECTORS ====================

  // Detect border encroachment by rival q into a continent where ego p holds >= 50% (and q already holds another bonus or <= 25% of this continent)
  function detectEncroachments(S, p, snap, ctx) {
    const nP = snap.nP;
    const out = new Array(nP).fill(null);
    for (let ci = 0; ci < ctx.conts.length; ci++) {
      const ct = ctx.conts[ci];
      if (!ct.m.length || !ct.bonus) continue;
      const sz = ct.m.length;
      let myCnt = 0, myTrIn = 0;
      const oppCnt = new Int16Array(nP);
      const oppMaxSpot = new Int16Array(nP).fill(-1);
      const oppMaxTr = new Int32Array(nP);
      for (const u of ct.m) {
        const o = S.o[u];
        if (o === p) { myCnt++; myTrIn += S.t[u]; }
        else if (o >= 0 && o < nP) {
          oppCnt[o]++;
          if (S.t[u] > oppMaxTr[o]) { oppMaxTr[o] = S.t[u]; oppMaxSpot[o] = u; }
        }
      }
      // Ego must have a clear claim (>=50% of territories, and at least 2 territories, not already owned)
      if (myCnt === sz || myCnt < Math.ceil(sz * 0.5) || myCnt < 2) continue;
      for (let q = 0; q < nP; q++) {
        if (q === p || oppCnt[q] === 0) continue;
        // Encroachment = q sits on 1-2 spots (<=35% of cont) with a significant stack (>=12 or >=22% of q's army)
        // especially when q ALREADY holds another bonus (like Africa holding Brazil!) or has no real claim here
        const bigStack = oppMaxTr[q] >= Math.max(10, Math.floor(snap.troops[q] * 0.22));
        const minorPresence = oppCnt[q] <= Math.max(1, Math.floor(sz * 0.35));
        const holdsElsewhere = snap.heldBon[q] > 0;
        const blocksOnlyUs = (myCnt + oppCnt[q] === sz);
        if (bigStack && minorPresence && (holdsElsewhere || blocksOnlyUs)) {
          const severity = (holdsElsewhere ? 1.0 : 0.7) * (blocksOnlyUs ? 1.25 : 0.9) * Math.min(1.5, (ct.bonus + 1) / 3);
          if (!out[q] || severity > out[q].severity) {
            out[q] = { contIdx: ci, contName: ct.name || ('C' + ci), bonus: ct.bonus, spot: oppMaxSpot[q], stack: oppMaxTr[q], blocksOnlyUs, holdsElsewhere, severity };
          }
        }
      }
    }
    return out;
  }

  // Detect whether player q borders any continent fully owned by ego p
  function bordersMyBonus(S, p, q, ctx) {
    for (const ct of ctx.conts) {
      if (!ct.m.length || !ct.bonus) continue;
      if (!ct.m.every(u => S.o[u] === p)) continue;
      for (const u of ct.m) {
        for (const nb of ctx.adj[u]) if (S.o[nb] === q) return ct.bonus;
      }
    }
    return 0;
  }

  // Detect whether ego p borders any continent fully owned by q
  function iBorderTheirBonus(S, p, q, ctx) {
    for (const ct of ctx.conts) {
      if (!ct.m.length || !ct.bonus) continue;
      if (!ct.m.every(u => S.o[u] === q)) continue;
      for (const u of ct.m) {
        for (const nb of ctx.adj[u]) if (S.o[nb] === p) return ct.bonus;
      }
    }
    return 0;
  }

  // Find a blockable player v (small/pocketed territory footprint, <=2 exit gates or already boxed in)
  function detectCardBlockOpportunity(S, p, snap, w, ctx, opts) {
    const res = { active: false, target: -1, partner: -1, leaker: -1, gates: [] };
    if (snap.alive.length < 3) return res;
    const L = opts.ledger, sc = L && L.social ? L.social : null;
    const emotes = FFA.recentMessages(L, opts.roundIdx || 0, 3, p);
    const nP = snap.nP;

    // Look for an opponent v whose exit boundary touches <= 3 external territories and isn't already huge across the whole map
    let bestCand = null, bestSc = -1e9;
    for (const v of snap.alive) {
      if (v === p || snap.terrs[v] > 6) continue;
      const extSet = new Set();
      const myGates = [];
      const extOwners = new Set();
      let cheapExits = 0;
      for (const u of ctx.live) {
        if (S.o[u] !== v) continue;
        for (const nb of ctx.adj[u]) {
          const on = S.o[nb];
          if (on >= 0 && on !== v) {
            extSet.add(nb);
            extOwners.add(on);
            if (on === p && !myGates.includes(nb)) myGates.push(nb);
            if (S.t[nb] <= 3) cheapExits++;
          }
        }
      }
      if (!myGates.length || extSet.size > 4) continue;
      const alreadyBoxed = FFA.isPlayerBoxedIn(S, v, ctx);
      const someoneSignaledCards = emotes.some(e => e.type === 'cards' && e.target === v && e.from !== p);
      // Need a savvy partner (another alive player who shares the border OR signaled cards OR is in a 3-way with high savvy)
      let bestPartner = -1, bestPSc = -1;
      for (const q of snap.alive) {
        if (q === p || q === v) continue;
        const signaled = emotes.some(e => (e.type === 'cards' && e.target === v || e.type === 'attack_me') && e.from === q);
        const fedV = sc ? sc.fedBlocked[q * nP + v] : 0;
        const ps = w.savvy[q] + (signaled ? 0.35 : 0) + (extOwners.has(q) ? 0.15 : 0) - fedV * 0.6;
        if (ps > bestPSc && (w.savvy[q] >= 0.52 || signaled) && fedV < 0.5) {
          bestPSc = ps; bestPartner = q;
        }
      }
      if (bestPartner < 0) continue;
      // Check if a 3rd player is leaking cards to v!
      let leaker = -1, maxLeak = 0.6;
      if (sc) {
        for (const q of snap.alive) {
          if (q === p || q === v || q === bestPartner) continue;
          const fed = sc.fedBlocked[q * nP + v];
          if (fed > maxLeak) { maxLeak = fed; leaker = q; }
        }
      }
      if (alreadyBoxed || cheapExits <= 2 || someoneSignaledCards || leaker >= 0) {
        const scVal = (alreadyBoxed ? 4 : 1) + (someoneSignaledCards ? 3 : 0) + (leaker >= 0 ? 3 : 0) + bestPSc * 3 - extSet.size;
        if (scVal > bestSc) {
          bestSc = scVal;
          bestCand = { active: true, target: v, partner: bestPartner, leaker, gates: myGates, alreadyBoxed };
        }
      }
    }
    return bestCand || res;
  }

  // ==================== SEER 10: WAYS OUT AND DEALS ====================
  const HOLD3 = 0.3, HOLD4 = -0.3;
  const ROAD_W = 4, LEAVE_W = 4, DEAL_W = 7, DEAL_T = 14;  // leaving a road open; going when asked; keeping a bonus deal, and how many rounds a fist bump lasts

  // Both of us have said it lately: my bonus for yours
  const deal = (w, q, round) => round - w.bumpOut[q] <= DEAL_T && round - w.bumpIn[q] <= DEAL_T;

  // Can the stack on `spot` walk out of this continent over its own land?
  function canWalkOut(S, spot, inC, ctx) {
    const q = S.o[spot], seen = new Set([spot]), todo = [spot];
    while (todo.length) for (const u of ctx.adj[todo.pop()]) if (S.o[u] === q && !seen.has(u)) { if (!inC.has(u)) return true; seen.add(u); todo.push(u); }
    return false;
  }

  // The best of my territories to leave thin so they can get out: beside their stack, and leading out of the continent
  function findRoad(S, p, q, enc, ctx) {
    const c = ctx.conts[enc.contIdx], inC = new Set(c.m); if (canWalkOut(S, enc.spot, inC, ctx)) return null;
    let best = null, bs = -1e9;
    for (const r of ctx.adj[enc.spot]) {
      if (S.o[r] !== p && inC.has(r)) continue;
      if (S.o[r] !== p) { if (S.t[r] <= 3) return null; continue; }                                  // they have a cheap way out already
      if (ctx.conts.some(x => x !== c && x.m.includes(r) && ownsAll(S, p, x))) continue;             // not through a bonus of mine
      const on = inC.has(r) ? ctx.adj[r].filter(x => !inC.has(x) && S.o[x] >= 0 && S.o[x] !== p) : [r]; if (!on.length) continue;
      const sc = (on.some(x => S.o[x] === q) ? 20 : 0) - S.t[r]; if (sc > bs) { bs = sc; best = { tile: r, q, ci: enc.contIdx, on: on.sort((a, b) => S.t[a] - S.t[b])[0] }; }
    }
    return best;
  }

  // Someone wants me out of their continent. Do I go? Only if they're no threat to the table and I've no good reason to sit there
  function weighLeaving(S, p, snap, w, ctx, msgs, round) {
    w.leave = null;
    for (const m of msgs) {
      const q = m.from; if (m.to !== p || m.round < round - 1 || q === p || !snap.alive.includes(q)) continue;
      const open = m.type === 'attack_me' || m.type === 'through_me'; if (!open && !['attack_target', 'sorry', 'thanks', 'passing'].includes(m.type)) continue;
      if (m.type === 'attack_target' && m.target === p) continue;
      const enc = detectEncroachments(S, q, snap, ctx)[p]; if (!enc) continue;
      const over = w.extra ? w.extra[q] - w.deserve[q] : 0;
      const yes = w.goodwill[q] >= 0 && q !== w.siege && q !== snap.runawayLeader && over < 1;
      w.leave = { q, yes, spot: enc.spot, ci: enc.contIdx, open }; return;
    }
  }

  // ==================== SEER 10: READING THE TABLE ====================
  const CARD_W = 1.5;                                     // the pull towards taking a card every turn
  const H0 = 4, H1 = 5;                                   // hoarding: 4 rounds of everyone's income on the board is normal, 9 is as far as it goes
  const KO = 1, DB = 0.6, CARD10 = 3;                      // one fewer player to beat; how far behind the watcher a knock-out may leave me; taking a card
  const LA = 2.5, LB = 1.5;                               // my share of the work: full urge up to my fair share, fading once I've done more
  const FR = 3, F3 = 0.3, DW = 0.35, TH = 0.2;            // free riders: as the next target, with three left, how much being attacked counts as effort, and when it's time to act
  const BO = 0.06;                                        // how fast boredom builds when nobody's share is moving
  const GOAL_W = 4;                                       // the pull towards saving up beside the next player to knock out
  const FB = 0.25, EK = 0.5;                              // how busy the table must be before anyone's a free rider; how hard it presses someone it has a problem with
  const WATCH = 0.35;                                     // how soon a player who's only watching makes my fights look bad
  const SIEGE_W = 8;                                      // how much surrounding the free rider is worth
  const CARD = 2.7;                                       // what one card is worth in troops, on average
  const ownsAll = (S, q, ct) => !!ct.bonus && ct.m.length > 0 && ct.m.every(i => S.o[i] === q);

  function exitsOf(S, v, ctx) {                           // every territory v could attack next
    const out = new Set();
    for (const i of ctx.live) if (S.o[i] === v) for (const u of ctx.adj[i]) if (S.o[u] >= 0 && S.o[u] !== v) out.add(u);
    return Array.from(out);
  }

  // Could q have done me real damage? If not, their leaving me alone says nothing about them.
  function couldHurt(S, p, q, ctx) {
    for (const i of ctx.live) if (S.o[i] === q && S.t[i] >= 6) for (const u of ctx.adj[i]) if (S.o[u] === p && S.t[i] >= S.t[u] + 3) return true;
    return false;
  }

  // Running away means well above an even share, however many are left
  function leadTrig(S, ctx) { const a = new Set(); for (const i of ctx.live) if (S.o[i] >= 0) a.add(S.o[i]); return leadTrig0(a.size); }
  function leadTrig0(n) { return Math.max(0.36, Math.min(0.6, 1.6 / Math.max(1, n))); }

  // A lead has to be big to count as running away, or there's always someone to gang up on
  function checkRunaway(snap) {
    const q = snap.runawayLeader, n = snap.alive.length; if (q < 0) return;
    const share = snap.troops[q] / Math.max(1, snap.totalTroops), others = snap.alive.filter(x => x !== q).reduce((a, x) => a + snap.inc[x], 0) / Math.max(1, n - 1);
    if (!(share >= leadTrig0(n) || (share >= 1.3 / n && snap.inc[q] >= Math.max(10, 2 * others)))) snap.runawayLeader = -1;
  }

  // Fighting someone chose to do counts in full. Being attacked counts for less: it isn't pulling your weight, and otherwise everyone hitting a free rider would clear his name
  const effort = (tr, i) => tr.began[i] + DW * Math.max(0, tr.work[i] - tr.began[i]);

  function readTable(S, p, snap, w, ctx, opts) {
    const nP = snap.nP, L = opts.ledger, tr = L && L.track, round = opts.roundIdx || 0, n = snap.alive.length;
    const share = snap.alive.reduce((a, q) => { a[q] = snap.troops[q] / Math.max(1, snap.totalTroops); return a; }, new Float64Array(nP));

    // Free riders: share of all the fighting against share of the troops. Everyone sees the same numbers, so they tend to agree on who it is
    const shirk = new Float64Array(nP);
    if (tr && tr.work && n >= 3) {
      const work = new Float64Array(nP); let tot = 0;
      for (const q of snap.alive) { for (let d = 0; d < nP; d++) if (d !== q) work[q] += effort(tr, q * nP + d); tot += work[q]; }
      const others = snap.alive.filter(q => q !== p), trTot = snap.totalTroops || 1;
      for (const q of others) {
        const ratio = tot > 0 ? (work[q] / tot) / (snap.troops[q] / trTot) : 1;
        const big = clamp((share[q] * n - 1.1) / 0.3, 0, 1), busy = clamp((tot / Math.max(1, snap.totalTroops) - FB) / FB, 0, 1);   // small players are allowed to hide, and sitting on your bonus at a quiet table is just good manners
        const now = round >= 4 ? clamp((0.75 - ratio) / 0.45, 0, 1) * big * busy : 0;
        w.free[q] = 0.65 * w.free[q] + 0.35 * now;
        // at least average in size and not doing their part: if the table is about to start fighting, they're who gains
        shirk[q] = tot > 0.1 * snap.totalTroops ? clamp((0.85 - ratio) / 0.4, 0, 1) * clamp((share[q] * n - 0.9) / 0.2, 0, 1) : 0;
      }
      // Once a siege is on, our own chipping counts as fighting for him, so it only ends when he starts pulling his weight or stops being a danger
      if (w.siege >= 0) {
        const q = w.siege; let b = 0, bt = 0;
        for (const x of snap.alive) for (let d = 0; d < nP; d++) if (d !== x) { const v = tr.began[x * nP + d]; bt += v; if (x === q) b += v; }
        const pulls = bt > 0 && (b / bt) / (snap.troops[q] / trTot) > 0.9;
        w.eased = pulls ? (w.eased || 0) + 1 : 0;
        if (!snap.alive.includes(q) || share[q] * n < 0.85 || w.eased >= 3) w.siege = -1;
      }
      if (w.siege < 0) { w.eased = 0; for (const q of others) if ((w.free[q] >= 0.4 - TH * (w.urge || 0) || ((w.urge || 0) >= 0.3 && shirk[q] > 0.5)) && (w.siege < 0 || (w.free[q] + shirk[q]) * share[q] > (w.free[w.siege] + shirk[w.siege]) * share[w.siege])) w.siege = q; }
    } else w.siege = -1;

    // Fair share of the income above the basic 3
    const holdable = 0.75 * ctx.conts.reduce((a, c) => a + (c.m.length ? c.bonus || 0 : 0), 0);
    w.extra = new Float64Array(nP); w.deserve = new Float64Array(nP);
    for (const q of snap.alive) {
      w.extra[q] = Math.max(0, snap.inc[q] - 3);
      w.deserve[q] = holdable * share[q] * (q === p ? 1 : (1 - clamp((share[q] - 0.27) / 0.18, 0, 1)) * (1 - w.free[q]));
    }
    const gap = w.deserve[p] - w.extra[p];
    w.short = clamp(w.short + (gap >= 1.5 ? 0.12 * Math.min(2, gap / 2) : -0.3), 0, 1);

    // What was mine at the end of my last turn and isn't now
    ctx.conts.forEach((c, ci) => {
      if (ownsAll(S, p, c)) { delete w.lost[ci]; return; }
      if (w.heldEnd && w.heldEnd[ci]) {
        const u = c.m.filter(i => S.o[i] !== p).sort((a, b) => S.t[b] - S.t[a])[0], by = S.o[u];
        w.lost[ci] = { round, by, only: snap.heldBon[p] === 0 };
        // "You ruined my game": rarely, and only when it was my one bonus and there's no beating them
        if (by >= 0 && w.lost[ci].only && S.t[u] > snap.troops[p] * 0.9 && (opts.rng || Math.random)() < 0.06) w.kami = by;
      } else if (w.lost[ci] && round - w.lost[ci].round > 8) delete w.lost[ci];
    });
    w.heldEnd = null;

    // Boredom: is anyone's share of the board actually moving?
    const past = tr ? tr.past : [], k = Math.min(7, past.length - 1);
    let step = -1;
    if (k >= 5) {
      const a = past[past.length - 1], b = past[past.length - 1 - k]; let mv = 0, lp = 0;
      for (let q = 0; q < nP; q++) { mv += Math.abs(a[q] - b[q]) / 2; for (let d = 0; d < nP; d++) lp += tr.loop[q * nP + d] / 2; }
      const still = clamp(1 - mv / 0.10, 0, 1);
      step = still > 0.25 ? BO * still * (1 + Math.min(1, lp / 6)) : -0.25;
    }
    w.still = clamp((w.still || 0) + step, 0, 1);
    // Hoarding: how many rounds of everyone's income is sitting on the board. The more there is, the less another quiet turn changes anything,
    // and the more there is to gain from using it. Everyone can see it, so the table tends to wake up together
    const flow = snap.alive.reduce((a, q) => a + snap.inc[q] + CARD, 0);
    // I do my share of the work, not everyone's: once I've fought more than my size calls for, the urge eases until the others catch up
    let mineW = 0, allW = 0; if (tr && tr.work) for (const q of snap.alive) for (let d = 0; d < nP; d++) if (d !== q) { const e = effort(tr, q * nP + d); allW += e; if (q === p) mineW += e; }
    w.load = allW > 0.2 * snap.totalTroops ? (mineW / allW) / Math.max(0.02, share[p]) : 1;
    w.urge = round >= 3 ? clamp((snap.totalTroops / Math.max(1, flow) - H0) / H1, 0, 1) * clamp(LA - LB * w.load, 0.15, 1) : 0;
    w.bored = Math.max(w.still, w.urge);                  // either is a reason to get on with it

    // Something to work towards: the next player to knock out. Save up beside them and do it in one go, rather than trading troops back and forth
    const size = q => snap.troops[q] * 1.1 + snap.terrs[q], near = q => exitsOf(S, q, ctx).some(u => S.o[u] === p || ctx.adj[u].some(x => S.o[x] === p));
    const fits = (q, k) => snap.alive.includes(q) && q !== p && size(q) < k * snap.troops[p] && near(q);
    if (w.siege >= 0 || n < 3) w.goal = -1;
    else if (!fits(w.goal, 1.05 + 0.15 * w.bored)) {
      w.goal = -1; let b = 0;
      for (const q of snap.alive) if (fits(q, 0.7 + 0.35 * w.bored)) { const v = (CARD * (S.c[q] || 0) + snap.terrs[q] + 4 - 3 * w.goodwill[q] + 2 * Math.min(2, w.wish[q])) / size(q); if (v > b) { b = v; w.goal = q; } }
    }
  }

  // Once a turn: how likely each player is to break a bonus, and how likely the whole board is to be redrawn
  function tableReading(S, p, snap, w, ctx, opts) {
    const nP = snap.nP, L = opts.ledger, seen = L && L.seen, past = L && L.track ? L.track.past : [];
    const rate = new Float64Array(nP);
    for (const q of snap.alive) {
      const turns = L ? L.turnsActed[q] : 0, win = (1 - Math.pow(0.8, turns)) / 0.2;
      let brk = 0; if (seen) for (let d = 0; d < nP; d++) brk += seen.brk[q * nP + d] / 3;
      rate[q] = clamp((brk + 0.4) / (win + 4), 0.03, 0.8);
    }
    let vol = 0, m = Math.min(4, past.length - 1);
    for (let j = 0; j < m; j++) { const a = past[past.length - 1 - j], b = past[past.length - 2 - j]; for (let q = 0; q < nP; q++) vol += Math.abs(a[q] - b[q]) / 2 / m; }
    const sq = snap.alive.map(q => snap.troops[q] ** 2), top = Math.max(...sq) / Math.max(1, sq.reduce((a, b) => a + b, 0));
    // someone about to be knocked out redraws the lines
    let dying = 0;
    for (const v of snap.alive) {
      if (v === p) continue; let best = 0;
      for (const u of exitsOf(S, v, ctx)) best = Math.max(best, S.t[u]);
      if (best > snap.troops[v] * 1.18 + snap.terrs[v] + 1) dying = Math.max(dying, 0.03 + 0.015 * (S.c[v] || 0));
    }
    const shake = 0.05 + clamp((vol - 0.02) * 1.5, 0, 0.25) + clamp((top - 0.4) * 0.6, 0, 0.3) + dying;
    const own0 = ctx.conts.map(c => { const o = c.bonus && c.m.length ? S.o[c.m[0]] : -1; return o >= 0 && ownsAll(S, o, c) ? o : -1; });
    const hist = L && L.track && L.track.cont ? L.track.cont : [], now = opts.roundIdx || 0;
    return { own0, hist, now, rate, shake, hub: 0.25 + 1.0 * clamp((shake - 0.1) / 0.25, 0, 1) };   // one big stack suits an unsettled board
  }

  // Each seat's future income in troops: what it earns a turn, times the turns it should last
  const FUT = new Float64Array(8), ADJ = new Int32Array(64);
  function futureIncome(S, p, troops, terrs, simCards, w, ctx, opts) {
    const nP = opts.nPlayers, V = w.val, cheap = new Int32Array(nP).fill(999), best = ADJ.fill(0), T = S.t, O = S.o;
    for (const i of ctx.live) {
      const o = O[i]; if (o < 0) continue;
      for (const u of ctx.adj[i]) { const q = O[u]; if (q < 0 || q === o) continue; if (T[i] > best[q * 8 + o]) best[q * 8 + o] = T[i]; if (T[i] < cheap[q]) cheap[q] = T[i]; }
    }
    const gone = new Float64Array(nP), life = h => 1 / clamp(h, 0.055, 0.9);
    for (let q = 0; q < nP; q++) {
      FUT[q] = 0; if (!terrs[q]) continue;
      const cost = troops[q] * 1.18 + terrs[q] + 1; let dg = 0;
      for (let e = 0; e < nP; e++) if (best[q * 8 + e]) dg = Math.max(dg, clamp(((best[q * 8 + e] + 3 + (simCards[e] >= 3 ? 7 : 0)) / cost - 0.7) / 0.6, 0, 1));
      gone[q] = V.shake + dg * (0.05 + 0.07 * Math.min(5, simCards[q]));
      const base = Math.max(3, Math.floor(terrs[q] / 3));
      FUT[q] = base * life(gone[q]);
      const c = cheap[q], gain = c >= 999 ? 0 : Math.max(0, CARD - (c <= 1 ? 0.2 : 0.8 * c - 0.5));
      FUT[q] += gain * life(gone[q] + (q === w.siege ? 0.08 : 0.17));
      if (q === p) FUT[q] -= base;                        // next turn's income is already counted
    }
    for (let ci = 0; ci < ctx.conts.length; ci++) {
      const ct = ctx.conts[ci]; if (!ct.bonus || !ct.m.length) continue;
      const q = O[ct.m[0]];
      if (q >= 0 && ownsAll(S, q, ct)) {
        const turns = life(1 - (1 - gone[q]) * (1 - breakChance(S, p, q, ct, w, ctx, ci)));
        FUT[q] += ct.bonus * (q === p ? turns - 1 : turns);
      } else {
        // part-way to a bonus counts for something if the rest is affordable
        let mine = 0, cost = 0; for (const u of ct.m) { if (O[u] === p) mine++; else cost += T[u] * 0.85 + 0.6; }
        if (mine * 2 >= ct.m.length && troops[p]) FUT[p] += ct.bonus * life(gone[p] + 0.15) * 0.3 * (mine / ct.m.length) * clamp(1 - cost / (0.35 * troops[p]), 0, 1);
      }
    }
    return FUT;
  }

  // Chance that q's continent gets broken in a round: who borders it, how often they break bonuses, how well it's guarded, and whether q can punish it
  function breakChance(S, p, q, ct, w, ctx, ci) {
    // A bonus taken off someone is one they want back. One that's been left alone for rounds is settled, and likely to stay that way
    const V = w.val, z = V.hist[ci], kept = z && z.q === q && V.own0[ci] === q ? V.now - z.since : 0, calm = clamp(3.5 / (kept + 2.5), 0.3, 1.4);
    const claim = e => e !== q && (V.own0[ci] === e || (z && ((z.q === e) || (z.prev === e && V.now - z.until <= 5))));
    const risk = new Float64Array(8);
    for (const g of ct.m) for (const u of ctx.adj[g]) {
      const e = S.o[u]; if (e < 0 || e === q || ct.m.includes(u)) continue;
      const a = S.t[u], d = S.t[g]; if (a + 4 <= d) { risk[e] = Math.max(risk[e], 0.01); continue; }
      let hit = 0; for (const x of ctx.adj[g]) if (S.o[x] === q) { if (S.t[x] > hit) hit = S.t[x]; for (const y of ctx.adj[x]) if (S.o[y] === q && S.t[y] > hit) hit = S.t[y]; }
      const temper = e === p ? 0.1 : (q === p && deal(w, e, V.now) ? 0.6 : 1) * V.rate[e] * (q === p ? clamp(1 - 0.6 * w.goodwill[e], 0.4, 1.6) : 1) * (q === p && e === w.siege ? 2 : 1);
      const wise = e === p ? 1 : 0.4 + 0.6 * w.savvy[e];
      const r = clamp(Math.max(2.2 * temper * calm, claim(e) ? 0.6 : 0), 0, 0.85) * Math.exp(-(d - 1) / (4 + 0.15 * a)) * (1 - 0.65 * wise * (q === p ? 1 : 0.7) * Math.min(1, hit / (0.8 * a + 1)));
      if (r > risk[e]) risk[e] = r;
    }
    let ok = 1; for (let e = 0; e < 8; e++) ok *= 1 - risk[e];
    return 1 - ok;
  }

  // How much q has over their fair share, compared with what this plan breaks (1 = they can lose it and still have their share)
  function greed(S, p, q, pl, w, ctx) {
    if (q === w.siege) return 1;
    if (w.siege >= 0) return 0;                           // everyone else keeps their bonuses until he's dealt with
    let b = 0, n = 0, k = 0; const hit = new Set(pl.attacks.map(a => a[1]));
    for (const c of ctx.conts) if (ownsAll(S, q, c)) { n++; if (c.m.some(u => hit.has(u))) { b += c.bonus; k++; } }
    if (n - k < 1) return 0;                              // one bonus is nobody's business, whichever it is
    const over = w.extra[q] - w.deserve[q];
    return b && over > 0.5 ? clamp((over / b - 0.35) / 0.5, 0, 1) * (0.25 + 0.75 * w.short) : 0;   // no credit if it would leave them short, and little if I'm doing fine myself
  }

  // How many rounds q has held what this plan would break
  function settled(w, S, q, pl, ctx) {
    let k = 0; const hit = new Set(pl.attacks.map(a => a[1]));
    ctx.conts.forEach((c, ci) => { if (ownsAll(S, q, c) && c.m.some(u => hit.has(u))) { const z = w.val.hist[ci]; if (z && z.q === q) k = Math.max(k, w.val.now - z.since); } });
    return k;
  }

  // What Seer 10 wants from a plan beyond the position it leaves
  function newAims(S, p, pl, sim, w, snap, ctx, opts, hitAmt, hitBreaks, totalAtk, didElim, base) {
    const A = sim.simWin, L = opts.ledger, nP = snap.nP; let adj = 0, after = 0, gained = 0;
    for (const i of ctx.live) if (A.o[i] === p) after += A.t[i];
    const loss = Math.max(0, snap.troops[p] + pl.deploys.reduce((a, x) => a + x[1], 0) - after);
    const price = clamp(1 - loss / (0.35 * Math.max(8, snap.troops[p])), 0, 1);
    ctx.conts.forEach((c, ci) => {
      if (!c.bonus || !ownsAll(A, p, c) || ownsAll(S, p, c)) return;
      gained += c.bonus;
      const l = w.lost[ci];
      if (l) {   // mine, and I said so. Less so if we've been swapping it back and forth
        const swaps = L && L.track && l.by >= 0 ? L.track.loop[p * nP + l.by] : 0;
        adj += (c.bonus * 1.2 + 3) * (l.only ? 1.4 : 1) * price * (1 - 0.7 * clamp((swaps - 1) / 4, 0, 1));
      }
    });
    if (!gained) for (const k in w.lost) { const q = w.lost[k].by; if (q >= 0 && w.lost[k].round === (opts.roundIdx || 0) && hitAmt[q] >= 4) { adj += 3.5 * price; break; } }   // couldn't get it back, but they paid
    if (didElim) { const n = snap.alive.length, k = sim.eliminated.reduce((a, x) => a + (x ? 1 : 0), 0); if (n - k > 1) adj += KO * 100 * (1 / (n - k) - 1 / n) * clamp(after / Math.max(1, snap.totalTroops / n), 0.3, 1.5); }   // one fewer player to beat
    if (gained) adj += w.short * gained * 0.7 * (0.4 + 0.6 * price);                  // I'm owed a bonus
    for (const q of snap.alive) if (q !== p && hitBreaks[q]) adj += 2.5 * w.short * greed(S, p, q, pl, w, ctx);
    if (pl.tag === 'S10_KAMIKAZE') adj += 60;
    if (A.cap) adj += CARD10;                             // a turn without a card is a third of my income gone
    // A big even trade weakens both of us and hands the game to everyone watching
    if (!didElim) { const own = snap.troops[p] + pl.deploys.reduce((x, y) => x + y[1], 0), f = Math.max(loss, pl.attacks.reduce((x, y) => x + (y[2] === 'SLOW' || S.o[y[1]] === p ? 0 : S.t[y[1]] * 0.75), 0)) / Math.max(8, own); adj -= 60 * Math.max(0, f - 0.25) * clamp((own - 15) / 20, 0, 1); }

    // Breaking someone who isn't over their share starts a feud: they come for my bonuses, or the one I'd like to have
    for (const q of snap.alive) {
      if (q === p || !hitBreaks[q] || q === snap.runawayLeader || (sim.eliminated && sim.eliminated[q])) continue;
      const justice = Math.max(greed(S, p, q, pl, w, ctx), w.warnReason[q] === 'break' && w.escLevel[q] >= 2 ? 0.6 : 0); if (justice >= 1) continue;
      const life = h => 1 / clamp(h, 0.055, 0.9), feud = 0.3 * (0.5 + 0.5 * w.savvy[q]) * (1 + Math.min(1, settled(w, S, q, pl, ctx) / 6)); let lostInc = 0, mineB = 0;
      for (const c of ctx.conts) if (ownsAll(A, p, c)) { const h = 1 - (1 - w.val.shake) * (1 - breakChance(A, p, p, c, w, ctx, ctx.conts.indexOf(c))); mineB += c.bonus; lostInc += c.bonus * (life(h) - life(1 - (1 - h) * (1 - feud))); }
      const want = Math.max(0, w.deserve[p] - mineB); lostInc += 0.5 * want * (life(w.val.shake + 0.1) - life(w.val.shake + 0.1 + feud));
      const e = snap.troops[p] + 60;
      adj -= (1 - justice) * 2 * base * (1 - base / 100) * (lostInc + 0.12 * snap.troops[p]) / e;
    }

    // Two players wearing each other down hand the game to whoever's watching. That goes for knocking someone out too, if it leaves me smaller than the watcher
    const left = after + 2.5 * (sim.simCardsAfter ? sim.simCardsAfter[p] : 0), mineBack = price > 0.3 && Object.keys(w.lost).some(k => ownsAll(A, p, ctx.conts[+k]));
    let top = -1; for (const q of snap.alive) if (q !== p && (top < 0 || snap.troops[q] > snap.troops[top])) top = q;
    for (const q of snap.alive) {
      if (q === p || hitAmt[q] <= 2 || mineBack || q === w.siege || (q === top && snap.troops[q] > snap.troops[p])) continue;
      let watch = 0; for (const x of snap.alive) if (x !== p && x !== q) watch = Math.max(watch, snap.troops[x]);
      const behind = clamp(watch / Math.max(1, left) - (sim.eliminated && sim.eliminated[q] ? 0.7 : WATCH), 0, 1), dead = sim.eliminated && sim.eliminated[q];
      const agreed = dead || ((w.coalState.reason === 'advance_game' || w.coalState.reason === 'three_way_partner') && w.coalState.target === q);   // being bored is a reason to finish someone off together, not to pick fights
      adj -= (agreed ? 1 - w.bored : 1) * (dead ? 30 * clamp(behind - DB, 0, 1) : Math.min(18, 0.7 * (hitAmt[q] - 2) * behind));
    }

    // Siege: no wasted troops on anyone else, and no bonus for the free rider
    if (w.siege >= 0) {
      for (const q of snap.alive) if (q !== p && q !== w.siege && hitAmt[q] > 2 && !mineBack && !(sim.eliminated && sim.eliminated[q])) adj -= Math.min(25, 1.0 * (hitAmt[q] - 2)) + (hitBreaks[q] ? 6 : 0);
      if (hitBreaks[w.siege]) adj += 2;
    }

    // Boredom: only moves that change something count
    if (w.bored > 0.05) {
      const real = didElim || (w.coalState.target >= 0 && hitAmt[w.coalState.target] > 0) || snap.alive.some(q => q !== p && hitBreaks[q] && greed(S, p, q, pl, w, ctx) > 0.4);
      if (didElim) adj += 8 * w.bored;
      else if (real) adj += 4.5 * w.bored;
      else if (L && L.track) for (const q of snap.alive) if (q !== p && hitAmt[q] > 0) adj -= w.bored * Math.min(3, L.track.loop[p * nP + q]);   // the same swap again
    }

    // Two plans that score about the same: don't always pick the same kind
    let h = w.seed ^ 0x9e3779b9; for (const ch of String(pl.tag)) h = Math.imul(h ^ ch.charCodeAt(0), 0x01000193);
    adj += (((h ^ (h >>> 15)) >>> 0) / 4294967296 - 0.5) * 0.4;
    return adj;
  }

  // Cheapest single capture that doesn't break anyone's bonus or come from a weak spot
  function easyCard(S, p, dep, ctx, w) {
    let best = null, bs = -1e9;
    for (const f of ctx.live) {
      if (S.o[f] !== p) continue; const a = S.t[f] + (dep.get(f) || 0); if (a < 4) continue;
      for (const u of ctx.adj[f]) {
        const q = S.o[u]; if (q < 0 || q === p || S.t[u] > 2 || a < S.t[u] + 4) continue;
        if (ctx.conts.some(c => c.m.includes(u) && ownsAll(S, q, c))) continue;
        const sc = -3 * S.t[u] - 2 * w.goodwill[q] + Math.min(a, 20) * 0.1 + (q === w.siege ? 2 : 0);
        if (sc > bs) { bs = sc; best = [f, u, true]; }
      }
    }
    return best;
  }

  function addShapePlans(S, p, pool, plans, h, ctx, opts, w, snap) {
    const push = (tag, kind, dep, attacks) => plans.push({ tag, dipKind: kind, deploys: Array.from(dep).filter(x => x[1] > 0), attacks });
    const withCard = (tag, dep) => { push(tag, 'wall_hold', dep, []); const c = easyCard(S, p, dep, ctx, w); if (c) push(tag + '_CARD', 'wall_card', dep, [c]); };
    const cm = h.cmeta, take = m => SEER3.optimizeTakeContinent(S, p, m, pool, h.gates, ctx, opts, h.isCap, h.bbBattle);

    // Take it back, or at least make them pay for it
    for (const k in w.lost) {
      const ci = +k, l = w.lost[k], m = cm.find(x => x.idx === ci); if (!m) continue;
      const t = take(m);
      if (t) plans.push(Object.assign({}, t, { tag: 'S10_RETAKE', dipKind: 'retake' }));
      let b = null, bs = 0;
      for (const u of m.ct.m) if (S.o[u] === l.by) for (const f of ctx.adj[u]) if (S.o[f] === p) {
        const a = S.t[f] - 1 + pool, c = a > 0 ? optimalBlitzCommit(a, S.t[u], false, h.bbBattle) : 0; if (!c || bbStats(c, S.t[u], false, h.bbBattle).p < 0.85) continue;
        const sc = S.t[u] * 2 + S.t[f] * 0.1; if (sc > bs) { bs = sc; b = [f, u, false]; }
      }
      if (b) push('S10_PUNISH', 'retake', [[b[0], pool]], [b]);
    }
    if (w.kami >= 0) {
      let b = null, bs = 0;
      for (const f of h.fronts) for (const u of ctx.adj[f]) if (S.o[u] === w.kami && S.t[f] > bs) { bs = S.t[f]; b = [f, u, false, Math.max(1, S.t[f] - 1 + pool)]; }
      if (b) push('S10_KAMIKAZE', 'retake', [[b[0], pool]], [b]);
    }

    // Take a bonus and put the spare troops on the other ways in
    for (const t of plans.filter(x => x.contIdx !== undefined && x.minDeploy !== undefined && /^(TAKE_|S10_RETAKE)/.test(x.tag)).slice(0, 4)) {
      const m = cm.find(x => x.idx === t.contIdx), spare = pool - t.minDeploy - 1; if (!m || spare < 2) continue;
      const spots = Array.from(new Set([...m.gates, ...h.gates])).filter(g => S.o[g] === p && g !== t.entry).sort((a, b) => S.t[a] - S.t[b]).slice(0, 2);
      if (!spots.length) continue;
      const dep = new Map([[t.entry, t.minDeploy + 1]]); spots.forEach((g, j) => dep.set(g, j ? spare - Math.ceil(spare / spots.length) : Math.ceil(spare / spots.length)));
      plans.push(Object.assign({}, t, { tag: t.tag === 'S10_RETAKE' ? 'S10_RETAKE' : 'S10_TAKE_WALL', deploys: Array.from(dep) }));
    }

    // Guard what I hold: fill the weakest way in, share by threat, or light guards with the rest on the stack
    const gates = Array.from(h.gates).filter(g => S.o[g] === p);
    if (gates.length && pool > 0) {
      const thr = g => Math.max(...ctx.adj[g].map(u => S.o[u] >= 0 && S.o[u] !== p ? S.t[u] * (0.5 + 2 * w.val.rate[S.o[u]]) * (S.o[u] === w.siege ? 1.5 : 1) : 0));
      const fill = key => { const dep = new Map(); for (let n = 0; n < pool; n++) { const g = gates.reduce((a, b) => key(b, S.t[b] + (dep.get(b) || 0)) > key(a, S.t[a] + (dep.get(a) || 0)) ? b : a); dep.set(g, (dep.get(g) || 0) + 1); } return dep; };
      withCard('S10_WALL_EVEN', fill((g, t) => -t));
      if (gates.length > 1) withCard('S10_WALL_THREAT', fill((g, t) => thr(g) - t));
      const big = h.fronts.reduce((a, b) => S.t[b] > S.t[a] ? b : a), dep = new Map(); let left = pool;
      for (const g of gates) { const n = Math.min(left, Math.max(0, 4 - S.t[g])); if (n && g !== big) { dep.set(g, n); left -= n; } }
      if (dep.size) { if (left) dep.set(big, (dep.get(big) || 0) + left); withCard('S10_GUARD_AND_STACK', dep); }
    }

    // Push into the continent I'm closest to, without breaking anyone's bonus
    const aim = cm.filter(m => m.owner !== p && m.mine >= 1 && m.enemyCnt >= 2 && !snap.alive.some(q => ownsAll(S, q, m.ct)))
      .sort((a, b) => b.ct.bonus * b.mine / b.ct.m.length / (b.enemyTr + 3) - a.ct.bonus * a.mine / a.ct.m.length / (a.enemyTr + 3)).slice(0, 2);
    for (const m of aim) {
      const starts = h.fronts.filter(f => ctx.adj[f].some(u => m.inSet.has(u) && S.o[u] !== p && S.o[u] >= 0)).sort((a, b) => S.t[b] - S.t[a]); if (!starts.length) continue;
      const got = new Set(), atks = []; let f = starts[0], a = S.t[f] - 1 + pool;
      for (let j = 0; j < 3; j++) {
        const u = ctx.adj[f].filter(x => m.inSet.has(x) && S.o[x] >= 0 && S.o[x] !== p && !got.has(x) && S.t[x] <= Math.max(2, a / 6)).sort((x, y) => S.t[x] - S.t[y])[0]; if (u === undefined) break;
        atks.push([f, u, false]); got.add(u); a -= Math.ceil(S.t[u] * 0.85) + 1; f = u;
      }
      if (atks.length) push('S10_PUSH', 'push', [[starts[0], pool]], atks);
    }

    // Two stacks instead of one
    if (pool >= 4 && h.fronts.length > 1) {
      const f2 = h.fronts.slice().sort((a, b) => S.t[b] - S.t[a]).filter(f => f !== h.defSpot)[0];
      if (f2 !== undefined) { const d = new Map([[h.defSpot, Math.ceil(pool / 2)], [f2, Math.floor(pool / 2)]]); withCard('S10_TWO_STACKS', d); }
    }
  }

  // End of turn: move part of a stack onto a thinly held way in
  function addGuardForts(S, p, addCand, reach, w, ctx) {
    const gates = [];
    for (const c of ctx.conts) if (ownsAll(S, p, c)) for (const g of c.m) { let a = 0; for (const u of ctx.adj[g]) if (S.o[u] >= 0 && S.o[u] !== p) a = Math.max(a, S.t[u]); if (a && !gates.includes(g)) gates.push(g); }
    if (!gates.length) return;
    const from = ctx.live.filter(i => S.o[i] === p && S.t[i] >= 6).sort((a, b) => S.t[b] - S.t[a]).slice(0, 3);
    for (const f of from) {
      const r = reach(S, f, p, ctx);
      for (const g of gates.filter(g => g !== f && S.t[g] < S.t[f] && r.includes(g)).sort((a, b) => S.t[a] - S.t[b]).slice(0, 3)) {
        for (const x of [0.2, 0.45]) { const mv = Math.round((S.t[f] - S.t[g]) * x); if (mv >= 2) addCand(f, g, mv, 80); }
      }
    }
  }

  // ==================== TALKING ====================
  // One sentence a turn at most: whatever matters most, only if it's true, and nothing my moves this turn contradict.
  // docs/EMOTES.md has the full list, with where each meaning comes from
  function chat(S, p, w, L, round, snap, ctx, opts, hitMap, slowMap, sim, plan) {
    const said = w.saidAt === round, rng = opts.rng || Math.random, hit = q => hitMap[q] > 0 || slowMap[q] > 0, nice = q => q >= 0 && !hit(q) && w.escLevel[q] === 0 && w.goodwill[q] > 0;
    const held = ctx.conts.map(c => { const o = c.bonus && c.m.length ? S.o[c.m[0]] : -1; return o >= 0 && ownsAll(S, o, c) ? o : -1; }), say = [], n = snap.alive.length;
    const add = (rank, type, to, target, gap, why) => say.push({ rank, type, to, target: target === undefined ? to : target, gap: gap || 4, why });
    const mineToo = held.includes(p), tags = (plan && plan.attacks) || [];

    for (const [what, q] of w.news) {
      if (what === 'ask' && !hit(q)) {                    // you're in my way. First point them elsewhere, or show them the road; the second time say what happens next
        let t = -1, b = -1; for (const x of snap.alive) if (x !== p && x !== q && w.goodwill[x] <= 0.6) { const v = snap.troops[x] / snap.totalTroops - 0.5 * w.goodwill[x] + 0.3 * (x === snap.runawayLeader || x === w.siege); if (v > b) { b = v; t = x; } }
        if (w.road[q]) { const o = S.o[w.road[q].on]; if (o >= 0 && o !== p && o !== q) add(9, 'through_me', q, o, 1, 'offering a way out'); else add(9, 'attack_me', q, p, 1, 'offering a way out'); }
        else if ((w.asked[q] && w.asked[q].n > 1) || t < 0) add(9, 'sorry', q, q, 1, 'in the way');
        else add(9, 'attack_target', q, t, 1, 'wants them to go somewhere else');
      }
      if (what === 'thanks' && nice(q)) add(8, rng() < 0.5 ? 'thanks' : 'heart', q);
      if (what === 'bump' && nice(q)) add(7.5, 'fist_bump', q, q, 6);                                 // deal
      if (what === 'nod' && nice(q) && !w.pledge[q]) add(5, 'thanks', q, q, 5);
      if (what === 'friendly' && nice(q)) add(5, rng() < 0.6 ? 'heart' : 'thumbs_up', q, q, 5);
      if (what === 'named') add(6.8, 'really', q, q, 10);
    }
    if (w.leave && !hit(w.leave.q)) add(8.2, w.leave.yes ? 'thumbs_up' : 'thumbs_down', w.leave.q, w.leave.q, 2);    // they've asked me to move
    for (const [q, t] of w.asks) {                         // shall we attack X together? Yes only if I'm doing it, or it's who I'm saving up for
      if (hit(q)) continue;
      if (hit(t) || w.goal === t || w.siege === t) add(8.4, 'thumbs_up', q, t, 2); else if (w.goodwill[t] >= 0.45 || w.goodwill[q] < 0) add(7.2, 'thumbs_down', q, t, 3);
    }
    if (round === 0 && rng() < 0.5) add(4, 'good_luck', -1);

    // What I'm about to do to someone who's done nothing to deserve it
    const sorry = (q, rank) => w.goodwill[q] >= 0 && w.escLevel[q] === 0 && q !== w.siege && q !== w.coalState.target && !(sim && sim.eliminated && sim.eliminated[q]);
    for (const a of tags) { const q = S.o[a[1]]; if (q < 0 || q === p || a[2] === 'SLOW' || !sorry(q)) continue;
      if (held.some((o, i) => o === q && ctx.conts[i].m.includes(a[1]))) { if (w.ally && w.ally[q]) add(9.2, mineToo && w.extra[q] > w.deserve[q] ? 'break_back' : 'sorry', q, q, 5); continue; }     // I have to break you
      const on = tags.find(x => x[0] === a[1] && S.o[x[1]] >= 0 && S.o[x[1]] !== p && S.o[x[1]] !== q);
      if (on && S.t[a[1]] <= 3) add(6.2, 'passing', q, S.o[on[1]], 6);                                 // I have to come through you
      else if (w.goodwill[q] >= 0.4 && mineToo && tags.length === 1) w.ally && w.ally[q] && add(3.5, 'heart', q, q, 8);       // only a card, no hard feelings
    }

    // The bonus deal: I've one, they live next door, and we've been leaving each other alone
    for (const q of snap.alive) if (q !== p && nice(q) && round - w.bumpOut[q] > 10 && (held.includes(q) || w.peaceTurns[q] >= 2) && w.savvy[q] >= 0.4 && bordersMyBonus(S, p, q, ctx) > 0) { add(held.includes(q) ? 5.6 : 4.5, 'fist_bump', q, q, 10); break; }

    if (w.held0) {
      const lostB = ctx.conts.some((c, i) => w.held0[i] === p && held[i] !== p), mine = snap.troops[p];
      if (lostB && !mineToo && mine < 0.8 * snap.totalTroops / n) add(7, 'cry', -1, -1, 8);
      held.forEach((q, i) => {
        const was = w.held0[i];
        if (q >= 0 && q !== p && was !== q && was !== p && nice(q) && rng() < 0.6) add(5.5, rng() < 0.5 ? 'well_played' : 'thumbs_up', q, q, 5);       // nice bonus
        if (n > 3 && was >= 0 && was !== p && q !== was && snap.alive.includes(was) && w.extra[was] <= w.deserve[was] + 1) {                              // someone broke a player who wasn't over their share
          const by = ctx.conts[i].m.map(u => S.o[u]).find(o => o !== was && o !== p); if (by >= 0 && !nice(by)) add(6, 'oops', -1, by, 7);
        }
      });
      for (const q of snap.alive) if (q !== p && snap.terrs[q] - w.terr0[q] >= 9) add(6.4, w.alive0 > n && nice(q) ? 'well_played' : 'surprise', w.alive0 > n && nice(q) ? q : -1, q, 6);   // where did that come from?
    }
    const c = w.coalState; if (c && c.target >= 0 && hit(c.target)) for (const r of c.responders || []) if (nice(r)) { add(5.8, 'thumbs_up', r, c.target, 5); break; }               // we agree on who
    for (const q of snap.alive) if (q !== p && nice(q) && w.goodwill[q] >= 0.4 && w.peaceTurns[q] >= 3 && bordersMyBonus(S, p, q, ctx) > 0) { add(3, 'heart', q, q, 8); break; }
    if (round >= 8 && !tags.some(a => S.t[a[1]] > 3) && (w.still > 0.55 || w.urge > 0.75)) add(5.2, 'bored', -1, -1, 9);                                                              // this takes forever
    if (n === 2 && snap.troops[p] < 0.12 * snap.totalTroops) add(10, 'good_game', -1, -1, 99);

    // how things should stand when my turn ends, to compare with next time
    const A = sim && sim.simWin; w.alive0 = n; w.terr0 = Array.from(snap.terrs); w.mine0 = 0;
    for (const i of ctx.live) if ((A || S).o[i] === p) w.mine0 += (A || S).t[i];
    if (A) for (const q of snap.alive) { let k = 0; for (const i of ctx.live) if (A.o[i] === q) k++; w.terr0[q] = k; }
    w.held0 = ctx.conts.map((x, i) => A && ownsAll(A, p, x) ? p : (A && held[i] >= 0 && !ownsAll(A, held[i], x) ? -1 : held[i]));
    if (said) return;
    say.sort((a, b) => b.rank - a.rank);
    for (const x of say) {
      if (!canTell(w, x.to, x.type)) { const alt = OPEN[x.type]; if (!alt || (x.type === 'thumbs_up' && x.rank > 5.6)) continue; x.type = alt; }   // not allies: say the nearest thing the table can hear, or nothing
      const key = x.type + x.to; if (w.lastSaid[key] !== undefined && round - w.lastSaid[key] < x.gap) continue;
      if (x.rank < 7.5 && rng() < 0.25) return;           // people don't answer every time
      const ev = FFA.emitPhrase(L, round, p, x.to, x.type, x.target); if (ev) { if (x.why) ev.why = x.why; w.saidAt = round; w.lastSaid[key] = round; w.diag.emotesSent++; if (x.type === 'fist_bump') w.bumpOut[x.to] = round; }
      return;
    }
  }
  // "Thanks" aimed at someone in my way is how people ask them to move
  const OPEN = { heart: 'thanks', thumbs_up: 'well_played', attack_target: 'thanks', attack_me: 'thanks', through_me: 'thanks', sorry: 'thanks' };
  // A slow roll is a message, so it's never silent, and what's said depends on why I'm doing it. Two things can be said: one to whoever I'm rolling at, one to my allies.
  // `why` is only for people watching a game of bots. No bot reads it
  function slowWord(S, w, L, round, snap, slowMap, encs, plan) {
    let t = -1; for (const q of snap.alive) if (slowMap[q] > 0 && (t < 0 || slowMap[q] > slowMap[t])) t = q;
    if (t < 0 || w.saidAt === round) return;
    const enc = encs && encs[t], p = w.seat, c = w.coalState, lvl = w.escLevel[t], with_ = c && c.target === t, allies = snap.alive.filter(q => q !== p && q !== t && w.ally && w.ally[q]); let said = false;
    const tell = (to, type, about, why) => { const e = FFA.emitPhrase(L, round, p, to, type, about); if (!e) return; e.why = why; said = true; w.lastSaid[type + to] = round; w.diag.emotesSent++; if (type === 'attack_target') w.lastSaid.atk = round; if (type === 'fist_bump') w.bumpOut[to] = round; };
    const anger = why => { const z = (w.rage = w.rage || {})[t], past = z && z[0] >= 3 && lvl >= 3; tell(t, past ? 'good_game' : ['frown', 'angry', 'furious'][Math.max(1, lvl) - 1], t, why); w.rage[t] = [past ? 4 : Math.max(1, lvl), round]; };
    // "Attack Red", to everyone I can say it to. The first time it's a question
    const rally = why => { const ask = !(w.put && w.put.t === t && round - w.put.round < 6) && !(c && (c.responders || []).length); for (const q of allies) tell(q, ask ? 'together' : 'attack_target', t, why); if (ask && allies.length) w.put = { t, round }; return allies.length > 0; };

    if (plan && plan.dipKind === 'card_block_leak') { tell(-1, 'cards', w.blockState.target, 'they keep feeding cards to the player being blocked'); anger('feeding the blocked player cards'); }
    else if (enc && lvl >= 1 && w.warnReason[t] === 'encroach') {          // get out of the way: politely, then not
      const why = 'in the way in ' + enc.contName; if (lvl === 1) tell(t, canTell(w, t, 'sorry') ? 'sorry' : 'thanks', t, why); else anger(why);
    } else if (w.siege === t || w.free[t] > 0.4) { tell(-1, 'bored', t, 'free riding'); rally('free riding'); }
    else if (t === snap.runawayLeader) { tell(-1, 'victory', t, 'running away with it'); rally('running away with it'); }
    else if (with_) { const why = c.reason === 'three_way_partner' ? 'picking a side' : 'time to get someone out'; if (!rally(why)) { if (c.partner >= 0 && c.partner !== t && snap.alive.length === 3) tell(c.partner, 'fist_bump', c.partner, why); else tell(-1, 'bored', -1, why); } }
    else if (lvl >= 1) anger(w.warnReason[t] === 'break' ? 'broke its bonus' : 'keeps hitting it');
    else if (!rally('a job for everyone')) anger('getting too close');
    if (said) w.saidAt = round;
  }
  function knockedOut(L, round, p) { FFA.emitEmote(L, round, p, -1, 'good_game', -1); }   // [log] Red, when he's knocked out

  // ==================== UPDATE WORLDVIEW AT TURN START ====================
  function updateWorldview(S, p, ctx, opts, temper) {
    const nP = opts.nPlayers || 6;
    const round = opts.roundIdx || 0;
    const L = opts.ledger || null;
    const sc = L && L.social ? L.social : null;
    const w = getWorld(ctx, p, nP, round, temper);
    if (w.lastRound === round) return w;
    w.lastRound = round;
    w.diag.turns++;

    const snap = analyzeBoard(S, p, ctx, opts, { LEAD_SHARE_TRIG: leadTrig(S, ctx), LEAD_INC_MULT: 1.45 });
    checkRunaway(snap);
    const encroach = detectEncroachments(S, p, snap, ctx);
    w.ally = Array.from({ length: nP }, (_, q) => opts.alliancesOn && opts.alliances && q !== p && FFA.isAllied(opts.alliances, p, q) ? 1 : 0);
    const emotes = FFA.recentMessages(L, round, 3, p);        // combinations already put together

    // 1. Update Impatience (Section 5.6: game-advancement pressure on frozen boards)
    const frozen = sc ? sc.frozenRounds : 0;
    w.news = []; w.wish.fill(0); w.asks = []; w.road = {};
    readTable(S, p, snap, w, ctx, opts);
    const yawns = new Set(emotes.filter(e => e.type === 'bored' && e.from !== p && e.round >= round - 1).map(e => e.from)).size;
    if (yawns) w.bored = Math.min(1, w.bored + 0.08 * yawns);   // others have had enough too
    w.impatience = w.bored;

    // 2. Check if anyone else is fighting (so we know whether passive players are free-riding!)
    let tableFighting = 0;
    if (L) {
      for (const q of snap.alive) {
        for (const r of snap.alive) if (q !== r) tableFighting += L.lastTurn[q * nP + r];
      }
    }

    // 3. Update per-player Goodwill (Axis 1), Savvy (Axis 2), and Escalation Ladder
    for (const q of snap.alive) {
      if (q === p) continue;
      const idxQP = q * nP + p;
      const idxPQ = p * nP + q;
      const rawLast = L ? L.lastTurn[idxQP] : 0;
      const slowLast = L ? L.lastTurnSlow[idxQP] : 0;
      const brkRec = L ? L.recentBreaks[idxQP] : 0;
      const unprov = sc ? sc.unprovoked[idxQP] : rawLast;
      const forced = sc ? sc.forced[idxQP] : 0;
      const unprovBrk = sc ? sc.unprovokedBreaks[idxQP] : brkRec;
      const forcedBrk = sc ? sc.forcedBreaks[idxQP] : 0;
      const passStreak = sc ? sc.passiveStreak[q] : 0;
      const enc = encroach[q];

      // A. Did q back off after we warned them?
      const backedOffEnc = (w.prevEncroach[q] && !enc);
      const able = couldHurt(S, p, q, ctx);
      const backedOffAtk = (w.prevWarnedQ[q] && able && rawLast < 0.012 && slowLast === 0 && !enc);
      if (backedOffEnc || backedOffAtk) {
        w.diag.retreatsSeen++;
        w.escLevel[q] = 0;
        w.warnReason[q] = '';
        w.savvy[q] = clamp(w.savvy[q] + 0.22, 0.05, 0.98);
        w.goodwill[q] = clamp(w.goodwill[q] + 0.22 * temper.forgiveRate, -1, 1);
      }

      // B. Intent-adjusted direct harm (Section 5.1: forced card vs unprovoked break!)
      // Check if q sent an attack_me-authorized card take
      const iOfferedCardTrade = emotes.some(e => e.from === p && (e.to === q || e.to < 0) && (e.type === 'attack_me' || e.type === 'through_me' || e.type === 'break_back'));
      let harmSignal = 0;
      // They said sorry with it. That counts if they'd no other card, or I had more than my share, and not if it's every other turn
      const apology = rawLast > 0.001 && round - ((w.sorryAt = w.sorryAt || {})[q] === undefined ? -99 : w.sorryAt[q]) > 5
        && emotes.some(e => e.from === q && e.to === p && e.round >= round - 1 && ['sorry', 'break_back', 'passing', 'heart'].includes(e.type))
        && (forced > 0 || unprovBrk < 0.5 || (w.extra[p] - w.deserve[p] > 0.5)); if (apology) w.sorryAt[q] = round;
      if (rawLast > 0.001) {
        // Distinguish calibrated small slow-roll probe (1-4 rolls, no break) from hostile assault!
        const isSmallProbe = (slowLast >= 1 && slowLast <= 4 && brkRec < 0.5 && rawLast < 0.06);
        if (isSmallProbe && snap.alive.length === 3) {
          // Section 5.4: Someone slow-rolled us in a 3-way! That's a DIPLOMATIC SIGNAL, not blind malice!
          harmSignal = rawLast * 0.35; // minimal grudge
          w.savvy[q] = clamp(w.savvy[q] + 0.24, 0.05, 0.98);
        } else if (iOfferedCardTrade && unprovBrk < 0.5 && rawLast < 0.03) {
          // Authorized card trade during a card block -> zero harm!
          harmSignal = 0;
          w.savvy[q] = clamp(w.savvy[q] + 0.12, 0.05, 0.98);
        } else if (forced > 0 && unprov < 0.005 && unprovBrk < 0.5) {
          // Section 5.1 / Scenario 7: Boxed-in player took our 1 because it was their ONLY way out -> 80% discounted!
          harmSignal = forced * 0.18;
        } else {
          // Genuine unprovoked harm or bonus break!
          harmSignal = unprov * 1.35 + unprovBrk * 0.32 + forcedBrk * 0.10;
          if (unprovBrk >= 0.8) {
            // Unprovoked bonus break when easier card existed -> sharp drop in goodwill & savvy (unless we owed them!)
            const iOwedThem = L ? (L.recent[idxPQ] > L.recent[idxQP] * 1.1) : false;
            if (!iOwedThem && !apology) {
              w.goodwill[q] = clamp(w.goodwill[q] - 0.38 * temper.warnSensitivity, -1, 1);
              w.savvy[q] = clamp(w.savvy[q] - 0.12, 0.05, 0.98);
            }
          }
        }
        w.goodwill[q] = clamp(w.goodwill[q] - harmSignal * (apology ? 1.1 : 2.2) * temper.warnSensitivity, -1, 1);
        w.peaceTurns[q] = 0;
      } else {
        // Peaceful turn toward us!
        const adjBon = bordersMyBonus(S, p, q, ctx);
        if (!able) { /* they couldn't have hurt me, so this tells me nothing */ }
        else if (adjBon > 0) {
          w.peaceTurns[q]++;
          w.goodwill[q] = clamp(w.goodwill[q] + 0.06 * temper.forgiveRate, -1, 1);
          if (w.peaceTurns[q] >= 2) w.savvy[q] = clamp(w.savvy[q] + 0.04, 0.05, 0.98);
        } else {
          w.goodwill[q] = clamp(w.goodwill[q] + 0.025 * temper.forgiveRate, -1, 1);
        }
        // De-escalate if peaceful and no active encroachment
        if (!enc && w.escLevel[q] > 0 && (round - w.warnRound[q]) >= 1) {
          w.escLevel[q] = Math.max(0, w.escLevel[q] - 1);
        }
      }

      // C. Border Encroachment pressure (Scenario 1 & 2: derived from first principles!)
      if (enc) {
        w.encroachTurns[q]++;
        w.goodwill[q] = clamp(w.goodwill[q] - 0.14 * enc.severity * temper.warnSensitivity, -1, 1);
        if (w.prevWarnedQ[q]) {
          // Ignored our warning and stayed parked! Escalate & mark less responsive
          w.escLevel[q] = Math.min(3, Math.max(w.escLevel[q] + 1, 2));
          w.savvy[q] = clamp(w.savvy[q] - 0.10, 0.05, 0.98);
          w.warnReason[q] = 'encroach';
        } else if (w.escLevel[q] === 0) {
          // Ask nicely first: point them at someone else. Force only comes if they stay after being asked, or don't seem to listen
          const a = w.asked[q], road = w.goodwill[q] > -0.3 && q !== w.siege && q !== snap.runawayLeader ? findRoad(S, p, q, enc, ctx) : null;
          if (temper.emotesEnable && snap.alive.length >= 4 && w.savvy[q] >= 0.4 && (!a || round - a.round > 8 || (a.n < (road ? 3 : 2) && enc.stack < 0.6 * snap.troops[p]))) {
            if (road) w.road[q] = road;
            w.asked[q] = { round, n: a && round - a.round <= 8 ? a.n + 1 : 1 }; w.news.push(['ask', q]);
          } else { w.escLevel[q] = 1; w.warnReason[q] = 'encroach'; }
        }
      } else {
        w.encroachTurns[q] = 0;
        if (w.asked[q]) { if (round - w.asked[q].round <= 3) { w.news.push(['thanks', q]); w.goodwill[q] = clamp(w.goodwill[q] + 0.12, -1, 1); w.savvy[q] = clamp(w.savvy[q] + 0.1, 0.05, 0.98); } delete w.asked[q]; }
      }

      // D. Escalate on unprovoked bonus break or repeated hits
      if (unprovBrk >= 0.75 || (rawLast >= 0.045 && !(forced > 0 && unprov < 0.005))) {
        const isSmall3pProbe = (slowLast >= 1 && slowLast <= 4 && brkRec < 0.5 && snap.alive.length === 3);
        if (!isSmall3pProbe) {
          const nextL = apology ? 1 : w.prevWarnedQ[q] ? Math.min(3, w.escLevel[q] + 1) : (unprovBrk >= 0.75 ? 2 : 1);
          if (unprovBrk >= 0.75 && !apology && deal(w, q, round)) { w.bumpIn[q] = w.bumpOut[q] = -99; w.goodwill[q] = clamp(w.goodwill[q] - 0.2, -1, 1); w.savvy[q] = clamp(w.savvy[q] - 0.1, 0.05, 0.98); }   // that was the end of our deal
          w.escLevel[q] = Math.max(w.escLevel[q], nextL);
          w.warnReason[q] = unprovBrk >= 0.75 ? 'break' : 'hit';
        }
      }

      // E. Table Contribution & Free-Rider Penalty (Section 5.5!)
      if (L) {
        const rivalWork = FFA.karmaRivalWork(L, p, q, snap.alive, false);
        if (rivalWork > 0.03) {
          w.goodwill[q] = clamp(w.goodwill[q] + Math.min(0.14, rivalWork * 1.1), -1, 1);
          // Credit someone who steps up to break a frozen board or chip a leader!
          if (w.impatience >= 0.3 || (snap.runawayLeader >= 0 && L.recent[q * nP + snap.runawayLeader] >= 0.02)) {
            w.savvy[q] = clamp(w.savvy[q] + 0.08, 0.05, 0.98);
          }
        }
      }
      // Chronic passenger / one-stacker sitting still while others fight (Scenario 9!)
      if (w.free[q] > 0.4) {
        w.goodwill[q] = clamp(w.goodwill[q] - 0.25 * w.free[q], -1, 1);
        // Sitting completely passive while someone else probed in a 3-way signals novice / non-collaborator!
        if (snap.alive.length === 3) w.savvy[q] = clamp(w.savvy[q] - 0.08, 0.05, 0.98);
      }

      // F. Card-block leak penalty (Scenario 10!)
      if (sc) {
        let totalFed = 0;
        for (const v of snap.alive) if (v !== p && v !== q) totalFed += sc.fedBlocked[q * nP + v];
        if (totalFed >= 0.6) {
          w.savvy[q] = clamp(w.savvy[q] - 0.16 * Math.min(2, totalFed), 0.05, 0.98);
          w.goodwill[q] = clamp(w.goodwill[q] - 0.10, -1, 1);
        }
      }

      // G. Emotes. Words count for a little, and only when the moves agree with them
      w.cross[q] *= 0.5;
      for (const e of emotes) {
        if (e.from !== q) continue;
        const fresh = e.round >= round - 1 && e.to === p;
        if (fresh && (e.type === 'heart' || e.type === 'thanks' || e.type === 'well_played') && rawLast < 0.01) { w.goodwill[q] = clamp(w.goodwill[q] + 0.02, -1, 1); w.news.push(['friendly', q]); }
        else if (fresh && (e.type === 'fist_bump' || e.type === 'thumbs_up' || e.type === 'alliance_req') && rawLast < 0.01) w.news.push([e.type === 'thumbs_up' ? 'nod' : e.type === 'fist_bump' ? 'bump' : 'friendly', q]);
        else if (fresh && (e.type === 'frown' || e.type === 'angry' || e.type === 'furious' || e.type === 'good_game')) w.cross[q] = Math.max(w.cross[q], { frown: 1, angry: 2, furious: 3, good_game: 4 }[e.type]);   // they've warned me: hitting them again costs more
        if (fresh && e.type === 'fist_bump') w.bumpIn[q] = e.round;
        if (e.type === 'together' && e.round >= round - 1 && (e.to === p || e.to < 0) && e.target !== p && snap.alive.includes(e.target)) w.asks.push([q, e.target]);
        if (fresh && w.put && round - w.put.round <= 1 && e.round >= w.put.round && (e.type === 'thumbs_up' || e.type === 'thumbs_down')) {          // the answer to "shall we?"
          if (e.type === 'thumbs_up') { w.pledge[q] = { t: w.put.t, round }; w.savvy[q] = clamp(w.savvy[q] + 0.04, 0.05, 0.98); } else if (w.put) w.put.no = 1;
        }
        // "Look what he just did": worth a look, if I trust whoever's pointing
        if ((e.type === 'oops' || e.type === 'surprise' || e.type === 'bored') && e.round >= round - 1 && e.target >= 0 && e.target !== p && snap.alive.includes(e.target)) w.wish[e.target] += 0.3 * Math.max(0, w.goodwill[q]) * w.savvy[q];
        if ((e.type === 'attack_target' || e.type === 'together' || e.type === 'or_else') && e.round >= round - 1) {
          if (e.target === p) { w.goodwill[q] = clamp(w.goodwill[q] - 0.06, -1, 1); w.news.push(['named', q]); }
          // A request to weigh, not an order: it counts for as much as I trust whoever's asking, and not at all for a player who's well ahead
          else if (e.target >= 0 && snap.alive.includes(e.target) && snap.troops[q] < 1.3 * snap.totalTroops / snap.alive.length) w.wish[e.target] += Math.max(0, w.goodwill[q]) * w.savvy[q];
        }
        if (e.type === 'dab' || e.type === 'alliance_accept' || e.type === 'alliance_req') {
          w.savvy[q] = clamp(w.savvy[q] + 0.04, 0.05, 0.98);
        } else if (e.type === 'fist_bump' && rawLast < 0.01) {
          w.goodwill[q] = clamp(w.goodwill[q] + 0.05, -1, 1);
          w.savvy[q] = clamp(w.savvy[q] + 0.05, 0.05, 0.98);
        } else if ((e.type === 'attack_target' || e.type === 'cards' || e.type === 'victory') && e.target >= 0 && e.target !== p) {
          // Trust emote more if backed by actual attack/block!
          const backed = L && (L.recent[q * nP + e.target] >= 0.015 || L.recentSlow[q * nP + e.target] >= 0.8 || e.type === 'cards');
          if (backed) w.savvy[q] = clamp(w.savvy[q] + 0.07, 0.05, 0.98);
        }
      }

      const pl = w.pledge[q];                              // said yes and didn't turn up
      if (pl && L) { if (L.recent[q * nP + pl.t] >= 0.01) delete w.pledge[q]; else if (round - pl.round >= 2) { w.savvy[q] = clamp(w.savvy[q] - 0.08, 0.05, 0.98); delete w.pledge[q]; } }
      w.prevEncroach[q] = enc ? 1 : 0;
      w.prevWarnedQ[q] = 0;
    }

    for (const k in w.lost) { const q = w.lost[k].by; if (q >= 0 && snap.alive.includes(q) && w.lost[k].round === round) { w.escLevel[q] = Math.max(w.escLevel[q], 2); w.warnReason[q] = 'break'; } }

    // It's settled once I have my bonus back, or enough time has passed
    for (const q of snap.alive) if (q !== p && w.warnReason[q] === 'break' && !Object.keys(w.lost).some(k => w.lost[k].by === q && round - w.lost[k].round <= 3)) { w.escLevel[q] = Math.min(w.escLevel[q], round - w.warnRound[q] <= 1 ? 0 : 1); }

    weighLeaving(S, p, snap, w, ctx, emotes, round);

    // 4. Evaluate Coalition Target & Conditional Tit-for-Tat State (Sections 5.3, 5.4, 5.5, 5.6, 5.7)
    const coal = evaluateCoalitionAgenda(S, p, snap, w, ctx, opts, temper, emotes);
    w.coalState = coal;

    // 5. Evaluate Cooperative Card Block (Section 5.9)
    w.blockState = temper.cardBlockEnable ? detectCardBlockOpportunity(S, p, snap, w, ctx, opts) : { active: false, target: -1, partner: -1, leaker: -1, gates: [] };

    if (w.siege >= 0) {
      const exits = exitsOf(S, w.siege, ctx), mine = exits.filter(u => S.o[u] === p);
      if (mine.length && exits.length <= 7) w.blockState = { active: true, target: w.siege, partner: w.coalState.partner, leaker: -1, gates: mine, siege: true };
    }

    // 6. Save clean public snapshot for UI inspection & test assertions!
    w.lastSnap = {
      round,
      frozenRounds: frozen,
      impatience: w.impatience,
      runawayLeader: snap.runawayLeader,
      goodwill: Array.from(w.goodwill),
      savvy: Array.from(w.savvy),
      escLevel: Array.from(w.escLevel),
      warnReason: w.warnReason.slice(),
      encroach: encroach.map(e => e ? { cont: e.contName, spot: e.spot, stack: e.stack, bonus: e.bonus } : null),
      coal: Object.assign({}, coal),
      goal: w.goal, bored: w.still, urge: w.urge, short: w.short, free: Array.from(w.free), siege: w.siege, lost: JSON.parse(JSON.stringify(w.lost)), fair: Array.from(w.deserve || []), extra: Array.from(w.extra || []),
      block: Object.assign({}, w.blockState),
      road: Object.keys(w.road).map(q => Object.assign({}, w.road[q])), leave: w.leave && Object.assign({}, w.leave), deals: snap.alive.filter(q => q !== p && deal(w, q, round)),
      chosenTag: '',
      chosenReason: ''
    };
    return w;
  }

  // Unified Coalition Target Selector (runaway leader -> 3-way novice -> chronic free-rider -> frozen game-advancer)
  function evaluateCoalitionAgenda(S, p, snap, w, ctx, opts, temper, emotes) {
    const L = opts.ledger || null;
    const sc = L && L.social ? L.social : null;
    const nP = snap.nP;
    const round = opts.roundIdx || 0;
    const prev = w.coalState;
    const none = { mode: 'NONE', target: -1, reason: '', partner: -1, probedRound: prev.probedRound, probedTarget: prev.probedTarget, responders: [] };
    if (snap.alive.length < 3 || !L) return none;

    let target = -1, reason = '', partner = -1;

    // Priority 1: Runaway Leader (Section 5.3)
    if (snap.runawayLeader >= 0 && snap.runawayLeader !== p) {
      target = snap.runawayLeader;
      reason = 'runaway_leader';
    }

    // A free rider comes before picking sides
    if (target < 0 && w.siege >= 0) { target = w.siege; reason = 'free_rider'; }

    // Priority 2: 3-Player Endgame Partner & Target Selection (Section 5.4 — Savvy supersedes small grudge!)
    if (target < 0 && snap.alive.length === 3) {
      const opps = snap.alive.filter(q => q !== p);
      const qA = opps[0], qB = opps[1];
      // Check if either player probed us or the other rival recently, or is a passive novice!
      const pScore = q => {
        const passPen = sc ? Math.min(0.45, sc.passiveStreak[q] * 0.12) : 0;
        const probedUs = (L.lastTurnSlow[q * nP + p] >= 1 && L.lastTurnSlow[q * nP + p] <= 4) ? 0.25 : 0;
        const hitOther = L.recent[q * nP + (q === qA ? qB : qA)] >= 0.02 ? 0.22 : 0;
        return 0.65 * w.savvy[q] + 0.25 * (0.5 + 0.5 * w.goodwill[q]) + probedUs + hitOther - passPen - 1.2 * (snap.troops[q] / Math.max(1, snap.totalTroops) - 1 / 3) - F3 * w.free[q];
      };
      const sA = pScore(qA), sB = pScore(qB);
      const diff = Math.abs(sA - sB);
      const anyProbeOrStandoff = diff >= 0.14 || w.impatience >= 0.25 || L.lastTurnSlow[qA * nP + p] > 0 || L.lastTurnSlow[qB * nP + p] > 0;
      if (anyProbeOrStandoff) {
        if (sA >= sB) { partner = qA; target = qB; }
        else { partner = qB; target = qA; }
        reason = 'three_way_partner';
      }
    }

    // Priority 3: free rider (share of the fighting, see readTable)
    if (target < 0 && w.siege >= 0) { target = w.siege; reason = 'free_rider'; }

    // Priority 4: Frozen-Board Game-Advancer (Section 5.6 & 5.7 / Scenario 6 — target weakest or most isolated to shrink table!)
    if (target < 0 && w.impatience >= 0.5) {             // stuck: everyone can see who's weakest, so share the cost of knocking them out
      let bestT = -1, bestTSc = -1e9;
      for (const q of snap.alive) {
        if (q === p) continue;
        // Prefer targeting a weak player (to advance N -> N-1) OR a low-goodwill/low-savvy player
        const weakBonus = (1 - snap.troops[q] / Math.max(1, snap.totalTroops)) * 3.0;
        const scQ = weakBonus * 4 - w.goodwill[q] * 0.5 + 0.4 * Math.min(2, w.wish[q]) + FR * w.free[q];     // or whoever has been letting the rest of us do it
        if (scQ > bestTSc) { bestTSc = scQ; bestT = q; }
      }
      if (bestT >= 0) { target = bestT; reason = 'advance_game'; }
    }

    if (target < 0) return none;

    // Pick best savvy partner if not already chosen
    if (partner < 0) {
      let bp = -1, bps = -1;
      for (const q of snap.alive) {
        if (q === p || q === target) continue;
        const ps = w.savvy[q] + 0.3 * w.goodwill[q];
        if (ps > bps) { bps = ps; bp = q; }
      }
      partner = bp;
    }

    // Check who is ALREADY joining against `target`!
    const responders = [];
    for (const r of snap.alive) {
      if (r === p || r === target) continue;
      const hitT = L.recent[r * nP + target] >= 0.014 || L.recentSlow[r * nP + target] >= 0.7 || L.lastTurnSlow[r * nP + target] >= 1;
      const emJoin = emotes.some(e => e.from === r && (((e.type === 'attack_target' || e.type === 'together' || e.type === 'or_else') && e.target === target) || (e.type === 'thumbs_up' && prev.probedTarget === target)));
      if ((hitT || emJoin) && L.lastTurn[r * nP + p] < 0.03) {
        responders.push(r);
        w.savvy[r] = clamp(w.savvy[r] + 0.06, 0.05, 0.98);
      }
    }

    // Conditional Tit-for-Tat State Machine (Scenarios 3 & 4!)
    if (responders.length > 0) {
      return { mode: 'ACTIVE', target, reason, partner: responders[0], probedRound: prev.probedRound, probedTarget: prev.probedTarget, responders };
    }
    // Did we probe `target` last round and NOBODY joined? -> ABANDON (don't martyr yourself!)
    if (prev.probedTarget === target && prev.probedRound >= 0 && (round - prev.probedRound) >= 1 && (round - prev.probedRound) < temper.coalCooldown * (1 - 0.6 * w.bored)) {
      if (round - prev.probedRound === 1) {
        w.diag.coalDrops++;
        for (const r of snap.alive) if (r !== p && r !== target) w.savvy[r] = clamp(w.savvy[r] - 0.12, 0.05, 0.98);
      }
      return { mode: 'ABANDONED', target, reason, partner, probedRound: prev.probedRound, probedTarget: prev.probedTarget, responders: [] };
    }
    // Otherwise: OFFER ONCE cheaply!
    return { mode: 'OFFER', target, reason, partner, probedRound: prev.probedRound, probedTarget: prev.probedTarget, responders: [] };
  }

  // ==================== DIPLOMATIC TOOLBOX CANDIDATE GENERATORS ====================

  // Build cost-budgeted signal plans against `target` (Section 5.2: surgical blitz preferred over slow-roll when clean small stack exists!)
  function addSignalPlans(S, p, pool, plans, h, ctx, target, budgetTroops, tagPrefix, reason, optsExtra) {
    const { fronts, gates, defSpot, bbBattle, isCap, minDeployForOdds } = h;
    const extra = optsExtra || {};
    const prefSpot = extra.prefSpot !== undefined ? extra.prefSpot : -1;
    const allowBreakOnBlitz = extra.allowBreak !== undefined ? extra.allowBreak : true;
    const remSpot = (extra.remSpot !== undefined && extra.remSpot >= 0 && S.o[extra.remSpot] === p) ? extra.remSpot : defSpot;
    const dipKindBlitz = extra.dipKindBlitz || 'blitz_signal';
    const dipKindSlow = extra.dipKindSlow || 'slow_signal';

    // Option A: Best surgical blitz costing ~1..budgetTroops (better attacker's advantage than slow-rolling!)
    let bestBlitz = null, bestBSc = -1e9;
    for (const f of fronts) {
      for (const w of ctx.adj[f]) {
        if (S.o[w] !== target) continue;
        const d = S.t[w];
        // Don't blitz a massive wall if we're only sending a warning/probe (unless budget allows)
        if (d > Math.max(4, budgetTroops + 2)) continue;
        // Check if w breaks target's continent
        let brkBon = 0;
        for (const ct of ctx.conts) if (ct.bonus && ct.m.includes(w) && ct.m.every(u => S.o[u] === target)) brkBon += ct.bonus;
        // On a gentle L1 warning (e.g. encroachment), don't jump straight to breaking their whole continent if we can warn cleanly!
        if (!allowBreakOnBlitz && brkBon > 0) continue;
        const need = minDeployForOdds(S.t[f], d, isCap(w), 0.85, pool, bbBattle);
        if (need > pool) continue;
        const a = S.t[f] - 1 + need;
        const commit = optimalBlitzCommit(a, d, isCap(w), bbBattle);
        const st = bbStats(commit, d, isCap(w), bbBattle);
        const expLoss = commit - st.expA;
        if (expLoss > Math.max(3.5, budgetTroops * 1.1)) continue;
        const wEnemyAfter = ctx.adj[w].some(z => z !== f && S.o[z] >= 0 && S.o[z] !== p);
        const leaveMin = gates.has(f) || !wEnemyAfter;
        const sc = (w === prefSpot ? 20 : 0) + d * 1.6 + brkBon * 3.0 - expLoss * 2.5 + st.p * 6 - Math.abs(d - budgetTroops) * 0.6;
        if (sc > bestBSc) {
          bestBSc = sc;
          bestBlitz = { f, w, need, leaveMin, expLoss, d, brkBon };
        }
      }
    }
    if (bestBlitz) {
      const depsA = [];
      if (bestBlitz.need > 0) depsA.push([bestBlitz.f, bestBlitz.need]);
      const rem = pool - bestBlitz.need;
      if (rem > 0) {
        if (remSpot === bestBlitz.f && depsA.length) depsA[0][1] += rem;
        else depsA.push([remSpot, rem]);
      }
      plans.push({
        tag: tagPrefix + '_BLITZ',
        dipTarget: target,
        dipReason: reason,
        dipKind: dipKindBlitz,
        deploys: depsA,
        attacks: [[bestBlitz.f, bestBlitz.w, bestBlitz.leaveMin]]
      });
    }

    // Option B: Calibrated escalating slow-roll on a large adjacent stack of `target` (e.g. encroaching stack or 100-stack leader!)
    let bestSlow = null, bestSSc = -1e9;
    if (!extra.skipSlow) for (const f of fronts) {
      const avail = S.t[f] + pool;
      if (avail < 8) continue;
      for (const w of ctx.adj[f]) {
        if (S.o[w] !== target) continue;
        const d = S.t[w];
        if (d < 6) continue;
        // Strongly prefer hitting the exact encroaching spot when applicable, else largest wall of `target`
        const sc = (w === prefSpot ? 120 : 0) + Math.min(80, d) + Math.min(60, S.t[f]) * 0.5;
        if (sc > bestSSc) { bestSSc = sc; bestSlow = { f, w, d }; }
      }
    }
    if (bestSlow) {
      const rolls = Math.max(1, Math.min(20, Math.round(budgetTroops)));
      // Leave ample stack behind so we NEVER suicide on a warning/probe!
      const minKeep = Math.max(5, Math.floor((S.t[bestSlow.f] + pool) * (rolls <= 3 ? 0.78 : (rolls <= 6 ? 0.65 : 0.52))));
      const depsA = pool > 0 ? [[bestSlow.f, pool]] : [];
      plans.push({
        tag: tagPrefix + '_SLOW',
        dipTarget: target,
        dipReason: reason,
        dipKind: dipKindSlow,
        dipRolls: rolls,
        deploys: depsA,
        attacks: [[bestSlow.f, bestSlow.w, 'SLOW', rolls, minKeep]]
      });
    }
  }

  // Build Cooperative Card-Block Hold / Partner Card-Trade / Leak-Fix plans (Section 5.9 / Scenario 10!)
  function addCardBlockPlans(S, p, pool, plans, h, ctx, w) {
    const bs = w.blockState;
    if (!bs || !bs.active || bs.target < 0) return;
    const { fronts } = h;
    // 1. Fortify blocking gates facing `bs.target` so `bs.target` stays locked out of cards!
    const gates = bs.gates.filter(g => S.o[g] === p);
    const weakestGate = gates.length ? gates.slice().sort((a, b) => S.t[a] - S.t[b])[0] : -1;
    if (weakestGate >= 0) {
      const depsHold = pool > 0 ? [[weakestGate, pool]] : [];
      // Look for a safe card take that does NOT touch `bs.target` (preferring partner's 1-troop border!)
      let safeCard = null, bestSc = -1e9;
      for (const f of fronts) {
        if (gates.includes(f) && S.t[f] <= 6) continue; // keep blocking gate strong!
        for (const u of ctx.adj[f]) {
          const ou = S.o[u];
          if (ou < 0 || ou === p || ou === bs.target) continue;
          if (S.t[u] > 2) continue;
          // Don't break partner's bonus!
          let brk = false;
          for (const ct of ctx.conts) if (ct.bonus && ct.m.includes(u) && ct.m.every(x => S.o[x] === ou)) { brk = true; break; }
          if (brk) continue;
          const sc = (ou === bs.partner ? 6 : 2) - S.t[u] * 2;
          if (sc > bestSc) { bestSc = sc; safeCard = [f, u]; }
        }
      }
      if (safeCard) {
        plans.push({ tag: 'S10_BLOCK_TRADE', dipKind: 'card_block', dipTarget: bs.target, deploys: depsHold, attacks: [[safeCard[0], safeCard[1], true]] });
      }
      plans.push({ tag: 'S10_BLOCK_HOLD', dipKind: 'card_block', dipTarget: bs.target, deploys: depsHold, attacks: [] });
    }
    // 2. If there is a LEAKER feeding `bs.target`, generate plans to warn / cut off / hit `bs.leaker` while keeping the gate reinforced!
    if (bs.leaker >= 0) {
      addSignalPlans(S, p, pool, plans, h, ctx, bs.leaker, 4, 'S10_LEAK', 'block_leak', {
        remSpot: weakestGate,
        dipKindBlitz: 'card_block_leak',
        dipKindSlow: 'card_block_leak'
      });
    }
  }

  // ==================== BUILD COMPLETE SEER 7 DIP-CONFIG ====================
  function buildSeer10Config(temperOverrides) {
    const temper = Object.assign({}, DEFAULT_TEMPER, temperOverrides || {});
    let activeWorld = null;
    let activeSnap = null;
    let activeEncroach = null;

    return {
      temper,

      evalOverride(S, p, troops, terrs, heldBon, aliveCnt, ctx, opts, simCards) {
        const w = activeWorld;
        if (!w || !w.val || w.seat !== p || aliveCnt <= 2) return null;
        return { bonusPersist: 0, effAdd: futureIncome(S, p, troops, terrs, simCards, w, ctx, opts), hubMobilityW: w.val.hub, nnBlend: 0.15 };
      },

      evalStateAdj(S, p, simCards, troops, terrs, heldBon, aliveCnt, ctx, opts) {
        const w = activeWorld;
        if (!w || aliveCnt <= 2) return 0;
        if (w.goal >= 0 && terrs[w.goal]) {                // ready to knock them out?
          let big = 0; for (const u of exitsOf(S, w.goal, ctx)) if (S.o[u] === p && S.t[u] > big) big = S.t[u];
          return GOAL_W * Math.min(1, big / (1.25 * (troops[w.goal] * 1.1 + terrs[w.goal])));
        }
        if (w.siege < 0 || !terrs[w.siege]) return 0;
        const ex = exitsOf(S, w.siege, ctx); if (!ex.length) return 0;
let big = 0; for (const i of ctx.live) if (S.o[i] === w.siege && S.t[i] > big) big = S.t[i];
        const full = Math.max(4, 0.2 * big); let held = 0; for (const u of ex) held += Math.min(1, (S.t[u] - 1) / (full - 1));
        return SIEGE_W * held / ex.length;   // stacks around the free rider, big enough to cost him
      },

      onTurnStart(S, p, ctx, opts) {
        activeWorld = updateWorldview(S, p, ctx, opts, temper);
        activeSnap = analyzeBoard(S, p, ctx, opts, { LEAD_SHARE_TRIG: leadTrig(S, ctx), LEAD_INC_MULT: 1.45 });
        checkRunaway(activeSnap);
        activeEncroach = detectEncroachments(S, p, activeSnap, ctx);
        activeSnap.maxMine = 0; for (const i of ctx.live) if (S.o[i] === p) activeSnap.maxMine = Math.max(activeSnap.maxMine, S.t[i]);
        activeWorld.seed = Math.floor((opts.rng || Math.random)() * 1e9);
        activeWorld.val = tableReading(S, p, activeSnap, activeWorld, ctx, opts);

        // Early alliance greeting & auto-accept (Section 5.10)
        if (temper.emotesEnable && opts.alliancesOn && opts.alliances && opts.ledger) {
          const r = opts.roundIdx || 0;
          if (r <= 1) {
            for (const q of activeSnap.alive) {
              if (q !== p && !FFA.isAllied(opts.alliances, p, q) && activeWorld.goodwill[q] >= 0) {
                FFA.emitEmote(opts.ledger, r, p, q, 'alliance_req', q);
                // Auto-form alliance if the other seat also requested or accepted
                const reqBack = FFA.recentEmotes(opts.ledger, r, 3).some(e => e.from === q && (e.to === p || e.to < 0) && e.type === 'alliance_req');
                if (reqBack) {
                  FFA.setAllied(opts.alliances, p, q, true); activeWorld.ally[q] = 1;
                  FFA.emitEmote(opts.ledger, r, p, q, 'alliance_accept', q);
                }
              }
            }
          }
        }
        // Somebody has a 69 stack, or 69 troops
        const sc = opts.ledger && opts.ledger.social;
        if (temper.emotesEnable && sc && !sc.dabbed69[p] && (ctx.live.some(i => S.t[i] === 69) || activeSnap.alive.some(q => activeSnap.troops[q] === 69))) {
          sc.dabbed69[p] = 1; FFA.emitEmote(opts.ledger, opts.roundIdx || 0, p, -1, 'dab', -1);
        }
      },

      checkFinisher(S, p, pool, ctx, opts, deps) {
        if ((opts.mode && opts.mode !== 'dom') || (opts.capSet && opts.capSet.size > 0)) return false;
        return !!(FIN && FIN.surePlan && FIN.surePlan(S, p, pool, ctx, deps.bbBattle));
      },

      runFinisher(S, p, pool, ctx, opts, deps) {
        if ((opts.mode && opts.mode !== 'dom') || (opts.capSet && opts.capSet.size > 0)) return false;
        if (!FIN || !FIN.surePlan) return false;
        const plan = FIN.surePlan(S, p, pool, ctx, deps.bbBattle);
        if (!plan) return false;
        // Customary etiquette: break formal alliances before sweeping (Section 5.10)
        if (temper.emotesEnable && opts.alliancesOn && opts.alliances && opts.ledger) {
          for (let q = 0; q < opts.nPlayers; q++) {
            if (q !== p && FFA.isAllied(opts.alliances, p, q)) {
              FFA.setAllied(opts.alliances, p, q, false);
              FFA.emitEmote(opts.ledger, opts.roundIdx || 0, p, q, 'alliance_break', q);
            }
          }
        }
        const rec = deps.rec || (() => {});
        const bb = deps.bbBattle, rng = opts.rng || Math.random, isCap = deps.isCap || (() => false);
        const G = opts.ledger;
        let R = pool;
        let todo = plan.deploys.slice();
        if (!todo.length && plan.steps.length && R > 0) todo = [[plan.steps[0].f, R]];
        for (const [i, n] of todo) {
          const m = Math.min(n, R);
          if (m > 0 && S.o[i] === p) { S.t[i] += m; R -= m; rec('deploy', i, -1, m); }
        }
        if (R > 0 && plan.steps.length && S.o[plan.steps[0].f] === p) { S.t[plan.steps[0].f] += R; rec('deploy', plan.steps[0].f, -1, R); R = 0; }
        for (let si = 0; si < plan.steps.length; si++) {
          const step = plan.steps[si];
          const f = step.f, w = step.w;
          if (S.o[f] !== p || S.t[f] < 2 || S.o[w] < 0 || S.o[w] === p) return false;
          const ow = S.o[w], d0 = S.t[w], t0 = G ? FFA.boardTotalTroops(S, ctx) : 0, i0 = G ? FFA.incomeN(S, ow, ctx, opts.capSet) : 0;
          const mA = S.t[f] - 1, commit = Math.min(mA, step.commit), res = mA - commit;
          S.t[f] = commit + 1;
          const won = deps.attack(S, f, w, rng);
          S.t[f] += res;
          if (G) FFA.recordAttackKarma(G, p, ow, won ? d0 : Math.max(0, d0 - S.t[w]), Math.max(0, i0 - (FFA.isAlive(S, ow, ctx) ? FFA.incomeN(S, ow, ctx, opts.capSet) : 0)), t0, false);
          if (!won) return false;
          S.cap = 1;
          const surv = S.t[w], a = surv + res, mn = Math.min(3, surv);
          const later = plan.steps.slice(si + 1).filter(x => x.f === f).reduce((t, x) => t + x.commit + Math.max(0, x.send - FIN.certain(S.t[x.w], bb).s), 0);
          const mv = Math.max(mn, Math.min(a, a - later));
          S.t[w] = mv; S.t[f] = 1 + a - mv;
          rec('attack', f, w, commit, d0, true, { portal: FFA.isPortalLink(ctx, opts.portals, f, w) });
          if (!FFA.isAlive(S, ow, ctx)) {
            const st = deps.onEliminate(p, ow);
            rec('elim', f, w, ow, st, true);
            if (deps.checkWin && deps.checkWin()) return true;
          }
        }
        return !!(deps.checkWin && deps.checkWin());
      },

      addPlans(S, p, pool, plans, h, ctx, opts) {
        const w = activeWorld || updateWorldview(S, p, ctx, opts, temper);
        const snap = activeSnap || analyzeBoard(S, p, ctx, opts, { LEAD_SHARE_TRIG: leadTrig(S, ctx), LEAD_INC_MULT: 1.45 });
        const encMap = activeEncroach || detectEncroachments(S, p, snap, ctx);
        if (snap.alive.length <= 2) return;

        // 1. Focus escalation/warning plans on the SINGLE highest-priority escalated offender (don't fight 3 vendettas at once!)
        let topEscQ = -1, topEscScore = -1;
        for (const q of snap.alive) {
          if (q === p || w.escLevel[q] <= 0) continue;
          const isEnc = (w.warnReason[q] === 'encroach' && encMap[q]);
          // Skip encroachment warnings in opening Rounds 0-1 while initial borders are still forming
          if (isEnc && (opts.roundIdx || 0) < 2) continue;
          const sc = w.escLevel[q] * 4 + (isEnc ? 3 : 0) + (w.warnReason[q] === 'break' ? 2.5 : 0) + w.savvy[q] * 1.5;
          if (sc > topEscScore) { topEscScore = sc; topEscQ = q; }
        }
        if (topEscQ >= 0) {
          const q = topEscQ;
          const lvl = w.escLevel[q];
          const budget = lvl === 1 ? 2 : (lvl === 2 ? 5 : 9);
          const prefix = lvl === 1 ? 'S10_WARN' : (lvl === 2 ? 'S10_ESC' : 'S10_WAR');
          const enc = encMap[q];
          // Against a proven non-diplomat barbarian (savvy < 0.32, no active encroachment), skip futile slow-roll lessons
          const skipSlow = (!enc && w.savvy[q] < 0.32 && lvl >= 2);
          addSignalPlans(S, p, pool, plans, h, ctx, q, budget, prefix, w.warnReason[q] || 'retal', {
            prefSpot: enc ? enc.spot : -1,
            allowBreak: lvl >= 2,
            skipSlow
          });
        }

        // 2. Coalition Probe / Join plans (leader / 3-way partner / free-rider / frozen game-advancer)
        const coal = w.coalState;
        if (coal && coal.target >= 0 && (coal.mode === 'OFFER' || coal.mode === 'ACTIVE')) {
          const budget = Math.round((coal.mode === 'OFFER' ? temper.coalOfferBudget : temper.coalJoinBudget) * (1 + 3 * w.bored) + (coal.reason === 'advance_game' || (coal.reason === 'free_rider' && w.urge > 0.3) ? 0.05 * snap.troops[p] : 0));   // the longer nothing happens, the harder it pushes
          const prefix = coal.mode === 'OFFER' ? 'S10_COAL_OFFER' : 'S10_COAL_JOIN';
          addSignalPlans(S, p, pool, plans, h, ctx, coal.target, budget, prefix, coal.reason);
        }

        // 3. Always ensure a peaceful non-provocative card-take exists so Seer 7 isn't forced to break a good neighbor!
        let bestPeaceCard = null, bestPCSc = -1e9;
        for (const f of h.fronts) {
          for (const u of ctx.adj[f]) {
            const ou = S.o[u];
            if (ou < 0 || ou === p || S.t[u] > 3) continue;
            if (w.blockState && w.blockState.active && ou === w.blockState.target) continue;
            let brk = false;
            for (const ct of ctx.conts) if (ct.bonus && ct.m.includes(u) && ct.m.every(x => S.o[x] === ou)) { brk = true; break; }
            if (brk && w.goodwill[ou] >= -0.05 && ou !== snap.runawayLeader) continue;
            const need = h.minDeployForOdds(S.t[f], S.t[u], h.isCap(u), 0.88, pool, h.bbBattle);
            if (need > pool) continue;
            const sc = -S.t[u] * 3 - need * 0.5 - w.goodwill[ou] * 2.5 - (w.escLevel[ou] === 0 && !brk ? 0 : -2);
            if (sc > bestPCSc) { bestPCSc = sc; bestPeaceCard = { f, u, need }; }
          }
        }
        if (bestPeaceCard) {
          const depsA = [];
          if (bestPeaceCard.need > 0) depsA.push([bestPeaceCard.f, bestPeaceCard.need]);
          const rem = pool - bestPeaceCard.need;
          if (rem > 0) {
            if (h.defSpot === bestPeaceCard.f && depsA.length) depsA[0][1] += rem;
            else depsA.push([h.defSpot, rem]);
          }
          plans.push({ tag: 'S10_PEACE_CARD', dipKind: 'peace_card', deploys: depsA, attacks: [[bestPeaceCard.f, bestPeaceCard.u, true]] });
        }

        // 5. Cooperative Card Blocking + Leak Handling
        addCardBlockPlans(S, p, pool, plans, h, ctx, w);

        if (w.leave && w.leave.yes && w.leave.open) {      // they've opened the way: go through it, all of us
          const s = w.leave.spot, inC = new Set(ctx.conts[w.leave.ci].m);
          for (const r of ctx.adj[s]) if (S.o[r] === w.leave.q && S.t[r] <= 2 && S.t[s] > 4) {
            const on = inC.has(r) ? ctx.adj[r].filter(x => !inC.has(x) && S.o[x] >= 0 && S.o[x] !== w.leave.q && (S.o[x] === p || (S.t[x] <= S.t[s] / 4 && !ctx.conts.some(c => c.m.includes(x) && ownsAll(S, S.o[x], c))))).sort((a, b) => (S.o[b] === p) - (S.o[a] === p) || S.t[a] - S.t[b]) : [r];
            if (on.length) plans.push({ tag: 'S10_LEAVE', dipKind: 'peace_card', deploys: pool ? [[h.defSpot, pool]] : [], attacks: on[0] === r || S.o[on[0]] === p ? [[s, r, true]] : [[s, r, true], [r, on[0], true]] });
          }
        }

        // 6. Seer 10: take back, take and wall, guards with a stack behind, push into a continent
        addShapePlans(S, p, pool, plans, h, ctx, opts, w, snap);
      },

      // Multi-Turn Relational Shadow Pricing (Solves "Search Overruling Diplomacy"!)
      scorePlanAdj(S, p, pl, sim, baseVal, ctx, opts) {
        if (baseVal >= 95.0) return 0; // Never override a near-certain win!
        const w = activeWorld || updateWorldview(S, p, ctx, opts, temper);
        const snap = activeSnap || analyzeBoard(S, p, ctx, opts, { LEAD_SHARE_TRIG: leadTrig(S, ctx), LEAD_INC_MULT: 1.45 });
        const encMap = activeEncroach || detectEncroachments(S, p, snap, ctx);
        if (snap.alive.length <= 2) return 0;

        const nP = snap.nP;
        const hitAmt = new Float64Array(nP);
        const hitBreaks = new Uint8Array(nP);
        const hitSlow = new Uint8Array(nP);
        let totalAtk = 0;

        for (const atk of (pl.attacks || [])) {
          const f = atk[0], u = atk[1], lm = atk[2];
          if (u < 0 || S.o[u] < 0 || S.o[u] === p) continue;
          const ow = S.o[u];
          totalAtk++;
          if (lm === 'SLOW') {
            hitSlow[ow] += (atk[3] || 2);
            hitAmt[ow] += (atk[3] || 2);
          } else {
            hitAmt[ow] += S.t[u];
            for (const ct of ctx.conts) {
              if (ct.bonus && ct.m.includes(u) && ct.m.every(x => S.o[x] === ow)) { hitBreaks[ow] = 1; break; }
            }
          }
        }

        let adj = 0;
        for (const q of snap.alive) if (q !== p && hitAmt[q] > 1 && w.escLevel[q] === 0) adj -= 0.8 * w.cross[q] * w.savvy[q];   // they've said they're unhappy with me
        const didElim = !!(sim && sim.eliminated && sim.eliminated.some(x => x));

        // 1. GOOD NEIGHBOR PRINCIPLE (Section 5.1 & 5.8):
        // Breaking a peaceful, non-runaway, non-escalated neighbor's bonus triggers 4-6 rounds of revenge & destroys mutual income!
        // (Slightly softer when the plan eliminates a player for cards, or when neighbor is proven low-savvy!)
        for (const q of snap.alive) {
          if (q === p) continue;
          const isTarget = (w.siege === q || (w.coalState.target === q && (w.coalState.mode === 'OFFER' || w.coalState.mode === 'ACTIVE')));
          const isLeak = (w.blockState.active && w.blockState.leaker === q);
          if (hitBreaks[q] && w.escLevel[q] === 0 && !isTarget && !isLeak && q !== snap.runawayLeader) {
            const peaceCost = (4.8 + 4.2 * w.savvy[q] + (snap.heldBon[p] > 0 ? 3.5 : 0)) * (0.60 + 0.6 * Math.max(0, w.goodwill[q])) * (didElim ? 0.5 : 1.0);
            adj -= peaceCost * (1 - 0.85 * greed(S, p, q, pl, w, ctx)) * (w.siege >= 0 ? 1.4 : 1);
          } else if (hitAmt[q] > 1 && w.escLevel[q] === 0 && !isTarget && !isLeak && w.goodwill[q] >= 0.15) {
            const isBlockPartnerTrade = (w.blockState.active && q === w.blockState.partner && hitAmt[q] <= 2 && !hitBreaks[q]);
            if (!isBlockPartnerTrade) {
              adj -= Math.min(3.2, 0.7 + hitAmt[q] * 0.22) * (0.45 + w.goodwill[q]) * (0.5 + 0.5 * w.savvy[q]);
            }
          }
        }

        // 2. ENCROACHMENT & ESCALATION LADDER (Scenarios 1, 2, 8):
        // Price the real multi-turn value of sending a calibrated warning vs ignoring vs slamming.
        // Adapts to barbarian opponents: if someone has proven low savvy (<0.35) and isn't encroaching, don't throw away
        // huge tactical plays just to poke a brick wall!
        for (const q of snap.alive) {
          if (q === p || w.escLevel[q] <= 0) continue;
          const lvl = w.escLevel[q];
          const enc = encMap[q];
          const isEnc = (w.warnReason[q] === 'encroach' && enc && (opts.roundIdx || 0) >= 2);
          const isBrk = (w.warnReason[q] === 'break');
          if (!isEnc && !isBrk && w.savvy[q] < 0.35) continue; // Don't obsess over minor pokes from a non-diplomat
          const savvyScale = isEnc ? 1.0 : (0.55 + 0.75 * w.savvy[q]);
          const expectedStakes = EK * (isEnc ? (enc.bonus * 4.5 + 6.5) : (isBrk ? 11.0 : 5.5)) * savvyScale;

          if (hitAmt[q] <= 0) {
            adj -= expectedStakes * (didElim ? 0.25 : 0.60);
          } else {
            if (lvl === 1) {
              if (pl.dipKind === 'slow_signal' || pl.dipKind === 'blitz_signal' || (hitAmt[q] <= 6 && !hitBreaks[q])) {
                adj += expectedStakes * 0.78;
                if (pl.dipKind === 'blitz_signal') adj += 1.5;
              } else if (hitAmt[q] >= 18 && hitAmt[q] > 0.3 * snap.maxMine) {
                adj -= 8.5;
              } else {
                adj += expectedStakes * 0.35;
              }
            } else if (lvl === 2) {
              if (hitBreaks[q] || (hitAmt[q] >= 3 && hitAmt[q] <= 14)) adj += expectedStakes * 0.85;
              else adj += expectedStakes * 0.35;
            } else {
              adj += expectedStakes * 0.85 + (hitBreaks[q] ? 3.0 : 0);
            }
          }
        }

        // 3. CONDITIONAL COALITION ENGINE (Scenarios 3, 4, 5, 6, 9):
        const coal = w.coalState;
        if (coal && coal.target >= 0) {
          const tq = coal.target;
          const hitT = hitAmt[tq];
          const isThreeWay = (coal.reason === 'three_way_partner');
          const isFreeRider = (coal.reason === 'free_rider');
          const isLeader = (coal.reason === 'runaway_leader');
          const baseCoalVal = EK * (isLeader ? 10.5 : (isThreeWay ? 9.5 : (isFreeRider ? 8.5 : 6.5)));

          if (coal.mode === 'OFFER') {
            if (hitT > 0 && hitT <= 6 * (1 + 3 * w.bored)) {
              adj += baseCoalVal * 0.78;
            } else if (hitT > 14 * (1 + 3 * w.bored) && !hitBreaks[tq]) {
              adj -= 5.0;
            } else if (hitT === 0) {
              adj -= baseCoalVal * 0.28;
            }
          } else if (coal.mode === 'ACTIVE') {
            if (hitT > 0) {
              adj += baseCoalVal * 1.10 + (hitBreaks[tq] ? 3.0 : 0) + (hitSlow[tq] >= 4 ? 2.0 : 0);
            } else {
              adj -= baseCoalVal * 0.40;
            }
            for (const r of coal.responders) {
              if (hitBreaks[r]) adj -= 8.5;
              else if (hitAmt[r] > 0) adj -= 4.0;
            }
          } else if (coal.mode === 'ABANDONED') {
            if (hitSlow[tq] > 0) adj -= 12.0;
            else if (pl.dipKind === 'slow_signal' && pl.dipTarget === tq) adj -= 12.0;
          }

          if (isThreeWay && coal.partner >= 0 && hitAmt[coal.partner] > 0) {
            adj -= 7.5;
          }
        }

        const round = opts.roundIdx || 0;
        for (const q of snap.alive) if (q !== p && hitBreaks[q] && deal(w, q, round) && q !== snap.runawayLeader && q !== w.siege && !didElim) adj -= DEAL_W * (1 - 0.7 * greed(S, p, q, pl, w, ctx));   // we shook on it
        for (const q in w.road) for (const d of pl.deploys) if (d[0] === w.road[q].tile) adj -= ROAD_W;      // don't block the road I've just offered
        if (pl.tag === 'S10_LEAVE') adj += LEAVE_W;
        if (w.leave && w.leave.yes && hitAmt[w.leave.q] && pl.tag !== 'S10_LEAVE') adj -= 1.5 * LEAVE_W;          // I've said I'll go, so I don't help myself on the way out
        if (pl.tag !== 'S10_LEAVE' && w.leave && w.leave.yes) for (const d of pl.deploys) if (d[0] === w.leave.spot) adj -= LEAVE_W / 2;
        adj += newAims(S, p, pl, sim, w, snap, ctx, opts, hitAmt, hitBreaks, totalAtk, didElim, baseVal);

        // 5. COOPERATIVE CARD BLOCK & LEAK HANDLING (Section 5.9 / Scenario 10):
        const bs = w.blockState;
        if (bs && bs.active && bs.target >= 0) {
          const elimTarget = sim && sim.eliminated && sim.eliminated[bs.target];
          if (hitAmt[bs.target] > 0 && !elimTarget && !bs.siege) adj -= 16.0;
          if (bs.leaker >= 0) {
            if (hitAmt[bs.leaker] > 0) adj += 18.0 + (pl.dipKind === 'card_block_leak' ? 4.0 : 0);
            else adj -= 8.0;
          } else if (pl.dipKind === 'card_block') {
            adj += 1.5;
          }
        }

        return adj;
      },

      // Exact Seer 3 opponent-model bias: peaceful neighbors honor truces; provoked neighbors retaliate!
      oppBias(T, q, me, planMeta, ctx, opts) {
        const w = activeWorld;
        if (!w || q === me) return null;
        const L = opts.ledger;
        const elim = (planMeta && planMeta.eliminated) ? planMeta.eliminated[q] : 0;
        if (elim) return null;

        const newHarm = (planMeta && planMeta.harmOn) ? planMeta.harmOn[q] : 0;
        const brokeCont = (planMeta && planMeta.brokeContOn) ? planMeta.brokeContOn[q] : 0;
        const priorOwed = L ? Math.max(0, -(0.65 * FFA.karmaDirectRecent(L, me, q) + 0.35 * FFA.karmaDirectPerm(L, me, q))) : 0;
        const owed = priorOwed + newHarm + (brokeCont ? 0.055 : 0);

        let revOnMe = 0, vendettaMe = false, truceMe = false, coalTarget = -1;
        const resp = 0.45 + 0.75 * w.savvy[q];

        // 1. Peaceful good neighbors don't randomly slam/break us unless we provoke them —
        //    EXCEPT a runaway leader, active coalition target, or proven low-savvy barbarian!
        const isCoalTarget = !!(w.coalState && w.coalState.target === q && (w.coalState.mode === 'OFFER' || w.coalState.mode === 'ACTIVE'));
        const isRunaway = !!(activeSnap && activeSnap.runawayLeader === q);
        const unprovokedThisTurn = (newHarm <= 0.002 && !brokeCont);
        if (unprovokedThisTurn && !isRunaway && !isCoalTarget && w.escLevel[q] === 0 && w.goodwill[q] >= -0.1 && (w.val ? w.val.rate[q] < 0.22 : w.savvy[q] >= 0.40) && priorOwed < 0.03) {
          truceMe = true;
        }
        // 2. Active coalition partners target the coalition target & keep truce with us
        if (w.coalState && w.coalState.mode === 'ACTIVE' && w.coalState.responders.includes(q) && unprovokedThisTurn) {
          coalTarget = w.coalState.target;
          truceMe = true;
        }
        // 3. Provoking a neighbor (or owing them a debt) triggers realistic expected revenge!
        const isTinyProbe = (newHarm < 0.045 && !brokeCont && (w.escLevel[q] === 1 || (w.coalState && w.coalState.mode === 'OFFER' && w.coalState.target === q)));
        if (owed >= 0.03 && !isTinyProbe) {
          revOnMe = clamp(((owed - 0.03) * 14.0 + 0.45) * resp, 0.3, 2.5);
          if (owed >= 0.12 || brokeCont) vendettaMe = true;
        }
        // 4. Ignoring an encroacher / attacker -> expect them to keep pressing us!
        if (w.escLevel[q] >= 1 && unprovokedThisTurn) {
          revOnMe = Math.max(revOnMe, 0.65 * w.escLevel[q]);
        }
        return { revOnMe, vendettaMe, allOutP: 0.56, coalTarget, truceMe, forceInert: false };
      },

      addFortCands(S, p, fronts, gates, addCand, reachableFrontiers, ctx, opts) {
        const w = activeWorld;
        if (!w) return;
        addGuardForts(S, p, addCand, reachableFrontiers, w, ctx);
        for (const q in w.road) { const r = w.road[q].tile; if (S.o[r] === p && S.t[r] > 1) for (const t of reachableFrontiers(S, r, p, ctx)) addCand(r, t, S.t[r] - 1, 120); }          // clear the road
        if (w.leave && w.leave.yes && S.o[w.leave.spot] === p && S.t[w.leave.spot] > 2) for (const t of reachableFrontiers(S, w.leave.spot, p, ctx)) if (!ctx.conts[w.leave.ci].m.includes(t)) addCand(w.leave.spot, t, S.t[w.leave.spot] - 1, 120);
        // 2. Card-block gate reinforcement fortify (keep blocking gates strong!)
        if (w.blockState && w.blockState.active && w.blockState.gates.length) {
          for (const g of w.blockState.gates) {
            if (S.o[g] !== p || S.t[g] >= 10) continue;
            for (const f of fronts) {
              if (f === g || S.t[f] < 8) continue;
              if (reachableFrontiers(S, f, p, ctx).includes(g)) {
                addCand(f, g, Math.min(S.t[f] - 4, 10 - S.t[g]));
              }
            }
          }
        }
      },

      scoreFortAdj(S, p, f, t, amt, ctx, opts) {
        const w = activeWorld;
        if (!w) return 0;
        let bonus = 0;
        for (const q in w.road) { if (f === w.road[q].tile && S.t[f] <= 1) bonus += ROAD_W; if (t === w.road[q].tile) bonus -= ROAD_W; }   // the move's already made when this is asked
        if (w.leave && w.leave.yes && f === w.leave.spot && S.t[f] <= 2 && !ctx.conts[w.leave.ci].m.includes(t)) bonus += LEAVE_W;
        if (w.blockState && w.blockState.active && w.blockState.gates.includes(t) && S.t[t] < 8) bonus += 3.5;
        if (w.blockState && w.blockState.active && w.blockState.gates.includes(f) && (S.t[f] - amt) <= 3) bonus -= 6.0;
        return bonus;
      },

      // Track diagnostics, update escalation/probe memory, and emit human-paced 100% truthful emotes!
      onPlanChosen(S, p, chosenPlan, sim, ctx, opts) {
        const w = activeWorld;
        if (!w) return;
        const round = opts.roundIdx || 0;
        const L = opts.ledger;
        const snap = activeSnap;
        const tag = chosenPlan ? (chosenPlan.tag || '') : '';
        const fam = tag.replace(/_(\d+|P\d+)$/, '').replace(/^(TAKE2?|BREAK|ELIM)_.*$/, '$1'); w.use[fam] = (w.use[fam] || 0) + 1;
        if (tag === 'S10_KAMIKAZE') w.kami = -1;

        const hitMap = new Int32Array(w.nP);
        const slowMap = new Int32Array(w.nP);
        for (const atk of (chosenPlan && chosenPlan.attacks ? chosenPlan.attacks : [])) {
          const u = atk[1];
          if (u >= 0 && S.o[u] >= 0 && S.o[u] !== p) {
            if (atk[2] === 'SLOW') slowMap[S.o[u]] += (atk[3] || 2);
            else hitMap[S.o[u]] += S.t[u];
          }
        }

        if (temper.emotesEnable && L && snap) slowWord(S, w, L, round, snap, slowMap, activeEncroach, chosenPlan);

        let hadDipIntent = false, executedDip = false, chosenReason = tag;
        for (const q of (snap ? snap.alive : [])) {
          if (q === p) continue;
          if (w.escLevel[q] >= 1) {
            hadDipIntent = true;
            if (hitMap[q] > 0 || slowMap[q] > 0) {
              executedDip = true;
              w.warnRound[q] = round;
              w.prevWarnedQ[q] = 1;
              w.diag.warnings++;
              chosenReason = `L${w.escLevel[q]}_${w.warnReason[q] || 'warn'}_P${q}`;
              if (temper.emotesEnable && L) {
                const z0 = (w.rage || {})[q], past = z0 && z0[0] >= 3 && w.escLevel[q] >= 3 && round - z0[1] >= 2 && round - z0[1] <= 8;
                const em = past ? 'good_game' : w.escLevel[q] === 1 ? 'frown' : (w.escLevel[q] === 2 ? 'angry' : 'furious');   // annoyed, angry, furious, and past that
                const z = (w.rage = w.rage || {})[q];                 // once when it starts and again when it gets worse, not every time I hit them
                if ((!z || (past && z[0] < 4) || w.escLevel[q] > z[0] || round - z[1] > 8) && sendEmoteThrottled(w, L, round, p, q, em, q, 3)) w.rage[q] = [past ? 4 : w.escLevel[q], round];
              }
            }
          }
        }

        const coal = w.coalState;
        if (coal && coal.target >= 0 && (coal.mode === 'OFFER' || coal.mode === 'ACTIVE')) {
          hadDipIntent = true;
          const tq = coal.target;
          if (hitMap[tq] > 0 || slowMap[tq] > 0) {
            executedDip = true;
            if (coal.mode === 'OFFER') {
              w.coalState.probedRound = round;
              w.coalState.probedTarget = tq;
              w.diag.coalOffers++;
              chosenReason = `coal_offer_${coal.reason}_P${tq}`;
            } else {
              w.diag.coalJoins++;
              chosenReason = `coal_join_${coal.reason}_P${tq}`;
            }
            if (temper.emotesEnable && L) {
              const emType = coal.reason === 'runaway_leader' ? 'victory' : 'attack_target';
              const pal = coal.partner >= 0 && w.ally && w.ally[coal.partner] ? coal.partner : bestAlly(w, snap, tq);
              if (coal.mode === 'OFFER' && pal >= 0 && emType !== 'victory' && w.savvy[pal] >= 0.45 && !(w.put && round - w.put.round < 6)) {
                if (w.saidAt !== round && FFA.emitPhrase(L, round, p, pal, 'together', tq)) { w.saidAt = round; w.put = { t: tq, round }; w.diag.emotesSent++; }          // will you, if I do?
              } else if (!(w.lastSaid.atk && round - w.lastSaid.atk < 8) && sendEmoteThrottled(w, L, round, p, emType === 'victory' ? -1 : pal, emType, tq, 6)) w.lastSaid.atk = round;
            }
          }
        }

        const bs = w.blockState;
        if (bs && bs.active && bs.target >= 0) {
          if (hitMap[bs.target] === 0 && slowMap[bs.target] === 0) {
            w.diag.blockMoves++;
            if (temper.emotesEnable && L) {
              sendEmoteThrottled(w, L, round, p, -1, 'cards', bs.target, 5);
              if (bs.partner >= 0) sendEmoteThrottled(w, L, round, p, bs.partner, 'attack_me', p, 5);
            }
          }
          if (bs.leaker >= 0 && (hitMap[bs.leaker] > 0 || slowMap[bs.leaker] > 0)) {
            w.diag.leakResponses++;
            executedDip = true;
            chosenReason = `deal_leak_P${bs.leaker}`;
            if (temper.emotesEnable && L) {
              sendEmoteThrottled(w, L, round, p, bs.leaker, 'frown', bs.leaker, 3);
            }
          }
        }

        if (temper.emotesEnable && L && snap) {
          chat(S, p, w, L, round, snap, ctx, opts, hitMap, slowMap, sim, chosenPlan);
          // Customarily break alliance before killing an ally (Section 5.10)
          if (opts.alliancesOn && opts.alliances && sim && sim.eliminated) {
            for (let elimQ = 0; elimQ < w.nP; elimQ++) {
              if (!sim.eliminated[elimQ]) continue;
              if (FFA.isAllied(opts.alliances, p, elimQ)) {
                FFA.setAllied(opts.alliances, p, elimQ, false);
                FFA.emitEmote(L, round, p, elimQ, 'alliance_break', elimQ);
              }
            }
          }
        }

        if (hadDipIntent) {
          w.diag.dipIntents++;
          if (executedDip) w.diag.dipExecuted++;
          else w.diag.dipRefused++;
        }
        if (w.lastSnap) {
          w.lastSnap.chosenTag = tag;
          w.lastSnap.chosenReason = chosenReason;
        }
      },

      // Don't let Phase 4B follow-up loops ruin a calibrated warning, probe, truce, or card block!
      // Changed its mind halfway through the turn, after a knock-out: a slow roll still needs its word
      onReplan(S, p, plan, opts) {
        const w = activeWorld, L = opts.ledger; if (!w || !L || !activeSnap || !temper.emotesEnable) return;
        const slow = new Int32Array(w.nP); for (const a of plan.attacks) if (a[2] === 'SLOW' && S.o[a[1]] >= 0) slow[S.o[a[1]]] += a[3] || 2;
        w.saidAt = -1; slowWord(S, w, L, opts.roundIdx || 0, activeSnap, slow, activeEncroach, plan); w.saidAt = opts.roundIdx || 0;
      },

      // By how much cashing a set has to beat keeping it. The next card forces my hand at four, so there's less to wait for
      weighSets(S, p, hand, tv, withIt, without, ctx, opts) {
        return hand.length >= 4 ? HOLD4 : HOLD3;
      },

      skipFollowUp(S, p, chosenPlan) {
        if (!chosenPlan) return false;
        const k = chosenPlan.dipKind || '';
        return k === 'slow_signal' || k === 'blitz_signal' || k === 'card_block' || k === 'wall_hold' || k === 'wall_card' || k === 'peace_card' || k === 'retake';
      },

      allowFollowUp(S, p, f, u, ctx, opts) {
        const w = activeWorld;
        if (!w || u < 0) return true;
        const ow = S.o[u];
        if (ow < 0 || ow === p) return true;
        if (S.t[u] > 2 && ow !== w.siege && (w.siege >= 0 || (activeSnap && activeSnap.alive.some(q => q !== p && q !== ow && activeSnap.troops[q] > 1.2 * activeSnap.troops[p])))) return false;   // save the troops
        // Never leak a card to a card-blocked target in Phase 4B!
        if (w.blockState && w.blockState.active && ow === w.blockState.target) return false;
        // Never break a peaceful good neighbor's bonus in Phase 4B!
        if (w.escLevel[ow] < 2 && ow !== w.siege && !(activeSnap && ow === activeSnap.runawayLeader)) {
          for (const ct of ctx.conts) {
            if (ct.bonus && ct.m.includes(u) && ct.m.every(x => S.o[x] === ow)) return false;
          }
        }
        return true;
      }
    };
  }

  function getWorldSnapshot(ctx, seat) {
    const bySeat = WORLD_CACHE.get(ctx);
    if (!bySeat || !bySeat[seat]) return null;
    return { snap: bySeat[seat].lastSnap, diag: Object.assign({}, bySeat[seat].diag), use: Object.assign({}, bySeat[seat].use) };
  }

  function makeTemper(key, name, shortName, temperOverrides) {
    const cfg = buildSeer10Config(temperOverrides);
    return BOTS.makeBot(key, name, shortName, 5, (S, p, ctx, opts, deps) => {
      SEER3.seer3PlayTurn(S, p, ctx, opts, deps, cfg);
      const by = WORLD_CACHE.get(ctx), w = by && by[p];
      if (w) w.heldEnd = ctx.conts.map(c => !!c.bonus && c.m.length > 0 && c.m.every(i => S.o[i] === p));   // what was mine when I finished
    });
  }

  makeTemper('seer10', 'Seer 10', 'Seer 10', DEFAULT_TEMPER);

  return {
    findRoad,
    knockedOut,
    DEFAULT_TEMPER,
    makeTemper,
    buildSeer10Config,
    getWorldSnapshot,
    detectEncroachments,
    detectCardBlockOpportunity
  };
});
