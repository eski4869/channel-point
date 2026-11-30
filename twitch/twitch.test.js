"use strict";

const test = require("node:test");
const assert = require("node:assert");

const { readProgram, isProgram } = require("../radio/program");
const { createRouter } = require("../events/router");
const { createSchedule } = require("../events/schedule");
const { createProfiles } = require("../profiles");
const { createRadioCommands } = require("../radio/commands");

const fs = require("fs");
const os = require("os");
const path = require("path");

function tempFile(name) {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), "cp-")), name);
}

// --- Radio programs -------------------------------------------------------
//
// The thing that decides whether a line of chat reaches Jump King at all. The
// action this replaces forwarded every message, conversation included.

test("a program reads into steps and a frame count", () => {
  const read = readProgram("jr35 w10 l5");
  assert.deepStrictEqual(read.steps, [
    { input: "jr", frames: 35 },
    { input: "w", frames: 10 },
    { input: "l", frames: 5 }
  ]);
  assert.strictEqual(read.frames, 50);
});

test("a program written without spaces reads the same", () => {
  assert.deepStrictEqual(
    readProgram("jr35w10l5").steps,
    readProgram("jr35 w10 l5").steps
  );
});

test("a step with no number holds for the default 35", () => {
  assert.deepStrictEqual(readProgram("j").steps, [{ input: "j", frames: 35 }]);
});

test("jrl is jr then l, because only j combines", () => {
  assert.deepStrictEqual(readProgram("jrl").steps, [
    { input: "jr", frames: 35 },
    { input: "l", frames: 35 }
  ]);
});

test("o and p are presses and take no count", () => {
  assert.deepStrictEqual(readProgram("op").steps, [
    { input: "o", frames: 1 },
    { input: "p", frames: 1 }
  ]);
});

test("ordinary conversation is not a program", () => {
  for (const said of [
    "hello",
    "がんばれ",
    "that was so close",
    "!balance",
    "gg",
    "https://example.com"
  ]) {
    assert.strictEqual(isProgram(said), false, `"${said}" should not be one`);
  }
});

test("a step longer than the limit is refused", () => {
  assert.ok(readProgram("j9999").error);
});

test("a program longer than the total limit is refused", () => {
  assert.ok(readProgram("j600 j600 j600 j600").error);
});

// --- The router -----------------------------------------------------------

test("a chat message is read into the shape actions see", async () => {
  const seen = [];
  const router = createRouter({
    actions: [{ name: "x", on: { chat: true }, run: (i) => seen.push(i) }]
  });

  await router.dispatch({
    type: "channel.chat.message",
    event: {
      broadcaster_user_id: "1",
      chatter_user_id: "9",
      chatter_user_login: "alice",
      chatter_user_name: "Alice",
      message_id: "m1",
      message: { text: "!balance" }
    }
  });

  assert.strictEqual(seen.length, 1);
  assert.strictEqual(seen[0].userId, "9");
  assert.strictEqual(seen[0].login, "alice");
  assert.strictEqual(seen[0].userName, "Alice");
  assert.strictEqual(seen[0].text, "!balance");
});

test("a command typed as a reply still reads as the command", async () => {
  const seen = [];
  const router = createRouter({
    actions: [{ name: "x", on: { chat: true }, run: (i) => seen.push(i) }]
  });

  // Twitch puts the parent's display name on the front of a reply's text.
  await router.dispatch({
    type: "channel.chat.message",
    event: {
      broadcaster_user_id: "1",
      chatter_user_id: "9",
      chatter_user_login: "alice",
      chatter_user_name: "Alice",
      message_id: "m2",
      message: { text: "@Bob !balance" },
      reply: { parent_message_id: "m1" }
    }
  });

  assert.strictEqual(seen[0].text, "!balance");
  assert.strictEqual(seen[0].replyTo, "m1");
});

test("a /me message loses its wrapper", async () => {
  const seen = [];
  const router = createRouter({
    actions: [{ name: "x", on: { chat: true }, run: (i) => seen.push(i) }]
  });

  await router.dispatch({
    type: "channel.chat.message",
    event: {
      broadcaster_user_id: "1",
      chatter_user_id: "9",
      chatter_user_login: "alice",
      chatter_user_name: "Alice",
      message_id: "m3",
      message: { text: "\u0001ACTION !omikuji\u0001" }
    }
  });

  assert.strictEqual(seen[0].text, "!omikuji");
});

test("a redemption reaches the action matching its reward title", async () => {
  const woken = [];
  const router = createRouter({
    actions: [
      { name: "quiz", on: { reward: "Quiz" }, run: () => woken.push("quiz") },
      { name: "news", on: { reward: "News" }, run: () => woken.push("news") },
      { name: "chat", on: { chat: true }, run: () => woken.push("chat") }
    ]
  });

  await router.dispatch({
    type: "channel.channel_points_custom_reward_redemption.add",
    event: {
      id: "r1",
      broadcaster_user_id: "1",
      user_id: "9",
      user_login: "alice",
      user_name: "Alice",
      user_input: "",
      status: "unfulfilled",
      reward: { id: "rw1", title: "Quiz", cost: 500 }
    }
  });

  assert.deepStrictEqual(woken, ["quiz"]);
});

test("a reward title matches whatever its case and spacing", async () => {
  const woken = [];
  const router = createRouter({
    actions: [
      { name: "movie", on: { reward: "Short Movie" }, run: () => woken.push("movie") }
    ]
  });

  await router.dispatch({
    type: "channel.channel_points_custom_reward_redemption.add",
    event: {
      id: "r2",
      reward: { id: "rw2", title: "  short movie  ", cost: 30 },
      user_name: "Alice"
    }
  });

  assert.deepStrictEqual(woken, ["movie"]);
});

test("a reward id matches even once the title has been renamed", async () => {
  const woken = [];
  const router = createRouter({
    actions: [
      {
        name: "movie",
        on: { reward: "Short Movie", rewardId: "rw2" },
        run: () => woken.push("movie")
      }
    ]
  });

  await router.dispatch({
    type: "channel.channel_points_custom_reward_redemption.add",
    event: {
      id: "r3",
      reward: { id: "rw2", title: "Something Else Entirely", cost: 30 },
      user_name: "Alice"
    }
  });

  assert.deepStrictEqual(woken, ["movie"]);
});

test("one action failing does not stop the others", async () => {
  const router = createRouter({
    actions: [
      { name: "bad", on: { chat: true }, run: () => { throw new Error("no"); } },
      { name: "good", on: { chat: true }, run: () => "fine" }
    ],
    log: () => {}
  });

  const results = await router.dispatch({
    type: "channel.chat.message",
    event: { message: { text: "hi" }, chatter_user_name: "Alice" }
  });

  assert.strictEqual(results.find((r) => r.action === "bad").error, "no");
  assert.strictEqual(results.find((r) => r.action === "good").result, "fine");
});

// --- Profiles -------------------------------------------------------------

test("every command is on under the normal profile", () => {
  const profiles = createProfiles({ file: tempFile("p.state") });
  for (const name of ["ssj", "kamehameha", "movie", "slot", "balance"]) {
    assert.strictEqual(profiles.isCommandOn(name), true, name);
  }
});

test("speedrun turns off only what changes the game", () => {
  const profiles = createProfiles({ file: tempFile("p.state") });
  profiles.set("speedrun");

  // These reach into Jump King and alter the run.
  for (const off of ["ssj", "kamehameha", "genkidama", "dragonball"]) {
    assert.strictEqual(profiles.isCommandOn(off), false, `${off} should be off`);
  }

  // These do not. A video plays on the overlay; the game never sees it.
  for (const on of ["movie", "premium", "balance", "ranking", "slot", "janken", "heart"]) {
    assert.strictEqual(profiles.isCommandOn(on), true, `${on} should be on`);
  }
});

test("a command in no group is on, so a new one works without being listed", () => {
  const profiles = createProfiles({ file: tempFile("p.state") });
  profiles.set("speedrun");
  assert.strictEqual(profiles.isCommandOn("something-brand-new"), true);
});

test("the profile that is on survives a restart", () => {
  const file = tempFile("p.state");
  createProfiles({ file }).set("speedrun");
  assert.strictEqual(createProfiles({ file }).status().name, "speedrun");
});

test("an unknown profile name changes nothing", () => {
  const profiles = createProfiles({ file: tempFile("p.state") });
  assert.strictEqual(profiles.set("nonsense"), null);
  assert.strictEqual(profiles.status().name, "normal");
});

test("a refusal says which profile stopped it", () => {
  const profiles = createProfiles({ file: tempFile("p.state") });
  profiles.set("speedrun");
  assert.match(profiles.refusal("ssj"), /can.t be used right now/);
  assert.match(profiles.refusal("ssj"), /speedrun mode/);
  assert.match(profiles.refusal("ssj"), /No kinerium was spent/);
});

// --- Radio commands -------------------------------------------------------

test("a program is passed to the broker exactly as it was typed", () => {
  const radio = createRadioCommands();
  const sent = radio.read("jr35 w10", { login: "alice" });

  assert.strictEqual(sent.kind, "program");
  assert.strictEqual(sent.target, "radio_control");
  assert.strictEqual(sent.params.command, "jr35 w10");
  assert.strictEqual(sent.params.user, "alice");
});

test("conversation in the radio channel reaches nothing", () => {
  const radio = createRadioCommands();
  assert.strictEqual(radio.read("nice jump", { login: "alice" }), null);
});

test("a program is refused while its group is off", () => {
  const radio = createRadioCommands({ isGroupOn: () => false });
  assert.strictEqual(radio.read("jr35", { login: "alice" }).kind, "off");
});

// --- The schedule ---------------------------------------------------------

test("a job runs again and again", async () => {
  const schedule = createSchedule();
  let runs = 0;

  // Sub-second periods are not what this is for, but they are what a test can
  // wait for.
  schedule.every("tick", 0.01, () => {
    runs += 1;
  });

  await schedule.wait(120);
  schedule.stop();

  assert.ok(runs >= 3, `ran ${runs} times`);
});

test("a job that throws runs again next time", async () => {
  const schedule = createSchedule({ log: () => {} });
  let runs = 0;

  schedule.every("bad", 0.01, () => {
    runs += 1;
    throw new Error("no");
  });

  await schedule.wait(120);
  schedule.stop();

  assert.ok(runs >= 3, `ran ${runs} times`);
});

test("a slow job does not pile up copies of itself", async () => {
  const schedule = createSchedule();
  let running = 0;
  let most = 0;

  schedule.every("slow", 0.01, async () => {
    running += 1;
    most = Math.max(most, running);
    await new Promise((r) => setTimeout(r, 40));
    running -= 1;
  });

  await schedule.wait(200);
  schedule.stop();

  assert.strictEqual(most, 1);
});

test("stopping the schedule stops the jobs", async () => {
  const schedule = createSchedule();
  let runs = 0;

  schedule.every("tick", 0.01, () => {
    runs += 1;
  });

  await schedule.wait(50);
  schedule.stop();
  const after = runs;

  await new Promise((r) => setTimeout(r, 60));
  assert.strictEqual(runs, after);
});

test("two jobs cannot share a name", () => {
  const schedule = createSchedule();
  schedule.every("one", 10, () => {});
  assert.throws(() => schedule.every("one", 10, () => {}));
  schedule.stop();
});

// --- The profile chat command ---------------------------------------------

const { createActions } = require("../actions");

function profileSetup() {
  const said = [];
  const profiles = createProfiles({ file: tempFile("p.state") });
  const actions = createActions({
    say: async (m) => said.push(m),
    broker: async () => {},
    video: () => true,
    quiz: async () => ({}),
    news: async () => "",
    chat: async () => ({ reply: "" }),
    notifier: { take: () => "" },
    profiles,
    wait: async () => {}
  });

  return { said, profiles, router: createRouter({ actions, log: () => {} }) };
}

function chatEvent(text, who = {}) {
  return {
    type: "channel.chat.message",
    event: {
      broadcaster_user_id: "1",
      chatter_user_id: who.id || "9",
      chatter_user_login: "alice",
      chatter_user_name: who.name || "Alice",
      message_id: "m",
      message: { text },
      badges: who.badges || []
    }
  };
}

test("anyone may ask which mode is on", async () => {
  const { said, router } = profileSetup();
  await router.dispatch(chatEvent("!mode"));
  assert.match(said.join(" "), /Mode: normal/);
});

test("a viewer cannot change the profile", async () => {
  const { said, profiles, router } = profileSetup();
  await router.dispatch(chatEvent("!profile speedrun"));

  assert.strictEqual(profiles.status().name, "normal");
  assert.match(said.join(" "), /only the streamer/);
});

test("the broadcaster can change the profile", async () => {
  const { said, profiles, router } = profileSetup();
  await router.dispatch(chatEvent("!profile speedrun", { id: "1" }));

  assert.strictEqual(profiles.status().name, "speedrun");
  assert.match(said.join(" "), /speedrun/);
});

test("a moderator can change the profile", async () => {
  const { profiles, router } = profileSetup();
  await router.dispatch(
    chatEvent("!profile speedrun", { badges: [{ set_id: "moderator" }] })
  );

  assert.strictEqual(profiles.status().name, "speedrun");
});

test("an unknown profile name is refused with the list", async () => {
  const { said, profiles, router } = profileSetup();
  await router.dispatch(chatEvent("!mode turbo", { id: "1" }));

  assert.strictEqual(profiles.status().name, "normal");
  assert.match(said.join(" "), /no mode called "turbo"/);
});

test("speedrun stops a Super Saiyan redemption reaching the game", async () => {
  const sent = [];
  const said = [];
  const profiles = createProfiles({ file: tempFile("p.state") });
  profiles.set("speedrun");

  const actions = createActions({
    say: async (m) => said.push(m),
    broker: async (target, params) => sent.push(`${target}:${params.command}`),
    video: () => true,
    quiz: async () => ({}),
    news: async () => "",
    chat: async () => ({ reply: "" }),
    notifier: { take: () => "" },
    profiles,
    wait: async () => {}
  });

  const router = createRouter({ actions, log: () => {} });

  await router.dispatch({
    type: "channel.channel_points_custom_reward_redemption.add",
    event: {
      id: "r", reward: { id: "x", title: "Super Saiyan", cost: 300 },
      user_name: "Alice"
    }
  });

  assert.deepStrictEqual(sent, [], "nothing should have reached the game");
  assert.match(
    said.join(" "),
    /Super Saiyan can't be used right now - the stream is in speedrun mode/
  );
});

test("the same redemption reaches the game under normal", async () => {
  const sent = [];
  const profiles = createProfiles({ file: tempFile("p.state") });

  const actions = createActions({
    say: async () => {},
    broker: async (target, params) => sent.push(`${target}:${params.command}`),
    video: () => true,
    quiz: async () => ({}),
    news: async () => "",
    chat: async () => ({ reply: "" }),
    notifier: { take: () => "" },
    profiles,
    wait: async () => {}
  });

  const router = createRouter({ actions, log: () => {} });

  await router.dispatch({
    type: "channel.channel_points_custom_reward_redemption.add",
    event: {
      id: "r", reward: { id: "x", title: "Super Saiyan", cost: 300 },
      user_name: "Alice"
    }
  });

  assert.deepStrictEqual(sent, ["super_saiyan:activate"]);
});

// --- The command route under a profile ------------------------------------
//
// The gate has to sit before the charge. Points taken for something that did
// not happen would have to be given back, and channel points cannot be - which
// is the whole reason the switch exists.

const { createCommands } = require("../kinerium/commands");

function fakeKinerium() {
  const spends = [];
  return {
    spends,
    spend: (userId, userName, cost, name) => {
      spends.push(`${name}:${cost}`);
      return 1;
    },
    refund: () => {},
    balanceOf: () => 10000,
    xpOf: () => 0
  };
}

test("a command the profile has turned off is refused", async () => {
  const kin = fakeKinerium();
  const profiles = createProfiles({ file: tempFile("p.state") });
  profiles.set("speedrun");

  const commands = createCommands(kin, {
    video: () => true,
    weather: () => "",
    superSaiyan: () => {},
    stage: () => {}
  }, {
    isAllowed: profiles.isCommandOn,
    refusal: (name, user) => `${user.userName}: ${profiles.refusal(name)}`
  });

  const said = await commands.run("!ssj", { userId: "9", userName: "Alice" });

  assert.match(said, /!ssj can't be used right now - the stream is in speedrun mode/);
  assert.match(said, /No kinerium was spent/);
  assert.deepStrictEqual(kin.spends, [], "nothing should have been charged");
});

test("the same command charges and runs under normal", async () => {
  const kin = fakeKinerium();
  const profiles = createProfiles({ file: tempFile("p.state") });
  let fired = null;

  const commands = createCommands(kin, {
    video: () => true,
    weather: () => "",
    superSaiyan: (c) => { fired = c; },
    stage: () => {}
  }, {
    isAllowed: profiles.isCommandOn,
    refusal: (name, user) => `${user.userName}: ${profiles.refusal(name)}`
  });

  await commands.run("!ssj", { userId: "9", userName: "Alice" });

  assert.strictEqual(fired, "activate");
  assert.deepStrictEqual(kin.spends, ["ssj:300"]);
});

test("without a profile switch every command runs as before", async () => {
  const kin = fakeKinerium();
  let fired = null;

  const commands = createCommands(kin, {
    video: () => true,
    weather: () => "",
    superSaiyan: (c) => { fired = c; },
    stage: () => {}
  }, {});

  await commands.run("!ssj", { userId: "9", userName: "Alice" });
  assert.strictEqual(fired, "activate");
});

// --- Modes by their own name ----------------------------------------------

test("!speedrun switches without naming a command word", async () => {
  const { profiles, router } = profileSetup();
  await router.dispatch(chatEvent("!speedrun", { id: "1" }));
  assert.strictEqual(profiles.status().name, "speedrun");
});

test("!custommap switches too", async () => {
  const { profiles, router } = profileSetup();
  await router.dispatch(chatEvent("!custommap", { id: "1" }));
  assert.strictEqual(profiles.status().name, "custommap");
});

test("a viewer cannot switch with the short form either", async () => {
  const { said, profiles, router } = profileSetup();
  await router.dispatch(chatEvent("!speedrun"));
  assert.strictEqual(profiles.status().name, "normal");
  assert.match(said.join(" "), /only the streamer/);
});

test("!mode reports without changing anything", async () => {
  const { said, profiles, router } = profileSetup();
  await router.dispatch(chatEvent("!mode", { id: "1" }));
  assert.strictEqual(profiles.status().name, "normal");
  assert.match(said.join(" "), /Mode: normal/);
  assert.match(said.join(" "), /!speedrun/);
});

test("an unrelated command is not read as a mode", async () => {
  const { said, router } = profileSetup();
  await router.dispatch(chatEvent("!balance", { id: "1" }));
  assert.deepStrictEqual(said, []);
});

test("speedrun pauses exactly the three that change the game", () => {
  const profiles = createProfiles({ file: tempFile("p.state") });
  profiles.set("speedrun");
  const { on, off } = profiles.rewardTitles();

  assert.deepStrictEqual(
    [...off].sort(),
    ["Kamehameha", "Random Emote", "Super Saiyan"]
  );
  assert.ok(on.includes("Short Movie"), "videos play on the overlay, not in the game");
  assert.ok(on.includes("Quiz"));
});

test("custommap restricts nothing but is its own mode", () => {
  const profiles = createProfiles({ file: tempFile("p.state") });
  profiles.set("custommap");

  assert.strictEqual(profiles.status().name, "custommap");
  assert.deepStrictEqual(profiles.rewardTitles().off, []);
  assert.strictEqual(profiles.isCommandOn("ssj"), true);
});

test("a watcher is told when the mode changes, and not when it does not", () => {
  const profiles = createProfiles({ file: tempFile("p.state") });
  const seen = [];
  profiles.onChange((status) => seen.push(status.name));

  profiles.set("speedrun");
  profiles.set("speedrun");
  profiles.set("normal");

  assert.deepStrictEqual(seen, ["speedrun", "normal"]);
});

// --- Command aliases ------------------------------------------------------
//
// A viewer reads "Super Saiyan" on the reward and types !supersaiyan. Before
// these, that was not a command, so nothing answered - and a command that
// answers nothing looks exactly like a broken one.

function aliasSetup(mode) {
  const spends = [];
  const profiles = createProfiles({ file: tempFile("p.state") });
  if (mode) profiles.set(mode);

  const kin = {
    spend: (u, n, c, name) => { spends.push(name); return 1; },
    refund: () => {},
    balanceOf: () => 9999,
    xpOf: () => 0
  };

  const commands = createCommands(kin, {
    video: () => true, weather: () => "", superSaiyan: () => {}, stage: () => {}
  }, {
    isAllowed: profiles.isCommandOn,
    refusal: (name, user) => `${user.userName}: ${profiles.refusal(name)}`
  });

  return { commands, spends };
}

test("!supersaiyan runs the same command as !ssj", async () => {
  const { commands, spends } = aliasSetup();
  const said = await commands.run("!supersaiyan", { userId: "9", userName: "Alice" });

  assert.match(said, /used !ssj/);
  assert.deepStrictEqual(spends, ["ssj"]);
});

test("an alias is refused by the mode just as the real name is", async () => {
  const { commands, spends } = aliasSetup("speedrun");
  const said = await commands.run("!supersaiyan", { userId: "9", userName: "Alice" });

  assert.match(said, /!ssj can't be used right now - the stream is in speedrun mode/);
  assert.match(said, /No kinerium was spent/);
  assert.deepStrictEqual(spends, [], "an alias must not charge either");
});

test("the other aliases point at real commands", async () => {
  const { commands } = aliasSetup();
  const pairs = [
    ["!kame", /used !kamehameha/],
    ["!genki", /used !genkidama/],
    ["!db", /used !dragonball/],
    ["!saiyan", /used !ssj/]
  ];

  for (const [typed, expected] of pairs) {
    const said = await commands.run(typed, { userId: "9", userName: "Alice" });
    assert.match(said, expected, typed);
  }
});

test("a word that is not a command still answers nothing", async () => {
  const { commands } = aliasSetup();
  assert.strictEqual(
    await commands.run("!nonsense", { userId: "9", userName: "Alice" }),
    ""
  );
});

test("an alias cannot reach an inherited property", async () => {
  const { commands } = aliasSetup();
  for (const evil of ["!constructor", "!__proto__", "!toString"]) {
    assert.strictEqual(
      await commands.run(evil, { userId: "9", userName: "Alice" }),
      "",
      evil
    );
  }
});
