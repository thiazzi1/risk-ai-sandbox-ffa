# Seer 3 Architecture & Validation Report (`?v=ffa13`)

**Seer 3** (`js/seer3.js`) upgrades our `Seer 2` champion (`POWER_G = 2.0`, `H3_HUB_RETAL`, `MIN3_SIM`, `LOOP_FIX_ALL`) through the strictly gated 4-stage technical architecture on official **WC #8,035 Classic Fixed World Domination (6p, true min-3 capture move-in rule)**:

---

## 1. Implemented Subsystems

### Stage 1 — Exact Combat & Graph Core (`S3_DP1D_CHAIN`, `S3_HELD_KARP`, `S3_NWST_ELIM`, `S3_SWEEP_BB`)
- **Exact 1D Banded Balanced Blitz DP Convolution (`evalChain1DDP`):** Zero-allocation `Float64Array` survival distribution propagator handling exact `minIn=3` off-trunk dead-end branch drain (`ns = k + res + 1 - min(3, k)`), catching nonlinear mid-chain wipeout cliffs in `<0.003 ms`.
- **Exact Held-Karp Zero-Branch Hamiltonian Pathing (`solveHeldKarpPath`):** `O(2^k * k^2)` bitmask DP (`k <= 12`) finding exact zero-branch capture paths terminating on the highest-threat exterior gate or central hub across all 6 Classic continents (`NA=9, SA=4, EU=7, AF=6, Asia=12, Aus=4`), eliminating `+2` troop stranding taxes per off-trunk leaf and keeping Fortify free.
- **Exact Node-Weighted Dreyfus-Wagner Steiner Tree (`solveNWSTElim`):** Solves multi-pocket eliminations on the enemy-only subgraph `G \ Own` (with super-terminal pocket contraction, 1-source & 2-source friendly stack partitioning, Held-Karp internal pocket ordering, and dead-end-first post-order traversal).
- **Warnsdorff + Exact 1D DP Winning Sweep (`S3_SWEEP_BB`):** Warnsdorff lowest-onward-degree ordering + exact 1D DP chain verification.

### Stage 2 — 5,505-Param DeepSets-PL Value Core (`S3_DEEPSETS`, `NN_BLEND = 0.35`)
- **Zero-Allocation `O(42)` Feature Extractor (`extractFeatures`):** 28 per-seat + 12 global normalized Classic Fixed features (material/economy gaps, 12/21 territory steps, Fixed card liquidity & kill-bounty ratios, stack concentration/locked ratio/betweenness hub control, continent border efficiency & Australia enclosure trap, turn order, and HMM behavioral posteriors).
- **5,505-Param Permutation-Equivariant DeepSets (`deepsetsForward`):** Shared seat encoder `28→32→32`, masked `mean+max` pool over alive seats, shared decoder `108→32→1` (`21.5 KB` embedded Base64 float32 weights, auto-loaded with 200-iteration JIT warmup).
- **Exact 384-Op `O(n * 2^n)` Bitmask-DP Plackett-Luce Head (`plExactPlacement`):** Verified to `8.88e-15` max error vs 720-permutation brute force; outputs exact win probabilities and expected FoR placement points (`FOR_WEIGHTS = [12, 10, 8, 6, 4, 2]`, configurable) with Round-90+ stalemate split-placement blending.
- **Empirical V8 Latency:** **`0.1145 ms/leaf`** (feature extraction + DeepSets + 384-op PL DP — well under the `< 0.20 ms` target).
- **Offline Training (`tools/gen_seer3_data.js`, `tools/train_deepsets.cpp`):** Trained in compiled C++17 (`g++ -O3`) on **20,076 real mixed-league frames** across 1,500 diverse games (Elite, Multi-Seer mirrors, Random-6, Turtle probes, Brawler probes) with Exact Top-Bucket Marginalized Plackett-Luce + `0.25 ×` Differentiable 384-op PL-to-FoR MSE + Turn-Progress Weighting + AdamW (`71.8%` unseen validation pairwise concordance, `62.5%` Top-1 accuracy across all rounds, `2.197` FoR RMSE).

### Stage 3 — Regime-Switching 4-Archetype HMM (`S3_HMM_OPP`)
- Passive 5-observable forward filter classifying each opponent into `{TURTLE, FEEDER_BRAWLER, BONUS_RUSHER, DISCIPLINED_SHARK}` with 4×4 Markov regime-switching transitions (capturing mid-game `BONUS_RUSHER → TURTLE` shifts), `ε = 0.02` emission floor, Empirical-Bayes damping (`n_0 = 2.0`), and Safe Exploitation Search cap (`α_max = 0.65`, keeping `>=35%` rational threat baseline).
- *Ablation note:* The optional Stage 3B 3-reply 1v1 rollout (`S3_ENDGAME_GT`) tested `-4.0pp` on Top-5 (its simplified 3-macro reply generator lacked full hub-centrality evaluation) and was left off by default (`S3_ENDGAME_GT: false`).

---

## 2. Empirical Validation Results (Fresh Seeds, True Min-3 Rule)

### Main 720-Game Head-to-Head Gate vs Upgraded `Seer 2` (`seeds 1200000+`)
| Suite | Games | `Seer 2` (`G=2`) | **`Seer 3` (`Stage1 + DeepSets(0.35) + HMM`)** | Diff (95% CI) | `Seer 3` T2 | `Seer 3` Pts | Stale | Avg Rds | Speed |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **Solo vs Top-5 Finalists** | 180 | 78.9% | **93.9%** (`169/180`) | **`+15.0 ± 6.6pp`** | **93.9%** | **11.60** | **0.0%** | **17.5** (vs 23.4) | 20.5 ms/t |
| **Solo vs Random-5 Non-Seer** | 180 | 76.1% | **78.9%** | `+2.8 ± 9.2pp` | **87.2%** | **11.16** | **2.8%** (vs 6.1%) | **30.9** (vs 36.7) | 32.1 ms/t |
| **Apex (`Seer 3 + Seer 2 vs Top-4`)** | 180 | 29.4% | **61.1%** | **`+31.7pp` vs S2** | **75.0%** | **10.37** | **0.0%** | 23.8 | 21.8 ms/t |
| **3v3 Paired Duel (`Seer 3` vs `Seer 2`)** | 180 | 38.3% | **61.7%** | **`+23.4pp` vs S2** | 36.7% | **7.33** (vs 6.67) | **0.0%** | 35.7 | 17.3 ms/t |

### Stage 4 Arena Stress Lobbies (60 Games Each, `seeds 1600000+`)
| Stress Lobby | `Seer 2` Win % (Stale) | **`Seer 3` Win % (Stale)** | `Seer 3` Pts | `Seer 3` Avg Rds | Speed |
|---|---:|---:|---:|---:|---:|
| **2-Turtle (`2× Shaft` + 3 elites)** | 51.7% (8.3% stale) | **63.3%** (**0.0% stale**, `+11.7pp`) | **10.27** (vs 9.47) | **41.7** (vs 52.7) | 45.6 ms/t |
| **2-Brawler (`2× Angry` + 3 elites)** | 90.0% (0.0% stale) | **86.7%** (**0.0% stale**, `T2 91.7%`) | 11.47 | **15.4** (vs 16.8) | 30.5 ms/t |
| **6× `Seer 3` Mirror** | — | **16.7%** (**0.0% stale**, zero collapse!) | 7.47 | **32.2** | **20.1 ms/t** |
