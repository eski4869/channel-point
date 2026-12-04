"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createRadioChat } = require("./chat");

const chat = createRadioChat({ tasUsers: ["Channel", "owner"] });
const viewer = (text) => ({ login: "viewer", text, isMod: false, isBroadcaster: false });
const mod = (text) => ({ login: "amod", text, isMod: true, isBroadcaster: false });

test("Super Saiyan's attacks, by anyone, in either prefix and the short forms", () => {
  assert.deepEqual(chat.decide(viewer("!kamehameha")), { target: "super_saiyan", params: { command: "kamehameha", user: "viewer" } });
  assert.deepEqual(chat.decide(viewer("！kame")), { target: "super_saiyan", params: { command: "kamehameha", user: "viewer" } });
  assert.equal(chat.decide(viewer("!genki")).params.command, "genkidama");
  assert.equal(chat.decide(viewer("!db")).params.command, "dragon-ball");
  assert.equal(chat.decide(viewer("!DragonBall")).params.command, "dragon-ball");
});

test("the TAS demo: only the listed logins, any case; on and off", () => {
  assert.deepEqual(chat.decide(viewer("!tas")), { refused: "tas" });
  assert.deepEqual(chat.decide({ login: "channel", text: "!tas", isBroadcaster: true }), { target: "radio_control", params: { command: "tas", user: "channel" } });
  assert.equal(chat.decide({ login: "owner", text: "!tas off" }).params.command, "tas off");
  assert.equal(chat.decide({ login: "owner", text: "!tas maybe" }).params.command, "tas");
  assert.deepEqual(createRadioChat().decide({ login: "channel", text: "!tas" }), { refused: "tas" });
});

test("the menu: moderators and the broadcaster only", () => {
  assert.deepEqual(chat.decide(viewer("!restart")), { refused: "restart" });
  assert.deepEqual(chat.decide(mod("!down")), { target: "menu_control", params: { command: "down", user: "amod" } });
  assert.equal(chat.decide({ login: "channel", text: "!skip_ending", isBroadcaster: true }).target, "menu_control");
});

test("frame programs go as typed; conversation and unknown commands go nowhere", () => {
  assert.deepEqual(chat.decide(viewer("jr35 w10 l5")), { target: "radio_control", params: { command: "jr35 w10 l5", user: "viewer" } });
  assert.equal(chat.decide(viewer("がんばれ")), null);
  assert.equal(chat.decide(viewer("nice jump")), null);
  assert.equal(chat.decide(viewer("!balance")), null);
});
