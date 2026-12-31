# Seer 2 R&D Experiment Log — Classic Fixed 6p FFA (`#8,035`)

Controlled paired-seed A/B experiments testing strategies from modern 2020–2026 Classic Fixed Grandmaster doctrine and next-gen Risk AI research on top of [`Seer 1`](../js/seer1.js)'s 1-turn-ahead lookahead architecture, evaluated under official WC `#8,035` rules (Classic 42-territory map, 6p World Domination, Fixed cards `4/6/8/10` + `+2` match + forced 5+ mid-turn elim trade, Balanced Blitz, Single Connected Fortification, Auto 20-start + Round-1 `+0/+0/+0/+1/+2/+3`, Round-125 FoR split-placement cap).

---

## Round 1 — Individual Strategy Ablations (972 Paired-Seed Games)

Each hypothesis was enabled **alone** on top of `Seer 1` (`48` paired `3× Seer 2 vs 3× Seer 1` games + `60` Apex `Seer 2 + Seer 1 + Reaper + Killbot + D.A.D. + AIParam` games = `108` games per variant):

| Variant | 3v3 Duel (S2 vs S1) | 3v3 S2 Pts | Apex 6p (S2 vs S1) | Apex Pts (S2 vs S1) | Verdict |
| :--- | ---: | ---: | ---: | ---: | :--- |
| `0. BASELINE (=Seer 1)` | 60.4% vs 39.6% | 6.93 | 30.0% vs 50.0% | 8.87 vs 9.07 | Reference parity |
| **`H3_HUB_RETAL`** *(Mobile single-stack retaliation hub, 3-hop reach & anti-trap)* | **56.3% vs 43.8%** | **7.56** | **51.7% vs 30.0%** | **10.30 vs 8.53** | **BIG WINNER (+21.7pp Apex, #1 3v3 pts)** |
| **`H5_PARK_CHIP`** *(Passive parking denial + anti-turtle slider-chip)* | **62.5% vs 37.5%** | **7.03** | **33.3% vs 48.3%** | **9.10 vs 8.97** | **Positive (split out Passive Parking)** |
| `H2_GM_OPENING` *(Rounds 1–3 payback filter, Aus penalty, Asia Nomad)* | 41.7% vs 58.3% | 6.85 | 40.0% vs 46.7% | 9.43 vs 9.07 | Mixed (helped Apex, hurt 3v3 tempo) |
| `H4_CARD_SKIP_VULT` *(Arco >2.6 card-skip + war non-interference)* | 45.8% vs 54.2% | 6.94 | 40.0% vs 40.0% | 9.53 vs 8.83 | Mixed (skipping cards hurt vs Seer 1) |
| `H1_CARD_OPT` *(Exact Fixed yield, wildcard hold at 3 cards, double-cash)* | 52.1% vs 47.9% | 6.85 | 36.7% vs 41.7% | 8.97 vs 9.00 | Neutral/mixed (holding 3-card wild delayed tempo) |
| `H6_GM_ENDGAME` *(1v1 21-terr threshold, no-unlock, 52% behind-collision)* | 54.2% vs 45.8% | 6.88 | 33.3% vs 48.3% | 8.93 vs 9.00 | Neutral (52% coinflips added variance) |
| `H7_OPP_MODEL_V2` *(2-hop breaks + MP-MIX paranoid leader coalition)* | 43.8% vs 56.3% | 7.04 | 33.3% vs 43.3% | 8.97 vs 9.63 | **BACKFIRED** (too paranoid; gave up holdable bonuses) |
| `H8_INCOME_SURV` *(25% income-share blend + survival bounty penalty)* | 43.8% vs 56.3% | 6.72 | 25.0% vs 60.0% | 8.70 vs 9.63 | **BACKFIRED HARD** (double-counted bonuses & over-extended) |

---

## Round 2 — `H3` Mobility Weight Sweep & Additive Stacking (1,200 Paired-Seed Games)

(`60` paired 3v3 + `60` Apex = `120` games per variant):

| Variant | 3v3 Duel (S2 vs S1) | 3v3 S2 Pts | Apex 6p (S2 vs S1) | Apex Pts (S2 vs S1) | Notes |
| :--- | ---: | ---: | ---: | ---: | :--- |
| `H3 (w=0.35)` | 51.7% vs 48.3% | 7.47 | 51.7% vs 30.0% | 10.30 vs 8.53 | Strong start |
| `H3 (w=0.75)` | 53.3% vs 46.7% | 7.34 | 60.0% vs 31.7% | 10.63 vs 8.90 | +8.3pp Apex |
| **`H3 (w=1.25)`** | **61.7% vs 38.3%** | **7.38** | **65.0% vs 23.3%** | **10.77 vs 8.80** | **Clear peak (~2.8:1 over Seer 1!)** |
| `H3 (w=2.00)` | 58.3% vs 41.7% | 7.48 | 60.0% vs 23.3% | 10.70 vs 8.63 | Past peak |
| `H3(0.75) + H10(SuperCont)` | 60.0% vs 40.0% | 7.37 | 61.7% vs 31.7% | 10.67 vs 8.87 | Positive on both |
| `H3(0.75) + H5(ParkChip)` | 58.3% vs 41.7% | 7.32 | 58.3% vs 33.3% | 10.57 vs 9.03 | Positive 3v3 |
| `H3(0.75) + H11(ChainKill)` | 53.3% vs 46.7% | 7.34 | 60.0% vs 31.7% | 10.63 vs 8.90 | Zero downside |
| `H3(0.75) + H12(TactPlus)` | 61.7% vs 38.3% | 7.46 | 55.0% vs 30.0% | 10.13 vs 8.87 | Lower follow-up bar hurt Apex |
| `H3(0.75) + H9(GoodNbr)` | 61.7% vs 38.3% | 7.78 | 46.7% vs 31.7% | 9.93 vs 9.20 | Wall penalty hurt 2-cont defense in Apex |
| `H3(0.75) + H6(Endgame)` | 51.7% vs 48.3% | 7.33 | 56.7% vs 33.3% | 10.53 vs 8.93 | Slightly negative |

---

## Round 3 & Finalist Shootout (1,776 Paired-Seed Games)

Testing synergies (`H13_MERGE_CLUSTERS`, decoupled `H5_PARK_ONLY`, `H3_IN_1V1`, `H10_SUPER_CONT`, `H11_CHAIN_KILL`):
- **`H13_MERGE_CLUSTERS`** backfired in Apex (`62.5%` → `52.8%`) by forcing awkward bridge attacks that opened flanks.
- **`H5_PARK_ONLY` (Passive Parking without slider-chipping)** paired synergistically with **`H3_HUB_RETAL (w=1.25)`** and **`H3_IN_1V1`**:

| Finalist (192g each: 96g 3v3 + 96g Apex) | 3v3 Duel (S2 vs S1) | 3v3 S2 Pts | Apex 6p (S2 vs S1) | Apex Pts (S2 vs S1) | Stale |
| :--- | ---: | ---: | ---: | ---: | ---: |
| `F1: H3(1.25) + Park` | 70.8% vs 29.2% | 7.69 | 68.8% vs 22.9% | 10.90 vs 8.83 | 0.0% |
| **`F2: H3(1.25) + Park + H3_IN_1V1`** | **72.9% vs 27.1%** | **7.69** | **69.8% vs 21.9%** | **10.92 vs 8.83** | **0.0%** |
| `F3: H3(1.25) + H10 + Park + 1v1` | 72.9% vs 27.1% | 7.69 | 66.7% vs 22.9% | 10.81 vs 8.81 | 0.0% |
| `F4: F3 + H11(Wild+Chain)` | 72.9% vs 27.1% | 7.72 | 66.7% vs 22.9% | 10.81 vs 8.79 | 0.0% |

---

## Final 480-Game Validation — Locked `Seer 2` (`F2 + H11`)

Locked defaults in [`js/seer2.js`](../js/seer2.js): `H3_HUB_RETAL (w=1.25)` + `H3_IN_1V1` + `H5_PARK_ONLY` + `H11_CHAIN_KILL`.

| Validation Suite (120 games each, WC `#8,035`) | `Seer 2` Win% | `Seer 1` Win% | `Seer 2` Top-2% | `Seer 2` 6th% | `Seer 2` Avg WC Pts | Stalemates | Speed |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **Suite 1: 3× `Seer 2` vs 3× `Seer 1` Paired Duel** | **71.7% team** *(23.9%/seat)* | 28.3% team *(9.4%/seat)* | 41.4%/seat | 12.5% | **7.79** *(vs S1 6.21)* | **0.0%** | 13.6 ms/t |
| **Suite 2: `Seer 2` + `Seer 1` vs Top-4 Finalists** | **70.8%** | 21.7% | **88.3%** | **1.7%** | **11.03** *(vs S1 8.65)* | **0.0%** | 18.7 ms/t |
| **Suite 3: Solo `Seer 2` vs Top-5 Finalists** | **74.2%** | — | **84.2%** | **1.7%** | **10.92** *(next: AIParam 7.67)* | **0.0%** | 13.8 ms/t |
| **Suite 4: Solo `Seer 2` vs Random-5 Field (incl. `Seer 1`)** | **58.3%** | 38.9% *(in 36g)* | **75.8%** | **2.5%** | **10.37** *(next: Shaft 9.25)* | 4.2% | 24.2 ms/t |

---

## Round 4 — Mixed-Lobby / Random-5 Non-Seer Tuning (`Seer 2.1`, 2,900+ Paired-Seed Games)

### Key Diagnostic Finding
On the **exact same 120 Random-5 non-Seer seeds** (`seed 90000..90119`), `Seer 2` (`61.7%`) and `Seer 1` (`62.5%`) were actually tied — both dropped ~12pp vs Top-5 (`74%`) because passive/inert bots (`Neutral`, `Shaft`, `Communist`, `Bort`) fail to police snowballing leaders (`Reaper`, `Ultimate`, `Killbot`), while `Seer`'s lookahead still simulated those inert/turtle seats actively breaking continents.

### What Worked vs What Backfired in Mixed-Lobby Tuning
| Variant (`48g 3v3 + 48g Apex + 120g Rand5-NonSeer`) | 3v3 vs S1 | Apex (S2 vs S1) | Rand5-NonSeer Win% | Rand5 Pts | Rand5 Stale | Verdict |
| :--- | ---: | ---: | ---: | ---: | ---: | :--- |
| `0. Seer 2 (Base)` | 70.8% | 66.7% vs 22.9% | 61.7% | 10.36 | 2.5% | Reference |
| **`A: Strict PASSIVE_OBS`** *(only inert `Neutral` + strict single-stack `Shaft`)* | **72.9%** | **68.8% vs 20.8%** | **66.7%** | **10.64** | **1.7%** | **PARETO WINNER (kept!)** |
| `+LEADER_SHARE(0.15)` *(unconditional h2h vs #1 rival)* | 62.5% | 58.3% vs 25.0% | 73.3% | 10.77 | 0.8% | Huge in Rand5, but induced kingmaking in Apex/3v3 |
| `Gated LEADER_SHARE / PassiveLeader` *(0.06–0.22)* | 58.3–66.7% | 45.8–68.8% | 62.5–66.7% | 10.32–10.80 | 2.5–5.0% | Any objective distortion hurt balanced lobbies |
| `StrictPass + Spread (Communist detector)` | 70.8% | 54.2% vs 31.3% | 63.3% | 10.48 | 0.0% | False positives on `Killbot` border walls hurt Apex |

### Final 480-Game Validation — Locked `Seer 2` (`+ Strict PASSIVE_OBS`, `?v=ffa11`)
| Validation Suite (`120g` each, WC `#8,035`) | `Seer 2` Win% | `Seer 1` Win% | `Seer 2` Top-2% | `Seer 2` 6th% | `Seer 2` Avg WC Pts | Stalemates | Speed |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **Suite 1: 3× `Seer 2` vs 3× `Seer 1` Paired Duel** | **64.2% team** *(21.4%/seat)* | 35.8% team *(11.9%/seat)* | 39.2%/seat | 16.1% | **7.37** *(vs S1 6.63)* | **0.0%** | 13.5 ms/t |
| **Suite 2: `Seer 2` + `Seer 1` vs Top-4 Finalists** | **69.2%** *(83/120)* | 22.5% *(27/120)* | **89.2%** | **1.7%** | **11.02** *(vs S1 8.63)* | **0.0%** | 19.6 ms/t |
| **Suite 3: Solo `Seer 2` vs Top-5 Finalists** | **75.0%** *(90/120)* | — | **85.8%** | **1.7%** | **10.98** *(next: AIParam 7.70)* | **0.0%** | 15.2 ms/t |
| **Suite 4: Solo `Seer 2` vs Random-5 Non-Seer Field** | **66.7%** *(80/120)* | — *(S1 was 62.5%)* | **79.2%** | **1.7%** | **10.64** *(next: Shaft 8.42)* | **1.7%** | 23.3 ms/t |

---

## Round 5 — Claude Audit Parity Fixes, Power Share (`G`), & 1,800-Game Out-of-Sample Confirmation (`?v=ffa12`)

Following an independent fairness & ablation audit of `Seer 1 v2` by Claude (0 cheating/RNG/legality violations across 960 games), we fixed two rule-parity gaps and tested every promising idea on **fresh seeds under the real min-3 capture move-in rule** (`tools/bench_claude.js`):

### Rule-Parity Fixes Applied to Sandbox
1. **Min-3 capture move-in for all bots (`js/bots.js` `execAttack`):** Fixed `minIn = Math.min(S.t[w], 1)` → `Math.min(S.t[w], 3)` to match human Risk rules.
2. **Human Blitz Slider (`js/ui.js`):** Selecting an attack target now opens the `#adjust` Blitz Slider (`1..maxA`) with live Balanced Blitz odds updates and reserve-troop preservation on capture/failure, matching bot Blitz Slider mechanics.

### Key Empirical Findings (Fresh Seeds, True Min-3 Rule)
1. **Power Share (`POWER_G = 1.5, 2.0`):** Smoothly replaces linear troop share with `myEff^G / sum(oe^G)` (at `G=2`: `50/50/50` stays `33.3%`, while runaway `50/0/100` drops to `20.0%`). Unlike our earlier Round 4 `LEADER_SHARE` (which caused kingmaking in Apex), Power Share lifted **all three suites** (`Top-5`, `Random-5`, and `Apex`). Dropping `H3_HUB_RETAL` (`HUB_MOBILITY_W = 1.25 → 0.75`) hurt Apex by `-7.8pp`, confirming mobile single-stack hub geometry remains essential alongside Power Share.
2. **Follow-Up Ablations on Top of `S2 + Power Share` (`180` Top-5 + `150` Random-5):**
   - **`MIN3_SIM`** (`simExpAttack` & `trySweep` simulating `min(3, surv)`): **`+7.2pp` Top-5** (`82.2%`, `T2 90.0%`), fixes real physics mismatch — **KEPT**.
   - **`LOOP_FIX_ALL`** (fixing Phase 4B `extraStep` guard to allow up to 6 follow-up steps at `+0.35` margin): **`+2.2pp` Top-5**, **`+6.0pp` Random-5**, `0.0%` Top-5 stalemates, zero speed cost — **KEPT**.
   - **`DANGER_W = 0.2`**: positive on Top-5 (`+3.9pp`) & Random-5 (`+3.3pp`), but dropped **Apex by `-5.0` to `-5.9pp`** in the 240g Apex tiebreaker — **DROPPED**.
   - **`DICE_SAMPLES = 8`**: no net win-rate lift once `G + MIN3_SIM + LOOP_FIX_ALL` were combined, while slowing turns ~50% (`22–32ms/t`) — **DROPPED**.

### Out-of-Sample Held-Out Confirmation (1,200 Unseen Games + 600 Combo Games = 1,800 Total, Min-3 Rule)

| Suite | Games | `Seer 1` (`G=1`) | `Seer 2` old (`G=1`) | `Seer 2` (`G=1.5 + M3 + LF`) | **`Seer 2` (`G=2.0 + M3 + LF`) [LOCKED]** |
|---|---:|---:|---:|---:|---:|
| **Held-Out Solo vs Top-5** (`700k+`) | 420 | 70.7% | 74.0% | 80.5% (`+6.4 ± 5.6pp`) | **82.9%** (**`+8.8 ± 5.3pp`**, `T2 90.7%`, `0.0%` stale, `11.2ms/t`) |
| **Held-Out Solo vs Random-5** (`800k+`) | 360 | 68.3% | 71.1% | 70.0% (`-1.1 ± 6.7pp`) | **71.7%** (`+0.6 ± 6.4pp`, `+3.3pp` vs `Seer 1`) |
| **Held-Out Apex (`S2+S1 vs Top-4`)** (`900k+`) | 240 | 35.4% | 49.2% | 44.6% (`-4.6 ± 8.4pp`) | 44.2% (`-5.0 ± 8.5pp`; **48.8%** across all 480 Apex games) |
| **Held-Out 3v3 vs `Seer 1`** (`950k+`) | 180 | 34.4% | 65.6% | **70.6%** (`+5.0 ± 8.5pp`) | 64.4% (`-1.1 ± 9.9pp`, `7.70` vs `7.51` pts) |
| **Combined Top-5** (`600k+` & `700k+`) | 600 | — | 75.7% | 80.7% (`+5.0pp`) | **83.0%** (**`+7.3pp`**) |
| **Combined Random-5** (`650k+` & `800k+`) | 540 | — | 69.4% | **72.2%** (`+2.8pp`) | **72.2%** (`+2.8pp`) |
| **Combined Apex** (`450k+` & `900k+`) | 480 | — | 48.5% | 48.1% (`-0.4pp`) | **48.8%** (`+0.3pp`) |
| **Grand Total (All 4 Suites)** | **1,800** | — | **65.7%** | **68.4%** (`+2.7pp`) | **68.8%** (**`+3.1pp`**) |
