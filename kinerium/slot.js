"use strict";

const { formatKinerium } = require("./kinerium");

// What a spin costs.
const STAKE = 50;

// Each reel stops on one of these, with these chances in a hundred.
const SYMBOLS = [
  { symbol: "seven", weight: 5 },
  { symbol: "star", weight: 10 },
  { symbol: "bell", weight: 15 },
  { symbol: "lemon", weight: 30 },
  { symbol: "cherry", weight: 40 }
];
const TOTAL_WEIGHT = 100;

// What a spin pays back, the stake included. Something comes back about two
// spins in three, and on average 95% of what was put in: the slot takes a
// little, so it cannot become a way to make points. 7 7 7 is one spin in 8000.
const THREE_OF_A_KIND = { seven: 1000, star: 500, bell: 250, lemon: 150, cherry: 100 };
const TWO_CHERRIES = 75;
const TWO_OF_ANYTHING_ELSE = 50;

// How long the reels take on the bar overlay before the result shows.
const SPIN_MS = 2600;

// How each symbol reads in chat.
const EMOJI = { seven: "7", star: "⭐", bell: "🔔", lemon: "🍋", cherry: "🍒" };

// Turns one random number in [0, 1) into where a reel stops.
function reelStop(draw) {
  let position = draw * TOTAL_WEIGHT;
  let i = 0;
  while (i < SYMBOLS.length - 1 && position >= SYMBOLS[i].weight) {
    position -= SYMBOLS[i].weight;
    i++;
  }
  return SYMBOLS[i].symbol;
}

function payoutFor(reels) {
  const counts = new Map();
  for (const symbol of reels) {
    counts.set(symbol, (counts.get(symbol) ?? 0) + 1);
  }

  for (const [symbol, count] of counts) {
    if (count === 3) return THREE_OF_A_KIND[symbol];
    if (count === 2) return symbol === "cherry" ? TWO_CHERRIES : TWO_OF_ANYTHING_ELSE;
  }
  return 0;
}

function describe(reels) {
  return reels.map((symbol) => EMOJI[symbol]).join(" ");
}

// !slot: spins three reels for STAKE. The points move at once. With the bar
// overlay open, the reels spin there and nothing is answered: the screen shows
// it. A spin that comes out ahead is said in chat once the reels have stopped -
// saying it straight away would give the ending away. Without the bar open,
// every result is the answer.
function createSlot({ kinerium, bar, notifier, random = Math.random, setTimer = setTimeout }) {
  function spin({ userId, userName }) {
    const reels = [reelStop(random()), reelStop(random()), reelStop(random())];
    const payout = payoutFor(reels);

    if (kinerium.playSlot(userId, userName, STAKE, payout, reels) === "short") {
      return `${userName} needs ${formatKinerium(STAKE)} to spin ` +
        `(balance: ${formatKinerium(kinerium.balanceOf(userId))})`;
    }

    const gain = payout - STAKE;
    const outcome = payout === 0
      ? `no win, -${formatKinerium(STAKE)}`
      : gain === 0
        ? `${payout} back, even`
        : `${payout} back, +${formatKinerium(gain)}`;

    const result = `${userName}'s slot: ${describe(reels)} - ${outcome} ` +
      `(balance: ${formatKinerium(kinerium.balanceOf(userId))})`;

    if (bar.connected() === 0) {
      return result;
    }

    bar.send({ type: "slot", userName, reels, payout, gain });
    if (gain > 0) {
      setTimer(() => notifier.push(result), SPIN_MS);
    }
    return "";
  }

  return { spin };
}

module.exports = {
  createSlot,
  reelStop,
  payoutFor,
  SYMBOLS,
  STAKE,
  THREE_OF_A_KIND,
  SPIN_MS
};
