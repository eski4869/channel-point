"use strict";

// How often the line is looked at for the game on being over.
const CHECK_INTERVAL_MS = 1000;

// What each game is called in chat.
const LABELS = { prediction: "a prediction", janken: "janken", keiba: "a horse race" };

function capitalized(text) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

// The games chat bets on - predictions, janken, horse races - take turns. One
// at a time is on: it takes bets, then plays out its result, and a game asked
// for meanwhile waits in line until it is over. Each game is in line at most
// once. !bet goes to whichever game is on, so it is the one way to bet on any
// of them.
//
// `games` maps each game's name to the game, which says whether it is on -
// taking bets, waiting for its answer, or still showing its result - with
// busy(), and takes bets with bet(user). Which game is on is read from the
// games themselves, so it survives a restart. The line is kept in memory: a
// restart loses only games that had not opened, so nothing was bet on them.
function createQueue({ games, notifier }) {
  const waiting = [];   // [{ name, open }], first in line first
  let opening = null;   // the game being opened: opening can wait on the game

  function current() {
    return Object.keys(games).find((name) => games[name].busy());
  }

  async function openNow(name, open) {
    opening = name;
    try {
      return await open();
    } finally {
      opening = null;
    }
  }

  // Asks for a game: it opens now when nothing else is on, or waits in line.
  // `open` opens it and returns what to say about it in chat.
  async function request(name, open) {
    const on = opening ?? current();
    if (on === name) {
      return `${capitalized(LABELS[name])} is already on.`;
    }

    if (waiting.some((entry) => entry.name === name)) {
      return `${capitalized(LABELS[name])} is already in line.`;
    }

    if (on === undefined && waiting.length === 0) {
      return openNow(name, open);
    }

    const ahead = [on, ...waiting.map((entry) => entry.name)].filter((game) => game !== undefined);
    waiting.push({ name, open });
    return `${capitalized(LABELS[name])} is in line: it opens after ` +
      `${ahead.map((game) => LABELS[game]).join(", then ")}.`;
  }

  // Opens the first game in line once the one on is over. What it says goes to
  // the notifier: nobody is waiting for an answer to it.
  async function tick() {
    if (opening !== null || current() !== undefined || waiting.length === 0) {
      return;
    }

    const next = waiting.shift();
    const said = await openNow(next.name, next.open);
    if (said !== "") {
      notifier.push(said);
    }
  }

  // !bet: a bet on whichever game is on.
  function bet(user) {
    const on = current();
    if (on === undefined) {
      return "Nothing is taking bets right now. Start a game with !janken or !keiba";
    }
    return games[on].bet(user);
  }

  function start() {
    setInterval(() => {
      tick().catch((error) => console.error("kinerium queue failed", error));
    }, CHECK_INTERVAL_MS);
  }

  // For the bar overlay: the games waiting, first in line first.
  function line() {
    return waiting.map((entry) => entry.name);
  }

  return { request, tick, bet, start, line };
}

module.exports = { createQueue, LABELS };
