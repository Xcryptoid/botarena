// BotArena duel engine: the sealed-bid delivery-order rules, exactly as briefed.
//
// A duel is 30 delivery orders generated deterministically from a seed. Each
// order needs 1-5 capacity units and pays at most 8-28 points (its ceiling).
// Each bot starts each playing with 24 capacity units. On every order both
// bots see the order size, the ceiling and their own remaining capacity, and
// each submits one hidden integer bid or passes (null).
//
// A bid is valid only when it is strictly above cost (3 points per capacity
// unit, so bid > 3 * size), not above the ceiling, and the bot still has
// enough capacity for the order. The lowest valid bid wins; equal valid bids
// go to Seat 1 (the fixed seat priority, shown in the UI). The winner spends
// the capacity and earns bid - cost. An order with no valid bid goes to
// nobody. The same 30 orders are then played a second time with the seats
// swapped, each bot starting again at 24 capacity. The higher total score
// across both playings wins the duel; equal totals are a draw.
//
// This module is pure: no DOM, no network, no unseeded randomness, no clock. The same
// seed and the same two bots always produce exactly the same duel log.

export const ORDERS_PER_DUEL = 30;
export const START_CAPACITY = 24;
export const COST_PER_UNIT = 3;
export const MIN_ORDER_SIZE = 1;
export const MAX_ORDER_SIZE = 5;
export const MIN_CEILING = 8;
export const MAX_CEILING = 28;
export const TIE_PRIORITY_SEAT = 1;

/**
 * Hash any seed (number or string) to a uint32. FNV-1a over the string form,
 * finished with a xorshift multiply so nearby seeds ("7", "8") diverge fast.
 */
export function hashSeedToUint32(seed) {
  const text = String(seed);
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  hash ^= hash >>> 16;
  hash = Math.imul(hash, 0x7feb352d);
  hash ^= hash >>> 15;
  hash = Math.imul(hash, 0x846ca68b);
  hash ^= hash >>> 16;
  return hash >>> 0;
}

/**
 * mulberry32: a tiny deterministic PRNG. Returns a function producing floats
 * in [0, 1). This is the only source of pseudo-randomness in BotArena, and it
 * is always seeded from the duel seed, never from the clock or unseeded randomness.
 */
export function createSeededRandom(seed) {
  let state = hashSeedToUint32(seed);
  return function nextSeededRandom() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Integer in [min, max] inclusive, drawn from a seeded random function. */
export function randomIntBetween(nextRandom, min, max) {
  return min + Math.floor(nextRandom() * (max - min + 1));
}

/**
 * Generate the 30 delivery orders for a seed. Deterministic: the same seed
 * always yields the same sequence, which is what makes a replay possible.
 * Each order is { index, size, ceiling, cost } with size 1-5, ceiling 8-28
 * and cost = 3 * size. Some orders cannot be won at all (for example size 5
 * with ceiling 8: cost is 15, so no bid can be both above cost and at or
 * below the ceiling); those orders go to nobody, by design.
 */
export function generateOrders(seed) {
  const nextRandom = createSeededRandom(`botarena:orders:${seed}`);
  const orders = [];
  for (let index = 0; index < ORDERS_PER_DUEL; index += 1) {
    const size = randomIntBetween(nextRandom, MIN_ORDER_SIZE, MAX_ORDER_SIZE);
    const ceiling = randomIntBetween(nextRandom, MIN_CEILING, MAX_CEILING);
    orders.push({ index, size, ceiling, cost: COST_PER_UNIT * size });
  }
  return orders;
}

/**
 * Validate one submitted bid against one order and one bot's capacity.
 * Returns { valid, reason, label } where reason is a stable machine code:
 *   'ok'                  bid may win
 *   'passed'              bot returned null / undefined
 *   'not-an-integer'      bid was not a whole number
 *   'at-or-below-cost'    bid <= 3 * size (must be strictly above cost)
 *   'above-ceiling'       bid > ceiling
 *   'not-enough-capacity' capacity left is smaller than the order size
 * The label is the human sentence the replay screen shows verbatim.
 */
export function validateBid(bid, order, capacityLeft) {
  if (bid === null || bid === undefined) {
    return { valid: false, reason: 'passed', label: 'passed' };
  }
  if (typeof bid !== 'number' || !Number.isInteger(bid)) {
    return { valid: false, reason: 'not-an-integer', label: 'invalid: not a whole number' };
  }
  if (capacityLeft < order.size) {
    return {
      valid: false,
      reason: 'not-enough-capacity',
      label: `invalid: needs ${order.size} capacity, only ${capacityLeft} left`,
    };
  }
  if (bid <= order.cost) {
    return {
      valid: false,
      reason: 'at-or-below-cost',
      label: `invalid: at/below cost (bid ${bid} <= cost ${order.cost})`,
    };
  }
  if (bid > order.ceiling) {
    return {
      valid: false,
      reason: 'above-ceiling',
      label: `invalid: above ceiling (bid ${bid} > ceiling ${order.ceiling})`,
    };
  }
  return { valid: true, reason: 'ok', label: 'valid bid' };
}

/**
 * Decide who wins one order from the two seat bids and their validations.
 * Lowest valid bid wins; equal valid bids go to Seat 1 (fixed priority).
 * Returns { winnerSeat, outcome, explanation } with winnerSeat 1, 2 or null.
 */
export function decideOrderWinner(order, seat1, seat2) {
  const one = seat1.validation;
  const two = seat2.validation;
  if (!one.valid && !two.valid) {
    return {
      winnerSeat: null,
      outcome: 'no-valid-bid',
      explanation: `No valid bid — order goes to nobody. Seat 1 ${one.label}; Seat 2 ${two.label}.`,
    };
  }
  if (one.valid && !two.valid) {
    return {
      winnerSeat: 1,
      outcome: 'only-valid-bid',
      explanation: `Seat 1 wins with the only valid bid (${seat1.bid}). Seat 2 ${two.label}.`,
    };
  }
  if (!one.valid && two.valid) {
    return {
      winnerSeat: 2,
      outcome: 'only-valid-bid',
      explanation: `Seat 2 wins with the only valid bid (${seat2.bid}). Seat 1 ${one.label}.`,
    };
  }
  if (seat1.bid < seat2.bid) {
    return {
      winnerSeat: 1,
      outcome: 'lower-bid',
      explanation: `Seat 1 wins: lower bid (${seat1.bid} < ${seat2.bid}).`,
    };
  }
  if (seat2.bid < seat1.bid) {
    return {
      winnerSeat: 2,
      outcome: 'lower-bid',
      explanation: `Seat 2 wins: lower bid (${seat2.bid} < ${seat1.bid}).`,
    };
  }
  return {
    winnerSeat: TIE_PRIORITY_SEAT,
    outcome: 'tie-seat-priority',
    explanation: `Tie at ${seat1.bid} — Seat 1 priority decides, Seat 1 wins.`,
  };
}

/**
 * The visible state handed to a bot for one order. This is the bot interface
 * contract (also documented on the Developer screen and in the README):
 *   state.order         { index, size, ceiling, cost }
 *   state.ownCapacity   capacity units this bot has left in this playing
 *   state.ordersLeft    orders remaining in this playing, including this one
 *   state.ownScore      this bot's score so far in this playing
 *   state.opponentScore the other bot's score so far in this playing
 *   state.seat          1 or 2 (Seat 1 wins ties)
 *   state.playing       1 or 2 (the second playing swaps the seats)
 *   state.history       previous events of this playing, oldest first
 *   state.random        seeded PRNG in [0,1), deterministic per duel+bot+seat
 * A bot returns one integer bid, or null to pass.
 */
export function buildVisibleState(fields) {
  return {
    order: {
      index: fields.order.index,
      size: fields.order.size,
      ceiling: fields.order.ceiling,
      cost: fields.order.cost,
    },
    ownCapacity: fields.ownCapacity,
    ordersLeft: fields.ordersLeft,
    ownScore: fields.ownScore,
    opponentScore: fields.opponentScore,
    seat: fields.seat,
    playing: fields.playing,
    history: fields.history,
    random: fields.random,
  };
}

/**
 * Ask one bot for its bid, defensively: a bot that throws, or returns
 * something that is not a number, is recorded as passing. The raw return
 * value is kept (normalised to null when it is not a finite number) so the
 * duel log shows exactly what was submitted.
 */
export function askBotForBid(bot, visibleState) {
  let raw;
  try {
    raw = bot.decideBid(visibleState);
  } catch {
    return null;
  }
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return null;
  return raw;
}

/**
 * Play one playing: the 30 orders once, with entrant A and entrant B placed
 * in the given seats. Both bots start fresh at 24 capacity. Returns the
 * per-order events plus each entrant's score and capacity left at the end.
 * Entrants are { key: 'A'|'B', bot } so the same bot can duel itself and the
 * totals still belong to the correct side of the arena.
 */
export function runPlaying({ seed, orders, playing, seat1Entrant, seat2Entrant }) {
  const seats = [
    { seat: 1, entrant: seat1Entrant, capacity: START_CAPACITY, score: 0 },
    { seat: 2, entrant: seat2Entrant, capacity: START_CAPACITY, score: 0 },
  ];
  // One seeded random stream per seat, derived from the duel seed, the bot id
  // and the playing, so a pseudo-random bot is still perfectly replayable.
  for (const side of seats) {
    side.random = createSeededRandom(
      `botarena:bot:${seed}:${side.entrant.bot.id}:playing${playing}:seat${side.seat}`,
    );
  }
  const events = [];
  for (const order of orders) {
    const submissions = seats.map((side, i) => {
      const other = seats[1 - i];
      const visible = buildVisibleState({
        order,
        ownCapacity: side.capacity,
        ordersLeft: ORDERS_PER_DUEL - order.index,
        ownScore: side.score,
        opponentScore: other.score,
        seat: side.seat,
        playing,
        history: events.slice(),
        random: side.random,
      });
      const bid = askBotForBid(side.entrant.bot, visible);
      return {
        seat: side.seat,
        entrantKey: side.entrant.key,
        botId: side.entrant.bot.id,
        bid,
        validation: validateBid(bid, order, side.capacity),
        capacityBefore: side.capacity,
        scoreBefore: side.score,
      };
    });
    const decision = decideOrderWinner(order, submissions[0], submissions[1]);
    let profit = 0;
    if (decision.winnerSeat !== null) {
      const winnerSide = seats[decision.winnerSeat - 1];
      const winnerBid = submissions[decision.winnerSeat - 1].bid;
      profit = winnerBid - order.cost;
      winnerSide.capacity -= order.size;
      winnerSide.score += profit;
    }
    const event = {
      playing,
      orderIndex: order.index,
      size: order.size,
      ceiling: order.ceiling,
      cost: order.cost,
      seat1: {
        entrantKey: submissions[0].entrantKey,
        botId: submissions[0].botId,
        bid: submissions[0].bid,
        valid: submissions[0].validation.valid,
        reason: submissions[0].validation.reason,
        reasonLabel: submissions[0].validation.label,
        capacityBefore: submissions[0].capacityBefore,
        capacityAfter: seats[0].capacity,
        scoreAfter: seats[0].score,
      },
      seat2: {
        entrantKey: submissions[1].entrantKey,
        botId: submissions[1].botId,
        bid: submissions[1].bid,
        valid: submissions[1].validation.valid,
        reason: submissions[1].validation.reason,
        reasonLabel: submissions[1].validation.label,
        capacityBefore: submissions[1].capacityBefore,
        capacityAfter: seats[1].capacity,
        scoreAfter: seats[1].score,
      },
      winnerSeat: decision.winnerSeat,
      winnerEntrantKey:
        decision.winnerSeat === null ? null : seats[decision.winnerSeat - 1].entrant.key,
      winnerBotId:
        decision.winnerSeat === null ? null : seats[decision.winnerSeat - 1].entrant.bot.id,
      outcome: decision.outcome,
      explanation: decision.explanation,
      profit,
    };
    events.push(event);
  }
  return {
    playing,
    seat1EntrantKey: seat1Entrant.key,
    seat2EntrantKey: seat2Entrant.key,
    seat1BotId: seat1Entrant.bot.id,
    seat2BotId: seat2Entrant.bot.id,
    events,
    scoreByEntrant: {
      [seat1Entrant.key]: seats[0].score,
      [seat2Entrant.key]: seats[1].score,
    },
    capacityLeftByEntrant: {
      [seat1Entrant.key]: seats[0].capacity,
      [seat2Entrant.key]: seats[1].capacity,
    },
  };
}

/**
 * Run a full duel: the same 30 orders twice, seats swapped for the second
 * playing, each playing starting fresh at 24 capacity per bot. Higher total
 * score wins; equal totals are a draw. The returned log is plain JSON data
 * (no functions), ready to hash, export, import and replay.
 */
export function runDuel({ seed, botA, botB }) {
  const orders = generateOrders(seed);
  const entrantA = { key: 'A', bot: botA };
  const entrantB = { key: 'B', bot: botB };
  const playing1 = runPlaying({
    seed,
    orders,
    playing: 1,
    seat1Entrant: entrantA,
    seat2Entrant: entrantB,
  });
  const playing2 = runPlaying({
    seed,
    orders,
    playing: 2,
    seat1Entrant: entrantB,
    seat2Entrant: entrantA,
  });
  const totalA = playing1.scoreByEntrant.A + playing2.scoreByEntrant.A;
  const totalB = playing1.scoreByEntrant.B + playing2.scoreByEntrant.B;
  const winnerEntrantKey = totalA > totalB ? 'A' : totalB > totalA ? 'B' : null;
  return {
    format: 'botarena-duel-log',
    version: 1,
    seed: String(seed),
    botA: { id: botA.id, name: botA.name, version: botA.version ?? null },
    botB: { id: botB.id, name: botB.name, version: botB.version ?? null },
    rules: {
      ordersPerDuel: ORDERS_PER_DUEL,
      startCapacity: START_CAPACITY,
      costPerUnit: COST_PER_UNIT,
      tiePrioritySeat: TIE_PRIORITY_SEAT,
      playings: 2,
      seatsSwappedInSecondPlaying: true,
    },
    orders,
    playings: [playing1, playing2],
    totals: { A: totalA, B: totalB },
    winnerEntrantKey,
    result:
      winnerEntrantKey === null
        ? 'draw'
        : winnerEntrantKey === 'A'
          ? 'A-wins'
          : 'B-wins',
  };
}

/** All 60 events of a duel in play order: playing 1 orders 1-30, then playing 2. */
export function flattenDuelEvents(duelLog) {
  const flat = [];
  for (const playing of duelLog.playings) {
    for (const event of playing.events) flat.push(event);
  }
  return flat;
}

/**
 * Check the invariants every honest duel log must satisfy. Used by the
 * in-app self-check and by the node verification script: capacity never goes
 * negative, a winner's bid was valid, profit equals bid - cost, scores are
 * the sum of profits, and both playings used the identical order sequence.
 * Returns a list of problem strings; an empty list means the log is sound.
 */
export function verifyDuelLogInvariants(duelLog) {
  const problems = [];
  if (!duelLog || duelLog.format !== 'botarena-duel-log') {
    return ['not a botarena-duel-log'];
  }
  if (!Array.isArray(duelLog.orders) || duelLog.orders.length !== ORDERS_PER_DUEL) {
    problems.push(`expected ${ORDERS_PER_DUEL} orders`);
  }
  if (!Array.isArray(duelLog.playings) || duelLog.playings.length !== 2) {
    problems.push('expected exactly 2 playings');
    return problems;
  }
  const regenerated = generateOrders(duelLog.seed);
  duelLog.orders.forEach((order, i) => {
    const again = regenerated[i];
    if (!again || order.size !== again.size || order.ceiling !== again.ceiling) {
      problems.push(`order ${i + 1} does not match the seed`);
    }
    if (order.size < MIN_ORDER_SIZE || order.size > MAX_ORDER_SIZE) {
      problems.push(`order ${i + 1} size out of range`);
    }
    if (order.ceiling < MIN_CEILING || order.ceiling > MAX_CEILING) {
      problems.push(`order ${i + 1} ceiling out of range`);
    }
    if (order.cost !== COST_PER_UNIT * order.size) {
      problems.push(`order ${i + 1} cost is not 3 * size`);
    }
  });
  let totalA = 0;
  let totalB = 0;
  duelLog.playings.forEach((playing, playingIndex) => {
    if (playing.events.length !== ORDERS_PER_DUEL) {
      problems.push(`playing ${playingIndex + 1} does not have ${ORDERS_PER_DUEL} events`);
    }
    const capacity = { 1: START_CAPACITY, 2: START_CAPACITY };
    const score = { 1: 0, 2: 0 };
    playing.events.forEach((event, eventIndex) => {
      const order = duelLog.orders[eventIndex];
      if (event.size !== order.size || event.ceiling !== order.ceiling) {
        problems.push(`playing ${playingIndex + 1} order ${eventIndex + 1} differs from the sequence`);
      }
      for (const seat of [1, 2]) {
        const side = seat === 1 ? event.seat1 : event.seat2;
        const check = validateBid(side.bid, order, capacity[seat]);
        if (check.valid !== side.valid || check.reason !== side.reason) {
          problems.push(
            `playing ${playingIndex + 1} order ${eventIndex + 1} seat ${seat} validation mismatch`,
          );
        }
        if (side.capacityAfter < 0) {
          problems.push(`playing ${playingIndex + 1} order ${eventIndex + 1} negative capacity`);
        }
      }
      if (event.winnerSeat === null) {
        if (event.profit !== 0) problems.push('unwon order paid a profit');
        if (event.seat1.valid || event.seat2.valid) {
          problems.push('order with a valid bid went to nobody');
        }
      } else {
        const winner = event.winnerSeat === 1 ? event.seat1 : event.seat2;
        if (!winner.valid) problems.push('winner bid was not valid');
        if (event.profit !== winner.bid - order.cost) {
          problems.push('profit is not bid - cost');
        }
        capacity[event.winnerSeat] -= order.size;
        score[event.winnerSeat] += event.profit;
      }
      if (event.seat1.capacityAfter !== capacity[1] || event.seat2.capacityAfter !== capacity[2]) {
        problems.push(`playing ${playingIndex + 1} order ${eventIndex + 1} capacity trail mismatch`);
      }
      if (event.seat1.scoreAfter !== score[1] || event.seat2.scoreAfter !== score[2]) {
        problems.push(`playing ${playingIndex + 1} order ${eventIndex + 1} score trail mismatch`);
      }
    });
    if (playing.scoreByEntrant[playing.seat1EntrantKey] !== score[1]) {
      problems.push(`playing ${playingIndex + 1} seat 1 score mismatch`);
    }
    if (playing.scoreByEntrant[playing.seat2EntrantKey] !== score[2]) {
      problems.push(`playing ${playingIndex + 1} seat 2 score mismatch`);
    }
    totalA += playing.scoreByEntrant.A;
    totalB += playing.scoreByEntrant.B;
  });
  if (duelLog.totals.A !== totalA || duelLog.totals.B !== totalB) {
    problems.push('duel totals do not match the playings');
  }
  const expectedWinner = totalA > totalB ? 'A' : totalB > totalA ? 'B' : null;
  if (duelLog.winnerEntrantKey !== expectedWinner) {
    problems.push('duel winner does not match the totals');
  }
  return problems;
}

/**
 * Human one-liner for a finished duel, used in lists and share text:
 * "Sprint v1 beats Taktik v2 194 — 149 (seed 100770)" or the draw form.
 * Kept in the engine so every screen phrases a result the same way.
 */
export function describeDuelResult(duelLog) {
  const label = (bot) => (bot.version ? `${bot.name} ${bot.version}` : bot.name);
  if (duelLog.winnerEntrantKey === null) {
    return `${label(duelLog.botA)} draws with ${label(duelLog.botB)} ` +
      `${duelLog.totals.A} — ${duelLog.totals.B} (seed ${duelLog.seed})`;
  }
  const winner = duelLog.winnerEntrantKey === 'A' ? duelLog.botA : duelLog.botB;
  const loser = duelLog.winnerEntrantKey === 'A' ? duelLog.botB : duelLog.botA;
  const winnerScore = duelLog.winnerEntrantKey === 'A' ? duelLog.totals.A : duelLog.totals.B;
  const loserScore = duelLog.winnerEntrantKey === 'A' ? duelLog.totals.B : duelLog.totals.A;
  return `${label(winner)} beats ${label(loser)} ${winnerScore} — ${loserScore} ` +
    `(seed ${duelLog.seed})`;
}

/**
 * Capacity report for one entrant across both playings: how many of the 48
 * capacity units on offer (24 per playing) were spent, how many orders were
 * won, and the average profit earned per unit spent. Capacity is the scarce
 * resource of the game — total order size is roughly 90 units against 24 —
 * so profit per unit is the number that separates the league's top bots.
 */
export function capacityReport(duelLog, entrantKey) {
  let unitsSpent = 0;
  let ordersWon = 0;
  let profit = 0;
  for (const event of flattenDuelEvents(duelLog)) {
    if (event.winnerEntrantKey === entrantKey) {
      unitsSpent += event.size;
      ordersWon += 1;
      profit += event.profit;
    }
  }
  return {
    entrantKey,
    unitsSpent,
    unitsOffered: START_CAPACITY * 2,
    ordersWon,
    profit,
    profitPerUnit: unitsSpent === 0 ? 0 : profit / unitsSpent,
  };
}
