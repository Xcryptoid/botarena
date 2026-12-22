// BotArena duel log: hashing, JSON export and JSON import.
//
// A duel log is the complete, plain-JSON record the engine produces: seed,
// both bots, the 30 orders, both playings with every bid and its validation,
// the totals and the winner. Because the engine is deterministic, the log is
// fully described by (seed, botA, botB) — but exporting the whole log lets a
// developer archive a duel, diff two runs, or hand a loss to a teammate who
// imports it here and steps through it order by order.
//
// The short hash shown on the arena and replay screens is a fingerprint of
// the canonical log: same seed + same bots => same log => same hash. If two
// screens show the same seed and hash, they are looking at the same duel.

import { ORDERS_PER_DUEL, verifyDuelLogInvariants } from './duel-engine.js';

/**
 * Canonical JSON: object keys sorted at every depth, no whitespace. Two logs
 * with the same content stringify identically regardless of key order, which
 * is what makes the hash below meaningful.
 */
export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  const keys = Object.keys(value).sort();
  const parts = keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`);
  return `{${parts.join(',')}}`;
}

/**
 * cyrb53-style hash of a string, returned as 14 hex characters. Fast, stable
 * across browsers and Node, and more than enough to fingerprint a duel log
 * for display. (Not a cryptographic hash — it proves sameness at a glance,
 * not authenticity against an attacker.)
 */
export function hashTextToHex(text) {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const high = (h2 >>> 0).toString(16).padStart(8, '0');
  const low = (h1 >>> 0).toString(16).padStart(8, '0');
  return (high + low).slice(0, 14);
}

/**
 * Short hash of a full duel log, e.g. "9f3ac41bd2077e". Shown large beside
 * the seed on the arena and replay screens.
 */
export function hashDuelLog(duelLog) {
  return hashTextToHex(canonicalJson(duelLog));
}

/**
 * Export a duel log as pretty-printed JSON text, with the log hash embedded
 * so an imported copy can be checked against the screen it came from.
 */
export function exportDuelLogJson(duelLog) {
  const payload = { ...duelLog, logHash: hashDuelLog(duelLog) };
  return JSON.stringify(payload, null, 2);
}

/**
 * Import a duel log from JSON text (pasted or uploaded on the Developer
 * screen). Validates the shape and the engine invariants before accepting
 * it, so a truncated or hand-edited log is rejected with a readable reason
 * instead of replaying nonsense. Returns { ok, duelLog, logHash, problems }.
 */
export function importDuelLogJson(text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return { ok: false, duelLog: null, logHash: null, problems: [`not valid JSON: ${error.message}`] };
  }
  const problems = validateDuelLogShape(parsed);
  if (problems.length > 0) {
    return { ok: false, duelLog: null, logHash: null, problems };
  }
  const { logHash: claimedHash, ...duelLog } = parsed;
  const invariantProblems = verifyDuelLogInvariants(duelLog);
  if (invariantProblems.length > 0) {
    return { ok: false, duelLog: null, logHash: null, problems: invariantProblems };
  }
  const logHash = hashDuelLog(duelLog);
  if (claimedHash !== undefined && claimedHash !== logHash) {
    return {
      ok: false,
      duelLog: null,
      logHash,
      problems: [`embedded logHash ${claimedHash} does not match content hash ${logHash}`],
    };
  }
  return { ok: true, duelLog, logHash, problems: [] };
}

/**
 * Structural validation of an imported log, before the deeper invariant
 * check: right format tag, a seed, two bots, 30 orders, two playings of 30
 * events each, and numeric totals.
 */
export function validateDuelLogShape(value) {
  const problems = [];
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return ['top level is not an object'];
  }
  if (value.format !== 'botarena-duel-log') {
    problems.push('format is not "botarena-duel-log"');
  }
  if (value.seed === undefined || value.seed === null || String(value.seed) === '') {
    problems.push('seed is missing');
  }
  for (const key of ['botA', 'botB']) {
    if (!value[key] || typeof value[key].id !== 'string' || typeof value[key].name !== 'string') {
      problems.push(`${key} needs string id and name`);
    }
  }
  if (!Array.isArray(value.orders) || value.orders.length !== ORDERS_PER_DUEL) {
    problems.push(`orders must be an array of ${ORDERS_PER_DUEL}`);
  }
  if (!Array.isArray(value.playings) || value.playings.length !== 2) {
    problems.push('playings must be an array of 2');
  } else {
    value.playings.forEach((playing, i) => {
      if (!Array.isArray(playing.events) || playing.events.length !== ORDERS_PER_DUEL) {
        problems.push(`playing ${i + 1} must have ${ORDERS_PER_DUEL} events`);
      }
    });
  }
  if (
    !value.totals ||
    typeof value.totals.A !== 'number' ||
    typeof value.totals.B !== 'number'
  ) {
    problems.push('totals.A and totals.B must be numbers');
  }
  return problems;
}

/**
 * One-line summary of a duel for lists and the developer strip:
 * "seed 421337 · Sprint v1 38 — 31 Marge v1 · hash 9f3ac41bd2077e".
 */
export function summariseDuelLog(duelLog) {
  const label = (bot) => (bot.version ? `${bot.name} ${bot.version}` : bot.name);
  return (
    `seed ${duelLog.seed} · ${label(duelLog.botA)} ${duelLog.totals.A}` +
    ` — ${duelLog.totals.B} ${label(duelLog.botB)} · hash ${hashDuelLog(duelLog)}`
  );
}

/**
 * The per-order "why" lines for a duel, in play order — the same sentences
 * the replay screen shows, exposed for export and for tests.
 */
export function explainDuelLog(duelLog) {
  const lines = [];
  for (const playing of duelLog.playings) {
    for (const event of playing.events) {
      lines.push(
        `Playing ${event.playing} order ${event.orderIndex + 1}` +
          ` (size ${event.size}, ceiling ${event.ceiling}, cost ${event.cost}):` +
          ` Seat 1 bid ${event.seat1.bid ?? 'pass'}, Seat 2 bid ${event.seat2.bid ?? 'pass'}.` +
          ` ${event.explanation}`,
      );
    }
  }
  return lines;
}
