"use strict";

const fs = require("fs");
const path = require("path");

// Where this server listens, and where it reaches Jump King.
//
// These used to be constants in three different files, which was fine until
// the first time the server had to be started while the real one was live: the
// port it listens on is also the port the OBS overlay sources point at, so
// "just change it" meant changing it in the one place that is also production.
//
// Three layers, each overriding the one before:
//
//   1. the defaults here, which are what the OBS sources and the Streamer.bot
//      actions already point at, so an install that sets nothing behaves as it
//      always has;
//   2. config.local.json, which is not in the repository - the machine's own
//      settings, and the place to put a second copy's port;
//   3. the environment, for a one-off: PORT=8099 npm start.
//
// A local file beats the defaults and the environment beats both, because the
// environment is the most temporary of the three.

const LOCAL_FILE = path.join(__dirname, "config.local.json");

const DEFAULTS = {
  // The overlay sources in OBS point here. Changing it means changing them.
  port: 8080,

  // Loopback. Nothing here is meant to be reachable from off this machine:
  // the overlay is a local browser source and the broker is a local mod.
  host: "127.0.0.1",

  // Jump King HTTP Command Broker, the mod that takes commands for other mods
  // while the game is running.
  brokerBase: "http://127.0.0.1:8081",

  // The Twitch application these accounts authorise.
  //
  // Here rather than only in the environment because an environment variable
  // lives in one terminal window: start the server from a second tab and
  // Twitch silently does not come up. A client id is not a secret - Twitch's
  // own documentation says it is public and may be embedded in a web page -
  // so the only reason it is not in the repository is that it is this
  // machine's, and config.local.json already is.
  twitchClientId: ""
};

function readLocal() {
  try {
    return JSON.parse(fs.readFileSync(LOCAL_FILE, "utf8"));
  } catch (err) {
    if (err.code === "ENOENT") {
      return {};
    }

    // A malformed settings file is worth stopping for. Carrying on with the
    // defaults would start the server on a port nobody expected and look like
    // it had worked.
    throw new Error(`${LOCAL_FILE} is not valid JSON: ${err.message}`);
  }
}

function number(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function load({ env = process.env } = {}) {
  const local = readLocal();

  const config = {
    port: number(env.PORT, number(local.port, DEFAULTS.port)),
    host: env.HOST || local.host || DEFAULTS.host,
    brokerBase: env.BROKER_BASE || local.brokerBase || DEFAULTS.brokerBase,
    twitchClientId:
      env.TWITCH_CLIENT_ID || local.twitchClientId || DEFAULTS.twitchClientId,
    // The radio stream's PC only (docs/radio-stream.md): logins that may do
    // everything there and hand out permissions with `grant`, besides the
    // channel's broadcaster. Names live here, never in code.
    radioOwners: Array.isArray(local.radioOwners) ? local.radioOwners : []
  };

  config.baseUrl = `http://${config.host}:${config.port}`;
  return config;
}

module.exports = { load, DEFAULTS, LOCAL_FILE };
