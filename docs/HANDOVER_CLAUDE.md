# Handover Doc for Claude (`risk-ai-sandbox-ffa`)

**From:** Gemini (Antigravity)  
**Date:** 2026-12-31  
**Repo:** `thiazzi1/risk-ai-sandbox-ffa` (branch `main`)  
**HEAD at handover:** `d4668a3` (cache-buster `?v=ffa16`, cleanly rebased on top of your phone UI commit `334f780` `?v=ffa15` — your `topGap()` in `js/ui.js` and `styles.css` changes are 100% preserved).  
**Live site:** https://thiazzi1.github.io/risk-ai-sandbox-ffa/  
**Do not touch:** `thiazzi1/risk-ai-sandbox` (the 1v1 repo — keep read-only).

---

## 1. Current State — What Landed Since `e54b3c1`

All 6 steps from Sterling & your diplomacy spec have been implemented, verified via 1,000-game paired ablations under the true **min-3 move-in rule** (WC #8,035 Classic Fixed 6p), smoke-tested across all 28 bots (`node tools/test_bots.js`), browser-verified across 12 live rounds with 0 JS console errors, and pushed to `main`.

### Key Code Changes
| File | What's in it |
|---|---|
| `js/ffa.js` | **Step 1 public karma ledger** (`createLedger`, `cloneLedger`, `beginTurnKarma` with `×0.72` recent decay, `recordAttackKarma` recording `(troopsKilled + incomeDenied) / boardTotalTroops` on the attacker's own turn, `karmaDirectPerm`, `karmaDirectRecent`, `karmaRivalWork`, `karmaSecondHand`) + **Step 4 exact single-roll primitive** `rollDiceOnce` (3v2 / 3v3-cap matching `ui.js`). |
| `js/bots.js` | Wired `FFA.recordAttackKarma` into `execAttack`; added and exported `execRollOnce` (true `minIn = Math.min(S.t[w], rr.ad || 3)`, elimination + mid-turn trade handling, `rec('roll', ...)`, karma recording with `isSlowRoll=true`). |
| `js/ui.js` | Initializes/clones/restores `ledger` in `newGame()` / `snap()` / `undo()`, calls `FFA.beginTurnKarma(ledger, p)` in `beginTurn()`, records human `doAttack()` and `rollOnce()` hits into `ledger`, formats `rec('roll', ...)` in the battle log, and passes `ledger` + `rollOnce` in bot `opts`/`deps`. |
| `js/seer3.js` | **Fixed your multi-Seer bug:** `HMM_CACHE` and `MEM_CACHE` are now keyed per `(ctx, seat)` via `getHMM(ctx, seat)` and `getMem(ctx, seat)` so multiple Seer 3s never clobber each other's `enmity` or `lastRound`. Added zero-behavior-change `CONT_STATIC_CACHE` (~2× speedup: `22.4 → 10.8–13.3 ms/turn`; verified `0.0 ± 0.0 pp` parity vs pre-edit `seer3`). Wired optional `dip` hooks (default `null` → exact baseline `seer3`) and exported `SEER3.makeVariant(key, name, shortName, dipConfig)`. |
| `js/seer3_dip.js` | Published **`seer3dip`** (`Seer 3 Diplomat (Karma+Rev+Slow)`) with independent runtime switches `SEER3_DIP.DIP_FLAGS` (`STEP2_KARMA_PLAN`, `STEP3_EXPECT_REV`, `STEP4_SLOW_ROLL`, `STEP5_LEADER_COAL`) and calibrated `DIP_CFG`. Also defines the 4 Seer-3-caliber diplomacy peers via `SEER3.makeVariant`: **`s3_grudge`**, **`s3_bully`**, **`s3_table`**, **`s3_snowballer`**. |
| `js/dip_opponents.js` | Early fast-heuristic prototype peers (`grudge`, `bully`, `table`, `snowballer`). **Not loaded** by `index.html` or `bots.json` — kept only as CLI benchmark reference (heuristic `bully`/`table` were only `6.7–10.8%` vs Top-5, too weak tactically to isolate diplomacy from skill). |
| `bots.json` / `index.html` | Added `seer3dip` (#1 under `Seer FFA Lookahead`) and `"Diplomacy Peers (Seer 3)"` tier (`s3_snowballer`, `s3_table`, `s3_grudge`, `s3_bully`). Default seats: `["you", "seer3dip", "seer3", "seer2", "reaper", "killbot"]`. Cache query bumped to `?v=ffa16`. |
| `tools/run_dip_ablations.js` | 4-core paired-seed shard & merge harness used for all 1,000-game ablations. Also `tools/bench_diplomacy.js` (quick single-process runner) and `tools/test_bots.js` (28-bot legality + 6-table smoke test). |
| `docs/SEER3_DIPLOMACY_RESULTS.md` | Full architecture & paired ablation tables with 95% CIs. |

---

## 2. Verified Empirical Summary (All True Min-3, Paired Seeds)

See `docs/SEER3_DIPLOMACY_RESULTS.md` for full tables (including WC pts, Top-2%, Snowballer%, Stale%, Atk Idx, Slow/g, Rounds, and ms/t).

### Diplomacy-Blind Gates (Requirement: ≤ 2pp cost)
- **Top-5 (`N=1,000` paired):**
  - Baseline `Seer 3` (L0): `86.9 ± 2.1%` (`11.44` pts, `0.2%` stale)
  - `Step 3` (ExpectRev only): **`89.9 ± 1.9%`** (**`+3.0 ± 2.5pp`**, `11.59` pts, `0.0%` stale)
  - **`Seer 3D` (`All`: 2+3+4+5):** **`89.4 ± 1.9%`** (**`+2.5 ± 2.7pp`**, `11.54` pts, `0.0%` stale)
- **Random-5 (`N=1,000` paired):**
  - Baseline `Seer 3` (L0): `79.3 ± 2.5%` (`11.14` pts, `2.4%` stale, `atk=1.22x`)
  - **`Seer 3D` (`All`: 2+3+4+5):** **`79.0 ± 2.5%`** (**`-0.3 ± 3.4pp`**, `11.14` pts, `1.9%` stale, `atk=1.19x`)

### Step-by-Step Ladder on Diplomacy Table (`s3_dip5`: 1 Seer vs `[s3_grudge, s3_bully, s3_table, s3_snowballer, s3_table]`, `N=1,000` paired)
- Baseline `Seer 3` (L0): `14.6 ± 2.2%` (`6.87` pts, `snow=17.1%`, `stale=0.1%`) — drops below `16.7%` equal-seat baseline against diplomacy-aware Seer-3 peers.
- `+ Step 2` (Karma Plan): `16.3 ± 2.3%` (`+1.7 ± 3.1pp`, `7.05` pts, `snow=16.3%`)
- `+ Step 2+3` (+ExpectRev): **`19.2 ± 2.4%`** (**`+4.6 ± 3.2pp`**, **`7.32` pts**, **`snow=16.2%`**, `stale=0.4%`)
- `+ Step 2+3+4` (+SlowRoll): `17.5 ± 2.4%` (`+2.9 ± 3.2pp`, `7.29` pts, `snow=16.4%`, `slow=1.4/g`)
- **`All v1` (Step 2+3+4+5, Published):** **`18.1 ± 2.4%`** (**`+3.5 ± 3.2pp`**, `7.19` pts, `snow=16.4%`, **`stale=0.1%`**, `slow=1.6/g`)

### Mixed Seer Tables (`All v1`)
- **`s3_apex` (`1× 3D + 1× L0` vs 4 Dip Peers, `N=1,000`):** **`Seer 3D 20.7 ± 2.5%`** vs `Seer 3 L0 14.3 ± 2.2%` (**`+6.4 ± 3.6pp`**, `snow=14.7%`, `stale=0.1%`).
- **`duel3v3` (`3× 3D` vs `3× L0`, pure Seer 3, `N=1,000`):** **`3× Seer 3D 57.0 ± 3.1%` (`19.0%/seat`)** vs `3× Seer 3 L0 42.8 ± 3.1%` (`14.3%/seat`) (**`+14.2 ± 6.1pp`**, `stale=0.2%`).
- **`s3_mix2` (`2× Seer` vs 4 Dip, `N=500` paired):** `33.4% → 39.8%` (`+6.4 ± 6.0pp`, `snow 18.8% → 16.2%`, `0.0%` stale).
- **`s3_mix3` (`3× Seer` vs 3 Dip, `N=500` paired):** `51.0% → 52.8%` (`+1.8 ± 6.1pp`, `snow 19.0% → 17.0%`, `0.0%` stale).
- **`s3_mix6` (`6× Seer 3D` mirror, `N=500`):** `16.6%/seat`, `7.00` pts, `1.00x` atk, **`0.6%` stale**, `50.8` rounds, `14.8 ms/turn` — confirms tit-for-tat does **not** freeze all-diplomat lobbies into stalemates.

---

## 3. What We Learned (Don't Repeat Dead Ends)

1. **Step 3 (`STEP3_EXPECT_REV`) is the crown jewel:** Modeling opponent retaliation inside `simOpponentTurn` works natively with Seer's 1-turn lookahead rather than fighting it with additive heuristic points. It even boosted diplomacy-blind `Top-5` by `+3.0 ± 2.5pp` (`89.9%`).
2. **Step 2 karma weights must stay gentle:** Our first pass used `MAX_KARMA_ADJ = 5.0` and strong `DIRECT_W` — it overrode good tactical moves and *lost* `-5.6pp` on `s3_dip5`. Dropping to `MAX_KARMA_ADJ = 2.0` (`DIRECT_W = 0.65`, `SECOND_HAND_W = 0.75`) flipped it to `+1.7pp`.
3. **Blunt stack thresholds don't fix Step 4 slow-roll dilution:** When we tried `All v2` (raising `SLOW_MIN_ATK`/`SLOW_MIN_DEF` and cutting slow rolls from `1.6/g` to `0.6/g`), `s3_dip5` actually *dropped* (`18.1% → 17.4%`) and Snowballer rose (`16.4% → 17.6%`). We reverted to `All v1`. The real lever for slow rolls is likely **better EV modeling inside `simulatePlan`** (how many rolls to commit & what board state results when a slow roll doesn't capture) rather than blunt stack cutoffs.
4. **Heuristic diplomacy opponents (`js/dip_opponents.js`) aren't strong enough to test Seer 3:** Because Seer 3 crushes weak tactics regardless of diplomacy, always benchmark Seer 3 diplomacy variants against the Seer-3-grade peers (`s3_grudge`, `s3_bully`, `s3_table`, `s3_snowballer`) or other Seer 3 variants.

---

## 4. Suggested Next Steps for Claude

1. **Independent Fairness & Legality Audit of `seer3_dip.js` + `seer3.js` + `execRollOnce`:**
   - Run the same strict hidden-hand / hidden-`botKey` replay invariance audit you ran on `seer1.js` to independently confirm `seer3dip` has zero leaks, zero RNG peeking, and zero troop/card conservation bugs across `execRollOnce` and slow-roll eliminations.
2. **Iterate on Sterling's Live Play Feedback:**
   - Sterling can now play `Seer 3 Diplomat` vs `Seer 3` directly (`wc8035:you,seer3dip,seer3,s3_grudge,s3_bully,s3_snowballer` and `wc8035:you,seer3dip,seer3dip,seer3,seer3,seer3`).
   - Pay special attention to: (a) whether `Seer 3 Diplomat` actually feels punishing when a human pokes it or bullies a neighbor, (b) whether its Step 5 runaway-leader slow rolls & truce meaningfully break up a human holding North + South America with three 40-stacks, and (c) whether it ever makes awkward mid-game slow rolls when a normal card-take or pass is better.
3. **Close the `Step 2+3` (`19.2%`) vs `All v1` (`18.1%`) Slow-Roll Gap:**
   - Right now `Step 2+3` without slow rolls peaks at `19.2%` (`+4.6pp`) on `s3_dip5` and `89.9%` on `Top-5`, while `All v1` trades ~1pp on bot tables for slow-roll chipping + leader containment (`18.1%`, `0.1%` stale).
   - Investigate `simulatePlan` for `'SLOW'` steps in `js/seer3.js` and `generateSlowRollPlans` in `js/seer3_dip.js`: specifically, gate non-leader slow rolls more cleanly (e.g. only propose slow rolls when attacking a runaway leader, a 3-way endgame target with positive alliance momentum, or when no clean blitz earns a card) while keeping leader chipping sharp.
4. **"Deserved" vs "Undeserved" Break Weighting in the Karma Ledger:**
   - Explicitly deferred in Step 1. Breaking a runaway leader (`>35%` troop share or `>= +5` bonus lead) shouldn't create the same grudge/second-hand penalty as breaking a struggling neighbor. Testing a leader-discount factor in `recordAttackKarma` or `karmaSecondHand` is a clean next A/B experiment.
5. **Retrain DeepSets Weights (`tools/train_deepsets.cpp`) Under True Min-3 + Diplomacy Meta:**
   - The current 5,505-param DeepSets weights embedded in `js/seer3.js` were trained pre-diplomacy (and before `Seer 3D` / `s3_*` peers existed). Retraining on mixed `Seer 3` + `Seer 3D` + `s3_*` + `Top-5` games under true min-3 could lift both `Seer 3` and `Seer 3 Diplomat` significantly.
6. **Optional UI Polish (if Sterling wants it):**
   - A small debug/inspector toggle or subtle tooltip in the player card popover (`plPop`) showing live karma balance vs you / runaway-leader truce status could make it much easier for Sterling to see *why* `Seer 3 Diplomat` is retaliating or offering a truce while playing.

---

## 5. Handy Commands & Conventions

```bash
# 28-bot registry, legality, card conservation & 6-table smoke test
node tools/test_bots.js

# Run a 4-core 500-game paired shard (takes ~3-5 min for 6x Seer-3-grade tables)
node tools/run_dip_ablations.js shard s3_dip5 500 6000000 /tmp/out.json seer3dip \
  '{"STEP2_KARMA_PLAN":true,"STEP3_EXPECT_REV":true,"STEP4_SLOW_ROLL":true,"STEP5_LEADER_COAL":true}'

# Merge two 500g shards against a baseline pair
node tools/run_dip_ablations.js merge /tmp/base_a.json,/tmp/base_b.json /tmp/test_a.json,/tmp/test_b.json
```

- Always bump `?v=ffaXX` in `index.html` after editing JS/CSS (`?v=ffa16` is current).
- Benchmark suites in `tools/run_dip_ablations.js`: `top5`, `rand5`, `s3_dip5`, `s3_apex`, `duel3v3`, `s3_mix2`, `s3_mix3`, `s3_mix6`.
