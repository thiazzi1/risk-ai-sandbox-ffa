# Seer 6 (`seer6`) — Alpha 2 Behavioral Mimic

## Overview
**Seer 6 (`js/seer6.js`)** is a pure-JavaScript, map-agnostic, strictly fair-play behavioral mimic of **Alpha 2** (`weights/alpha2.bin`, Claude's round-40 1.45M-parameter 4-layer GNN). It replicates Alpha 2's 5-phase Classic Fixed 6-player FFA policy (**Trade, Deploy, Attack / Slow-Roll / Stop, Move-In, Fortify**, paired with `FINISHER.surePlan`) using compact per-head ReLU MLPs embedded directly as Base64 Float32 weights (`121.5 KB` raw — **25.5× smaller** than Alpha 2's `3.1 MB` `.bin` file, zero external downloads, and **10–15× faster** at `5.5–8.5 ms/turn` vs Alpha 2's `72.4 ms/turn`).

### Strict Fair-Play & Portability Guarantees
- Reads **only** public board state, shared public `opts.ledger`, and own card hand.
- Zero `botKey` checks, zero hidden opponent-hand reads, zero hardcoded Classic territory IDs.
- 100% map-agnostic topology (`getTopo(ctx)` dynamically computes closeness, 3-hop reach, eigenvector centrality, degree, continent gates, and shortest-path `hop` matrix on any map).

---

## Architecture (`js/seer6.js`, Binary Format `0x53364D33`)
1. **Shared O(N+E) Board, Threat & Multi-Hop Feature Engine (`scanRich`):**
   - **Map-agnostic geometry (`getTopo`):** closeness, 3-hop reach, eigenvector centrality, degree, continent gates, and exact all-pairs `hop[u][v]` distance matrix.
   - **Exact Balanced Blitz Threat (`bbFast` memoized):** per-territory `danger[i]` (probability any opponent captures `i` next turn), immediate threat `maxNow[i]`, next-turn threat `maxSoon[i]`, and immediate next-player threat `soonNext[i]`.
   - **Strategic Power & Runaway Detection:** effective power share `share[q]`, squared power share `sq[q]`, exact runaway-leader flag `run[q]`, pairwise elimination feasibility `killMe[q]` / `killOnMe[q]`, continent ownership fractions (`myFrac`, `ownFrac`, `maxOppFrac`), remaining continent troop cost (`bestRemTr`), and `12/15/18/21` base-income threshold deltas.
   - **Multi-Hop GNN-Equivalent Spatial Lookahead:** exact shortest-path distances (`distOppCont`, `distMyCont`, `distKill`, `distLead`) and step-closer deltas (`dist[f] - dist[w]`) for Deploy, Attack, and Fortify.
   - **Full Public Ledger & Style Channels:** permanent & recent direct karma (`kpDiff`, `krDiff`), second-hand karma (`sp`, `sr`), last-turn hits (`kl`), `seen.hit`/`seen.brk`, all 4 style channels (`atkRate`, `brkRate`, `zeroRate`, `bigStack`), and separated `mySlowOnOw` vs `othersSlowOnOw` + `mySlowTotal`.
2. **Per-Head Tailored 1-Hidden-Layer ReLU MLPs (`30,386` params = `121,544` bytes raw):**
   - `Trade` (`28 -> 24 -> 1`)
   - `Deploy` (`44 -> 64 -> 1`, group-softmax over owned territories)
   - `Attack` (`Stop: 44 -> 128 -> 1`, `Blitz: 76 -> 128 -> 1`, `Slow: 35 -> 64 -> 1`, unified group-softmax over `{STOP} ∪ BLITZ ∪ SLOW`)
   - `Move-In` (`28 -> 32 -> 7`, 7-class softmax)
   - `Fortify` (`Skip: 26 -> 96 -> 1`, `Pair: 46 -> 96 -> 1`, unified group-softmax over `{SKIP} ∪ FORT`)

---

## Iterative Development & Ablation Log

Evaluated consistently on:
1. **Offline Held-Out Agreement:** `/tmp/a2_test.json` (`N = 7,384` strictly unseen Alpha 2 decisions across 12 held-out 6p games via `tools/eval_seer6.js`).
2. **Live `3v3 vs Seer 4` Parity & Win Rate:** `N = 36` seat-rotated WC #8,035 Classic Fixed games on identical seeds (`9100000`).

| Iteration | Description | Raw Size | Trade | Deploy (Terr) | Attack Exact (Mode3 / Tgt\|Act) | Move-In | Fortify (Pair) | **Macro-5** | **Micro** | Live `3v3 vs Seer 4` | `zeroAtk%` | `cont%` | `maxSt%` | `slow/g` |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **`Alpha 2`** | **Target (1.45M GNN)** | `3,100 KB` | `100%` | `100%` | `100%` | `100%` | `100%` | `100%` | `100%` | **`83.3%`** (`S4 5.6%`) | `53.6%` | `21.1%` | `89.2%` | `77.7` |
| `v1` | Symbolic rule baseline | `0 KB` | `85.6%` | `90.2%` (`90.4%`) | `62.5%` (`81.0%` / `59.0%`) | `92.6%` | `74.2%` (`74.6%`) | `81.03%` | `76.30%` | `22.2%` (`S4 75.0%`) | `60.0%` | `2.0%` | `89.0%` | `122.5` |
| `v2` | Linear softmax (basic feats) | `1.4 KB` | `88.2%` | `92.4%` (`92.6%`) | `70.2%` (`84.1%` / `67.9%`) | `95.0%` | `88.0%` (`88.5%`) | `86.75%` | `83.29%` | `38.9%` (`S4 52.8%`) | `82.4%` | `6.9%` | `89.6%` | `206.1` |
| `v3` | 1-layer MLP `H=48` (basic feats) | `44 KB` | `88.6%` | `91.8%` (`92.0%`) | `74.0%` (`88.6%` / `69.0%`) | `95.2%` | `87.1%` (`87.9%`) | `87.34%` | `84.48%` | `52.8%` (`S4 36.1%`) | `69.4%` | `6.2%` | `92.2%` | `147.5` |
| `v3b` | Rich Alpha-2 threat/karma/geo feats (`H=64`) | `84 KB` | `87.5%` | `92.4%` (`92.5%`) | `75.1%` (`89.5%` / `71.2%`) | `95.4%` | `87.6%` (`88.2%`) | `87.59%` | `85.10%` | `50.0%` (`S4 44.4%`) | `54.9%` | `11.3%` | `88.8%` | `187.9` |
| `v4` | DAgger R1 + Soft-Logit KL (`T=1.5, α=0.65`, `H=64`) | `84 KB` | `88.6%` | `93.4%` (`93.8%`) | `76.8%` (`89.2%` / `73.9%`) | `95.2%` | `88.3%` (`89.0%`) | `88.46%` | `86.09%` | `52.8%` (`S4 27.8%`) | `62.1%` | `9.2%` | `92.0%` | `116.0` |
| `v4b` | Aligned soft-val ckpt (`H=96`) | `126 KB` | `90.8%` | `93.0%` (`93.4%`) | `78.3%` (`90.1%` / `75.9%`) | `95.2%` | `88.2%` (`88.9%`) | `89.10%` | `86.65%` | `50.0%` (`S4 44.4%`) | `63.4%` | `10.0%` | `91.4%` | `198.0` |
| `v5b` | Fix `mySlow`/`othersSlow` loop + drop `stepInTurn` + per-head `H` | `100 KB` | `86.7%` | `92.5%` (`93.4%`) | `78.2%` (`90.6%` / `75.7%`) | `95.4%` | `86.5%` (`87.1%`) | `87.87%` | `86.01%` | `41.7%` (`S4 30.6%`) | `65.2%` | `11.8%` | `91.6%` | `125.5` |
| **`v6` (Shipped)** | **Multi-hop distances + 28 active Alpha 2 + 36 DAgger (38.8k soft states) + unbiased Trade/Fortify splice** | **`121.5 KB`** | **`88.6%`** | **`93.4%` (`94.1%`)** | **`78.9%` (`91.3%` / `75.5%`)** | **`95.2%`** | **`89.5%` (`90.2%`)** | **`89.12%`** | **`87.17%`** | **`58.3%`** (`S4 22.2%`) | **`59.8%`** | **`13.7%`** | **`91.0%`** | **`150.3`** |

### Key Diagnostic Discoveries That Drove Progress
1. **Soft-Logit Knowledge Distillation (`T=1.5, α=0.65`) vs Hard CE (`α=0`):** Extracting Alpha 2's full candidate logit distributions (`out.s`, `out.st`, `out.howAll`) outperformed hard-label behavioral cloning by `+0.80%` Micro agreement on identical data by resolving near-ties cleanly.
2. **Slow-Roll Positive-Feedback Loop Fix:** Summing `mySlow` and `othersSlow` into a single `recSlow` feature caused live games to loop up to the 120-step attack cap (`slow/g = 198`); separating `mySlowOnOw` / `othersSlowOnOw` and adding `mySlowTotal` to `STOP` fixed it and raised `SLOW` recall to `93.8%` (`0.19%` false slows).
3. **Surgical 4-Phase Swap Ablation (`Alpha 2` with 1 phase replaced by `Seer 6`, `N=18`):** Replacing Deploy (`77.8%`), Fortify (`77.8%`), or Attack (`72.2%`) individually stayed near Alpha 2 (`83.3%`), whereas a shared-width `H=96` Trade head overfit its small sample count (`61.1%`). Tailoring per-head hidden widths (`Trade=24, MoveIn=32, Deploy=64, Fortify=96, Slow=64, Attack=128`) fixed this cleanly.
4. **Multi-Hop Shortest-Path Features + Unbiased Prior Splice:** Adding `distOppCont`, `distMyCont`, `distKill`, and `distLead` pushed Fortify exact agreement from `86.5%` to **`89.5%`** (`90.2%` pair) and Deploy territory match to **`94.1%`**. Splicing the unbiased Expert Trade & Fortify heads onto the DAgger-trained Deploy/Attack/Move-In heads jumped live `3v3 vs Seer 4` from `47.2%` (`17–10`) to **`58.3%`** (`21–8`).

---

## Final Live Validation Suite (Embedded `js/seer6.js`, WC #8,035 Classic Fixed 6p)

| Matchup | Games | `Seer 6` Wins | Opponents / Stalemates | `R` | `zeroAtk%` | `cont%` | `maxSt%` | `atk/t` | `fort%` | Speed |
|---|---:|---:|---|---:|---:|---:|---:|---:|---:|---:|
| **`3× Seer 6` vs `3× Seer 4`** | 36 | **21 (58.3%)** | `Seer 4`: 8 (22.2%) \| Stale: 7 (19.4%) | 76.1 | 59.8% | 13.7% | 91.0% | 1.00 | 9.9% | `5.52 ms/t` |
| **`1× Seer 6` vs `5× Seer 4`** | 48 | **25 (52.1%)** | `5× Seer 4`: 21 (43.8% = 8.8%/seat) \| Stale: 2 | 54.6 | 43.4% | 16.8% | 85.0% | 1.66 | 15.3% | `8.55 ms/t` |
| **`3× Seer 6` vs `3× Alpha 2`** | 36 | **1 (2.8%)** | `Alpha 2`: **0 (0.0%)** \| Stale: 35 (97.2%) | 123.2 | 86.9% | 9.7% | 93.7% | 0.14 | 3.3% | `3.62 ms/t` |
| **`1× Seer 6` vs Seer 2–5 Lineup** | 48 | **22 (45.8%)** | `Seer 5`: 20.8% \| `Seer 2`: 10.4% \| `Seer 3`: 8.3% \| `Seer 4`: 6.3% \| `Seer 3 Dip`: 4.2% | 58.7 | 35.8% | 16.6% | 86.3% | 1.83 | 14.6% | `7.56 ms/t` |
| **`1× Seer 6` vs Classic Top-5** | 48 | **42 (87.5%)** | `AIParam`: 4.2% \| `Reaper`: 4.2% \| `D.A.D.`: 2.1% \| `Ultimate`: 2.1% | 20.5 | 2.7% | 34.4% | 64.4% | 4.10 | 36.1% | `6.52 ms/t` |

---

## Setup Codes to Watch Seer 6 Live
- `wc8035:seer6,seer6,seer6,alpha2,alpha2,alpha2` — 3× Seer 6 vs 3× Alpha 2 mirror test
- `wc8035:seer6,seer6,seer6,seer4,seer4,seer4` — 3× Seer 6 vs 3× Seer 4
- `wc8035:seer6,seer5,seer4,seer3,seer2,reaper` — Seer 6 vs the full Seer family
- `wc8035:you,seer6,alpha2,seer5,seer4,alpha1` — Play against Seer 6 alongside Alpha 1/2 and Seer 4/5
