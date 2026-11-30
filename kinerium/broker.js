"use strict";

// Jump King HTTP Command Broker: a mod that takes commands for other mods over
// HTTP while the game is running. It answers 202 once a command is queued for
// the game, 400 when no mod has registered the target, and nothing at all when
// the game is not running.
// Where it listens is a setting rather than a constant, because the mod's own
// port is a setting too - see config.js.
const BROKER = require("../config").load().brokerBase;

// The broker is on this machine and answers at once. Longer than this, it is not
// going to.
const TIMEOUT_MS = 2000;

// Resolves once the broker has queued the command; throws otherwise.
async function sendCommand(target, command, { base = BROKER } = {}) {
  const url = `${base}/command?target=${encodeURIComponent(target)}` +
    `&command=${encodeURIComponent(command)}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });

  if (res.status !== 202) {
    throw new Error(`broker answered ${res.status}: ${await res.text()}`);
  }
}

// The same, for a target that takes more than a `command`.
//
// The broker owns only `target`; every other parameter belongs to the mod that
// registered it - a save state's `key`, a radio program's `user`. `sendCommand`
// above covers the common case of one command and nothing else, and this covers
// the rest without every caller building a query string of its own.
async function send(target, params, { base = BROKER } = {}) {
  const query = new URLSearchParams({ target, ...params }).toString();
  const res = await fetch(`${base}/command?${query}`, {
    signal: AbortSignal.timeout(TIMEOUT_MS)
  });

  if (res.status !== 202) {
    throw new Error(`broker answered ${res.status}: ${await res.text()}`);
  }
}

// A mod's published state (GET /states?target=...), parsed. Null when the mod
// has nothing to say right now (204: no level running). Throws when the broker
// is not answering or the target is unknown (the mod is not installed).
async function readState(target, { base = BROKER } = {}) {
  const res = await fetch(`${base}/states?target=${encodeURIComponent(target)}`, {
    signal: AbortSignal.timeout(TIMEOUT_MS)
  });

  if (res.status === 204) {
    return null;
  }

  if (res.status !== 200) {
    throw new Error(`broker answered ${res.status}: ${await res.text()}`);
  }

  return res.json();
}

module.exports = { sendCommand, send, readState };
