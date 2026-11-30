"use strict";

const path = require("path");
const { formatKinerium } = require("./kinerium");
const { names } = require("./janken");
const { findImage } = require("./images");

// How long a race takes bets.
const ROUND_MS = 60 * 1000;

// How often an open race is checked for having run out of time.
const CHECK_INTERVAL_MS = 1000;

// Twitch cuts a chat message at 500 characters.
const MAX_MESSAGE_LENGTH = 500;

// The race on the bar overlay: a moment at the gate, then the run. The winner
// crosses the line RACE_MS after the race is sent, which is when chat is told
// who won - any sooner would give the ending away.
const START_MS = 1500;
const RUN_MS = 12000;
const RACE_MS = START_MS + RUN_MS;

// How long the whole race takes on the bar: the rest of the field coming in
// behind the winner, and the winner held on screen, big, for ten seconds. The
// next game waits for it.
const SHOW_MS = RACE_MS + 10000;

// The runners, by number. Each one's picture is horse<number> in HORSE_DIR:
// see images.js for which file that is.
const HORSES = [
  { number: 1, name: "Red" },
  { number: 2, name: "Blue" },
  { number: 3, name: "Green" },
  { number: 4, name: "Gold" }
];
const HORSE_DIR = path.join(__dirname, "horses");

// What each race deals out among the runners at random: a chance of winning in
// a hundred, and what a winning bet pays per kinerium, in tenths. Every pick
// returns about 95% on average - the race takes a little, so it cannot become
// a way to make points - so the favourite and the outsider are equally good
// bets, one safe and one not.
const FIELD = [
  { chance: 45, odds: 21 },
  { chance: 30, odds: 32 },
  { chance: 17, odds: 56 },
  { chance: 8, odds: 119 }
];

// FIELD in an order shuffled by `random`, one entry per runner.
function deal(random) {
  const dealt = [...FIELD];
  for (let i = dealt.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [dealt[i], dealt[j]] = [dealt[j], dealt[i]];
  }
  return dealt;
}

// Turns one random number in [0, 1) into the winner, by each runner's chance.
function pickWinner(runners, draw) {
  let position = draw * 100;
  let i = 0;
  while (i < runners.length - 1 && position >= runners[i].chance) {
    position -= runners[i].chance;
    i++;
  }
  return runners[i];
}

// What a winning bet of `amount` is paid back, the stake included.
function payoutFor(amount, odds) {
  return Math.floor((amount * odds) / 10);
}

// "2.1x"
function formatOdds(odds) {
  return `${Math.floor(odds / 10)}.${odds % 10}x`;
}

function describeRunner(runner) {
  return `${runner.number} ${runner.name}`;
}

// Horse races: anyone opens one with !keiba, chat bets on a runner for a
// minute with !bet <runner> <amount>, and then the race is run. Each race
// deals the odds out among the runners afresh. The race is played out on the
// bar overlay, and the result goes to the notifier, for Streamer.bot to pick
// up from /kinerium/notify, once the winner has crossed the line there.
function createKeiba({
  kinerium,
  notifier,
  bar,
  now = Date.now,
  random = Math.random,
  setTimer = setTimeout,
  dir = HORSE_DIR
}) {
  // Until when the bar overlay is still running the last race.
  let showingUntil = 0;

  function secondsLeft(row) {
    return Math.max(0, Math.ceil((row.closes_at - now()) / 1000));
  }

  // The runners of a race, with the odds and chances it dealt them.
  function runnersOf(row) {
    const odds = row.odds.split(",").map(Number);
    const chances = row.chances.split(",").map(Number);
    return HORSES.map((horse, i) => ({ ...horse, odds: odds[i], chance: chances[i] }));
  }

  // What the bar overlay needs to draw a runner.
  function shown({ number, name, odds }) {
    return { number, name, odds, image: `/kinerium/bar/horses/${findImage(dir, "horse" + number)}` };
  }

  // Opens a race, dealing out the odds. The queue (queue.js) makes sure no
  // other game is on.
  function open({ userId }) {
    const dealt = deal(random);
    kinerium.openKeibaRound(
      userId,
      now() + ROUND_MS,
      dealt.map((entry) => entry.odds),
      dealt.map((entry) => entry.chance)
    );

    const runners = HORSES.map((horse, i) => `${describeRunner(horse)} ${formatOdds(dealt[i].odds)}`);
    return `Horse race! Bet with !bet <runner> <amount> within ${ROUND_MS / 1000} seconds: ` +
      runners.join(", ");
  }

  // !bet <runner> <amount>: a bet on the open race.
  function bet({ userId, userName, args }) {
    const [runnerText = "", amountText = ""] = args;
    const number = Number(runnerText);
    if (
      !/^\d$/.test(runnerText) || number < 1 || number > HORSES.length ||
      !/^\d{1,9}$/.test(amountText) || Number(amountText) === 0
    ) {
      return "Bet like this: !bet 2 100";
    }
    const amount = Number(amountText);

    const row = kinerium.openKeibaRoundRow();
    if (row === undefined || now() >= row.closes_at) {
      return "Betting on this race has closed; they're off!";
    }

    const runners = runnersOf(row);
    const placed = kinerium.betKeiba(row.id, userId, userName, number, amount);
    const balance = formatKinerium(kinerium.balanceOf(userId));

    if (placed === "short") {
      return `${userName} doesn't have enough kinerium to bet ${formatKinerium(amount)} ` +
        `(balance: ${balance})`;
    }

    if (placed.already !== undefined) {
      return `${userName} already bet on ${describeRunner(runners[placed.already - 1])} this race.`;
    }

    const runner = runners[number - 1];
    return `${userName} bet ${formatKinerium(amount)} on ${describeRunner(runner)} at ` +
      `${formatOdds(runner.odds)} (balance: ${balance}, ${secondsLeft(row)}s left)`;
  }

  // The result, as one chat message: who won, and as many of those it paid as fit.
  function describeResult(winner, betCount, payments) {
    const head = `Race: ${describeRunner(winner)} wins at ${formatOdds(winner.odds)}!`;
    if (betCount === 0) {
      return `${head} Nobody bet.`;
    }
    if (payments.length === 0) {
      return `${head} Nobody bet on it.`;
    }

    const paid = " Paid: ";
    const list = payments.map(({ userName, amount }) => `${userName} +${formatKinerium(amount)}`);
    return head + paid + names(list, MAX_MESSAGE_LENGTH - head.length - paid.length);
  }

  // Runs the open race once its minute is up: the winner is drawn by the
  // runners' chances, and every bet on it is paid its odds.
  function check() {
    const row = kinerium.openKeibaRoundRow();
    if (row === undefined || now() < row.closes_at) {
      return;
    }

    const runners = runnersOf(row);
    const winner = pickWinner(runners, random());
    const bets = kinerium.keibaBets(row.id);
    const payments = bets
      .filter((placed) => placed.horse === winner.number)
      .map(({ userId, userName, amount }) => ({ userId, userName, amount: payoutFor(amount, winner.odds) }));

    if (!kinerium.resolveKeibaRound(row.id, winner.number, payments)) {
      return;
    }

    const said = describeResult(winner, bets.length, payments);
    if (bar.connected() === 0) {
      notifier.push(said);
      return;
    }

    showingUntil = now() + SHOW_MS;
    bar.send({
      type: "race",
      runners: runners.map(shown),
      winner: winner.number,
      startMs: START_MS,
      runMs: RUN_MS,
      showMs: SHOW_MS
    });
    setTimer(() => notifier.push(said), RACE_MS);
  }

  // Whether a race is on, for the queue: taking bets, or still being run on
  // the bar.
  function busy() {
    return kinerium.openKeibaRoundRow() !== undefined || now() < showingUntil;
  }

  // A race left open by the last run of the server is simply run: its winner
  // never depended on anything that happened while it was down.
  function start() {
    check();
    setInterval(() => {
      try {
        check();
      } catch (error) {
        console.error("kinerium keiba check failed", error);
      }
    }, CHECK_INTERVAL_MS);
  }

  // For the bar overlay: the open race's closing time, its runners and odds,
  // and how many have bet how much, or null.
  function status() {
    const row = kinerium.openKeibaRoundRow();
    if (row === undefined) {
      return null;
    }
    const bets = kinerium.keibaBets(row.id);
    return {
      closesAt: row.closes_at,
      runners: runnersOf(row).map(shown),
      bets: bets.length,
      pool: bets.reduce((sum, placed) => sum + placed.amount, 0)
    };
  }

  return { open, bet, check, start, busy, status };
}

module.exports = {
  createKeiba,
  deal,
  pickWinner,
  payoutFor,
  formatOdds,
  HORSES,
  HORSE_DIR,
  FIELD,
  ROUND_MS,
  RACE_MS,
  START_MS,
  RUN_MS,
  SHOW_MS
};
