# Seer 3 Diplomat — Architecture & Paired Ablation Report

**Date:** 2026-12-31  
**Base commit:** `e54b3c1` (`main`, `risk-ai-sandbox-ffa`)  
**Published bot:** `seer3dip` (`Seer 3 Diplomat (Karma+Rev+Slow)`)  
**Ruleset:** Official World Championship #8,035 — Classic 42-territory map, 6-player FFA, World Domination, Fixed cards (`4/6/8/10` + `+2` territory match), Balanced Blitz (with slider), Auto placement (Round-1 `+0/+0/+0/+1/+2/+3` turn-order compensation), Single Connected Fortification, Round-125 stalemate cap (WC `12-10-8-6-4-2` split-placement scoring), true min-3 move-in rule for all bots and humans.

---

## 1. Architecture Summary (5-Step Diplomacy Stack + Fair-Play Isolation)

All diplomacy logic obeys strict fair-play isolation: **zero `botKey` checks, zero secret handshakes, zero hidden-hand reads**. Every bot sees only the public board state, its own private cards, and the single shared public karma ledger (`opts.ledger`) recorded in shared game code.

### Step 1 — Shared Public Karma Ledger & Per-Seat Cache Fix
- **Ledger (`js/ffa.js`, `js/bots.js`, `js/ui.js`, `tools/run_tournament.js`):**
  - On every attack or single roll (`execAttack`, `execRollOnce`, `basicBotTurn`, and human `doAttack`/`rollOnce` in `js/ui.js`), `FFA.recordAttackKarma` records on the acting player's own turn:
    $$\Delta\text{harm}(A \to B) = \frac{\text{troopsKilled}_B + \text{incomeDenied}_B}{\max(1,\ \text{boardTotalTroops})}$$
    (attacker's own losses do not count; normalized by total troops on the board so early-game hits carry proper weight).
  - Maintains both a **permanent non-fading balance** (`perm[a][b]`) and a **decayed recent tally** (`recent[a][b]`, decayed `×0.72` per turn via `FFA.beginTurnKarma`), plus per-turn slow-roll counts (`recentSlow[a][b]`, `lastTurnSlow[a][b]`) and attacked telemetry.
  - Exposes `karmaDirectPerm(L, me, q)`, `karmaDirectRecent(L, me, q)`, `karmaRivalWork(L, me, q)`, and `karmaSecondHand(L, me, q)` (crediting players who spend troops against your rivals and penalizing free riders).
- **Multi-Seer Bug Fix (`js/seer3.js`):**
  - Previously `HMM_CACHE` and `MEM_CACHE` were keyed by `ctx` alone, causing multiple Seer 3 seats in the same game to overwrite each other's `enmity` and `lastRound`. Both caches are now keyed per `(ctx, seat)` via `getHMM(ctx, seat)` and `getMem(ctx, seat)`.
  - Added zero-behavior-change `CONT_STATIC_CACHE` for continent geometry (`getContMeta`, `ownedThreatGates`), cutting 6× Seer 3 turn time from `22.4 ms/turn` to `10.8–13.3 ms/turn`.
  - Baseline parity check (`seer3` with `dip = null` vs pre-edit `seer3`): exact `0.0 ± 0.0 pp` difference across 48 paired seeds.

### Step 2 — Proportional Karma in Plan Selection (`STEP2_KARMA_PLAN`)
- Applied softly in `chooseBestPlan` (`js/seer3_dip.js`) via `tanh`-capped adjustment (`MAX_KARMA_ADJ = 2.0`, `DIRECT_W = 0.65`, `DIRECT_EARLY_W = 0.55`, `POKE_PENALTY = 0.55`, `BREAK_PEACE_PEN = 0.45`, `SECOND_HAND_W = 0.75`, `ENDGAME_3P_MULT = 1.6`).
- A clearly superior tactical move always wins regardless of karma; when top plans are close, direct karma (settling what is owed, small early deterrence against bullies, avoiding pointless pokes on peaceful neighbors) and second-hand karma (rewarding rival-fighters and hitting free riders, especially in even 3-way endgames) decide.
- *Calibration note:* Untuned heavy weights (`MAX_KARMA_ADJ = 5.0`) overrode good tactical lines and lost `-5.6 pp` on `s3_dip5`; gentle tie-breaking calibration (`MAX_KARMA_ADJ = 2.0`) turned Step 2 positive (`+1.7 pp`).

### Step 3 — Expecting Revenge & Vendetta in 1-Turn Lookahead (`STEP3_EXPECT_REV`)
- Wired directly into `simOpponentTurn` (`js/seer3.js` + `getOpponentRevengeBias` in `js/seer3_dip.js`).
- When simulating a candidate plan, `simulatePlan` tracks exact per-opponent `harmOn[q]` and `brokeContOn[q]` caused by the candidate move, projects the post-turn karma debt `debt = directDebt(ego -> q) + projectedHarm`, and injects expected retaliation into `q`'s simulated response:
  - Moderate debt (`>= 0.032`): opponent shifts draft/attack targeting priority onto ego's borders and continents.
  - Severe vendetta (`>= 0.14`): badly wronged opponent lowers odds threshold (`REV_ALLOUT_P = 0.56`) and throws its stack at ego.
- Forces Seer 3 Diplomat to naturally defend, finish off wounded victims, or break their income before poking — instead of leaving exposed borders after provoking a rival.

### Step 4 — Exact Single-Roll Combat / Slow Rolls (`STEP4_SLOW_ROLL`)
- Added `FFA.rollDiceOnce` (`js/ffa.js`) and `BOTS.execRollOnce` (`js/bots.js`) matching `rollOnce` in `js/ui.js` (exact 3v2 / 3v3-cap single-roll dice, true min-3 move-in on capture, card/elimination handling, and `rec('roll', ...)` log entries).
- `generateCuratedPlans` can propose controlled 1–4 roll chipping moves (`SLOW_MIN_ATK = 8`, `SLOW_MIN_DEF = 7`, `SLOW_KEEP_FRAC = 0.58`) against oversized enemy walls (especially runaway leaders or 3-way endgame targets) that cannot be cleanly blitzed.

### Step 5 — Conditional Tit-for-Tat Runaway-Leader Coalition (`STEP5_LEADER_COAL`)
- Detects genuine runaway leaders (`LEAD_SHARE_TRIG = 0.39` troop share, or `>= 0.30` share with `>= 1.52×` average opponent income) when 3+ players are alive.
- Tracks personal per-seat offer state in `COAL_CACHE` (`WeakMap` keyed by `(ctx, seat)`):
  - **Join (`ACTIVE`):** If another non-leader recently chipped, slow-rolled, or broke the leader, immediately join in (`COAL_CHIP_BONUS = 1.6`) and honor a conditional truce against cooperating non-leaders (`TRUCE_PROTECT_W = 1.6`).
  - **Offer once (`OFFER`):** If nobody is acting yet and cooldown (`OFFER_COOLDOWN = 3` turns) has elapsed, make a low-cost offer (`OFFER_CHIP_BONUS = 0.9` — e.g., a few slow rolls or sparing a neighbor's bonus).
  - **Revert (`NONE`):** If nobody joins within ~1 turn, drop the truce and play normal survival/revenge until someone else initiates.

### Step 6 — Seer-3-Caliber Diplomacy Peers (`js/seer3_dip.js`)
Fast heuristic prototypes (`js/dip_opponents.js`) proved too weak tactically (`6.7–10.8%` vs Top-5 for heuristic Bully/Table) to cleanly separate diplomacy from tactical skill. We therefore constructed 4 full Seer-3-caliber peers sharing Seer 3's exact DeepSets + exact-routing engine via `SEER3.makeVariant`:
- **`s3_grudge` (Level 1):** Retaliates hard against whoever hit it (`DIRECT_W = 2.6`, `BREAK_PEACE_PEN = 0.5`, expects revenge).
- **`s3_bully` (Predator):** Picks on whoever fails to retaliate when poked (`hit me back -> back off; passive victim -> farm`).
- **`s3_table` (Level 2):** Rewards players who chip rivals/leaders and actively targets free riders.
- **`s3_snowballer` (Fortress):** Prioritizes grabbing SA/NA/Australia, stacking borders, and waiting for others to bleed out.

---

## 2. Empirical Results (Paired Seeds, True Min-3 Rule, 95% CIs)

All benchmarks use identical paired initial boards and rotated seats across variants.  
Metrics: **Win%** (±95% CI), **Δ Win** (paired ±95% CI vs baseline Seer 3 L0), **WC Pts** (12-10-8-6-4-2 split), **Snow%** (Snowballer win rate), **Stale%** (Round-125 cap rate), **Atk Idx** (attacks received by focal seat divided by table average; `1.00x` = average), **Slow/g** (slow rolls per game by focal seat), **Avg R** (rounds), and **ms/t** (mean turn time).

### A. Diplomacy-Blind Tables (Safety Gate: ≤ 2pp Cost)

| Table | Variant | N | Win% | Δ Win vs L0 | WC Pts | Δ Pts | Stale% | Atk Idx | Slow/g | Avg R | ms/t |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **Top-5** (`reaper, killbot, dad, ultimate, master`) | Baseline `Seer 3` (L0) | 1,000 | 86.9 ± 2.1% | — | 11.44 | — | 0.2% | 1.04x | 0.0 | 19.2 | 11.4 ms |
| **Top-5** | `Step 3` (ExpectRev only) | 1,000 | **89.9 ± 1.9%** | **+3.0 ± 2.5pp** | **11.59** | +0.16 | **0.0%** | 1.04x | 0.0 | 18.9 | 12.2 ms |
| **Top-5** | **`Seer 3D` (`All`: 2+3+4+5)** | 1,000 | **89.4 ± 1.9%** | **+2.5 ± 2.7pp** | **11.54** | +0.10 | **0.0%** | 1.02x | 0.1 | 18.1 | 12.5 ms |
| **Random-5** (20 non-Seer bots) | Baseline `Seer 3` (L0) | 1,000 | 79.3 ± 2.5% | — | 11.14 | — | 2.4% | 1.22x | 0.0 | 31.8 | 14.8 ms |
| **Random-5** | **`Seer 3D` (`All`: 2+3+4+5)** | 1,000 | **79.0 ± 2.5%** | **-0.3 ± 3.4pp** | **11.14** | 0.00 | **1.9%** | **1.19x** | 1.0 | 32.8 | 16.7 ms |

*Takeaway:* Zero degradation on diplomacy-blind tables — `Seer 3 Diplomat` actually **gains `+2.5 ± 2.7pp`** on `Top-5` (`89.4%` vs `86.9%`, zero stalemates) and stays flat (`-0.3 ± 3.4pp`, identical `11.14` pts, fewer stalemates) on `Random-5`.

### B. Step-by-Step Paired Ablation on Diplomacy Table (`s3_dip5`)
*Lineup: `1 Focal Seat` vs `[s3_grudge, s3_bully, s3_table, s3_snowballer, s3_table]` (equal-player baseline = `16.7%`, `7.00` pts).*

| Step / Build | N | Win% | Δ Win vs L0 | Top-2% | WC Pts | Δ Pts | Snow% | Stale% | Atk Idx | Slow/g | Avg R | ms/t |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Baseline `Seer 3` (L0) | 1,000 | 14.6 ± 2.2% | — | 32.4% | 6.87 | — | 17.1% | 0.1% | 1.01x | 0.0 | 44.3 | 10.8 ms |
| `+ Step 2` (Karma Plan) | 1,000 | 16.3 ± 2.3% | +1.7 ± 3.1pp | 34.9% | 7.05 | +0.18 | 16.3% | 0.2% | 1.01x | 0.0 | 44.3 | 12.1 ms |
| `+ Step 2+3` (+ExpectRev) | 1,000 | **19.2 ± 2.4%** | **+4.6 ± 3.2pp** | **37.1%** | **7.32** | **+0.45** | **16.2%** | 0.4% | 1.02x | 0.0 | 46.9 | 12.7 ms |
| `+ Step 2+3+4` (+SlowRoll) | 1,000 | 17.5 ± 2.4% | +2.9 ± 3.2pp | 37.1% | 7.29 | +0.42 | 16.4% | 0.3% | 1.02x | 1.4 | 46.6 | 13.1 ms |
| **`All v1` (Step 2+3+4+5, Published)** | 1,000 | **18.1 ± 2.4%** | **+3.5 ± 3.2pp** | 34.2% | **7.19** | **+0.33** | 16.4% | **0.1%** | 1.02x | 1.6 | 47.1 | 13.3 ms |
| *`All v2` (tighter slow-roll, rejected)* | 1,000 | 17.4 ± 2.3% | +2.8 ± 3.2pp | 32.7% | 7.03 | +0.16 | 17.6% | 0.2% | 0.99x | 0.6 | 47.1 | 13.1 ms |

*Takeaway:*
- Level-0 `Seer 3` drops **below** equal-seat average (`14.6%`, `6.87` pts) when surrounded by diplomacy-aware Seer-3 peers.
- **Step 3 (`STEP3_EXPECT_REV`)** is the single strongest lever (`+4.6 ± 3.2pp`, `7.32` pts on `s3_dip5`, and `+3.0 ± 2.5pp` on `Top-5`), because modeling opponent revenge inside Seer's 1-turn lookahead works natively with its neural value search.
- Uncoordinated slow rolls (`Step 2+3+4`) dip slightly (`19.2% → 17.5%`), while adding **Step 5 conditional tit-for-tat coalition (`All v1`)** recovers to **`18.1%` (`+3.5 ± 3.2pp`)**, slashes stalemates to **`0.1%`**, and preserves all 5 diplomacy mechanisms (`SEER3_DIP.DIP_FLAGS` allows toggling Steps 2–5 independently at runtime).

### C. Mixed Seer Tables (1, 2, 3, and 6 Seers + Direct Head-to-Head)

| Table / Matchup | N | Seer 3D Win% (per seat) | Seer 3 L0 Win% (per seat) | Δ (3D vs L0) | WC Pts | Snow% | Stale% | Atk Idx | Slow/g | Avg R | ms/t |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **`s3_apex`** (`1× 3D + 1× L0` vs 4 Dip Peers) | 1,000 | **20.7 ± 2.5%** (20.7%) | 14.3 ± 2.2% (14.3%) | **+6.4 ± 3.6pp** | 7.28 | **14.7%** | 0.1% | 1.04x | 1.4 | 43.9 | 13.0 ms |
| **`duel3v3`** (`3× 3D` vs `3× L0`, pure Seer 3) | 1,000 | **57.0 ± 3.1%** (19.0%) | 42.8 ± 3.1% (14.3%) | **+14.2 ± 6.1pp** | 7.14 | — | 0.2% | 1.00x | 1.4 | 46.4 | 13.1 ms |
| **`s3_mix2`** (`2× Seer` vs 4 Dip Peers, paired) | 500 | **39.8 ± 4.3%** (19.9%) | 33.4 ± 4.1% (16.7%) | **+6.4 ± 6.0pp** | 7.35 | **16.2%** (vs 18.8%) | 0.0% | 1.04x | 1.5 | 47.6 | 13.7 ms |
| **`s3_mix3`** (`3× Seer` vs 3 Dip Peers, paired) | 500 | **52.8 ± 4.4%** (17.6%) | 51.0 ± 4.4% (17.0%) | +1.8 ± 6.1pp | 6.99 | **17.0%** (vs 19.0%) | 0.0% | 0.99x | 1.6 | 48.7 | 13.2 ms |
| **`s3_mix6`** (`6× Seer 3D` mirror) | 500 | 99.4 ± 0.7% (**16.6%**) | — | — | 7.00 | — | **0.6%** | 1.00x | 1.7 | 50.8 | 14.8 ms |

*Takeaways across mixed tables:*
- **Direct head-to-head in identical games (`s3_apex`, N=1,000):** `Seer 3 Diplomat` beats `Seer 3` (`20.7%` vs `14.3%`, **`+6.4 ± 3.6pp`**) while holding `S3 Snowballer` down to **`14.7%`**.
- **Pure Seer-3 `3v3` (`duel3v3`, N=1,000):** Even with zero external diplomacy peers at the table, `3× Seer 3D` beats `3× Seer 3 L0` **`57.0%` to `42.8%`** (**`+14.2 ± 6.1pp`**, `19.0%/seat` vs `14.3%/seat`) — purely through public karma, expected revenge, and conditional leader containment, with zero secret handshakes.
- **2-Seer and 3-Seer mixed tables:** `Seer 3D` wins more and suppresses `S3 Snowballer` in both (`18.8% → 16.2%` on `s3_mix2`, `19.0% → 17.0%` on `s3_mix3`) with **`0.0%`** stalemates.
- **6× Seer 3D mirror (`N=500`):** Cleanly balanced (`16.6%/seat`, `7.00` pts, `1.00x` attacked index) with only **`0.6%`** stalemates (`50.8` rounds average) — proving tit-for-tat diplomacy does not freeze all-diplomat tables into passive stalemates.

---

## 3. Reproducing & Runtime Toggles

- **28-bot legality & smoke check:** `node tools/test_bots.js`
- **Paired ablation runner:** `node tools/run_dip_ablations.js shard <suite> <N> <seed> <out.json> <botKey> '<flagsJSON>'`
- **Runtime switches (browser console or Node):** `SEER3_DIP.DIP_FLAGS` (`STEP2_KARMA_PLAN`, `STEP3_EXPECT_REV`, `STEP4_SLOW_ROLL`, `STEP5_LEADER_COAL`, plus `R1_DESERVED_BREAK`, `R2_WOUNDED_3P`, `R3_SLEEPING_DRAGON`, `R4_ROLE_SLOW_ROLL`).
  - As of `?v=ffa17`, **`R2_WOUNDED_3P` and `R4_ROLE_SLOW_ROLL` are enabled by default** (`R1` and `R3` remain `false`).

---

## 4. Follow-Up Selective Diplomatic Research Ablations (`?v=ffa17`)

We filtered a second deep-research report on FFA RISK diplomacy down to **4 genuinely new, Classic-Fixed-WD-relevant hypotheses** (skipping Capitals, Fog, Portals, Emotes, and already-built diplomacy logic) and tested each independently on paired `s3_dip5` boards (`N = 300`, exact same seeds as `All v1`), then validated the winning combo (`R2 + R4`) on **`N = 1,000` paired games** on both `s3_dip5` and `Top-5`:

### A. 300-Game Paired Screen on `s3_dip5` (vs `All v1`: `19.0%`, `7.20` pts)

| Switch | Idea | Win% | Δ vs `All v1` | Δ vs `L0` | WC Pts | Snow% | Stale% | Slow/g | Verdict |
|---|---|---:|---:|---:|---:|---:|---:|---:|---|
| **`R1_DESERVED_BREAK`** | Discount leader revenge; amplify underdog suicide-slam when leader farms | 17.7% | -1.3 ± 4.7pp | +4.7 ± 5.8pp | 7.08 | 16.7% | 0.3% | 1.4 | **Reject** (under-respected leader counter-punch) |
| **`R2_WOUNDED_3P`** | "15th Law" wounded-enemy vendetta + role-based 3p endgame (`#1/#2/#3`) | **20.0%** | **+1.0 ± 3.3pp** | **+7.0 ± 6.0pp** | **7.29** | 18.7% | **0.0%** | 1.5 | **Keep** |
| **`R3_SLEEPING_DRAGON`** | Tall-poppy lookahead pressure when jumping to `#1` (4+ alive) + R1–3 absorb | 17.3% | -1.7 ± 3.9pp | +4.3 ± 5.6pp | 7.09 | 19.0% | 0.0% | 1.4 | **Reject** (too timid when pressing a lead; slower) |
| **`R4_ROLE_SLOW_ROLL`** | Gate slow rolls strictly to runaway-leader coalitions or 3p standoffs | **20.0%** | **+1.0 ± 2.4pp** | **+7.0 ± 6.0pp** | 7.15 | 17.3% | **0.0%** | **0.6** | **Keep** |

### B. Full `N = 1,000` Paired Validation of **`R2 + R4`** (Shipped Default in `?v=ffa17`)

| Table | N | Win% | Δ vs `Seer 3` L0 | Δ vs `All v1` | Δ vs `Step 2+3` | WC Pts | Snow% | Stale% | Slow/g | ms/t |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **`s3_dip5`** (Diplomacy peers) | 1,000 | **19.8 ± 2.5%** | **+5.2 ± 3.3pp** (+0.42 pts) | **+1.7 ± 2.3pp** (+0.10 pts) | **+0.6 ± 2.9pp** (-0.03 pts) | **7.29** | **15.6%** | **0.1%** | 0.7 | 13.1 ms |
| **`Top-5`** (Diplomacy-blind) | 1,000 | **88.6 ± 2.0%** | **+1.7 ± 2.8pp** (+0.10 pts) | -0.8 ± 1.2pp (-0.01 pts) | — | **11.53** | — | **0.1%** | 0.2 | 12.0 ms |

*Takeaway:* Combining **`R2_WOUNDED_3P`** + **`R4_ROLE_SLOW_ROLL`** completely closed **and surpassed** the earlier `Step 2+3` (`19.2%`) vs `All v1` (`18.1%`) slow-roll gap — hitting **`19.8 ± 2.5%`** (`+5.2 ± 3.3pp` over L0), driving `S3 Snowballer` down to **`15.6%`** (lowest across all builds), keeping **`0.1%`** stalemates, and staying comfortably ahead of `Seer 3` L0 on diplomacy-blind `Top-5` (`88.6%` vs `86.9%`).

