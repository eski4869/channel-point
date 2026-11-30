#!/usr/bin/env node
"use strict";

const fs = require("fs");
const path = require("path");
const { connectTwitch } = require("../twitch/connect");

// Moves channel point rewards under this application's ownership, so the
// profile switch can actually pause them.
//
// Why this is a three-step job with a manual step in the middle, and cannot be
// one command: Twitch lets only the application that created a reward change
// or delete it. These rewards were created by something else, so this program
// can read them, and can create new ones, and can do nothing at all to the old
// ones. Deleting them is the broadcaster's job, in the Twitch dashboard.
//
//   1. node bin/twitch-reward-migrate.js export
//        Reads every setting into reward-backup.json. Read-only.
//
//   2. Delete the rewards by hand at
//      https://dashboard.twitch.tv/viewer-rewards/channel-points/rewards
//      Titles must be unique, so the old one has to go before the new one can
//      exist. This is the only step that loses anything: a deleted reward's
//      redemption history goes with it.
//
//   3. node bin/twitch-reward-migrate.js create
//        Creates them again from the backup, owned by this application.
//
// Everything these rewards use can be set through the API - cost, prompt,
// colour, cooldowns, per-stream limits. The one thing that cannot is an
// uploaded icon, and `export` says so for any reward that has one.

const BACKUP = path.join(__dirname, "..", "reward-backup.json");

// Exactly the fields Create Custom Rewards accepts. Anything else Twitch
// returns is either derived (is_in_stock) or not ours to set (id, image).
function settingsOf(reward) {
  return {
    title: reward.title,
    cost: reward.cost,
    prompt: reward.prompt || "",
    is_enabled: reward.is_enabled,
    background_color: reward.background_color,
    is_user_input_required: reward.is_user_input_required,

    // Twitch pairs each limit with its own switch, and resets the number to
    // zero if the switch arrives without it. They travel together.
    is_max_per_stream_enabled: reward.max_per_stream_setting.is_enabled,
    max_per_stream: reward.max_per_stream_setting.max_per_stream || 1,
    is_max_per_user_per_stream_enabled:
      reward.max_per_user_per_stream_setting.is_enabled,
    max_per_user_per_stream:
      reward.max_per_user_per_stream_setting.max_per_user_per_stream || 1,
    is_global_cooldown_enabled: reward.global_cooldown_setting.is_enabled,
    global_cooldown_seconds:
      reward.global_cooldown_setting.global_cooldown_seconds || 60,
    should_redemptions_skip_request_queue:
      reward.should_redemptions_skip_request_queue
  };
}

async function allRewards(twitch) {
  const body = await twitch.helix.json(
    "GET",
    `/channel_points/custom_rewards?broadcaster_id=${twitch.channelId}`
  );
  return body.data || [];
}

async function doExport(twitch, only) {
  const rewards = await allRewards(twitch);
  const wanted = only
    ? rewards.filter((r) => only.includes(r.title.trim().toLowerCase()))
    : rewards;

  if (wanted.length === 0) {
    console.log("Nothing matched. Titles on this channel:");
    for (const r of rewards) {
      console.log(`  ${r.title}`);
    }
    return 1;
  }

  const saved = {
    channel: twitch.channelId,
    exported: new Date().toISOString(),
    rewards: wanted.map((r) => ({
      was: { id: r.id, paused: r.is_paused, hadIcon: r.image !== null },
      settings: settingsOf(r)
    }))
  };

  fs.writeFileSync(BACKUP, JSON.stringify(saved, null, 2) + "\n");

  console.log(`Saved ${wanted.length} rewards to ${BACKUP}`);
  console.log("");
  for (const r of wanted) {
    console.log(
      `  ${r.title.padEnd(16)} ${String(r.cost).padStart(6)}` +
        (r.image ? "   HAS AN UPLOADED ICON - it cannot be restored by API" : "")
    );
  }

  const icons = wanted.filter((r) => r.image !== null);
  console.log("");
  console.log("Next, by hand:");
  console.log(
    "  https://dashboard.twitch.tv/viewer-rewards/channel-points/rewards"
  );
  console.log(
    "  Delete the rewards listed above. Titles must be unique, so the old"
  );
  console.log("  one has to go before the new one can be made.");
  console.log("  Their redemption history goes with them.");
  if (icons.length > 0) {
    console.log(
      `  ${icons.length} of them have an uploaded icon, which you will have to`
    );
    console.log("  upload again afterwards.");
  }
  console.log("");
  console.log("Then: node bin/twitch-reward-migrate.js create");
  return 0;
}

async function doCreate(twitch) {
  if (!fs.existsSync(BACKUP)) {
    console.error(`No ${BACKUP} - run "export" first.`);
    return 1;
  }

  const saved = JSON.parse(fs.readFileSync(BACKUP, "utf8"));

  if (saved.channel !== twitch.channelId) {
    console.error(
      `That backup is for channel ${saved.channel}, this is ${twitch.channelId}.`
    );
    return 1;
  }

  const existing = new Map(
    (await allRewards(twitch)).map((r) => [r.title.trim().toLowerCase(), r])
  );

  let made = 0;
  let blocked = 0;

  for (const { settings } of saved.rewards) {
    const key = settings.title.trim().toLowerCase();
    const clash = existing.get(key);

    if (clash) {
      // Not an error worth stopping for: it is the normal state before the
      // manual deletion, and saying which ones are still in the way is more
      // use than refusing the whole run.
      console.log(`  still there  ${settings.title} - delete it first`);
      blocked += 1;
      continue;
    }

    try {
      await twitch.helix.json(
        "POST",
        `/channel_points/custom_rewards?broadcaster_id=${twitch.channelId}`,
        settings
      );
      console.log(`  created      ${settings.title}`);
      made += 1;
    } catch (err) {
      console.log(`  FAILED       ${settings.title} - ${err.message}`);
    }
  }

  console.log("");
  console.log(`${made} created, ${blocked} still waiting to be deleted.`);

  if (made > 0) {
    console.log("");
    console.log(
      "The new ones are owned by this application, so the profile switch can"
    );
    console.log("pause them. Check with: npm run twitch-rewards");
    console.log("");
    console.log(
      "The backup is kept. Nothing reads it again, but it is the only record"
    );
    console.log("of what these were before.");
  }

  return 0;
}

async function main() {
  const what = process.argv[2];
  const onlyArg = process.argv.indexOf("--only");
  const only =
    onlyArg === -1
      ? null
      : (process.argv[onlyArg + 1] || "")
          .split(",")
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean);

  if (what !== "export" && what !== "create") {
    console.error("usage: node bin/twitch-reward-migrate.js export|create");
    console.error('       ... export --only "Super Saiyan,Kamehameha"');
    process.exitCode = 1;
    return;
  }

  const twitch = connectTwitch({ onEvent: () => {}, log: () => {} });

  // `exitCode` rather than `exit()`. Exiting while Node still holds a handle
  // from the requests just made aborts the process from inside libuv, which
  // prints an assertion failure after output that was perfectly fine - and
  // would hide a real failure just as well as it hides a success.
  process.exitCode =
    what === "export" ? await doExport(twitch, only) : await doCreate(twitch);
}

main().catch((err) => {
  console.error(err.stack || err.message);
  process.exitCode = 1;
});
