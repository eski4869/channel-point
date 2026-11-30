"use strict";

const { formatKinerium } = require("./kinerium");

// The streamer's own channel: the only one who can open a prediction.
// Hardcoded, which it should not stay - the id is on every event as
// broadcaster_user_id and on the token as credentials.userId().
const BROADCASTER_ID = "543677632";

// How long chat has to bet once a prediction opens.
const BETTING_MS = 3 * 60 * 1000;

// How often an open prediction looks at the game.
const CHECK_INTERVAL_MS = 5000;

// How long the overlay keeps showing an answer.
const SHOW_RESULT_MS = 60 * 1000;

// Twitch cuts a chat message at 500 characters.
const MAX_MESSAGE_LENGTH = 500;

// The streamer opens a prediction by saying it in chat, in this form only:
// "next area in 1h", "next area in 30m".
const QUESTION_PATTERN = /^next area in (\d{1,3})(h|m)$/i;

function parseQuestion(message) {
  const match = QUESTION_PATTERN.exec(message.trim());

  if (match === null) {
    return null;
  }

  const unit = match[2].toLowerCase();
  const minutes = Number(match[1]) * (unit === "h" ? 60 : 1);
  return { question: `next area in ${Number(match[1])}${unit}`, durationMs: minutes * 60 * 1000 };
}

// Predictions: the streamer asks whether something will happen in the game in
// time, chat bets yes or no for three minutes, and the game answers it.
//
// The answer comes from JK Metrics Lite's progress, read through the Broker
// (readProgress): "next area" is yes as soon as more areas have been reached
// than when the prediction opened, in the same attempt, and no when the time
// runs out. A right guess is paid double its stake. When the game cannot
// answer - not running at the deadline, another save loaded, the server down
// past the deadline - every stake is given back.
//
// What it says on its own (betting closed, the answer) goes to the notifier,
// for Streamer.bot to pick up from /kinerium/notify.
function createPredictions({ kinerium, readProgress, notifier, now = Date.now }) {
  // Which predictions have had "betting closed" said, so it is said once.
  const closeAnnounced = new Set();

  async function readProgressOrNull() {
    try {
      return await readProgress();
    } catch (error) {
      return null;
    }
  }

  function sameAttempt(row, progress) {
    return (row.start_attempt ?? null) === (progress.attempt ?? null);
  }

  function totals(predictionId) {
    const sides = { yes: { total: 0, count: 0 }, no: { total: 0, count: 0 } };
    for (const bet of kinerium.predictionBets(predictionId)) {
      sides[bet.side].total += bet.amount;
      sides[bet.side].count += 1;
    }
    return sides;
  }

  function describeSide(side) {
    return `${formatKinerium(side.total)} from ${side.count}`;
  }

  // Whether this chat message is the streamer opening a prediction.
  function isOpening(userId, message) {
    return userId === BROADCASTER_ID && parseQuestion(message) !== null;
  }

  async function open(message) {
    const { question, durationMs } = parseQuestion(message);

    if (durationMs <= BETTING_MS) {
      return `A prediction has to run longer than the ${BETTING_MS / 60000} minutes of betting.`;
    }

    const progress = await readProgressOrNull();
    if (progress === null) {
      return "Can't open a prediction: Jump King's progress isn't available " +
        "(Jump King with JK Metrics Lite and the Broker needs to be running).";
    }

    const at = now();
    kinerium.openPrediction({
      question,
      bettingEndsAt: at + BETTING_MS,
      deadlineAt: at + durationMs,
      startAttempt: progress.attempt ?? null,
      startAreaCount: progress.areas.length
    });

    return `Prediction: ${question}? Bet with !bet yes <amount> or !bet no <amount> ` +
      `in the next ${BETTING_MS / 60000} minutes. Right answers pay double.`;
  }

  // !bet <yes|no> <amount>: a bet on the open prediction.
  function bet({ userId, userName, args }) {
    const [side = "", amountText = ""] = args.map((arg) => arg.toLowerCase());
    if (!["yes", "no"].includes(side) || !/^\d{1,9}$/.test(amountText) || Number(amountText) === 0) {
      return "Bet like this: !bet yes 100";
    }
    const amount = Number(amountText);

    const row = kinerium.openPredictionRow();
    if (row === undefined || now() >= row.betting_ends_at) {
      return "Betting on this prediction is closed.";
    }

    const placed = kinerium.placeBet(row.id, userId, userName, side, amount);
    const balance = formatKinerium(kinerium.balanceOf(userId));

    if (placed === "already") {
      return `${userName} has already bet on this prediction.`;
    }

    if (placed === "short") {
      return `${userName} doesn't have enough kinerium to bet ${formatKinerium(amount)} ` +
        `(balance: ${balance})`;
    }

    return `${userName} bet ${formatKinerium(amount)} on ${side} (balance: ${balance})`;
  }

  // The answer, as one chat message: who won, as many names as fit.
  function describeResult(row, outcome, settled) {
    if (outcome === "void") {
      return `Prediction "${row.question}" was cancelled because the game couldn't answer it. ` +
        "Every bet was refunded.";
    }

    const head = `Prediction "${row.question}": ${outcome.toUpperCase()}!`;
    const winners = settled.filter((bet) => bet.paid > 0);

    if (settled.length === 0) {
      return `${head} Nobody bet on it.`;
    }

    if (winners.length === 0) {
      return `${head} Nobody guessed it.`;
    }

    let said = `${head} Paid double:`;
    for (let i = 0; i < winners.length; i++) {
      const next = ` ${winners[i].userName} +${formatKinerium(winners[i].paid)}` +
        (i < winners.length - 1 ? "," : "");
      const rest = ` and ${winners.length - i} more`;
      if (said.length + next.length + rest.length > MAX_MESSAGE_LENGTH) {
        return said.replace(/,$/, "") + rest;
      }
      said += next;
    }
    return said;
  }

  function resolve(row, outcome) {
    const settled = kinerium.resolvePrediction(row.id, outcome);
    if (settled !== null) {
      notifier.push(describeResult(row, outcome, settled));
    }
  }

  // Looks at the open prediction, if any: says when betting closes, and
  // answers it once the game has.
  async function check() {
    const row = kinerium.openPredictionRow();
    if (row === undefined) {
      return;
    }

    if (now() >= row.betting_ends_at && !closeAnnounced.has(row.id)) {
      closeAnnounced.add(row.id);
      const sides = totals(row.id);
      notifier.push(
        `Betting closed: ${row.question}? yes: ${describeSide(sides.yes)}, ` +
          `no: ${describeSide(sides.no)}`
      );
    }

    const progress = await readProgressOrNull();

    // The prediction can have been answered while the game was being read.
    if (kinerium.openPredictionRow()?.id !== row.id) {
      return;
    }

    if (progress !== null && !sameAttempt(row, progress)) {
      resolve(row, "void");
    } else if (progress !== null && progress.areas.length > row.start_area_count) {
      resolve(row, "yes");
    } else if (now() >= row.deadline_at) {
      resolve(row, progress === null ? "void" : "no");
    }
  }

  // Picks up a prediction left open by the last run of the server. One whose
  // deadline passed while the server was down cannot be answered: the area may
  // have been reached before the deadline or after it.
  function resume() {
    const row = kinerium.openPredictionRow();
    if (row === undefined) {
      return;
    }

    if (now() >= row.deadline_at) {
      resolve(row, "void");
    } else if (now() >= row.betting_ends_at) {
      closeAnnounced.add(row.id);
    }
  }

  function start() {
    resume();
    setInterval(() => {
      check().catch((error) => console.error("kinerium prediction check failed", error));
    }, CHECK_INTERVAL_MS);
  }

  // The open prediction, or the latest answer for a minute after it came, or
  // undefined.
  function shown(at) {
    return kinerium.openPredictionRow() ??
      [kinerium.latestResolvedPrediction()].find(
        (resolved) => resolved !== undefined && at - resolved.resolved_at < SHOW_RESULT_MS
      );
  }

  // Whether a prediction is on, for the queue: from when it opens until its
  // answer has been shown. It holds the line while it waits for the game, so
  // the bar has only one game to show.
  function busy() {
    return shown(now()) !== undefined;
  }

  // What the overlay shows: the open prediction, or the latest answer for a
  // minute after it came. null for nothing.
  function status() {
    const at = now();
    const row = shown(at);

    if (row === undefined) {
      return { now: at, prediction: null };
    }

    let phase = "resolved";
    if (row.outcome === null) {
      phase = at < row.betting_ends_at ? "betting" : "waiting";
    }

    return {
      now: at,
      prediction: {
        question: row.question,
        phase,
        outcome: row.outcome,
        bettingEndsAt: row.betting_ends_at,
        deadlineAt: row.deadline_at,
        ...totals(row.id)
      }
    };
  }

  return { isOpening, open, bet, check, resume, start, busy, status };
}

module.exports = { createPredictions, parseQuestion, BROADCASTER_ID, BETTING_MS };
