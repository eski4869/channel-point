"use strict";

const { formatKinerium } = require("./kinerium");

// How long a round takes bets.
const ROUND_MS = 60 * 1000;

// How long the bar overlay plays a round's result out: the bot's hand rolling
// for 1.4 seconds, then who won and lost, held for ten seconds. The next game
// waits for it.
const SHOW_MS = 1400 + 10000;

// How often an open round is checked for having run out.
const CHECK_INTERVAL_MS = 1000;

// Twitch cuts a chat message at 500 characters.
const MAX_MESSAGE_LENGTH = 500;

// What a hand puts in.
const STAKE = 100;

const HANDS = ["rock", "paper", "scissors"];
const BEATS = { rock: "scissors", paper: "rock", scissors: "paper" };

// How each hand is played in chat, and said back.
const EMOJI = { rock: "✊", paper: "✋", scissors: "✌" };

// Marks an emoji can carry that do not change which it is: the text and emoji
// presentation selectors, and the five skin tones.
const MODIFIERS = /[\uFE0E\uFE0F\u{1F3FB}-\u{1F3FF}]/gu;

// The hand a chat message plays, or null: the whole message has to be just
// ✊, ✌ or ✋.
function handFor(message) {
  const said = message.trim().replace(MODIFIERS, "");
  return HANDS.find((hand) => EMOJI[hand] === said) ?? null;
}

function resultAgainst(hand, botHand) {
  if (hand === botHand) return "draw";
  return BEATS[hand] === botHand ? "win" : "lose";
}

// What a round pays. A win gets its stake back, as much again, and a share of
// everything the losers put in, in proportion to its stake; a draw gets its
// stake back; a loss keeps nothing. So against the bot alone a bet is even,
// and the more the others lose, the more the winners get.
function payouts(plays, botHand) {
  const results = plays.map((play) => ({ ...play, result: resultAgainst(play.hand, botHand) }));
  const winning = results
    .filter((play) => play.result === "win")
    .reduce((sum, play) => sum + play.amount, 0);
  const lost = results
    .filter((play) => play.result === "lose")
    .reduce((sum, play) => sum + play.amount, 0);

  return results.map((play) => {
    if (play.result === "win") {
      const share = Math.floor((lost * play.amount) / winning);
      return { ...play, paid: 2 * play.amount + share, gain: play.amount + share };
    }
    if (play.result === "draw") {
      return { ...play, paid: play.amount, gain: 0 };
    }
    return { ...play, paid: 0, gain: -play.amount };
  });
}

// Lists names for a section of the result, as many as `room` allows.
function names(list, room) {
  let said = "";
  for (let i = 0; i < list.length; i++) {
    const next = (i === 0 ? "" : ", ") + list[i];
    const rest = list.length - i - 1;
    const tail = rest > 0 ? ` and ${rest} more` : "";
    // The check one name earlier already made room for this " and N more".
    if (said.length + next.length + tail.length > room) {
      return i === 0 ? `${list.length} people` : `${said} and ${list.length - i} more`;
    }
    said += next;
  }
  return said;
}

// Janken rounds: anyone opens one with !janken, chat plays a hand for a
// minute by posting ✊, ✌ or ✋ - each puts in STAKE - and then the bot plays
// and everyone is settled against it. The result goes to the notifier, for Streamer.bot to
// pick up from /kinerium/notify, and to the bar overlay, which plays the bot's
// hand out.
function createJanken({ kinerium, notifier, bar, now = Date.now, random = Math.random }) {
  // Until when the bar overlay is still playing the last result out.
  let showingUntil = 0;

  function secondsLeft(row) {
    return Math.max(0, Math.ceil((row.closes_at - now()) / 1000));
  }

  // Opens a round. The queue (queue.js) makes sure no other game is on.
  function open({ userId }) {
    kinerium.openJankenRound(userId, now() + ROUND_MS);
    return `Janken! Post ✊, ✌ or ✋ within ${ROUND_MS / 1000} seconds to play (${formatKinerium(STAKE)}).`;
  }

  // A hand posted in chat (see handFor). With no round open it was only an
  // emoji, and nothing is said.
  function play({ userId, userName }, hand) {
    const row = kinerium.openJankenRoundRow();
    if (row === undefined) {
      return "";
    }

    if (now() >= row.closes_at) {
      return "This janken round has closed; the bot is playing.";
    }

    const joined = kinerium.joinJanken(row.id, userId, userName, hand, STAKE);
    const balance = formatKinerium(kinerium.balanceOf(userId));

    if (joined === "short") {
      return `${userName} needs ${formatKinerium(STAKE)} to play (balance: ${balance})`;
    }

    if (joined.already !== undefined) {
      return `${userName} already played ${EMOJI[joined.already]} this round.`;
    }

    return `${userName} plays ${EMOJI[hand]} (balance: ${balance}, ${secondsLeft(row)}s left)`;
  }

  // !bet while janken is on: janken is played with the emoji instead.
  function bet() {
    return `Play janken by posting ✊, ✌ or ✋ (${formatKinerium(STAKE)}).`;
  }

  function describeResult(botHand, settled) {
    const head = `Janken: the bot played ${EMOJI[botHand]}!`;
    if (settled.length === 0) {
      return `${head} Nobody played.`;
    }

    const winners = settled.filter((play) => play.result === "win");
    const losers = settled.filter((play) => play.result === "lose");
    const draws = settled.filter((play) => play.result === "draw");

    // Everyone in a section has the same hand and the same result; what each
    // won or lost goes with their name.
    const parts = [
      [winners, (play) => `${play.userName} +${formatKinerium(play.gain)}`, "wins"],
      [losers, (play) => `${play.userName} -${formatKinerium(play.amount)}`, "loses"],
      [draws, (play) => play.userName, "draws"]
    ]
      .filter(([plays]) => plays.length > 0)
      .map(([plays, describe, verb]) => ({
        lead: `${EMOJI[plays[0].hand]} ${verb}: `,
        said: plays.map(describe)
      }));

    // Each section gets an even share of what room is left.
    const fixed = head.length + parts.reduce((sum, part) => sum + part.lead.length + 3, 0);
    const room = Math.floor((MAX_MESSAGE_LENGTH - fixed) / parts.length);
    const sections = parts.map((part) => part.lead + names(part.said, room));

    return `${head} ${sections.join(" / ")}`;
  }

  // Ends the open round once its minute is up: the bot plays, and everyone is
  // paid what their hand earned against it.
  function check() {
    const row = kinerium.openJankenRoundRow();
    if (row === undefined || now() < row.closes_at) {
      return;
    }

    const botHand = HANDS[Math.floor(random() * HANDS.length)];
    const settled = payouts(kinerium.jankenPlays(row.id), botHand);
    const payments = settled
      .filter((play) => play.paid > 0)
      .map((play) => ({
        userId: play.userId,
        amount: play.paid,
        eventType: play.result === "win" ? "janken_win" : "janken_refund"
      }));

    if (kinerium.resolveJankenRound(row.id, botHand, payments)) {
      notifier.push(describeResult(botHand, settled));
      if (bar.connected() > 0) {
        showingUntil = now() + SHOW_MS;
      }
      bar.send({
        type: "janken",
        botHand,
        results: settled.map(({ userName, hand, result, gain }) => ({ userName, hand, result, gain })),
        showMs: SHOW_MS
      });
    }
  }

  // A round left open by the last run of the server is simply finished: the
  // bot's hand never depended on anything that happened while it was down.
  function start() {
    check();
    setInterval(() => {
      try {
        check();
      } catch (error) {
        console.error("kinerium janken check failed", error);
      }
    }, CHECK_INTERVAL_MS);
  }

  // Whether janken is on, for the queue: a round taking bets, or its result
  // still playing out on the bar.
  function busy() {
    return kinerium.openJankenRoundRow() !== undefined || now() < showingUntil;
  }

  // For the bar overlay: the open round's closing time and how many have
  // played, or null.
  function status() {
    const row = kinerium.openJankenRoundRow();
    if (row === undefined) {
      return null;
    }
    return { closesAt: row.closes_at, players: kinerium.jankenPlays(row.id).length };
  }

  return { open, play, bet, check, start, busy, status };
}

module.exports = { createJanken, payouts, names, handFor, HANDS, EMOJI, STAKE, ROUND_MS, SHOW_MS };
