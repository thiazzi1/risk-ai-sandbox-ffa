# Risk FFA World Championship — Maps & Settings Reference

Source: [Friends of Risk](https://friendsofrisk.com) (`eventmanager/210`, `eventmanager/158`, `eventmanager/138`, `eventmanager/77`) and the official [FFA RISK Tournament Rules](https://docs.google.com/document/d/1QPBWKbUjg9t0mUaeWx6EMVf3t7lvolZoOpholYTvRTU/edit?usp=sharing).
Compiled on 2026-12-31 for benchmarking and testing FFA Risk AI bots.

---

## Recent Champions (2025–2026)

| Season | Event ID | Dates | Players | Champion | Finalists |
|---|---|---|---:|---|---|
| **Season 2, 2026** | [`210`](https://friendsofrisk.com/eventmanager/210/) | 21 Sep – 20 Dec 2026 | 684 | **Hayden** | TonoX, General Phung, Stevie Boomer, Monkeyblaster, Trunk |
| **Season 1, 2026** | [`158`](https://friendsofrisk.com/eventmanager/158) | 2 Mar – 24 May 2026 | 861 | **Braydomite** | Oldie, Xykron, RobertoLoz, NubTwoPointOh, XCdude96 |
| **Season 2, 2025** | [`138`](https://friendsofrisk.com/eventmanager/138) | 15 Sep – 14 Dec 2025 | 878 | **Xykron** | Myketh, nise, Fabien Armada 31, cmonster, TheOfficialTanner |
| **Season 1, 2025** | [`77`](https://friendsofrisk.com/eventmanager/77) | 17 Feb – 11 May 2025 | 488 | **IamMomba** | nise, Stevie Boomer, cmonster, NubTwoPointOh, Chaos |

*(Friends of Risk also runs separate specialist world championships such as Classic World Championship, Caps World Championship, 70% World Championship, and Zombies World Championship.)*

---

## Constants Across All 2026 FFA WC Games

Every setting card across both 2026 seasons uses:
- **Dice rolls:** `Balanced Blitz`
- **Turn timer:** `Regular` (60 sec or 90 sec)
- **AI Difficulty:** `Expert` (for any fill-in / disconnected bot)
- **Bots:** `None` (up to 2 bots only if a live lobby lacks humans; min 4 humans)
- **Voice chat:** `No voice chat`
- **Game access:** Friends Mode (unranked private lobby)
- **Player count:** 6-player FFA in standard rounds and Finals; Round 8 plays 6-player → 5-player → 4-player games; Rounds 9–12 (double-elimination Brackets 1 & 2) use 6-player and 5-player games.

**Placement & Bounty Scoring (Rounds 1–7):**
- Placements: 1st = 12, 2nd = 10, 3rd = 8, 4th = 6, 5th = 4, 6th = 2 pts.
- Alternative win conditions (Caps / 70%): surviving non-winners split the remaining placement points evenly.
- Bounties: extra points for eliminations (winning forfeits unclaimed bounties; zombie eliminations give no bounty).
- Zombie infection bonus: +2 pts if infected before Round 5 and you do not win 1st place.

---

## Season 2, 2026 (`eventmanager/210`) — All Maps & Settings

### Bracket 1 (Winner Bracket + Points Rounds)

| Round | Game | FoR ID | Map | Game Type | Blizzards | Fog | Portals | Placement | Cards | Start Troops | Timer | Alliances | Bot-Out AI | Sandbox ID | Special Rule |
|---|---|---:|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Qualifiers | 1 | `#8,035` | Classic | World Domination | Off | Off | Off | Auto | Fixed | Default | 60s | On | Automated | — | — |
| Round 1 | 1 | `#8,035` | Classic | World Domination | Off | Off | Off | Auto | Fixed | Default | 60s | On | Automated | — | — |
| Round 2 | 1 | `#9,325` | Europe Advanced | Capitals Conquest | On | On | Off | Auto | Exponential | Default | 90s | Off | Automated | — | — |
| Round 3 | 1 | `#13,904` | Central America | World Domination | Off | Off | Unstable | Auto | Progressive | Default | 90s | On | Automated | — | — |
| Round 4 | 1 | `#14,088` | Overworld | Zombie Apocalypse | Off | Off | Unstable | Auto | Progressive | Default | 90s | On | Automated | — | Infection points (See rules) |
| Round 5 | 1 | `#14,101` | Port Royal | Capitals Conquest | On | On | Off | Auto | Exponential | Default | 90s | Off | Automated | — | — |
| Round 6 | 1 | `#14,096` | Cursed Hand Caves | World Domination | Off | Off | Stable | Auto | Fixed | Dynamic | 90s | On | Automated | — | — |
| Round 7 | 1 | `#14,094` | Las Vegas Nevada | World Domination | Off | Off | Unstable | Auto | Progressive | Default | 90s | On | Automated | — | — |
| Round 8 | 1 | `#14,178` | Mont Saint-Michel | Capitals Conquest | On | Off | Off | Auto | Exponential | Default | 90s | Off | Automated | — | Stalemate: 90% (72 territories) on turn 21 |
| Round 8 | 2 | `#14,145` | Blackbeards Wrath | 70% (31 territories) | Off | Off | Unstable | Auto | Progressive | Default | 60s | On | Automated | — | Stalemate: T21=29, T26=27, T31=25 |
| Round 8 | 3 | `#14,143` | United States | 70% (28 territories) | On | Off | Unstable | Auto | Fixed | Default | 60s | On | Automated | — | Stalemate: T21=26, T26=24, T31=22 |
| Round 9 | 1 | `#14,142` | Canada Advanced | 70% (64 territories) | Off | Off | Unstable | Auto | Fixed | Default | 90s | On | Automated | — | Stalemate: T21=60, T26=55, T31=51, T36=46 |
| Round 9 | 2 | `#14,030` | 28 Turns Later | Zombie Apocalypse | Off | On | Unstable | Auto | Progressive | Default | 60s | Off | Automated | — | Stalemate: First to kill |
| Round 10 | 1 | `#14,086` | Turkey | World Domination | Off | On | Unstable | Auto | Progressive | Default | 90s | Off | Automated | — | Stalemate: First to Kill |
| Round 10 | 2 | `#14,102` | US South | 70% (38 territories) | Off | Off | Unstable | Auto | Fixed | Default | 60s | On | Automated | — | Stalemate: T21=36, T26=33, T31=30 |
| Round 11 | 1 | `#14,207` | Operation A.D.A.M. | 70% (37 territories) | Off | Off | Unstable | Auto | Progressive | Default | 90s | On | Automated | — | Stalemate: T21=34, T26=32, T31=29 |
| Round 11 | 2 | `#14,211` | Ottoman Empire Advanced | World Domination | On | Off | Unstable | **Semi-auto** | Exponential | Dynamic | 90s | Off | Automated | `4P2FQ11` | Stalemate: First to kill |
| **Finals** | 1 | `#14,225` | **Deutschland!** | World Domination | Off | Off | Unstable | Auto | Progressive | Default | 60s | On | **Neutral** | `R6K0UKK` | Stalemate: First to kill |

### Bracket 2 (Loser Bracket)

Rounds 10 and 11 reuse the exact same settings as Bracket 1; Round 12 decides the 4 Loser Bracket finalists who join Bracket 1's 2 finalists in the 6-player Final.

| Round | Game | FoR ID | Map | Game Type | Blizzards | Fog | Portals | Placement | Cards | Start Troops | Timer | Alliances | Bot-Out AI | Sandbox ID | Special Rule |
|---|---|---:|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Round 10 | 1–2 | `#14,086`, `#14,102` | Turkey / US South | *(same as Bracket 1 R10)* | — | — | — | — | — | — | — | — | — | — | — |
| Round 11 | 1–2 | `#14,207`, `#14,211` | Operation A.D.A.M. / Ottoman Empire Adv. | *(same as Bracket 1 R11)* | — | — | — | — | — | — | — | — | — | — | — |
| Round 12 | 1 | `#14,147` | US Midwest | World Domination | On | On | Unstable | Auto | Progressive | Default | 90s | Off | Automated | `VHWR1GG` | Stalemate: First to kill |
| Round 12 | 2 | `#14,190` | Brazil Advanced | Zombie Apocalypse | Off | On | Unstable | Auto | Progressive | Default | 90s | Off | Automated | — | CANNOT HOLD A BONUS! Stalemate: First to kill. |

---

## Season 1, 2026 (`eventmanager/158`) — All Maps & Settings

| Round | Game | FoR ID | Map | Game Type | Blizzards | Fog | Portals | Placement | Cards | Start Troops | Timer | Alliances | Bot-Out AI | Sandbox ID | Special Rule |
|---|---|---:|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Qualifier | 1 | `#8,035` | Classic | World Domination | Off | Off | Off | Auto | Fixed | Default | 60s | On | Automated | — | — |
| Round 1 | 1 | `#8,035` | Classic | World Domination | Off | Off | Off | Auto | Fixed | Default | 60s | On | Automated | — | — |
| Round 2 | 1 | `#8,846` | Battle of Waterloo | Capitals Conquest | On | On | Off | Auto | Exponential | Default | 90s | Off | Automated | — | — |
| Round 3 | 1 | `#10,025` | Drained Great Lakes | World Domination | Off | Off | Unstable | Auto | Progressive | Default | 90s | Off | Automated | — | — |
| Round 4 | 1 | `#9,980` | Earth 2209 A.D. | Capitals Conquest | On | On | Off | Auto | Exponential | Dynamic | 90s | Off | Automated | — | — |
| Round 5 | 1 | `#10,637` | Reverse World | 70% (47 territories) | Off | Off | Off | Auto | Progressive | Default | 90s | Off | Automated | — | — |
| Round 6 | 1 | `#10,636` | State of Emergency | Zombie Apocalypse | On | On | Unstable | Auto | Exponential | Default | 90s | Off | Automated | — | — |
| Round 7 | 1 | `#10,638` | Pangea | World Domination | Off | On | Unstable | Auto | Progressive | Default | 90s | Off | Automated | — | — |
| Round 8 | 1 | `#8,091` | Turkey | World Domination | On | Off | Unstable | Auto | Progressive | Default | 90s | Off | Automated | — | — |
| Round 8 | 2 | `#9,003` | Greece | 70% (45 territories) | Off | Off | Unstable | Auto | Fixed | Default | 90s | On | Automated | — | — |
| Round 8 | 3 | `#13,049` | Jules Vernes Mysterious Island | 70% (30 territories) | Off | Off | Unstable | Auto | Fixed | Default | 60s | On | Automated | — | — |
| Round 9 | 1 | `#13,036` | Las Vegas Nevada | World Domination | Off | On | Unstable | Auto | Progressive | Default | 90s | Off | Automated | `NPDTKWW` | — |
| Round 9 | 2 | `#13,100` | US West | 70% (36 territories) | On | Off | Unstable | Auto | Progressive | Default | 90s | On | Automated | — | Cannot hold a bonus. |
| Round 9 | 3 | `#13,053` | Arrakis | 70% (26 territories) | Off | Off | Unstable | Auto | Fixed | Default | 60s | On | Automated | — | — |
| Round 10 | 1 | `#13,037` | City of the Dead | World Domination | On | Off | Unstable | Auto | Progressive | Default | 90s | Off | Automated | `PC8S055` | — |
| Round 10 | 2 | `#13,102` | Deutschland! | Zombie Apocalypse | Off | On | Unstable | Auto | Progressive | Default | 90s | Off | Automated | `NAZUKWW` | Huge zombies restart rule. |
| Round 10 | 3 | `#13,046` | Boston | 70% (28 territories) | On | Off | Unstable | Auto | Fixed | Default | 60s | On | Automated | `3JCETFF` | — |
| Round 11 | 1 | `#13,038` | The Younger Scrolls | World Domination | On | On | Unstable | Auto | Progressive | Default | 90s | Off | Automated | `5T66MDD` | — |
| Round 11 | 2 | `#13,044` | Crown Of Skies | 70% (35 territories) | On | Off | Unstable | Auto | Progressive | Default | 90s | On | Automated | `GUWRVTT` | — |
| Round 11 | 3 | `#13,105` | Battle of Lubeck | 70% (28 territories) | On | Off | Unstable | Auto | Fixed | Default | 60s | On | Automated | `B81T5SS` | — |
| **Finals** | 1 | `#13,039` | **United States Advanced** | World Domination | On | Off | Unstable | Auto | Progressive | Default | 90s | Off | Automated | `BX1T5SS` | — |

---

## Notable Patterns & Mechanics to Support in FFA Bot Testing

If we want our FFA sandbox/benchmark suite to mirror the real FFA World Championship, these are the core settings and rules that show up across both 2026 seasons:

1. **Game modes:**
   - **World Domination** (most common)
   - **70% Domination** (heavily used in Winner-Advance rounds, often with diminishing threshold from Turn 21: 65% → T26: 60% → T31: 55% → T36: 50%)
   - **Capitals Conquest** (paired with **Exponential** cards, Blizzards On, Portals Off, 90s timer)
   - **Zombie Apocalypse** (paired with Progressive or Exponential cards, Unstable Portals, and optional modifiers like Infection Points, Huge Zombies Restart, or Cannot Hold a Bonus)
2. **Card bonus modes:** `Fixed`, `Progressive`, and `Exponential` (Exponential is standard for Caps in 2026; Progressive dominates WD/Zombies; Fixed appears often in 70% and Qualifiers/Round 1).
3. **Portals:** `Unstable` appears in the vast majority of non-Caps games (with `Stable` on Cursed Hand Caves and `Off` on Classic, Reverse World, and all Caps games).
4. **Fog of War & Alliances:** Consistently paired — Fog games always have **Alliances Off**, while non-Fog 70% and classic/WD games frequently have **Alliances On**.
5. **Placement & Start troops:** Almost always `Auto` / `Default`, with occasional `Semi-auto` (Ottoman Empire Adv.) and `Dynamic` start troops (Cursed Hand Caves, Ottoman Empire Adv., Earth 2209 A.D.).
6. **Bot-out AI:** `Automated` in almost every game, `Neutral` in the Season 2 2026 Finals (`Deutschland!`).
7. **Stalemate / Modifier rules (Rounds 6+ / 8+):**
   - **First to Kill (FTK):** from Turn 21, first elimination wins immediately (WD & Zombies).
   - **Diminishing 70%:** threshold drops 5% every 5 turns starting Turn 21.
   - **90% Capital stalemate:** e.g., Mont Saint-Michel (72 territories on Turn 21).
   - **Progressive Caps stalemate (Points rounds):** 70% Domination activates on Turn 31.
   - **Cannot Hold a Bonus:** receiving bonus troops at turn start before the first kill = automatic loss (spawn with bonus on Turn 1 = restart).
   - **70% Reset Rule:** exceeding 50% of the map in one turn without hitting 70% triggers a reset without that player.
   - **Huge Zombies Restart:** ≤10 troops left after Zombies' Turn 1 attacks = optional mandatory restart.

---

## Overlap With Existing Sandbox Maps

Out of the maps currently in `maps.json`:
- **Jules Verne (`maps/mi.json`)** — played directly in **Season 1, 2026 Round 8 Game 3** (`Jules Vernes Mysterious Island`, 70% Domination, 30 territories, Unstable Portals, Fixed cards, 60s, Alliances On).
- **Brazil (`maps/br.json`)** — Season 2, 2026 used *Brazil Advanced* (a different, larger map variant).
- **Classic** (`#8,035`, Qualifiers & Round 1 every season) is the standard 42-territory Risk map (distinct from the smaller `Simple World` `maps/sw.json`).
