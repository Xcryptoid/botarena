// BotArena app shell: five screens, all driven by the real duel engine.
//
//   Arena       pick bot A, bot B and a seed; play the duel order by order
//   Replay      reopen any finished duel from its seed and step through it,
//               reading why every order was won or lost
//   Leaderboard round-robin league of all built-in bots
//   Compare     bot version X vs Y against the same opponents and seeds,
//               with the orders whose result changed
//   Developer   the decideBid bot interface, plus duel-log JSON export/import
//
// Nothing on any screen is hard-coded: every bid, score, table row and
// changed-order line below is computed by duel-engine.js, bots.js,
// duel-log.js and leaderboard.js at load or on demand. Screenshot states are
// deep-linkable, e.g. ?shot=arena&seed=100770&step=17 renders exactly that
// moment of exactly that duel, because the engine is deterministic.

import {
  ORDERS_PER_DUEL,
  START_CAPACITY,
  flattenDuelEvents,
  runDuel,
  verifyDuelLogInvariants,
} from './duel-engine.js';
import { BUILT_IN_BOTS, EXAMPLE_BOT_SOURCE, botLabel, findBotById } from './bots.js';
import {
  exportDuelLogJson,
  hashDuelLog,
  importDuelLogJson,
  summariseDuelLog,
} from './duel-log.js';
import { compareBotVersions, runRoundRobin } from './leaderboard.js';

const TOTAL_EVENTS = ORDERS_PER_DUEL * 2;
const PLAY_INTERVAL_MS = 950;

const arenaState = { duel: null, cursor: 0, timer: null };
const replayState = { duel: null, cursor: 0 };
let leagueCache = null;
let compareCache = null;

/** Escape text before it goes into HTML (seeds are user-typed). */
export function escapeHtml(text) {
  return String(text)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

/** Fill a <select> with every built-in bot and preselect one id. */
export function fillBotSelect(select, selectedId) {
  select.innerHTML = BUILT_IN_BOTS.map(
    (bot) =>
      `<option value="${bot.id}"${bot.id === selectedId ? ' selected' : ''}>` +
      `${escapeHtml(botLabel(bot))}</option>`,
  ).join('');
}

/**
 * Derive everything a stage needs at a cursor position: which playing is on
 * screen, the last revealed event, each entrant's seat / playing score /
 * capacity / duel total so far, and the order card to show. Cursor counts
 * revealed orders across both playings, 0 (nothing revealed) to 60 (final).
 */
export function deriveStageState(duel, cursor) {
  const events = flattenDuelEvents(duel);
  const revealed = events.slice(0, cursor);
  const currentEvent = cursor > 0 ? events[cursor - 1] : null;
  const nextEvent = cursor < TOTAL_EVENTS ? events[cursor] : null;
  const shownEvent = currentEvent ?? nextEvent;
  const playing = shownEvent ? shownEvent.playing : 2;
  const totals = { A: 0, B: 0 };
  for (const event of revealed) {
    if (event.winnerEntrantKey) totals[event.winnerEntrantKey] += event.profit;
  }
  const entrants = {};
  for (const key of ['A', 'B']) {
    const botInfo = key === 'A' ? duel.botA : duel.botB;
    const seat = playing === 1 ? (key === 'A' ? 1 : 2) : key === 'A' ? 2 : 1;
    let playingScore = 0;
    let capacity = START_CAPACITY;
    let bidInfo = null;
    if (currentEvent && currentEvent.playing === playing) {
      const side = currentEvent.seat1.entrantKey === key
        ? currentEvent.seat1
        : currentEvent.seat2;
      playingScore = side.scoreAfter;
      capacity = side.capacityAfter;
      bidInfo = side;
    }
    entrants[key] = {
      key,
      botInfo,
      bot: findBotById(botInfo.id),
      seat,
      playingScore,
      capacity,
      total: totals[key],
      bidInfo,
      isWinner: currentEvent !== null && currentEvent.winnerEntrantKey === key,
      isLoser:
        currentEvent !== null &&
        currentEvent.winnerEntrantKey !== null &&
        currentEvent.winnerEntrantKey !== key,
      tiedAndLost:
        currentEvent !== null &&
        currentEvent.outcome === 'tie-seat-priority' &&
        currentEvent.winnerEntrantKey !== key,
    };
  }
  return { events, currentEvent, nextEvent, shownEvent, playing, totals, entrants, cursor };
}

/** HTML for one bot panel: name, seat, score, capacity bar + pips, bid. */
export function botPanelHtml(entrant, duelFinished) {
  const bot = entrant.bot;
  const name = bot ? botLabel(bot) : entrant.botInfo.name;
  const tagline = bot ? bot.tagline : 'Imported duel log';
  const seatNote = entrant.seat === 1 ? 'SEAT 1 · wins ties' : 'SEAT 2';
  const capacityPercent = Math.round((entrant.capacity / START_CAPACITY) * 100);
  const pips = Array.from({ length: START_CAPACITY }, (_, i) =>
    `<i class="${i < entrant.capacity ? 'on' : ''}"></i>`).join('');
  let bidHtml;
  if (!entrant.bidInfo) {
    bidHtml = `<div class="bid-label">HIDDEN BID</div><div class="bid-value pass">···</div>
      <div class="bid-note muted">sealed until reveal</div>`;
  } else if (entrant.bidInfo.bid === null) {
    bidHtml = `<div class="bid-label">BID</div><div class="bid-value pass">PASS</div>
      <div class="bid-note muted">passed this order</div>`;
  } else {
    const valid = entrant.bidInfo.valid;
    const note = entrant.isWinner
      ? `<div class="bid-note good">won · earns +${profitOf(entrant)} (bid − cost)</div>`
      : valid
        ? entrant.tiedAndLost
          ? '<div class="bid-note bad">valid, tied — Seat 1 priority</div>'
          : '<div class="bid-note muted">valid, but not lowest</div>'
        : `<div class="bid-note bad">${escapeHtml(entrant.bidInfo.reasonLabel)}</div>`;
    bidHtml = `<div class="bid-label">BID</div>
      <div class="bid-value${valid ? '' : ' invalid'}">${entrant.bidInfo.bid}</div>${note}`;
  }
  const winnerClass = entrant.isWinner ? ' is-winner' : entrant.isLoser ? ' is-loser' : '';
  const crown = duelFinished && entrant.isWinner ? ' ★' : '';
  return `
    <div class="bot-head">
      <div class="bot-name">${escapeHtml(name)}${crown}</div>
      <div class="seat-badge${entrant.seat === 1 ? ' seat-1' : ''}">${seatNote}</div>
    </div>
    <div class="bot-tagline">${escapeHtml(tagline)}</div>
    <div class="bot-score-row">
      <div class="bot-score">${entrant.playingScore}</div>
      <div class="bot-score-label">SCORE<br>THIS PLAYING</div>
      <div class="bot-total">duel total <strong>${entrant.total}</strong></div>
    </div>
    <div class="capacity-row">
      <div class="capacity-label"><span>CAPACITY LEFT</span><strong>${entrant.capacity} / ${START_CAPACITY}</strong></div>
      <div class="capacity-bar"><div class="capacity-fill" style="width:${capacityPercent}%"></div></div>
      <div class="capacity-pips">${pips}</div>
    </div>
    <div class="bid-row">${bidHtml}</div>`;
}

/** Profit the entrant just earned on the shown event (0 when they lost). */
export function profitOf(entrant) {
  if (!entrant.isWinner || !entrant.bidInfo) return 0;
  return entrant.currentProfit ?? 0;
}

/** HTML for the centre order card: size blocks, ceiling, cost floor, window. */
export function orderCardHtml(stage) {
  const event = stage.shownEvent;
  if (!event) {
    return `<div class="order-kicker">DUEL COMPLETE</div>
      <div class="order-number">60 orders played</div>`;
  }
  const blocks = Array.from({ length: 5 }, (_, i) =>
    `<i class="${i < event.size ? '' : 'empty'}"></i>`).join('');
  const lowestValid = event.cost + 1;
  const windowHtml = lowestValid <= event.ceiling
    ? `<div class="valid-window">Valid bids: ${lowestValid} – ${event.ceiling} · lowest wins</div>`
    : `<div class="valid-window impossible">No valid bid exists: cost ${event.cost} ≥ ceiling ${event.ceiling} → nobody</div>`;
  return `
    <div class="vs-badge">PLAYING ${event.playing} / 2${event.playing === 2 ? ' · SEATS SWAPPED' : ''}</div>
    <div class="order-kicker">DELIVERY ORDER</div>
    <div class="order-number">${event.orderIndex + 1} of ${ORDERS_PER_DUEL}</div>
    <div class="size-blocks">${blocks}</div>
    <div class="order-size-label">needs ${event.size} capacity unit${event.size === 1 ? '' : 's'}</div>
    <div class="order-figures">
      <div class="ceiling-figure"><span>CEILING</span><strong>${event.ceiling}</strong></div>
      <div class="cost-figure"><span>COST 3×${event.size}</span><strong>${event.cost}</strong></div>
    </div>
    ${windowHtml}`;
}

/** HTML for one 30-pip order track row (one playing). */
export function orderTrackHtml(stage, playing) {
  const pips = [];
  for (let i = 0; i < ORDERS_PER_DUEL; i += 1) {
    const globalIndex = (playing - 1) * ORDERS_PER_DUEL + i;
    const event = stage.events[globalIndex];
    let cls = 'pip';
    if (globalIndex < stage.cursor) {
      cls += event.winnerEntrantKey === 'A'
        ? ' won-a'
        : event.winnerEntrantKey === 'B'
          ? ' won-b'
          : ' won-none';
    }
    if (globalIndex === stage.cursor - 1) cls += ' is-current';
    if (globalIndex === stage.cursor) cls += ' is-next';
    const label = globalIndex < stage.cursor
      ? event.winnerEntrantKey ?? '–'
      : String(i + 1);
    pips.push(`<div class="${cls}" title="Playing ${playing} order ${i + 1}">${label}</div>`);
  }
  return pips.join('');
}

/** The verdict banner under a stage: who won the shown order and why. */
export function explanationHtml(duel, stage) {
  if (stage.cursor === 0) {
    return `<span class="verdict">READY</span><span>
      ${escapeHtml(duel.botA.name)} vs ${escapeHtml(duel.botB.name)} — press Play or Step.
      Both bots bid hidden; the lowest valid bid wins each order.</span>`;
  }
  const event = stage.currentEvent;
  let verdict;
  let verdictClass;
  if (event.winnerEntrantKey === 'A') {
    verdict = `${duel.botA.name} +${event.profit}`;
    verdictClass = 'win-a';
  } else if (event.winnerEntrantKey === 'B') {
    verdict = `${duel.botB.name} +${event.profit}`;
    verdictClass = 'win-b';
  } else {
    verdict = 'NOBODY';
    verdictClass = 'win-none';
  }
  let text = `Playing ${event.playing}, order ${event.orderIndex + 1}: ${event.explanation}`;
  if (stage.cursor === TOTAL_EVENTS) {
    text += duel.winnerEntrantKey === null
      ? ` Duel drawn ${duel.totals.A} — ${duel.totals.B}.`
      : ` ${duel.winnerEntrantKey === 'A' ? duel.botA.name : duel.botB.name} wins the duel ` +
        `${duel.totals.A} — ${duel.totals.B}.`;
  } else if (stage.cursor === ORDERS_PER_DUEL) {
    text += ' Playing 1 done — seats swap, capacity resets to 24.';
  }
  return `<span class="verdict ${verdictClass}">${escapeHtml(verdict)}</span><span>${escapeHtml(text)}</span>`;
}

/** Render both panels, the order card and the verdict for one stage. */
export function renderStage(prefix, duel, cursor) {
  const stage = deriveStageState(duel, cursor);
  if (stage.currentEvent) {
    stage.entrants.A.currentProfit = stage.currentEvent.profit;
    stage.entrants.B.currentProfit = stage.currentEvent.profit;
  }
  const finished = cursor >= TOTAL_EVENTS;
  const panelA = document.getElementById(`${prefix}-panel-a`);
  const panelB = document.getElementById(`${prefix}-panel-b`);
  panelA.innerHTML = botPanelHtml(stage.entrants.A, finished);
  panelB.innerHTML = botPanelHtml(stage.entrants.B, finished);
  panelA.className = `bot-panel side-a${stage.entrants.A.isWinner ? ' is-winner' : stage.entrants.A.isLoser ? ' is-loser' : ''}`;
  panelB.className = `bot-panel side-b${stage.entrants.B.isWinner ? ' is-winner' : stage.entrants.B.isLoser ? ' is-loser' : ''}`;
  document.getElementById(`${prefix}-order-card`).innerHTML = orderCardHtml(stage);
  return stage;
}

/* ================= Arena screen ================= */

/** Start a fresh arena duel from the current controls. */
export function startArenaDuel(cursor = 0) {
  stopArenaPlayback();
  const botA = findBotById(document.getElementById('arena-bot-a').value) ?? BUILT_IN_BOTS[0];
  const botB = findBotById(document.getElementById('arena-bot-b').value) ?? BUILT_IN_BOTS[1];
  const seed = document.getElementById('arena-seed').value.trim() || '100770';
  arenaState.duel = runDuel({ seed, botA, botB });
  arenaState.cursor = Math.max(0, Math.min(TOTAL_EVENTS, cursor));
  renderArena();
  refreshDeveloperExport();
}

/** Render the whole arena screen from arenaState. */
export function renderArena() {
  const duel = arenaState.duel;
  const stage = renderStage('arena', duel, arenaState.cursor);
  document.getElementById('arena-seed-big').textContent = duel.seed;
  document.getElementById('arena-hash-big').textContent = hashDuelLog(duel);
  document.getElementById('arena-playing-label').textContent =
    arenaState.cursor >= TOTAL_EVENTS
      ? `Final · ${duel.botA.name} ${duel.totals.A} — ${duel.totals.B} ${duel.botB.name}`
      : `Playing ${stage.playing} of 2${stage.playing === 2 ? ' · seats swapped' : ' · seats swap for playing 2'}` +
        ` · ${arenaState.cursor} of ${TOTAL_EVENTS} orders revealed`;
  document.getElementById('arena-track').innerHTML = orderTrackHtml(stage, 1);
  document.getElementById('arena-track-2').innerHTML = orderTrackHtml(stage, 2);
  document.getElementById('arena-track-label').textContent =
    `Order track — playing 1 (top) and playing 2, seats swapped (bottom)`;
  document.getElementById('arena-totals').textContent =
    `Duel total so far: ${duel.botA.name} ${stage.totals.A} — ${stage.totals.B} ${duel.botB.name}`;
  document.getElementById('arena-explanation').innerHTML = explanationHtml(duel, stage);
  document.getElementById('arena-back').disabled = arenaState.cursor === 0;
  document.getElementById('arena-step').disabled = arenaState.cursor >= TOTAL_EVENTS;
  document.getElementById('arena-finish').disabled = arenaState.cursor >= TOTAL_EVENTS;
}

/** Advance the arena by one order; stops playback at the final order. */
export function stepArena(delta) {
  arenaState.cursor = Math.max(0, Math.min(TOTAL_EVENTS, arenaState.cursor + delta));
  if (arenaState.cursor >= TOTAL_EVENTS) stopArenaPlayback();
  renderArena();
}

/** Play / pause the arena duel on a timer. */
export function toggleArenaPlayback() {
  if (arenaState.timer !== null) {
    stopArenaPlayback();
    return;
  }
  if (arenaState.cursor >= TOTAL_EVENTS) arenaState.cursor = 0;
  document.getElementById('arena-play').textContent = '⏸ Pause';
  arenaState.timer = setInterval(() => stepArena(1), PLAY_INTERVAL_MS);
  renderArena();
}

/** Stop arena playback and restore the Play button label. */
export function stopArenaPlayback() {
  if (arenaState.timer !== null) clearInterval(arenaState.timer);
  arenaState.timer = null;
  const button = document.getElementById('arena-play');
  if (button) button.textContent = '▶ Play';
}

/* ================= Replay screen ================= */

/** Open a replay from the replay controls (seed + two bots). */
export function startReplay(cursor = 0) {
  const botA = findBotById(document.getElementById('replay-bot-a').value) ?? BUILT_IN_BOTS[0];
  const botB = findBotById(document.getElementById('replay-bot-b').value) ?? BUILT_IN_BOTS[1];
  const seed = document.getElementById('replay-seed').value.trim() || '100770';
  replayState.duel = runDuel({ seed, botA, botB });
  replayState.cursor = Math.max(0, Math.min(TOTAL_EVENTS, cursor));
  renderReplay();
}

/** Render the replay screen: huge seed + hash, stage, why-banner, track. */
export function renderReplay() {
  const duel = replayState.duel;
  const stage = renderStage('replay', duel, replayState.cursor);
  document.getElementById('replay-seed-huge').textContent = duel.seed;
  document.getElementById('replay-hash-huge').textContent = hashDuelLog(duel);
  const result = duel.winnerEntrantKey === null
    ? `Draw ${duel.totals.A} — ${duel.totals.B}`
    : `${duel.winnerEntrantKey === 'A' ? duel.botA.name : duel.botB.name} wins ${duel.totals.A} — ${duel.totals.B}`;
  document.getElementById('replay-result').innerHTML =
    `${escapeHtml(duel.botA.name)} vs ${escapeHtml(duel.botB.name)}<small>${escapeHtml(result)} · both playings, seats swapped</small>`;
  document.getElementById('replay-why').innerHTML = explanationHtml(duel, stage);
  document.getElementById('replay-track').innerHTML =
    orderTrackHtml(stage, stage.playing);
  const slider = document.getElementById('replay-slider');
  slider.value = String(replayState.cursor);
  document.getElementById('replay-position').textContent =
    `${replayState.cursor} / ${TOTAL_EVENTS}`;
  document.getElementById('replay-back').disabled = replayState.cursor === 0;
  document.getElementById('replay-step').disabled = replayState.cursor >= TOTAL_EVENTS;
}

/** Step the replay forward or back by whole orders. */
export function stepReplay(delta) {
  replayState.cursor = Math.max(0, Math.min(TOTAL_EVENTS, replayState.cursor + delta));
  renderReplay();
}

/* ================= Leaderboard screen ================= */

/** Run (once, cached) and render the round-robin league table. */
export function renderLeaderboard(force = false) {
  if (!leagueCache || force) leagueCache = runRoundRobin(BUILT_IN_BOTS);
  const { rows, duelsPlayed, seeds } = leagueCache;
  document.getElementById('league-subtitle').textContent =
    `${BUILT_IN_BOTS.length} bots · every pair in both seat orders · ${seeds.length} fixed seeds · ` +
    `${duelsPlayed} duels · league points win 3 / draw 1 / loss 0 · each duel = 30 orders twice, seats swapped.`;
  const body = rows.map((row, i) => `
    <tr class="${i === 0 ? 'champion' : ''}">
      <td class="rank-cell">${i + 1}${i === 0 ? ' ★' : ''}</td>
      <td class="bot-cell"><span class="bot-dot" style="background:${row.bot.color}"></span>${escapeHtml(botLabel(row.bot))}
        <small>${escapeHtml(row.bot.tagline)}</small></td>
      <td>${row.played}</td>
      <td class="wdl-win">${row.wins}</td>
      <td>${row.draws}</td>
      <td class="wdl-loss">${row.losses}</td>
      <td class="points-cell">${row.points}</td>
      <td>${row.averageScore.toFixed(1)}</td>
      <td>${row.scoreFor} : ${row.scoreAgainst}</td>
    </tr>`).join('');
  document.getElementById('league-table-wrap').innerHTML = `
    <table class="league-table">
      <thead><tr>
        <th>#</th><th>Bot</th><th>Duels</th><th>W</th><th>D</th><th>L</th>
        <th>Points</th><th>Avg score</th><th>Score for : against</th>
      </tr></thead>
      <tbody>${body}</tbody>
    </table>`;
  const champion = rows[0];
  const mostWins = [...rows].sort((a, b) => b.wins - a.wins)[0];
  const bestAverage = [...rows].sort((a, b) => b.averageScore - a.averageScore)[0];
  document.getElementById('league-notes').innerHTML = `
    <div class="league-note"><strong>League leader: ${escapeHtml(botLabel(champion.bot))}</strong>
      ${champion.points} points from ${champion.played} duels (${champion.wins}W ${champion.draws}D ${champion.losses}L).
      Seat-1 tie priority is shared evenly: every pairing runs in both seat orders.</div>
    <div class="league-note"><strong>Most duel wins: ${escapeHtml(botLabel(mostWins.bot))}</strong>
      ${mostWins.wins} wins. Best average score: ${escapeHtml(botLabel(bestAverage.bot))}
      at ${bestAverage.averageScore.toFixed(1)} points per duel.</div>
    <div class="league-note"><strong>Fully reproducible</strong>
      Fixed seeds (${escapeHtml(seeds.slice(0, 3).join(', '))}, …) and deterministic bots:
      re-running the league always produces this exact table.</div>`;
}

/* ================= Version comparison screen ================= */

/** The three shared opponents for a comparison (never X or Y themselves). */
export function pickComparisonOpponents(versionX, versionY) {
  const preferred = ['sprint', 'marge', 'zufall-fix', 'sparsam', 'taktik-v1', 'taktik-v2'];
  const opponents = [];
  for (const id of preferred) {
    if (id === versionX.id || id === versionY.id) continue;
    const bot = findBotById(id);
    if (bot) opponents.push(bot);
    if (opponents.length === 3) break;
  }
  return opponents;
}

/** Run (cached per X/Y pair) and render the version comparison. */
export function renderCompare(force = false) {
  const versionX = findBotById(document.getElementById('compare-x').value) ?? BUILT_IN_BOTS[2];
  const versionY = findBotById(document.getElementById('compare-y').value) ?? BUILT_IN_BOTS[3];
  const cacheKey = `${versionX.id}->${versionY.id}`;
  if (force || !compareCache || compareCache.key !== cacheKey) {
    compareCache = {
      key: cacheKey,
      result: compareBotVersions({
        versionX,
        versionY,
        opponents: pickComparisonOpponents(versionX, versionY),
      }),
    };
  }
  const result = compareCache.result;
  const diff = result.scoreDifference;
  document.getElementById('compare-summary').innerHTML = `
    <div class="compare-versus">
      <span>VERSION X · ${result.duelsPerVersion} DUELS</span>
      <strong class="versus-name">${escapeHtml(botLabel(versionX))}</strong>
      <strong>${result.totalX}</strong>
      <span>${result.winsX} wins · ${result.drawsX} draws</span>
    </div>
    <div class="compare-diff${diff < 0 ? ' negative' : ''}">
      <span>SCORE DIFFERENCE Y − X</span>
      <strong>${diff >= 0 ? '+' : ''}${diff}</strong>
      <small>same 3 opponents · same ${result.seeds.length} seeds</small>
    </div>
    <div class="compare-versus">
      <span>VERSION Y · ${result.duelsPerVersion} DUELS</span>
      <strong class="versus-name">${escapeHtml(botLabel(versionY))}</strong>
      <strong>${result.totalY}</strong>
      <span>${result.winsY} wins · ${result.drawsY} draws</span>
    </div>`;
  const rows = result.perOpponent.map((row) => `
    <tr>
      <td class="bot-cell"><span class="bot-dot" style="background:${row.opponent.color}"></span>${escapeHtml(botLabel(row.opponent))}</td>
      <td>${row.scoreX}</td>
      <td>${row.scoreY}</td>
      <td class="${row.scoreDifference >= 0 ? 'diff-pos' : 'diff-neg'}">${row.scoreDifference >= 0 ? '+' : ''}${row.scoreDifference}</td>
      <td>${row.winsX} → ${row.winsY}</td>
      <td>${row.changedOrderCount}</td>
    </tr>`).join('');
  document.getElementById('compare-table-wrap').innerHTML = `
    <table class="compare-table">
      <thead><tr>
        <th>Opponent (same seeds)</th><th>${escapeHtml(botLabel(versionX))}</th>
        <th>${escapeHtml(botLabel(versionY))}</th><th>Diff</th><th>Wins X → Y</th><th>Orders changed</th>
      </tr></thead>
      <tbody>${rows}</tbody>
    </table>`;
  const sortedChanges = [...result.changedOrders]
    .sort((a, b) => Math.abs(b.profitDelta) - Math.abs(a.profitDelta));
  document.getElementById('compare-changed-title').textContent =
    `Orders where the result changed (${result.changedOrders.length} of ${result.duelsPerVersion * TOTAL_EVENTS}) — biggest swings first`;
  document.getElementById('compare-changed').innerHTML = sortedChanges.slice(0, 6).map((change) => {
    const delta = change.profitDelta;
    const deltaHtml = delta > 0
      ? `<span class="gain">+${delta} for ${escapeHtml(botLabel(versionY))}</span>`
      : delta < 0
        ? `<span class="loss">${delta} for ${escapeHtml(botLabel(versionY))}</span>`
        : '<span>winner changed, same profit</span>';
    return `<li>vs <strong>${escapeHtml(change.opponentLabel)}</strong>, seed ${escapeHtml(change.seed)},
      playing ${change.playing} order ${change.orderIndex + 1}
      (size ${change.size}, ceiling ${change.ceiling}):
      bid ${change.bidX ?? 'pass'} → ${change.bidY ?? 'pass'} · ${deltaHtml}</li>`;
  }).join('') || '<li>No order changed — the two versions played identically.</li>';
}

/* ================= Developer screen ================= */

/** Fill the developer screen: example bot, bot list, export box. */
export function renderDeveloper() {
  document.getElementById('dev-example').textContent = EXAMPLE_BOT_SOURCE;
  document.getElementById('dev-bot-list').innerHTML = BUILT_IN_BOTS.map((bot) =>
    `<li><span class="bot-dot" style="background:${bot.color}"></span><strong>${escapeHtml(botLabel(bot))}</strong>
     <code>id: ${bot.id}</code> — ${escapeHtml(bot.tagline)}</li>`).join('');
  refreshDeveloperExport();
}

/** Put the current arena duel's JSON into the export box. */
export function refreshDeveloperExport() {
  if (!arenaState.duel) return;
  const box = document.getElementById('dev-export-text');
  if (box) box.value = exportDuelLogJson(arenaState.duel);
  const summary = document.getElementById('dev-export-summary');
  if (summary) {
    summary.textContent =
      `Current arena duel — ${summariseDuelLog(arenaState.duel)}. ` +
      'The full log (seed, orders, every bid, validations, totals, hash) is below.';
  }
}

/** Download the exported duel log as a .json file. */
export function downloadDuelLog() {
  const text = document.getElementById('dev-export-text').value;
  const blob = new Blob([text], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `botarena-duel-seed-${arenaState.duel.seed}.json`;
  link.click();
  URL.revokeObjectURL(url);
}

/** Import pasted/uploaded duel-log JSON and open it in the replay screen. */
export function importAndReplay(text) {
  const status = document.getElementById('dev-import-status');
  const result = importDuelLogJson(text);
  if (!result.ok) {
    status.textContent = `Import rejected: ${result.problems.join('; ')}`;
    return false;
  }
  replayState.duel = result.duelLog;
  replayState.cursor = 0;
  document.getElementById('replay-seed').value = result.duelLog.seed;
  status.textContent =
    `Imported and validated: ${summariseDuelLog(result.duelLog)}. Opening the replay…`;
  renderReplay();
  showScreen('replay');
  return true;
}

/* ================= Screen switching + wiring ================= */

/** Show one of the five screens and mark its tab active. */
export function showScreen(name) {
  for (const section of document.querySelectorAll('.screen')) {
    section.classList.toggle('is-active', section.id === `screen-${name}`);
  }
  for (const tab of document.querySelectorAll('.tab')) {
    tab.classList.toggle('is-active', tab.dataset.screen === name);
  }
  if (name !== 'arena') stopArenaPlayback();
  if (name === 'leaderboard') renderLeaderboard();
  if (name === 'compare') renderCompare();
  if (name === 'developer') renderDeveloper();
}

/** Wire every control on every screen. */
export function wireControls() {
  for (const tab of document.querySelectorAll('.tab')) {
    tab.addEventListener('click', () => showScreen(tab.dataset.screen));
  }
  document.getElementById('arena-new').addEventListener('click', () => startArenaDuel(0));
  document.getElementById('arena-swap').addEventListener('click', () => {
    const a = document.getElementById('arena-bot-a');
    const b = document.getElementById('arena-bot-b');
    [a.value, b.value] = [b.value, a.value];
    startArenaDuel(0);
  });
  document.getElementById('arena-play').addEventListener('click', toggleArenaPlayback);
  document.getElementById('arena-step').addEventListener('click', () => {
    stopArenaPlayback();
    stepArena(1);
  });
  document.getElementById('arena-back').addEventListener('click', () => {
    stopArenaPlayback();
    stepArena(-1);
  });
  document.getElementById('arena-finish').addEventListener('click', () => {
    stopArenaPlayback();
    arenaState.cursor = TOTAL_EVENTS;
    renderArena();
  });
  document.getElementById('replay-load').addEventListener('click', () => startReplay(0));
  document.getElementById('replay-step').addEventListener('click', () => stepReplay(1));
  document.getElementById('replay-back').addEventListener('click', () => stepReplay(-1));
  document.getElementById('replay-slider').addEventListener('input', (event) => {
    replayState.cursor = Number(event.target.value);
    renderReplay();
  });
  document.getElementById('league-rerun').addEventListener('click', () => renderLeaderboard(true));
  document.getElementById('compare-run').addEventListener('click', () => renderCompare(true));
  document.getElementById('dev-strip-export').addEventListener('click', () => {
    showScreen('developer');
    refreshDeveloperExport();
  });
  document.getElementById('dev-strip-goto').addEventListener('click', () => showScreen('developer'));
  document.getElementById('dev-export-refresh').addEventListener('click', refreshDeveloperExport);
  document.getElementById('dev-export-copy').addEventListener('click', async () => {
    const box = document.getElementById('dev-export-text');
    box.select();
    try {
      await navigator.clipboard.writeText(box.value);
    } catch {
      document.execCommand('copy');
    }
  });
  document.getElementById('dev-export-download').addEventListener('click', downloadDuelLog);
  document.getElementById('dev-import-run').addEventListener('click', () => {
    importAndReplay(document.getElementById('dev-import-text').value);
  });
  document.getElementById('dev-import-file').addEventListener('change', (event) => {
    const file = event.target.files[0];
    if (!file) return;
    file.text().then((text) => {
      document.getElementById('dev-import-text').value = text;
      importAndReplay(text);
    });
  });
  document.addEventListener('keydown', (event) => {
    if (event.target.matches('input, select, textarea')) return;
    const active = document.querySelector('.screen.is-active')?.id;
    if (event.key === 'ArrowRight') {
      if (active === 'screen-arena') stepArena(1);
      if (active === 'screen-replay') stepReplay(1);
    }
    if (event.key === 'ArrowLeft') {
      if (active === 'screen-arena') stepArena(-1);
      if (active === 'screen-replay') stepReplay(-1);
    }
    if (event.key === ' ' && active === 'screen-arena') {
      event.preventDefault();
      toggleArenaPlayback();
    }
  });
}

/**
 * Apply ?shot=… deep links so screenshots render an exact deterministic
 * state: ?shot=arena&seed=100770&step=17, ?shot=replay&seed=…&step=12,
 * ?shot=leaderboard, ?shot=compare. Optional a=/b= pick bots by id.
 */
export function applyQueryParams() {
  const params = new URLSearchParams(location.search);
  const shot = params.get('shot');
  const seed = params.get('seed');
  const step = params.get('step');
  const botA = params.get('a');
  const botB = params.get('b');
  if (botA && findBotById(botA)) {
    document.getElementById('arena-bot-a').value = botA;
    document.getElementById('replay-bot-a').value = botA;
  }
  if (botB && findBotById(botB)) {
    document.getElementById('arena-bot-b').value = botB;
    document.getElementById('replay-bot-b').value = botB;
  }
  if (seed) {
    document.getElementById('arena-seed').value = seed;
    document.getElementById('replay-seed').value = seed;
  }
  const cursor = step === null ? null : Math.max(0, Math.min(TOTAL_EVENTS, Number(step) || 0));
  if (shot === 'replay') {
    startArenaDuel(0);
    startReplay(cursor ?? 12);
    showScreen('replay');
  } else if (shot === 'leaderboard') {
    startArenaDuel(0);
    startReplay(0);
    showScreen('leaderboard');
  } else if (shot === 'compare') {
    startArenaDuel(0);
    startReplay(0);
    showScreen('compare');
  } else if (shot === 'developer') {
    startArenaDuel(0);
    startReplay(0);
    showScreen('developer');
  } else {
    startArenaDuel(cursor ?? 0);
    startReplay(0);
    showScreen('arena');
  }
}

/**
 * In-page self-check, shown in the footer: the arena duel satisfies every
 * engine invariant, and re-running the same seed + bots reproduces the
 * identical log hash (determinism, verified live).
 */
export function runSelfCheck() {
  const duel = arenaState.duel;
  const problems = verifyDuelLogInvariants(duel);
  const rerun = runDuel({
    seed: duel.seed,
    botA: findBotById(duel.botA.id),
    botB: findBotById(duel.botB.id),
  });
  const deterministic = hashDuelLog(rerun) === hashDuelLog(duel);
  const footer = document.getElementById('footer-selfcheck');
  footer.textContent = problems.length === 0 && deterministic
    ? `✓ engine self-check passed · same seed + bots → same log hash ${hashDuelLog(duel)}`
    : `self-check problems: ${problems.join('; ')}${deterministic ? '' : ' · hash mismatch on re-run'}`;
}

/** Boot: fill selects, wire controls, honour ?shot=…, self-check. */
export function bootBotArena() {
  fillBotSelect(document.getElementById('arena-bot-a'), 'sprint');
  fillBotSelect(document.getElementById('arena-bot-b'), 'taktik-v2');
  fillBotSelect(document.getElementById('replay-bot-a'), 'sprint');
  fillBotSelect(document.getElementById('replay-bot-b'), 'taktik-v2');
  fillBotSelect(document.getElementById('compare-x'), 'taktik-v1');
  fillBotSelect(document.getElementById('compare-y'), 'taktik-v2');
  wireControls();
  applyQueryParams();
  runSelfCheck();
}

bootBotArena();
