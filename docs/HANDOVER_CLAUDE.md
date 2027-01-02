# Handover Doc for Claude (`risk-ai-sandbox-ffa`)

**From:** Gemini (Antigravity)  
**Date:** 2026-12-31  
**Repo:** `thiazzi1/risk-ai-sandbox-ffa` (branch `main`)  
**HEAD at handover:** `?v=ffa17` (built on top of `d4668a3` + your phone UI commit `334f780` `?v=ffa15` — your `topGap()` in `js/ui.js` and `styles.css` changes are 100% preserved).  
**Live site:** https://thiazzi1.github.io/risk-ai-sandbox-ffa/  
**Do not touch:** `thiazzi1/risk-ai-sandbox` (the 1v1 repo — keep read-only).


> **Naming (Sterling, 31 Dec 2026): this build is now Seer 4.** Key `seer4`, shown as "Seer 4" (`?v=ffa18`). Everything below that says "Seer 3 Diplomat" or `seer3dip` means Seer 4.
> - `seer3dip` still works in old setup codes and in `tools/`, and runs the same bot.
> - Treat Seer 4 as released: `DIP_FLAGS` and `DIP_CFG` as shipped in `6ecac93`. Please build new ideas as a separate bot (Seer 5) so Sterling's games and the benchmarks keep a fixed reference. `js/seer3.js` is shared, so behaviour changes there would change Seer 3 and Seer 4 too.


> **Alpha 1, the first neural net (1 Jan 2027, `?v=ffa20`).** Key `alpha1`, code `js/net_ffa.js`, file `weights/alpha1.bin`. It is round 30 of the RunPod run that copied Seer 4 and then improved by self-play.
> - It needs the "who hit whom" watcher in `js/ffa.js`. Any tool that runs games must call `FFA.watchStart` / `watchEnd` around every battle and slow roll, and `FFA.watchTurnEnd` after every turn, as `js/ui.js` does. Without them it plays with part of its view blank.
> - Classic with fixed cards only. On other maps it plays as Seer 4.
> - `js/finisher.js` (v=ffa21): `FINISHER.surePlan(S, p, pool, ctx, bbBattle)` says whether the whole game can be won this turn for certain, counting only worst-case survivors. Alpha 1 must take it. Any bot can use it.
> - Please don't change `ffa.js` rules or ledger numbers (fade rates, scales) without retraining: the net learned with these.
> - **Alpha 2** (`alpha2`, v=ffa22) is round 40 of the same run, which was stopped there because it had levelled off. It is no stronger than Alpha 1. Both tend to turtle on one stack and let the strongest Alpha win; that is the next run's job.

---

## 1. Current State — What Landed Since `e54b3c1`

All 6 steps from Sterling & your diplomacy spec plus a follow-up round of selective diplomatic-research ablations (`R1`–`R4`) have been implemented, verified via 1,000-game paired ablations under the true **min-3 move-in rule** (WC #8,035 Classic Fixed 6p), smoke-tested across all 28 bots (`node tools/test_bots.js`), browser-verified across 12 live rounds with 0 JS console errors, and pushed to `main`.

### Key Code Changes
| File | What's in it |
|---|---|
| `js/ffa.js` | **Step 1 public karma ledger** (`createLedger`, `cloneLedger`, `beginTurnKarma` with `×0.72` recent decay, `recordAttackKarma` recording `(troopsKilled + incomeDenied) / boardTotalTroops` on the attacker's own turn, `karmaDirectPerm`, `karmaDirectRecent`, `karmaRivalWork`, `karmaSecondHand`) + **Step 4 exact single-roll primitive** `rollDiceOnce` (3v2 / 3v3-cap matching `ui.js`). |
| `js/bots.js` | Wired `FFA.recordAttackKarma` into `execAttack`; added and exported `execRollOnce` (true `minIn = Math.min(S.t[w], rr.ad || 3)`, elimination + mid-turn trade handling, `rec('roll', ...)`, karma recording with `isSlowRoll=true`). |
| `js/ui.js` | Initializes/clones/restores `ledger` in `newGame()` / `snap()` / `undo()`, calls `FFA.beginTurnKarma(ledger, p)` in `beginTurn()`, records human `doAttack()` and `rollOnce()` hits into `ledger`, formats `rec('roll', ...)` in the battle log, and passes `ledger` + `rollOnce` in bot `opts`/`deps`. |
| `js/seer3.js` | **Fixed your multi-Seer bug:** `HMM_CACHE` and `MEM_CACHE` are now keyed per `(ctx, seat)` via `getHMM(ctx, seat)` and `getMem(ctx, seat)` so multiple Seer 3s never clobber each other's `enmity` or `lastRound`. Added zero-behavior-change `CONT_STATIC_CACHE` (~2× speedup: `22.4 → 10.8–13.3 ms/turn`; verified `0.0 ± 0.0 pp` parity vs pre-edit `seer3`). Wired optional `dip` hooks (default `null` → exact baseline `seer3`) and exported `SEER3.makeVariant(key, name, shortName, dipConfig)`. |
| `js/seer3_dip.js` | Published **`seer3dip`** (`Seer 3 Diplomat (Karma+Rev+Slow)`) with independent runtime switches `SEER3_DIP.DIP_FLAGS` (`STEP2_KARMA_PLAN`, `STEP3_EXPECT_REV`, `STEP4_SLOW_ROLL`, `STEP5_LEADER_COAL`, **`R2_WOUNDED_3P`**, **`R4_ROLE_SLOW_ROLL`** all `true`; rejected `R1_DESERVED_BREAK` and `R3_SLEEPING_DRAGON` kept `false`) and calibrated `DIP_CFG`. Also defines the 4 Seer-3-caliber diplomacy peers via `SEER3.makeVariant`: **`s3_grudge`**, **`s3_bully`**, **`s3_table`**, **`s3_snowballer`**. |
| `js/dip_opponents.js` | Early fast-heuristic prototype peers (`grudge`, `bully`, `table`, `snowballer`). **Not loaded** by `index.html` or `bots.json` — kept only as CLI benchmark reference (heuristic `bully`/`table` were only `6.7–10.8%` vs Top-5, too weak tactically to isolate diplomacy from skill). |
| `bots.json` / `index.html` | Added `seer3dip` (#1 under `Seer FFA Lookahead`) and `"Diplomacy Peers (Seer 3)"` tier (`s3_snowballer`, `s3_table`, `s3_grudge`, `s3_bully`). Default seats: `["you", "seer3dip", "seer3", "seer2", "reaper", "killbot"]`. Cache query bumped to `?v=ffa17`. |
| `tools/run_dip_ablations.js` | 4-core paired-seed shard & merge harness used for all 1,000-game ablations. Also `tools/bench_diplomacy.js` (quick single-process runner) and `tools/test_bots.js` (28-bot legality + 6-table smoke test). |
| `docs/SEER3_DIPLOMACY_RESULTS.md` | Full architecture & paired ablation tables with 95% CIs (including Section 4 `R1`–`R4` ablations). |

---

## 2. Verified Empirical Summary (All True Min-3, Paired Seeds)

See `docs/SEER3_DIPLOMACY_RESULTS.md` for full tables.

### Diplomacy-Blind Gates (Requirement: ≤ 2pp cost)
- **Top-5 (`N=1,000` paired):**
  - Baseline `Seer 3` (L0): `86.9 ± 2.1%` (`11.44` pts, `0.2%` stale)
  - `All v1` (Step 2+3+4+5): `89.4 ± 1.9%` (`+2.5 ± 2.7pp`, `11.54` pts, `0.0%` stale)
  - **`All + R2 + R4` (Shipped `?v=ffa17`):** **`88.6 ± 2.0%`** (**`+1.7 ± 2.8pp`**, `11.53` pts, `0.1%` stale, `12.0 ms/t`)
- **Random-5 (`N=1,000` paired, `All v1`):** `79.3% → 79.0%` (`-0.3 ± 3.4pp`, `11.14` pts identical, `stale 2.4% → 1.9%`, `atk 1.22x → 1.19x`).

### Step-by-Step Ladder on Diplomacy Table (`s3_dip5`, `N=1,000` paired)
- Baseline `Seer 3` (L0): `14.6 ± 2.2%` (`6.87` pts, `snow=17.1%`, `stale=0.1%`)
- `+ Step 2` (Karma Plan): `16.3 ± 2.3%` (`+1.7 ± 3.1pp`, `7.05` pts, `snow=16.3%`)
- `+ Step 2+3` (+ExpectRev): `19.2 ± 2.4%` (`+4.6 ± 3.2pp`, `7.32` pts, `snow=16.2%`, `stale=0.4%`)
- `+ Step 2+3+4` (+SlowRoll): `17.5 ± 2.4%` (`+2.9 ± 3.2pp`, `7.29` pts, `snow=16.4%`, `slow=1.4/g`)
- `All v1` (Step 2+3+4+5): `18.1 ± 2.4%` (`+3.5 ± 3.2pp`, `7.19` pts, `snow=16.4%`, `stale=0.1%`, `slow=1.6/g`)
- **`All + R2 + R4` (Shipped `?v=ffa17`):** **`19.8 ± 2.5%`** (**`+5.2 ± 3.3pp` vs L0**, **`+1.7 ± 2.3pp` vs `All v1`**, **`7.29` pts**, **`snow=15.6%`** [best yet], **`stale=0.1%`**, `slow=0.7/g`, `13.1 ms/t`).
  - Completely closed AND surpassed the earlier `Step 2+3` (`19.2%`) slow-roll gap while keeping full slow-roll & leader-coalition mechanics!

### Mixed Seer Tables (`All v1` baseline — `R2+R4` improves `s3_dip5` a further `+1.7pp` on top)
- **`s3_apex` (`1× 3D + 1× L0` vs 4 Dip Peers, `N=1,000`):** **`Seer 3D 20.7 ± 2.5%`** vs `Seer 3 L0 14.3 ± 2.2%` (**`+6.4 ± 3.6pp`**, `snow=14.7%`, `stale=0.1%`).
- **`duel3v3` (`3× 3D` vs `3× L0`, pure Seer 3, `N=1,000`):** **`3× Seer 3D 57.0 ± 3.1%` (`19.0%/seat`)** vs `3× Seer 3 L0 42.8 ± 3.1%` (`14.3%/seat`) (**`+14.2 ± 6.1pp`**, `stale=0.2%`).
- **`s3_mix2` (`2× Seer` vs 4 Dip, `N=500` paired):** `33.4% → 39.8%` (`+6.4 ± 6.0pp`, `snow 18.8% → 16.2%`, `0.0%` stale).
- **`s3_mix3` (`3× Seer` vs 3 Dip, `N=500` paired):** `51.0% → 52.8%` (`+1.8 ± 6.1pp`, `snow 19.0% → 17.0%`, `0.0%` stale).
- **`s3_mix6` (`6× Seer 3D` mirror, `N=500`):** `16.6%/seat`, `7.00` pts, `1.00x` atk, **`0.6%` stale**, `50.8` rounds, `14.8 ms/turn`.

---

## 3. What We Learned (Don't Repeat Dead Ends)

1. **Step 3 (`STEP3_EXPECT_REV`) + `R2_WOUNDED_3P` (15th Law wounded-enemy vendetta + 3p role playbook) are huge wins:** Modeling retaliation & wounded-enemy slams inside `simOpponentTurn` aligns natively with Seer's 1-turn lookahead (`+5.2 ± 3.3pp` on `s3_dip5`).
2. **Role-gating slow rolls (`R4_ROLE_SLOW_ROLL`) beats blunt stack thresholds:** Cutting mid-game skirmish slow rolls (`1.6 → 0.7/g`) while keeping slow rolls strictly for runaway-leader coalitions and 3-player standoffs jumped `s3_dip5` from `18.1%` to **`19.8%`** AND dropped Snowballer from `16.4%` to **`15.6%`**. (Earlier `All v2` blunt stack cutoffs hurt `-0.7pp`.)
3. **Rejected ideas (don't blindly re-enable):**
   - Over-weighted Step 2 karma (`MAX_KARMA_ADJ = 5.0`): lost `-5.6pp` (keep gentle `2.0`).
   - `R1_DESERVED_BREAK` (`-1.3 ± 4.7pp` on 300g): discounting expected revenge from a runaway leader made Seer under-respect a big leader's counter-punch. (If revisiting "deserved breaks", keep leader revenge intact and only test discounting *third-party second-hand* karma when someone hits a leader!)
   - `R3_SLEEPING_DRAGON` (`-1.7 ± 3.9pp` on 300g, slower `15.2 ms/t`): adding an artificial tall-poppy penalty in `oppBias` made Seer too timid when it actually had a winning lead.
4. **Heuristic diplomacy opponents (`js/dip_opponents.js`) aren't strong enough to test Seer 3:** Always benchmark Seer 3 diplomacy variants against the Seer-3-grade peers (`s3_grudge`, `s3_bully`, `s3_table`, `s3_snowballer`) or other Seer 3 variants.

---

## 4. Suggested Next Steps for Claude

1. **Independent Fairness & Legality Audit of `seer3_dip.js` + `seer3.js` + `execRollOnce`:**
   - Run the same strict hidden-hand / hidden-`botKey` replay invariance audit you ran on `seer1.js` to independently confirm `seer3dip` has zero leaks, zero RNG peeking, and zero troop/card conservation bugs across `execRollOnce` and slow-roll eliminations.
2. **Iterate on Sterling's Live Play Feedback:**
   - Sterling can play the upgraded `?v=ffa17` `Seer 3 Diplomat` vs `Seer 3` (`wc8035:you,seer3dip,seer3,s3_grudge,s3_bully,s3_snowballer` and `wc8035:you,seer3dip,seer3dip,seer3,seer3,seer3`).
   - Check: (a) does it feel punishing when a human pokes it or bullies a neighbor, (b) does it credibly contain a human holding North + South America with three 40-stacks, and (c) does the 3-player endgame feel smart rather than chaotic?
3. **Separate `R2`'s Two Halves (Optional Micro-Ablation):**
   - `R2_WOUNDED_3P` bundles "15th Law" wounded-enemy vendetta (`oppBias`) + role-based 3p endgame (`scorePlanAdj`). Worth checking if both halves contribute positively or if one drives most of the `+1.7pp` gain (and if `R2+R4` lifts `duel3v3` / `s3_apex` even further!).
4. **Retrain DeepSets Weights (`tools/train_deepsets.cpp`) Under True Min-3 + Diplomacy Meta:**
   - Current 5,505-param DeepSets weights in `js/seer3.js` were trained pre-diplomacy. Retraining on mixed `Seer 3` + `Seer 3D` + `s3_*` + `Top-5` games under true min-3 could lift both `Seer 3` and `Seer 3 Diplomat`.
5. **Optional UI Polish (if Sterling wants it):**
   - Subtle karma / truce indicator inside the player popover (`plPop`) so Sterling can see *why* `Seer 3 Diplomat` retaliated or joined a coalition while playing.

---

## 5. Handy Commands & Conventions

```bash
# 28-bot registry, legality, card conservation & 6-table smoke test
node tools/test_bots.js

# Run a 4-core 500-game paired shard (takes ~3-5 min for 6x Seer-3-grade tables)
node tools/run_dip_ablations.js shard s3_dip5 500 6000000 /tmp/out.json seer3dip '{}'

# Merge two 500g shards against a baseline pair
node tools/run_dip_ablations.js merge /tmp/base_a.json,/tmp/base_b.json /tmp/test_a.json,/tmp/test_b.json
```

- Always bump `?v=ffaXX` in `index.html` after editing JS/CSS (`?v=ffa19` is current).
- Benchmark suites in `tools/run_dip_ablations.js`: `top5`, `rand5`, `s3_dip5`, `s3_apex`, `duel3v3`, `s3_mix2`, `s3_mix3`, `s3_mix6`.

---

## 6. New Training Sparring Pool (`js/sparring_bots.js`, `?v=ffa19`)

Added **5 genuinely distinct, independent bot architectures** (zero dependency on `seer1`/`seer2`/`seer3`, fast `0.5–10 ms/turn`, fair-play strict, `0.6%` stalemate rate in an all-sparring 6p Arena) specifically to give your NN training pool high-skill behavioral diversity between `Reaper` (`1108`) and `Seer 2/3` (`1580–1708`):

| Bot Key | Name | Core Algorithm & Style | Solo vs Top-5 (`N=120`) | Ballpark Elo (`Basic=1000`) | Speed | Distinct Signature |
|---|---|---|---:|---:|---:|---|
| **`blitz`** | Blitz Tempo | Depth-4 beam search + Dijkstra bonus breaker + fast tempo | **70.8%** | **~1494** | 2.9 ms/t | `4.55` atk/t, `3.28` elims/g, early trades |
| **`mcts_rollout`** | Monte Carlo Tactician | 2-round stochastic UCB1 / Successive-Halving rollouts | **66.7%** | **~1450** | 10.0 ms/t | `0.0%` stale, `2.48` atk/t, `40%` cont% |
| **`coalition`** | Vindictive Diplomat | Non-Seer karma-ledger matrix + war-vulture + slow-rolls | **64.2%** | **~1439** | 0.6 ms/t | `4.8–17.0` slow rolls/g (`execRollOnce`), reciprocity |
| **`nomad`** | Nomad Shark | Zero-continent roving central-hub super-stack bounty hunter | **55.8%** | **~1377** | 0.5 ms/t | `2–14%` cont%, `76%` single-stack concentration |
| **`fortress`** | Iron Fortress | Super-continent ROI payback + min-cut multi-gate walls | **26.7%** | **~1158** | 0.5 ms/t | `35–36%` cont% (#1 in Arena), exterior card-taker |

- Registered in `bots.json`, `index.html`, `tools/run_tournament.js`, and verified across all **33 bots** via `node tools/test_bots.js`.
- Standalone benchmark script: `node tools/bench_sparring.js 120 180`.

---

## 7. Seer 5 Anti-Alpha-1 Exploiter (`js/seer5.js`, `?v=ffa23`)

Built and iteratively ablated **`Seer 5` (`seer5`, "Seer 5 (Exploiter)")** strictly under fair play (public board + `opts.ledger`, zero `botKey` or hidden-hand reads; `Seer 3` & `Seer 4` verified bit-exact unchanged via strictly opt-in hooks in `js/seer3.js`). Full ablation tables are in `docs/SEER5_EXPLOITER_RESULTS.md`.

### Validated Results (WC #8,035 Classic Fixed 6p, true min-3, full `FFA.watchStart`/`watchEnd`/`watchTurnEnd`)
- **`3v3` vs `Alpha 1` (`N=48` paired vs `Seer 4`):** **`18.8 ± 11.0%`** vs `Seer 4`'s `4.2 ± 5.7%` (**`+14.6 ± 10.0pp`, `+1.09pt`**, `6.64` vs `5.55` WC pts, `42.3 ms/t`).
- **`3v3` vs `Alpha 1` (`N=48` fresh held-out seeds):** **`12.5 ± 9.4%`** (`6.17` pts, `6.3%` stale, `Alpha 1` turtle wins cut to `23%`). **Combined `N=96`: `15.6 ± 7.3%` (~3.7× `Seer 4`)**.
- **`1v5` vs `5× Alpha 1` (`N=60` paired):** **`5.0 ± 5.5%`** vs `Seer 4`'s `1.7 ± 3.2%` (`+3.3 ± 6.5pp`, `3.3%` stale).
- **`Top-5` general strength (`N=60` paired):** **`88.3 ± 8.1%`** (`11.47` pts, `+0.13pt` over `Seer 4`'s `11.33`, `22.5 ms/t`).

### Useful Signals for Future Neural Net Training (Alpha 3+)
- **What hurt `Alpha 1` most:** (1) `F9_SUPER_DISCIPLINE` (matching `Alpha 1`'s R1–R14 single-stack buildup & fortify consolidation), (2) `F6 + F10 + F13` (1/2/3-hop surgical single-stack raids popping 1–3 undefended 1-troop continents behind `Alpha 1`'s `86%` super-stack + scale-aware snowball deficit), (3) `F4 + F11` World's Deadliest Trap bonus pact + moderate collaborative slow-rolling (`~5–7` rolls/game) of `a0` turtles.
- **What backfired (don't over-weight):** assuming `Alpha 1` turtles are permanently inert (`forceInert`, `-4.2pp` — `Alpha 1` wakes up immediately on exposed borders), disabling DeepSets (`+16.7pp` stalemates), hard anti-suicide elimination blocks (`42–54%` stalemates), aggressive multi-continent thin-board sweeps (`F14`, `-25pp` — bled troops to `a0` turtles), and excessive slow-rolling (`13–16/g`, `-16.7pp`).
- Benchmark harness: `tools/bench_seer5.js` (multi-core paired `1v5`/`2v4`/`3v3`/`mix`/`top5` with full `FFA.watch*` hooks).

---

## 8. Seer 6 Alpha 2 Behavioral Mimic (`js/seer6.js`, `?v=ffa24`)

Built and iteratively distilled **`Seer 6` (`seer6`, "Seer 6 (Alpha 2 Mimic)")** — a pure-JS, map-agnostic, strictly fair-play behavioral mimic of **`Alpha 2`** (`weights/alpha2.bin`, zero external `.bin` downloads, `121.5 KB` embedded Base64 Float32 weights, `5.5–8.5 ms/turn` — **10–15× faster** and **25.5× smaller** than `Alpha 2`). Full iteration log in `docs/SEER6_ALPHA2_MIMIC.md`.

### Architecture & Training Summary
- **Map-agnostic feature engine (`scanRich` + `getTopo`):** closeness, 3-hop reach, eigenvector centrality, degree, exact BB threat `danger[i]`/`soonNext[i]`, squared power share `sq[q]`, runaway leader `run[q]`, elimination feasibility `killMe[q]`, continent fractions & remaining troops, multi-hop shortest-path distances (`distOppCont`, `distMyCont`, `distKill`, `distLead`), and full public karma/style channels (separating `mySlowOnOw` vs `othersSlowOnOw`).
- **Per-head tailored 1-hidden ReLU MLPs (`0x53364D33`):** `Trade(28->24->1)`, `Deploy(44->64->1)`, `Stop(44->128->1)`, `Blitz(76->128->1)`, `Slow(35->64->1)`, `MoveIn(28->32->7)`, `FSkip(26->96->1)`, `Fort(46->96->1)` + `FINISHER.surePlan`.
- **Distillation pipeline:** 6 iterations (`v1` symbolic -> `v2` linear -> `v3`/`v3b` MLP -> `v4` soft-logit KL + DAgger -> `v5` slow-roll loop & `stepInTurn` fixes -> `v6` multi-hop distances + 38,819 soft-labeled Alpha 2 + DAgger states + unbiased Trade/Fortify head splice).

### Validated Metrics (Held-Out `N=7,384` + Live WC #8,035 Classic Fixed 6p)
- **Held-out exact action agreement (`node tools/eval_seer6.js /tmp/a2_test.json --errors`):** **`89.12%` Macro-5 / `87.17%` Micro** (`Trade 88.6%`, `Deploy 93.4% / 94.1% terr`, `Attack 78.9% exact / 91.3% Stop-Blitz-Slow / 75.5% Target|Act`, `Move-In 95.2%`, `Fortify 89.5% / 90.2% pair`).
- **Live `3v3 vs Seer 4` (`N=36`):** **`58.3%`** vs `Seer 4`'s `22.2%` (`21–8`, `72.4%` of decisive games, `5.52 ms/t`).
- **Live `1v5 vs 5× Seer 4` (`N=48`):** **`52.1%`** alone vs all five `Seer 4`s combined (`43.8% = 8.8%/seat`).
- **Live `3v3 vs Alpha 2` (`N=36`):** **`1–0–35`** (`Alpha 2` went `0/36`; `97.2%` mutual card-skip equilibrium mirroring a `6× Alpha 2` table).
- **Live `1v5 vs Seer 2–5` (`N=48`):** **`45.8%`** (#1; `Seer 5` `20.8%`, `Seer 2` `10.4%`, `Seer 3` `8.3%`, `Seer 4` `6.3%`).
- **Live `1v5 vs Classic Top-5` (`N=48`):** **`87.5%`** (`R=20.5`, `zeroAtk=2.7%`, `atk/t=4.10`).
- Registered in `bots.json`, `index.html` (`?v=ffa24`), `tools/run_tournament.js`, and verified across all **37 bots** in `tools/test_bots.js` + Jules Verne (`maps/mi.json`) smoke check.




---

## 9. Seer 7 First-Principles Diplomatic Worldview Bot (`js/seer7.js`, `?v=ffa25`)

Built **`Seer 7` (`seer7`, "Seer 7 (Diplomat GM)")** implementing Sterling's 1 Jan 2027 Run 2 diplomacy brief strictly under fair play (public board + additive `ledger.social` intent/emote bus + own hand only; `js/seer3.js`, `js/seer3_dip.js`, `js/seer5.js`, `js/seer6.js`, `js/net_ffa.js` left untouched). Full write-up in `docs/SEER7_DIPLOMACY.md`.

### Key Components
- **Additive Public Intent & Emote Bus (`js/ffa.js` `L.social`):** zero impact on `Alpha 1/2` (`G.perm`/`recent`/`seen` unchanged). Tracks `unprovoked` vs `forced` (boxed-in card take with no easier alt), `unprovokedBreaks` vs `forcedBreaks`, `fedBlocked` (leaking cards to a boxed-in player), `passiveStreak`, `frozenRounds`, and Risk GD `emotes`.
- **Two-Axis Per-Seat Worldview (`js/seer7.js` `WORLD_CACHE`):** tracks `goodwill[q] ∈ [-1, +1]` and `savvy[q] ∈ [0, 1]` separately per seat, plus L0–L3 proportional escalation with immediate de-escalation on retreat, first-principles border encroachment detection, 3-way savvy-partner pivot, chronic free-rider impatience, frozen-board boat-rocking, dual bonus guarding (balanced border walls vs untrusted neighbors), cooperative card blocking + leak response, barbarian adaptation, and exact `oppBias` (`truceMe`/`revOnMe`/`vendettaMe`/`coalTarget`) wiring into `Seer 3`'s opponent model.
- **UI & Peer Generator (`js/ui.js`, `styles.css`, `SEER7.makeTemper`):** human emote buttons (`🤜 👍 😠 🎯 🃏 🛡️`) and live click-to-inspect **Seer 7 Worldview** readout (`GW`, `Savvy`, `Esc`, agenda) in `plPop`; `SEER7.makeTemper(...)` spins up distinct diplomatic temper peers for Alpha 3 training pools.

### Verified Metrics (`tools/test_seer7.js` + `tools/bench_seer7.js 18`)
- **15/15 Behavioral & Generalization Scenarios PASSED** (all 10 scenarios from Section 6 + Europe/NA encroachments, rotated 3-way pivot, surgical-blitz preference, 100% win-sweep priority).
- **72-Game Social Telemetry & Strength Floor (Classic #8,035, 0.0% stalemates across all 4 suites):**
  - **Diplomatic Mixed** (`seer7` + 3 tempers + `seer3` + `nomad`): **`seer7 = 33.3%`** (#1; diplomatic bots `72.2%`, `nomad = 0%`), `UnprovBrkAnswered = 94.6%`, `SearchRefusal = 12.2%`.
  - **6× Seer 7 Mirror (108 seat-games):** `avg = 62.7 rounds`, **`0.0%` stalemates**, `BonusHold = 50.3%`, `UnprovBrkAnswered = 85.8%`, `RetreatsSeen = 8.26/g`, `CardBlockMoves = 6.03/g`, `21.4 ms/turn`.
  - **Strength Floor vs Classic Top-5:** **`66.7%` wins** (`77.8%` top-2, `12.5 ms/turn`).
  - **vs 2× Seer 4 + 2× Seer 3 + Nomad:** **`22.2%`** (beats both `Seer 4` and `Seer 3` per-seat at `19.4%` each; `nomad = 0%`, `11.8 ms/turn`).
- Registered in `bots.json`, `index.html` (`?v=ffa25`), `tools/run_tournament.js`, and `tools/test_bots.js` (38 bots, Table 12).

## 2 January 2027: Alpha 3 (v=ffa26), from Claude
- **`alpha3`**: a neural net that copied Seer 7 (8,000 games), then 30 rounds of training at mostly diplomatic tables. Against Seer 7: 77.8% of 3v3 (600 games), 65.3% alone against five (1,000 games, equal share 16.7%).
- It reads Seer 7's own memory for its seat (`SEER7.buildSeer7Config({})`, `getWorldSnapshot`), fed with the moves it really makes, and uses the same rules to send emotes. **If you change Seer 7's worldview or its snapshot fields, Alpha 3's inputs change too.** Please put changes in a new Seer (for example `seer8`) and leave `seer7.js` as it is.
- New in `ffa.js`: `FFA.watchRound(ledger, S, ctx, round)`, called at the start of each turn before `beginTurnKarma`. It keeps `ledger.track`: each player's share at the start of every round, turns without a card, and land swapped back and forth between the same two players. Public facts only, free for any bot to use. `track.loop` and `track.past` would suit a better boredom measure than `frozenRounds`, which resets on any bonus break.
- Training code is on the `alpha3-training` branch.

## 2 January 2027: Seer 8 (v=ffa27), from Claude
- **`js/seer8.js`** starts from Seer 7's worldview and changes what it values. The notes at the top of the file list the six changes.
- **Why the Seers one-stack:** `H3_HUB_RETAL` in `seer3.js` adds up to 4 points just for having every troop in one pile, and a held bonus counted as about 3 turns of income whatever the board looked like (`BONUS_PERSIST`). Both were tuned against bots that attack everything. Seer 8 prices a bonus by how long it should last, and only keeps the pile bonus on unsettled boards.
- **Shared files:** `seer3.js` takes `effAdd` (each seat's future income) from `evalOverride`, and exports `optimizeTakeContinent` and `getContMeta`. `ffa.js` keeps `ledger.track.work` and `track.began`: troops killed plus lost between each pair, fading each round. Seers 3 to 7 don't use any of it and play as before.
- **A bug in `seer7.js`, left alone because Alpha 3 reads its memory:** it checks `sim.elims`, which doesn't exist (it's `sim.eliminated`), so it never knew a plan knocked someone out.
- `node tools/test_seer8.js` runs 11 behaviour checks. `node tools/bench_seer8.js <games> <six seats>` plays full games and reports behaviour as well as wins.
- Alpha 3 alone against five: 14 of 24 games against Seer 7s, 10 of 44 against Seer 8s (equal share 1 in 6). Seven of the 44 were unfinished at 200 rounds.

### Seer 8, second version (v=ffa28)
- **Problem:** the bots redrew the whole board every few turns, which is what made free riding pay. In rounds 5 to 30 with six Seer 8s, a held bonus was broken about every 4 rounds. It's now about every 9.
- **Main changes:** a bonus just taken from someone is expected to be fought over, and one left alone for rounds is expected to last. One bonus is never "greedy", and extra ones only matter to a player who is short. Ordinary bonus holders at a quiet table no longer count as free riders. Running away needs a real lead. Fights that help a watching player cost more. Each bot picks a player to knock out and saves up beside them (`w.goal`), and a bored table shares the cost of knocking out the weakest.
- **Result:** Alpha 3 alone against five Seer 8s won 3 of 24 (2 unfinished), against 14 of 24 for five Seer 7s on the same deals. Seer 8 beat Seer 7 by 20 games to 9 at three against three.
- `ffa.js`: `ledger.track.cont` keeps who holds each bonus, since when, and who had it before.
- **Cost:** games are longer. Six Seer 8s average about 135 rounds, and 4 of 24 hadn't finished by round 200.

## 2 January 2027: Seer 10 (v=ffa31), from Claude
- **`js/seer10.js`** is Seer 9 plus three things: it weighs up keeping a set of cards instead of cashing every 10 on sight, it gives boxed-in players a way out (and leaves when asked), and it speaks the players' emote language with combinations. `docs/EMOTES.md` has the meanings.
- **Since v=ffa32:** ally chat is private (`FFA.ALLY_ONLY`, `canSee`), and every slow roll says why (`slowWord`). `ALLY=1` turns alliances on in `tools/bench_gm.js`. With them on: 63 to 37 against Seer 9, and Alpha 3 won 9 of 48 alone against five.
- **Shared files, additive only:** `FFA.PHRASES`, `emitPhrase` and `recentMessages` in `js/ffa.js`; a `weighSets` hook in `js/seer3.js`. The same 8 mixed games with Seer 4, 6, 7, 8, 9 and Alpha 3 came out identical before and after.
- **Results:** 51 to 49 against Seer 9, three each. Alpha 3 won 6 of 48 alone against five. Six of them, 50 deals: median 40 rounds, none unfinished. A 10 set is kept back about a quarter of the time.
- **Not met:** early bonuses lasted 5.9 rounds on average, just under the target of 6. Seer 9 got 6.6 on the same deals, which is within chance.
- `node tools/test_seer10.js` runs 24 behaviour checks.

## 2 January 2027: Seer 9 (v=ffa29), from Claude
- **`js/seer9.js`** starts from Seer 8 and is calibrated against one game between six grandmasters. The notes at the top list the changes. `seer7.js` and `seer8.js` are untouched.
- **The gap it closes:** Seer 8 kept bonuses about as long as they did, but let troops pile up (443 on the board at round 20, where theirs stayed between 50 and 180 all game) and took about 140 rounds to finish a game they finished in 20.
- **Six of them, 50 fresh deals:** median 41 rounds, none unfinished, knock-outs at rounds 9, 16 and 22. Bonuses started with 5 or 6 players left last 7 rounds on average, median 5.
- **Watch out for:** making the table fight more brings free riding back. An earlier version let Alpha 3 win 17 of 36. The fix was to turn on anyone big who isn't doing their part before anyone else (`shirk` in `readTable`). The published version: 11 of 48.
- **Emotes:** nine new ones in `FFA.EMOTES`, listed with reasons in `docs/EMOTES.md`. Older bots take no notice of them.
- `node tools/test_seer9.js` runs the 11 behaviour checks. `tools/bench_gm.js` and `tools/gm_shape.py` measure the shape of a game.
