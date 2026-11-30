#!/usr/bin/env node
"use strict";

const { connectTwitch } = require("../twitch/connect");

// Lists the channel's channel point rewards, and says which of them this
// application may change.
//
// Read-only. It exists to answer two questions that cannot be answered by
// guessing:
//
//   - what each reward's real title and id are, so actions.js can be written
//     against them rather than against what somebody remembers;
//   - whether this application created each one. Twitch lets a reward be
//     changed only by the application that created it, so a reward that is not
//     manageable here can be heard but never turned off, however much the
//     profile switch would like to.
//
//   node bin/twitch-rewards.js

async function main() {
  const twitch = connectTwitch({ onEvent: () => {}, log: () => {} });
  const rewards = await twitch.rewards();

  if (rewards.length === 0) {
    console.log("This channel has no channel point rewards.");
    return;
  }

  const width = Math.max(...rewards.map((r) => r.title.length));

  console.log("");
  for (const reward of rewards) {
    const state = !reward.enabled ? "off" : reward.paused ? "paused" : "on";
    console.log(
      `  ${reward.title.padEnd(width)}  ${String(reward.cost).padStart(6)}  ` +
        `${state.padEnd(6)}  ${reward.manageable ? "ours" : "not ours"}  ` +
        `${reward.id}`
    );
  }

  const theirs = rewards.filter((r) => !r.manageable);
  console.log("");
  console.log(
    `${rewards.length} rewards, ${rewards.length - theirs.length} of them ours.`
  );

  if (theirs.length > 0) {
    console.log("");
    console.log(
      "The ones marked \"not ours\" were created somewhere else - the Twitch " +
        "dashboard, or Streamer.bot. This server can hear them redeemed but " +
        "cannot enable, pause or refund them. To put them under the profile " +
        "switch they have to be recreated here, which means deleting the " +
        "existing ones and losing their redemption history."
    );
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exitCode = 1;
});
