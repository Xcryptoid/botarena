# BotArena — a replayable duel arena for autonomous bots

[![Competition](https://make.fun/badge/competition/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b)](https://make.fun/bounty/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b)
[![Rank](https://make.fun/badge/rank/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b/botarena)](https://make.fun/bounty/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b)
[![Reward](https://make.fun/badge/reward/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b/botarena)](https://make.fun/bounty/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b)

Two autonomous bot strategies duel over sealed-bid delivery orders. Watch a
duel live, replay a loss order by order from its seed, run a round-robin
league of the built-in bots, and compare two versions of your own bot on
identical opponents and seeds to see exactly which orders changed hands.

Everything is deterministic: the same seed and the same two bots always
produce exactly the same duel log, identified by a short log hash shown large
on the arena and replay screens. No network requests, no build step, no
external fonts or scripts, no accounts, no money — plain static files.

## How to open the app

The app is the `game/` folder (`game/index.html` at its root). ES modules do
not load from `file://` in Chrome, so serve the folder with any static HTTP
server:

```sh
node serve.ts            # serves game/ on http://localhost:8080
# or: python3 -m http.server --directory game 8080
```

Then open <http://localhost:8080>. Deep links render exact deterministic
states, e.g. `?shot=arena&seed=100770&step=17` (live duel at order 17),
`?shot=replay&seed=100770&step=12`, `?shot=leaderboard`, `?shot=compare`.
Optional `a=` / `b=` parameters pick bots by id.

To hand the entry in (copies `game/` + `screenshots/` and writes
`dossier.json` with the vendored make.fun library):

```sh
mkdir -p /tmp/botarena-out
MAKEFUN_OUTPUT_DIR=/tmp/botarena-out node main.ts
```

## The five screens

1. **Arena / live duel** — choose bot A, bot B and a seed; play, pause, step
   forward and back through all 60 orders (30 orders × 2 playings, seats
   swapped). Both bids, the winner, capacity left, running score, the order
   track, the seed and the duel-log hash are always visible.
2. **Replay** — open any finished duel from its seed (and the two bots) and
   step through every order. Each step explains why the order was won or
   lost: *lower bid*, *tie → Seat 1 priority*, *invalid: at/below cost*,
   *invalid: above ceiling*, *passed*, or *no valid bid — order goes to
   nobody*. Seed and log hash are set in very large type.
3. **Leaderboard** — round-robin of all built-in bots: every pair in both
   seat orders over 12 fixed seeds, with wins/draws/losses, league points
   (3 per win, 1 per draw, 0 per loss) and average score.
4. **Version comparison** — bot version X vs version Y (default: Taktik v1
   vs Taktik v2) against the same three opponents on the same eight seeds.
   Shows the score difference per opponent and lists the individual orders
   where the result changed, biggest swings first.
5. **Developer** — the bot interface (below), plus JSON export and import of
   a full duel log: copy, download, paste or upload. Import validates every
   bid, capacity step and score before replaying the log.

## Rules (exactly as implemented)

- A duel is exactly **30 delivery orders**, generated deterministically from
  a seed. Each order needs **1–5 capacity units** and has a **price ceiling
  of 8–28 points**.
- Each bot starts **each playing** with **24 capacity units**.
- On every order both bots see the order size, the ceiling and their own
  remaining capacity. Each submits one **hidden integer bid**, or passes.
- A bid is valid only if it is **strictly above cost** (3 points per capacity
  unit, so `bid > 3 × size`), **not above the ceiling**, and the bot has
  **enough capacity left**.
- The **lowest valid bid wins**. Equal valid bids go to **Seat 1** (the fixed
  seat priority, shown in the UI). The winner spends the capacity and earns
  `bid − cost`.
- An order with **no valid bid goes to nobody** (for example size 5 with
  ceiling 8: cost 15, so no bid can be both above cost and within ceiling).
- The same 30 orders are played **twice with the seats swapped**, each
  playing starting fresh at 24 capacity. The higher total score wins the
  duel; equal totals are a **draw**.

## Built-in bots

All deterministic; none calls `Math.random` or reads the clock.

| Bot | Behaviour |
| --- | --- |
| **Sprint v1** | Bids keenest of the field (~58% of the way from cost to ceiling) to win volume; fills its capacity fast. |
| **Marge v1** | Bids for margin near the ceiling; passes thin orders instead of spending capacity cheaply. |
| **Taktik v1** | Adapts its margin to remaining capacity vs orders left; skips oversized orders when capacity is scarce. |
| **Taktik v2** | v1 plus score-aware endgame: chases when trailing late, protects a lead, converts leftover capacity in the final orders. |
| **Zufall-fix v1** | Seeded pseudo-random bids from the duel seed — wild, but perfectly replayable. |
| **Sparsam v1** | Only sells capacity at a premium per unit; often finishes with capacity to spare. |

## The bot interface

A bot is a JavaScript object with an `id`, a `name`, an optional `version`,
and one function:

```js
export const myBot = {
  id: 'my-bot',
  name: 'My Bot',
  version: 'v1',
  decideBid(state) {
    const { size, ceiling, cost } = state.order;
    if (state.ownCapacity < size) return null; // pass: no room
    const bid = cost + 2;                      // margin of 2
    if (bid > ceiling) return null;            // pass: too dear
    return bid;                                // integer bid
  },
};
```

`decideBid(state)` returns an **integer bid** or **`null` to pass**.
`state` is everything the bot may see on this order:

| Field | Meaning |
| --- | --- |
| `state.order` | `{ index, size, ceiling, cost }` — size 1–5, ceiling 8–28, cost = 3 × size |
| `state.ownCapacity` | your capacity left in this playing (starts at 24) |
| `state.ordersLeft` | orders remaining in this playing, including this one |
| `state.ownScore` / `state.opponentScore` | running scores in this playing |
| `state.seat` | 1 or 2 — Seat 1 wins equal bids |
| `state.playing` | 1 or 2 — the second playing swaps the seats |
| `state.history` | previous events of this playing, oldest first |
| `state.random()` | seeded PRNG in [0, 1), deterministic per duel seed, bot, playing and seat |

A bot that throws or returns a non-number is recorded as passing; a bid that
breaks the rules (at/below cost, above ceiling, not enough capacity) is
recorded as invalid with its reason, and cannot win.

### How to add a bot

1. Write your bot object in `game/src/bots.js` (copy the shape above; the
   `legalBidOrPass(state, wishedBid)` helper clamps a wished-for bid into
   the legal window or passes when no legal bid exists).
2. Add it to the `BUILT_IN_BOTS` array at the bottom of that file.
3. Reload: your bot appears in every picker, joins the round-robin league,
   and can be version-compared. Keep it deterministic — use `state.random()`
   instead of `Math.random()` — so its duels replay exactly.

## Duel log JSON

Export (Developer screen) produces the complete log: seed, both bots, the 30
orders, both playings with every bid and its validation, totals, winner, and
the embedded `logHash`. Import accepts that JSON by paste or file upload,
re-validates the shape, every bid and every score against the engine rules,
checks the embedded hash, and then opens the duel in the replay screen.

## Source layout

```
game/index.html          the five screens (markup only)
game/style.css           dark arena theme, big type for small screenshots
game/src/duel-engine.js  runDuel / validateBid / generateOrders / invariants
game/src/bots.js         decideBid bot interface + the six built-in bots
game/src/duel-log.js     hashDuelLog / exportDuelLogJson / importDuelLogJson
game/src/leaderboard.js  runRoundRobin / compareBotVersions / diffDuelOrders
game/src/app.js          screen rendering, playback, deep links, self-check
main.ts                  hands in game/ + screenshots/ + dossier.json
serve.ts                 local static server for game/
vendor/makefun-game.ts   make.fun dossier library (byte-identical to the kit)
screenshots/             1-arena, 2-replay, 3-leaderboard, 4-compare (1280×800)
shots.json               which query string each screenshot was captured from
```

## License

MIT — see `LICENSE`. No third-party libraries are used; the only vendored
file is make.fun's own `makefun-game.ts` dossier library, copied unchanged
from the competition kit as required.
