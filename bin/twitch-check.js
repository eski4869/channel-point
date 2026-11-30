#!/usr/bin/env node
"use strict";

const { createTokenStore } = require("../twitch/tokens");
const { ACCOUNTS } = require("../twitch/accounts");
const { load } = require("../config");

// Checks everything that has to be true before this system can take over, and
// says which of them is not. Read-only: it opens a socket, subscribes, waits
// for a moment and closes. Nothing is said in chat, nothing reaches the game.
//
// It exists so the first attempt reports what is wrong rather than just not
// working. Every line below is a thing that was going to be found out the hard
// way otherwise - a missing scope, a lapsed authorisation, a broker that is
// not running because the game is not open.
//
//   node bin/twitch-check.js

const WAIT_MS = 6000;

let failures = 0;

function ok(what, detail) {
  console.log(`  ok    ${what}${detail ? ` - ${detail}` : ""}`);
}

function bad(what, detail) {
  failures += 1;
  console.log(`  FAIL  ${what}${detail ? ` - ${detail}` : ""}`);
}

function note(what) {
  console.log(`        ${what}`);
}

async function main() {
  const config = load();

  console.log("");
  console.log("Config");
  ok("server", `${config.baseUrl}`);
  ok("broker", config.brokerBase);

  console.log("");
  console.log("Application");

  // Read the way the server reads it, not from the environment. A check that
  // looks somewhere else than the thing it is checking will one day report a
  // problem that does not exist, which is worse than not checking: it sends
  // somebody to fix a setting that was already right.
  if (!config.twitchClientId) {
    bad("client id", "not set");
    note("Register a public client at https://dev.twitch.tv/console/apps,");
    note("then put its Client ID in config.local.json as twitchClientId");
    done();
    return;
  }
  ok("client id", "set (config.local.json or TWITCH_CLIENT_ID)");

  const store = createTokenStore();
  console.log("");
  console.log("Accounts");

  for (const [name, account] of Object.entries(ACCOUNTS)) {
    const entry = store.get(name);

    if (!entry) {
      const optional = name === "bot";
      (optional ? note : bad)(
        `${name} is not authorised` +
          (optional ? " (optional - the broadcaster would answer instead)" : "")
      );
      if (!optional) {
        note(`Run: npm run twitch-login ${name}`);
      }
      continue;
    }

    const granted = new Set(entry.scope || []);
    const missing = account.scopes.filter((s) => !granted.has(s));

    if (missing.length > 0) {
      bad(`${name} (${entry.login})`, `missing scope: ${missing.join(", ")}`);
      note(`Run: npm run twitch-login ${name}`);
    } else {
      ok(`${name} (${entry.login})`, `${granted.size} scopes`);
    }
  }

  if (!store.get("broadcaster")) {
    done();
    return;
  }

  // Only now, with a broadcaster token that has what it needs, is it worth
  // asking Twitch anything.
  const { connectTwitch } = require("../twitch/connect");

  console.log("");
  console.log("Twitch");

  let twitch;
  try {
    twitch = connectTwitch({ onEvent: () => {}, log: () => {} });
    ok("token accepted", `channel id ${twitch.channelId}`);
  } catch (err) {
    bad("could not use the broadcaster token", err.message);
    done();
    return;
  }

  let rewards = [];
  try {
    rewards = await twitch.rewards();
    const ours = rewards.filter((r) => r.manageable).length;
    ok(
      "rewards readable",
      `${rewards.length} rewards, ${ours} of them changeable from here`
    );
  } catch (err) {
    bad("could not read the rewards", err.message);
  }

  // The titles actions.js matches on, against the titles the channel has.
  const { createActions } = require("../actions");
  const wanted = createActions({
    say: async () => {},
    broker: async () => {},
    video: () => true,
    quiz: async () => ({}),
    news: async () => "",
    chat: async () => ({ reply: "" }),
    notifier: { take: () => "" },
    profiles: { isRewardGroupOn: () => true, status: () => ({ name: "" }) },
    wait: async () => {}
  })
    .filter((a) => a.on.reward)
    .map((a) => a.on.reward);

  const have = new Set(rewards.map((r) => r.title.trim().toLowerCase()));
  const unmatched = wanted.filter((t) => !have.has(t.trim().toLowerCase()));

  console.log("");
  console.log("Actions against this channel's rewards");

  if (rewards.length === 0) {
    note("no rewards to check against");
  } else if (unmatched.length === 0) {
    ok("every reward action matches a real reward");
  } else {
    bad(`${unmatched.length} reward actions match nothing`, unmatched.join(", "));
    note("Titles this channel actually has:");
    for (const reward of rewards) {
      note(`  ${reward.title}`);
    }
    note("Fix the titles in actions.js, or pin ids with on.rewardId");
  }

  // The socket: the one thing that cannot be checked any way but doing it.
  console.log("");
  console.log("Connection");

  const problems = [];
  const live = connectTwitch({
    onEvent: () => {},
    log: (text) => {
      if (/could NOT subscribe|revoked|closed \(4/.test(text)) {
        problems.push(text.trim());
      }
    }
  });

  live.start();
  await new Promise((r) => setTimeout(r, WAIT_MS));

  if (live.isConnected() && problems.length === 0) {
    ok("socket open and both subscriptions accepted");
  } else {
    bad("the socket did not come up cleanly");
    for (const problem of problems) {
      note(problem);
    }
    if (!live.isConnected()) {
      note("not connected after " + WAIT_MS / 1000 + "s");
    }
  }

  live.stop();

  // The game, which is simply not running most of the time.
  console.log("");
  console.log("Jump King");
  try {
    const res = await fetch(`${config.brokerBase}/targets`, {
      signal: AbortSignal.timeout(2000)
    });
    ok("broker answering", (await res.text()).trim().replace(/\s+/g, " "));
  } catch {
    note("not answering - the game is not running, which is normal");
  }

  done();
}

function done() {
  console.log("");
  if (failures === 0) {
    console.log("Ready. Start with TWITCH_OBSERVE=1 first to watch it receive");
    console.log("events without acting on them, while Streamer.bot still runs.");
  } else {
    console.log(`${failures} thing${failures === 1 ? "" : "s"} to fix first.`);
  }
  console.log("");
  process.exitCode = failures === 0 ? 0 : 1;
}

main().catch((err) => {
  console.error(err.stack || err.message);
  process.exitCode = 1;
});
