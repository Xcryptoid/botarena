// BotArena built-in bots and the bot interface they all implement.
//
// THE BOT INTERFACE
// -----------------
// A bot is a plain object with an id, a display name and one function:
//
//   decideBid(state) -> integer bid | null (pass)
//
// `state` is everything the bot is allowed to see on this order:
//   state.order          { index, size, ceiling, cost }  (cost = 3 * size)
//   state.ownCapacity    capacity units left in this playing (starts at 24)
//   state.ordersLeft     orders remaining in this playing, including this one
//   state.ownScore       score so far in this playing
//   state.opponentScore  the other bot's score so far in this playing
//   state.seat           1 or 2 — Seat 1 wins equal bids (fixed priority)
//   state.playing        1 or 2 — the second playing swaps the seats
//   state.history        previous events of this playing, oldest first
//   state.random()       seeded pseudo-random float in [0, 1); deterministic
//                        for a given duel seed, bot, playing and seat
//
// A returned bid only counts when it is a whole number, strictly above cost
// (bid > 3 * size), at or below the ceiling, and the bot has enough capacity
// left for the order. The lowest valid bid wins and earns bid - cost.
//
// To add a bot: write an object like the ones below and add it to BUILT_IN_BOTS.
// Every built-in bot is deterministic — none of them calls unseeded randomness or
// reads the clock — so any duel involving them replays bit for bit.

/**
 * Clamp a wished-for bid into the legal window, or pass when no legal bid
 * exists. Legal means: whole number, above cost, at or below the ceiling,
 * and enough capacity for the order. Bots below think in "margin over cost"
 * and let this helper enforce the rules, so a bot can never bid illegally
 * by accident; it can only pass or bid legally.
 */
export function legalBidOrPass(state, wishedBid) {
  const { size, ceiling, cost } = state.order;
  if (state.ownCapacity < size) return null;
  const lowestLegal = cost + 1;
  if (lowestLegal > ceiling) return null;
  const bid = Math.round(wishedBid);
  if (bid < lowestLegal) return lowestLegal;
  if (bid > ceiling) return ceiling;
  return bid;
}

/** Margin a bid would earn if it wins: bid - cost. */
export function marginOfBid(state, bid) {
  return bid - state.order.cost;
}

/** How much of the ceiling headroom a bid uses, 0 (at cost) to 1 (at ceiling). */
export function headroomUsed(state, bid) {
  const span = state.order.ceiling - state.order.cost;
  if (span <= 0) return 1;
  return (bid - state.order.cost) / span;
}

/**
 * Sprint — bids keenest of the field to win volume: about 58% of the way
 * from cost to ceiling, on almost every order it can serve. It only refuses
 * bulky orders with poor profit per unit. It fills its 24 capacity units
 * faster than anyone, which is both its strength (early points) and its
 * weakness (nothing left for rich late orders).
 */
export function createSprintBot() {
  return {
    id: 'sprint',
    name: 'Sprint',
    version: 'v1',
    tagline: 'Bids keenest, wins volume, fills capacity fast.',
    color: '#22d3ee',
    decideBid(state) {
      const { size, ceiling, cost } = state.order;
      if (state.ownCapacity < size) return null;
      const headroom = ceiling - cost;
      if (headroom < 2) return null;
      if (size >= 4 && headroom / size < 1.4) return null;
      const margin = Math.max(2, Math.round(headroom * 0.58));
      return legalBidOrPass(state, cost + margin);
    },
  };
}

/**
 * Marge — bids for margin. It only wants orders where the ceiling leaves
 * real profit per unit, and prices at roughly 85% of the way to the ceiling.
 * It passes on thin orders (ceiling barely above cost) instead of spending
 * scarce capacity for a point or two, so it often ends a playing with
 * capacity unused but a healthy score per unit spent.
 */
export function createMargeBot() {
  return {
    id: 'marge',
    name: 'Marge',
    version: 'v1',
    tagline: 'Passes thin orders, prices near the ceiling.',
    color: '#fbbf24',
    decideBid(state) {
      const { size, ceiling, cost } = state.order;
      if (state.ownCapacity < size) return null;
      const headroom = ceiling - cost;
      if (headroom < 5 || headroom / size < 1.2) return null;
      const wished = cost + Math.max(4, Math.round(headroom * 0.85));
      return legalBidOrPass(state, wished);
    },
  };
}

/**
 * Taktik v1 — adapts to remaining capacity and orders left. It compares its
 * capacity per remaining order against the average order size (3): when
 * capacity is plentiful relative to the orders left it bids keener (lower)
 * to convert capacity into points before the playing ends; when capacity is
 * scarce it raises its margin and skips oversized orders. It does not look
 * at the score, which is exactly the weakness v2 fixes.
 */
export function createTaktikV1Bot() {
  return {
    id: 'taktik-v1',
    name: 'Taktik',
    version: 'v1',
    tagline: 'Adapts margin to capacity vs orders left.',
    color: '#a78bfa',
    decideBid(state) {
      const { size, ceiling, cost } = state.order;
      if (state.ownCapacity < size) return null;
      const headroom = ceiling - cost;
      if (headroom < 2) return null;
      if (headroom / size < 1.35 && state.ordersLeft > 8) return null;
      const capacityPerOrder = state.ownCapacity / Math.max(1, state.ordersLeft);
      let fraction;
      if (capacityPerOrder > 1.6) fraction = 0.6; // plenty: convert capacity, bid to win
      else if (capacityPerOrder > 1.0) fraction = 0.62;
      else if (capacityPerOrder > 0.6) fraction = 0.74;
      else {
        fraction = 0.88; // scarce capacity: only sell it dearly
        if (size >= 5) return null;
      }
      const margin = Math.max(2, Math.round(headroom * fraction));
      return legalBidOrPass(state, cost + margin);
    },
  };
}

/**
 * Taktik v2 — v1 plus score awareness and endgame play, a real behaviour
 * change the version-comparison screen can measure:
 *   - when trailing late (last 8 orders), it shaves its margin to chase wins;
 *   - when leading late, it raises its margin to protect the lead and let
 *     the opponent overpay for the remaining orders;
 *   - it stops wasting capacity on size-5 orders with thin headroom;
 *   - in the final 3 orders, unused capacity is worthless, so it bids the
 *     minimum legal price to convert whatever capacity remains.
 */
export function createTaktikV2Bot() {
  return {
    id: 'taktik-v2',
    name: 'Taktik',
    version: 'v2',
    tagline: 'Score-aware endgame: chase behind, protect ahead.',
    color: '#f472b6',
    decideBid(state) {
      const { size, ceiling, cost } = state.order;
      if (state.ownCapacity < size) return null;
      const headroom = ceiling - cost;
      if (headroom < 2) return null;
      if (size >= 5 && headroom < 6) return null;
      if (headroom / size < 1.45 && state.ordersLeft > 6) return null;
      if (state.ordersLeft <= 3) {
        return legalBidOrPass(state, cost + Math.max(1, Math.round(headroom * 0.3)));
      }
      const capacityPerOrder = state.ownCapacity / Math.max(1, state.ordersLeft);
      let fraction;
      if (capacityPerOrder > 1.6) fraction = 0.48;
      else if (capacityPerOrder > 1.0) fraction = 0.6;
      else if (capacityPerOrder > 0.6) fraction = 0.72;
      else fraction = 0.86;
      const scoreDiff = state.ownScore - state.opponentScore;
      if (state.ordersLeft <= 8 && scoreDiff < 0) fraction -= 0.14; // chase: bid keener
      if (state.ordersLeft <= 8 && scoreDiff > 10) fraction += 0.1; // protect the lead
      let margin = Math.max(2, Math.round(headroom * fraction));
      if (state.seat === 2 && margin > 2) margin -= 1; // seat 2 loses ties: shave to win outright
      return legalBidOrPass(state, cost + margin);
    },
  };
}

/**
 * Zufall-fix — seeded pseudo-random. "Zufall" is German for chance, "fix"
 * because the chance is fixed: it draws only from state.random, the seeded
 * stream the engine derives from the duel seed, so its bids look random but
 * replay identically forever. It rarely passes and bids a random fraction
 * of the way from cost to ceiling.
 */
export function createZufallFixBot() {
  return {
    id: 'zufall-fix',
    name: 'Zufall-fix',
    version: 'v1',
    tagline: 'Seeded pseudo-random bids — wild, but replayable.',
    color: '#34d399',
    decideBid(state) {
      const { size, ceiling, cost } = state.order;
      if (state.ownCapacity < size) return null;
      if (cost + 1 > ceiling) return null;
      const roll = state.random();
      if (roll < 0.05) return null;
      const span = ceiling - cost;
      const margin = Math.max(1, Math.round(span * (0.42 + state.random() * 0.4)));
      return legalBidOrPass(state, cost + margin);
    },
  };
}

/**
 * Sparsam — the saver. It refuses any order whose best possible margin per
 * capacity unit is poor, and prices high when it does bid. Included so the
 * round-robin league has a sixth, very different temperament; it often
 * finishes with capacity to spare.
 */
export function createSparsamBot() {
  return {
    id: 'sparsam',
    name: 'Sparsam',
    version: 'v1',
    tagline: 'Only sells capacity at a premium per unit.',
    color: '#94a3b8',
    decideBid(state) {
      const { size, ceiling, cost } = state.order;
      if (state.ownCapacity < size) return null;
      const headroom = ceiling - cost;
      if (headroom / size < 3.4) return null;
      const wished = ceiling - 4;
      return legalBidOrPass(state, wished);
    },
  };
}

/** Every bot shipped with the app, in league order. */
export const BUILT_IN_BOTS = [
  createSprintBot(),
  createMargeBot(),
  createTaktikV1Bot(),
  createTaktikV2Bot(),
  createZufallFixBot(),
  createSparsamBot(),
];

/** Look a built-in bot up by id; returns null when the id is unknown. */
export function findBotById(botId) {
  return BUILT_IN_BOTS.find((bot) => bot.id === botId) ?? null;
}

/** Display label with version, e.g. "Taktik v2". */
export function botLabel(bot) {
  return bot.version ? `${bot.name} ${bot.version}` : bot.name;
}

/**
 * A minimal example bot, shown on the Developer screen. It bids cost + 2
 * whenever that is legal and passes otherwise. Copy this shape to write
 * your own: decideBid(state) returns an integer bid or null.
 */
export const EXAMPLE_BOT_SOURCE = [
  'export const myBot = {',
  "  id: 'my-bot',",
  "  name: 'My Bot',",
  "  version: 'v1',",
  '  decideBid(state) {',
  '    const { size, ceiling, cost } = state.order;',
  '    if (state.ownCapacity < size) return null; // pass: no room',
  '    const bid = cost + 2;                      // margin of 2',
  '    if (bid > ceiling) return null;            // pass: too dear',
  '    return bid;                                // integer bid',
  '  },',
  '};',
].join('\n');
