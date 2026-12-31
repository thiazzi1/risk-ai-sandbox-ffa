# Risk AI Sandbox (FFA)

A standalone browser Risk sandbox for playing, watching, and testing **2–6 player Free-For-All (FFA)** Risk AI bots. Built from [`risk-ai-sandbox`](https://github.com/thiazzi1/risk-ai-sandbox) with separate browser preferences, battle logs, and battle diary (`sandboxPrefsFfa1` / `seer-risk-ffa-db` / `seerDiaryFfa1`) so FFA and 1v1 never mix.

**Play live:** https://thiazzi1.github.io/risk-ai-sandbox-ffa/

## Default Tournament Preset — WC S1 2026 Jules Verne (`#13,049`)
Matches Friends of Risk **Risk FFA World Championship Season 1 2026, Round 8 Game 3** (see [`docs/FFA_WORLD_CHAMPIONSHIP_SETTINGS.md`](docs/FFA_WORLD_CHAMPIONSHIP_SETTINGS.md)):
- **Map:** Jules Verne (`mi`, 42 territories)
- **Players:** 6 players (20 starting troops each; Round 1 turn-order bonus `+0/+0/+0/+1/+2/+3`)
- **Game mode:** 70% Domination (`30` territories to win; also supports World Domination and Capital Conquest)
- **Card bonus:** Fixed (`4 / 6 / 8 / 10` + `+2` owned territory bonus + mandatory mid-turn elimination trades at 5+ cards; also supports Progressive and Exponential)
- **Portals:** Unstable (`5` non-adjacent portals on 42-territory maps; Open on odd rounds, shifted & Closed preview on even rounds; also supports Stable and Off)
- **Placement:** Auto (also supports Semi-auto and Manual)
- **Blizzards:** Off (optional On)
- **Alliances:** On (optional Off)
- **Turn timer:** 60 seconds (Regular; also 90s / Off)
- **Dice rolls:** Balanced Blitz
- **Who’s playing (per-seat roster):** Assign `You` or any registered FFA bot (`Basic FFA Bot`, plus additional bots via `FFA.registerBot` / `bots.json`) independently to each of the 2–6 color slots (Blue–Orange), with one-click **You + bots** / **All bots (watch)** presets and **Random** or **Fixed (Blue first)** turn order.

## Running Tests Locally
Run unit tests and 60 full 6-player simulated games on Jules Verne (`#13,049`):
```bash
node tools/test_ffa.js
```

All FFA games against bots, replays, and move logs are stored locally in each player's browser (`IndexedDB` + `localStorage`) and can be exported via **Menu → Battle diary → Export JSON**.

## Online 1v1
Hidden for now: set `SHOW_ONLINE` to `true` in `js/ui.js` to bring the button back.

**Online** on the first screen lists the games that are open now. Join one, or open your own (map, mode, first move, territory selection, blizzards, timer) and wait for somebody to join. It works like the online duels in Make No Treaty: the free public [PeerJS](https://peerjs.com) service introduces the two devices, which then talk to each other directly, so each can see the other's internet address. There is no server of our own.
- Everybody sees themselves as blue. The player to move plays on their own device; the other one sees each move as it is made. The opening placement is done by both at once and shown when both have confirmed.
- Undo reaches only what the other player hasn't seen yet. There is no pause.
- After a dropped connection or a reloaded page the game carries on by itself. If the page was closed, **Online** offers to rejoin (for three hours).
- Online games are not kept in the battle diary. The battle log and the replay work as usual.

The code is `js/online.js`, with a few hooks in `js/ui.js` marked by `online()`. `vendor/peerjs.min.js` (MIT licence) is only loaded when somebody taps Online. **After changing what the two devices send each other, raise `V` at the top of `js/online.js`:** old and new pages then keep separate lists, and an old page is told to reload. To test on one computer, run a [PeerServer](https://github.com/peers/peerjs-server) and set `window.NETOPT` (for example `{host:'127.0.0.1',port:9000,path:'/'}`) before tapping Online.

## Running Locally
No build step or external dependencies required:

```bash
python3 server.py 8000
# Open http://localhost:8000/index.html
```

## Extending the Sandbox
- **UI tweaks:** Edit `index.html`, `styles.css`, or `js/ui.js` and refresh.
- **After changing any CSS or JS file:** change the `?v=` number on every link in `index.html` (all the same). GitHub Pages lets browsers keep files for 10 minutes, and without a new number a phone can end up with the new page and the old script, or the reverse.
- **Adding a bot:** `noEval: true` in `bots.json` hides the on-screen evaluation for it.
- **Adding a new trained neural network:** Convert a checkpoint JSON to Float16 weights and register it in `bots.json` in one command:
  ```bash
  python3 tools/to_browser.py <checkpoint.json> <key> "<Display Name>" <map> [--c1] [--fp32] --add
  ```
- **Adding a new map:** Add `maps/<id>.json` (following `maps/br.json`) and register it in `maps.json`.
