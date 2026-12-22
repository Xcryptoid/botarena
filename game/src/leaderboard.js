// BotArena league maths: round-robin leaderboard and bot version comparison.
//
// Both screens are driven by the real duel engine — nothing here is
// hard-coded. The leaderboard plays every pair of built-in bots in both seat
// orders over a fixed set of seeds. (A single duel already swaps seats for
// its second playing; "both seat orders" additionally runs the duel with the
// other bot holding Seat 1 in playing 1, because Seat 1 wins ties and that
// small edge should be shared evenly.)
//
// The version comparison runs bot version X and bot version Y against the
// same three opponents on the same seeds, then diffs the two runs order by
// order so a developer can see exactly which orders changed hands when the
// bot changed — the whole point of a replayable arena.

import { runDuel } from './duel-engine.js';
import { botLabel } from './bots.js';

/** Fixed league seeds: same for every visitor, so the table is reproducible. */
export const LEAGUE_SEEDS = [
  'arena-101', 'arena-202', 'arena-303', 'arena-404',
  'arena-505', 'arena-606', 'arena-707', 'arena-808',
  'arena-909', 'arena-1111', 'arena-1212', 'arena-1313',
];

/** Fixed comparison seeds, shared by both versions and all three opponents. */
export const COMPARISON_SEEDS = [
  'compare-11', 'compare-22', 'compare-33', 'compare-44',
  'compare-55', 'compare-66', 'compare-77', 'compare-88',
];

/** League points for one duel result from one bot's point of view. */
export function leaguePointsFor(outcome) {
  if (outcome === 'win') return 3;
  if (outcome === 'draw') return 1;
  return 0;
}

/**
 * Run the full round-robin: every unordered pair of bots, both seat orders,
 * over every seed. Returns rows sorted by league points, then wins, then
 * average score: { bot, played, wins, draws, losses, points, scoreFor,
 * scoreAgainst, averageScore }. Also returns the duel count so the screen
 * can state how much evidence the table rests on.
 */
export function runRoundRobin(bots, seeds = LEAGUE_SEEDS) {
  const table = new Map();
  for (const bot of bots) {
    table.set(bot.id, {
      bot,
      played: 0,
      wins: 0,
      draws: 0,
      losses: 0,
      points: 0,
      scoreFor: 0,
      scoreAgainst: 0,
      averageScore: 0,
    });
  }
  let duelsPlayed = 0;
  for (let i = 0; i < bots.length; i += 1) {
    for (let j = i + 1; j < bots.length; j += 1) {
      const first = bots[i];
      const second = bots[j];
      for (const seed of seeds) {
        // Both seat orders: first as entrant A, then second as entrant A.
        recordDuel(table, runDuel({ seed, botA: first, botB: second }));
        recordDuel(table, runDuel({ seed, botA: second, botB: first }));
        duelsPlayed += 2;
      }
    }
  }
  const rows = [...table.values()];
  for (const row of rows) {
    row.averageScore = row.played === 0 ? 0 : row.scoreFor / row.played;
  }
  rows.sort(
    (a, b) =>
      b.points - a.points ||
      b.wins - a.wins ||
      b.averageScore - a.averageScore ||
      botLabel(a.bot).localeCompare(botLabel(b.bot)),
  );
  return { rows, duelsPlayed, seeds: seeds.slice() };
}

/** Fold one finished duel into the league table (both bots' rows). */
export function recordDuel(table, duelLog) {
  const rowA = table.get(duelLog.botA.id);
  const rowB = table.get(duelLog.botB.id);
  if (!rowA || !rowB) return;
  rowA.played += 1;
  rowB.played += 1;
  rowA.scoreFor += duelLog.totals.A;
  rowA.scoreAgainst += duelLog.totals.B;
  rowB.scoreFor += duelLog.totals.B;
  rowB.scoreAgainst += duelLog.totals.A;
  if (duelLog.winnerEntrantKey === 'A') {
    rowA.wins += 1;
    rowB.losses += 1;
    rowA.points += leaguePointsFor('win');
  } else if (duelLog.winnerEntrantKey === 'B') {
    rowB.wins += 1;
    rowA.losses += 1;
    rowB.points += leaguePointsFor('win');
  } else {
    rowA.draws += 1;
    rowB.draws += 1;
    rowA.points += leaguePointsFor('draw');
    rowB.points += leaguePointsFor('draw');
  }
}

/**
 * Compare two versions of a bot against the same opponents on the same
 * seeds. For each opponent and seed, version X duels the opponent and
 * version Y duels the opponent (same seed, same seat order: the versioned
 * bot is entrant A in both). Returns per-opponent aggregates, grand totals,
 * the score difference, and the list of individual orders whose result
 * changed between the X run and the Y run.
 */
export function compareBotVersions({ versionX, versionY, opponents, seeds = COMPARISON_SEEDS }) {
  const perOpponent = [];
  const changedOrders = [];
  let totalX = 0;
  let totalY = 0;
  let totalOpponentVsX = 0;
  let totalOpponentVsY = 0;
  let winsX = 0;
  let winsY = 0;
  let drawsX = 0;
  let drawsY = 0;

  for (const opponent of opponents) {
    const row = {
      opponent,
      duels: 0,
      scoreX: 0,
      scoreY: 0,
      opponentScoreVsX: 0,
      opponentScoreVsY: 0,
      winsX: 0,
      winsY: 0,
      drawsX: 0,
      drawsY: 0,
      changedOrderCount: 0,
    };
    for (const seed of seeds) {
      const duelX = runDuel({ seed, botA: versionX, botB: opponent });
      const duelY = runDuel({ seed, botA: versionY, botB: opponent });
      row.duels += 1;
      row.scoreX += duelX.totals.A;
      row.scoreY += duelY.totals.A;
      row.opponentScoreVsX += duelX.totals.B;
      row.opponentScoreVsY += duelY.totals.B;
      if (duelX.winnerEntrantKey === 'A') row.winsX += 1;
      else if (duelX.winnerEntrantKey === null) row.drawsX += 1;
      if (duelY.winnerEntrantKey === 'A') row.winsY += 1;
      else if (duelY.winnerEntrantKey === null) row.drawsY += 1;
      const changes = diffDuelOrders(duelX, duelY, opponent);
      row.changedOrderCount += changes.length;
      changedOrders.push(...changes);
    }
    row.scoreDifference = row.scoreY - row.scoreX;
    perOpponent.push(row);
    totalX += row.scoreX;
    totalY += row.scoreY;
    totalOpponentVsX += row.opponentScoreVsX;
    totalOpponentVsY += row.opponentScoreVsY;
    winsX += row.winsX;
    winsY += row.winsY;
    drawsX += row.drawsX;
    drawsY += row.drawsY;
  }

  return {
    versionX,
    versionY,
    opponents,
    seeds: seeds.slice(),
    perOpponent,
    totalX,
    totalY,
    totalOpponentVsX,
    totalOpponentVsY,
    scoreDifference: totalY - totalX,
    winsX,
    winsY,
    drawsX,
    drawsY,
    duelsPerVersion: opponents.length * seeds.length,
    changedOrders,
  };
}

/**
 * Diff two duels that share seed and opponent but differ in the versioned
 * bot (entrant A in both). An order "changed" when its winner (versioned
 * bot / opponent / nobody) or the versioned bot's profit on it differs.
 * Returns one record per changed order with both bids and both outcomes, so
 * the comparison screen can list exactly where the new version gained or
 * lost ground.
 */
export function diffDuelOrders(duelX, duelY, opponent) {
  const changes = [];
  for (let p = 0; p < 2; p += 1) {
    const eventsX = duelX.playings[p].events;
    const eventsY = duelY.playings[p].events;
    for (let i = 0; i < eventsX.length; i += 1) {
      const x = eventsX[i];
      const y = eventsY[i];
      const profitForA = (event) =>
        event.winnerEntrantKey === 'A' ? event.profit : 0;
      const winnerChanged = x.winnerEntrantKey !== y.winnerEntrantKey;
      const profitChanged = profitForA(x) !== profitForA(y);
      if (!winnerChanged && !profitChanged) continue;
      changes.push({
        seed: duelX.seed,
        opponentId: opponent.id,
        opponentLabel: botLabel(opponent),
        playing: x.playing,
        orderIndex: x.orderIndex,
        size: x.size,
        ceiling: x.ceiling,
        cost: x.cost,
        bidX: bidOfEntrant(x, 'A'),
        bidY: bidOfEntrant(y, 'A'),
        winnerX: x.winnerEntrantKey,
        winnerY: y.winnerEntrantKey,
        profitX: profitForA(x),
        profitY: profitForA(y),
        profitDelta: profitForA(y) - profitForA(x),
      });
    }
  }
  return changes;
}

/** The bid entrant A or B submitted in one event, whichever seat they held. */
export function bidOfEntrant(event, entrantKey) {
  if (event.seat1.entrantKey === entrantKey) return event.seat1.bid;
  if (event.seat2.entrantKey === entrantKey) return event.seat2.bid;
  return null;
}

/**
 * Head-to-head summary between two bots over a seed set, both seat orders.
 * Used for the arena's "recent form" line and available to developers.
 */
export function headToHead(botA, botB, seeds = LEAGUE_SEEDS) {
  let winsA = 0;
  let winsB = 0;
  let draws = 0;
  let scoreA = 0;
  let scoreB = 0;
  for (const seed of seeds) {
    const forward = runDuel({ seed, botA, botB });
    const reverse = runDuel({ seed, botA: botB, botB: botA });
    for (const [duel, aIsEntrantA] of [[forward, true], [reverse, false]]) {
      const aTotal = aIsEntrantA ? duel.totals.A : duel.totals.B;
      const bTotal = aIsEntrantA ? duel.totals.B : duel.totals.A;
      scoreA += aTotal;
      scoreB += bTotal;
      if (aTotal > bTotal) winsA += 1;
      else if (bTotal > aTotal) winsB += 1;
      else draws += 1;
    }
  }
  return {
    botA,
    botB,
    duels: seeds.length * 2,
    winsA,
    winsB,
    draws,
    scoreA,
    scoreB,
    averageA: scoreA / (seeds.length * 2),
    averageB: scoreB / (seeds.length * 2),
  };
}
