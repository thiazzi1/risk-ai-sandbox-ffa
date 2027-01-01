# Seer 7: First-Principles Diplomatic Worldview Bot (`js/seer7.js`, `?v=ffa25`)

Built in response to Sterling's 1 January 2027 Run 2 brief (*"teaching the bot diplomacy — a bot that a strong human would look at and think: it gets it"*), **`Seer 7` (`seer7`, "Seer 7 (Diplomat GM)")** adds a unified, map-agnostic social worldview and full diplomatic toolbox on top of `Seer 3`'s tactical search and `FINISHER.surePlan` — with zero changes to `Seer 1–6` or `Alpha 1–2`.

---

## 1. Architecture & Core Design Principles

Rather than bolting on isolated rule-cases, `Seer 7` maintains a per-seat isolated social worldview (`WORLD_CACHE`, keyed by `(ctx, seat)` so multiple `Seer 7` copies never share state) driven by two orthogonal axes for every opponent `q`:

1. **`goodwill[q] ∈ [-1, +1]`** — how `q`'s actions affect our winning chances:
   - Intent-adjusted direct harm via shared public `ledger.social` (`js/ffa.js` `watchStart`/`watchEnd`):
     - **Forced card takes** (`!hadEasierAlt && lost === 0 && t <= 2`): 80% discounted (`escLevel` stays 0, never triggers revenge).
     - **Unprovoked bonus breaks** (broke our bonus when a cheaper non-bonus card existed): sharp goodwill & savvy drop and immediate `L2` escalation.
   - **Border encroachment** (`detectEncroachments`): rival holds another bonus (or minor presence `<=35%`) and parks a large stack (`>=10` or `>=22%` of army) inside our `>=50%` continent — automatically triggers `L1` warning (on the encroaching spot!) and immediately de-escalates to `L0` if they retreat.
   - **Table contribution vs free-riding**: rewards rivals who chip leaders or break frozen boards; penalizes chronic one-stack passengers (`passiveStreak >= passengerPatience`) sitting still while others fight.
2. **`savvy[q] ∈ [0, 1]`** — whether `q` understands diplomatic play:
   - Rises when `q` retreats after a warning, sends a small calibrated 3-way probe (`1–4` slow rolls without breaking), joins a coalition, honors border peace, signals truthful emotes, or cooperates on a card block.
   - Drops when `q` ignores warnings, breaks unprovoked, leaks cards to a blocked player, or sits passive in a 3-way.
   - **3-way partner pivot:** in a 3-player endgame, `savvy` supersedes a small probe grudge — if Sterling chips Seer 7 with 2 slow rolls while Blue sits passive, Seer 7 reads Sterling as savvy, partners with Sterling, and targets Blue.
   - **Barbarian adaptation:** against proven low-savvy non-diplomats (`savvy < 0.35`), Seer 7 stops wasting troops on futile slow-roll "lessons" and switches to balanced border walls + clean tactical play.

### Solving "Search Overruling Diplomacy"
Two mechanisms prevent 1-turn tactical greed from overruling diplomatic intent:
1. **Exact `oppBias` wiring into `Seer 3`'s `simOpponentTurn`:** peaceful good neighbors (`goodwill >= 0.08`, `savvy >= 0.40`, `escLevel === 0`, non-runaway, unprovoked this turn) receive `truceMe = true` (stopping the 1-turn simulator from hallucinating random neighbor slams and triggering preemptive suicides!), while provoking/breaking a neighbor immediately sets `revOnMe` / `vendettaMe` in opponent lookahead.
2. **Multi-turn relational shadow pricing (`scorePlanAdj`):** prices the multi-turn value of warning encroachers, answering unprovoked breaks, joining active coalitions, avoiding friendly breaks, keeping card blocks intact, and breaking frozen boards — while strictly yielding whenever `baseVal >= 95` or `FINISHER.surePlan` finds a 100%-certain win sweep.

### Full Diplomatic Toolbox & Truthful Emote Bus
- **Public Intent & Emote Bus (`js/ffa.js`, strictly additive `L.social`):** zero impact on `Alpha 1/2` or `Seer 1–6` (`perm`/`recent`/`seen` untouched). Supports Risk GD emotes (`fist_bump`, `thumbs_up`, `thumbs_down`, `frown`, `furious`, `attack_target`, `victory`, `cards`, `attack_me`, `gg`, `dab`, `alliance_req/accept/break`) backed 100% by real actions and throttled to human pacing.
- **Surgical blitz preferred over slow-roll:** `addSignalPlans` prefers a clean small blitz when available (better attacker odds), falling back to calibrated escalating `2 / 5 / 9` slow-rolls against massive walls (always leaving a safe stack behind via `minKeep`).
- **Conditional Tit-for-Tat Coalitions (`OFFER -> ACTIVE / ABANDONED`):** offers once cheaply (`2` rolls/troops); builds up alongside responders if others join; abandons for `coalCooldown` rounds if ignored so it never martyrs itself.
- **Dual Bonus Guarding (`addBorderWallPlans` + `addFortCands`):** balances multi-gate continent walls against untrusted/low-savvy neighbors while retaining single-stack mobility behind peaceful borders.
- **Cooperative Card Blocking (`detectCardBlockOpportunity` + `addCardBlockPlans`):** blocks trapped pockets ONLY when a savvy partner exists, avoids feeding the blocked target, signals `cards` + `attack_me`, and immediately deals with leakers (`fedBlocked`).
- **UI Integration (`js/ui.js`, `styles.css`):** live emote badges on player tiles, human emote buttons inside the player popover (`🤜 👍 😠 🎯 🃏 🛡️`), and a click-to-inspect **Seer 7 Worldview** readout (`GW`, `Savvy`, `Esc L1–L3`, active coalition/agenda, impatience) whenever clicking a `Seer 7` seat.

---

## 2. Verification Results

### A. 15-Test Behavioral & Generalization Suite (`node tools/test_seer7.js`)
**15 / 15 PASSED:**
- **S1** Africa parks 70 in Brazil -> 2-roll warning (`S7_WARN_SLOW`, `frown`), no slam, no ignore.
- **S2** Africa retreats out of Brazil -> immediate de-escalation (`escLevel=0`, `hit1=0`, `savvy=0.72`).
- **S3** Runaway 100-stack leader + responder -> joins (`ACTIVE`, `S7_COAL_JOIN_SLOW`, `hitPartner=0`).
- **S4** Runaway 100-stack leader probed + nobody joined -> abandons (`ABANDONED`, `slow3=0`).
- **S5** 3-way: Sterling sent 2 slow-rolls, Blue sat passive -> `savvy[Sterling]=0.74 > savvy[Blue]=0.42`, partners Sterling, hits Blue (`hitSterling=0`).
- **S6** Board frozen 20 rounds -> `impatience=1.00`, makes active game-advancing move.
- **S7** Boxed-in neighbor forced card take (no easier alt) -> `forced > 0`, `unprov = 0`, `escLevel=0`, forgives cleanly.
- **S8** Neighbor broke bonus with easier 1-troop alt -> `unprovBrk=1.0`, `escLevel=2`, retaliates.
- **S9** Chronic one-stacker free-riding 6 turns -> `coal=free_rider`, targets free-rider (`S7_COAL_OFFER_BLITZ`).
- **S10** Card block active + leaker fed target -> `hitBlocked=0`, deals with leaker (`S7_LEAK_BLITZ`).
- **G1A / G1B** Europe (seat 4 vs 1, 45-stack) & North America (seat 2 vs 5, 35-stack) encroachment generalizations -> both pass (`S7_WARN_SLOW`).
- **G5B** Rotated 3-way partner pivot (P5/P0/P3) -> passes (`S7_COAL_OFFER_SLOW`).
- **G8B** Surgical blitz preferred over slow-roll when clean small stack exists -> passes (`S7_ESC_BLITZ`, `slow=0`).
- **G11** Guaranteed 100% win sweep -> never overruled by goodwill, sweeps in 1 turn.

### B. Full-Game Social Telemetry & Strength Floor (`node tools/bench_seer7.js 18`, 72 Classic Fixed 6p games)

| Suite (`N=18`/suite, seat-rotated) | Seer 7 Win% | Avg Rnds | Stale% | Bonus Hold (R≥3) | Unprov Brk Answered | Search Refusal | Retreats Seen/g | Coal Offer/Join/Drop | Block/Leak | Speed |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **A. Diplomatic Mixed** (`seer7` + 3 tempers + `seer3` + `nomad`) | **33.3%** (#1; dip 72.2%, `nomad` 0%) | 48.6 | **0.0%** | 48.8% | **94.6%** (53/56) | 12.2% | 7.89 | 1.56 / 7.33 / 0.61 | 4.39 / 0.22 | 38.7 ms |
| **B. 6× Seer 7 Mirror** (108 seat-games) | 100% (16.7%/seat) | 62.7 | **0.0%** | 50.3% | **85.8%** (242/282) | 16.2% | 8.26 | 2.81 / 10.42 / 0.56 | 6.03 / 0.26 | 21.4 ms |
| **C. Strength Floor vs Classic Top-5** | **66.7%** (77.8% top-2) | 24.2 | **0.0%** | 54.3% | **89.5%** (51/57) | 5.4% | 3.83 | 0.67 / 5.44 / 0.56 | 0.22 / 0.06 | 12.5 ms |
| **D. Seer 7 vs 2× Seer 4 + 2× Seer 3 + Nomad** | **22.2%** (vs 19.4%/seat each; `nomad` 0%) | 43.4 | **0.0%** | 46.4% | **84.2%** (64/76) | 7.4% | 7.28 | 2.06 / 8.61 / 0.44 | 0.61 / 0.00 | 11.8 ms |

---

## 3. Notes for Future Alpha 3 Neural Training
- `SEER7.makeTemper(key, name, shortName, temperOverrides)` lets training pools spawn realistic diplomatic opponents with distinct tempers (`Patient`, `Touchy`, `Boat-Rocker`, etc.) alongside `Seer 7` and non-diplomatic baselines (`Seer 3`, `Seer 4`, `Nomad`).
- `L.social` (`unprovoked`, `forced`, `unprovokedBreaks`, `fedBlocked`, `passiveStreak`, `frozenRounds`, `emotes`) is completely public and computed identically for humans and bots inside `watchStart`/`watchEnd`/`watchTurnEnd`, making it directly consumable as clean neural input features for Alpha 3.
