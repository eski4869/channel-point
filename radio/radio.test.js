"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const os = require("node:os");
const fs = require("node:fs");
const path = require("node:path");
const { createRadioChat } = require("./chat");
const { createGrants } = require("./grants");

const chat = createRadioChat({ owners: ["Owner"] });
const viewer = (text) => ({ login: "viewer", text, isMod: false, isBroadcaster: false });
const mod = (text) => ({ login: "amod", text, isMod: true, isBroadcaster: false });

test("Super Saiyan's attacks, by anyone, in either prefix and the short forms", () => {
  assert.deepEqual(chat.decide(viewer("!kamehameha")), { target: "super_saiyan", params: { command: "kamehameha", user: "viewer" } });
  assert.deepEqual(chat.decide(viewer("！kame")), { target: "super_saiyan", params: { command: "kamehameha", user: "viewer" } });
  assert.equal(chat.decide(viewer("!genki")).params.command, "genkidama");
  assert.equal(chat.decide(viewer("!db")).params.command, "dragon-ball");
  assert.equal(chat.decide(viewer("!DragonBall")).params.command, "dragon-ball");
});

test("the TAS demo: the broadcaster and the owners, any case; on and off", () => {
  assert.deepEqual(chat.decide(viewer("!tas")), { refused: "tas" });
  assert.deepEqual(chat.decide({ login: "channel", text: "!tas", isBroadcaster: true }), { target: "radio_control", params: { command: "tas", user: "channel" } });
  assert.equal(chat.decide({ login: "owner", text: "!tas off" }).params.command, "tas off");
  assert.equal(chat.decide({ login: "owner", text: "!tas maybe" }).params.command, "tas");
  assert.deepEqual(createRadioChat().decide({ login: "someone", text: "!tas" }), { refused: "tas" });
});

test("grant: owners hand out tas and menu; it lasts across a restart; others' grant is just a word", () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "radio-")), "grants.json");
  const grants = createGrants({ file });
  const c = createRadioChat({ owners: ["owner"], grants });
  const owner = (text) => ({ login: "owner", text });

  assert.deepEqual(c.decide(viewer("!tas")), { refused: "tas" });
  assert.equal(c.decide(viewer("grant viewer tas")), null);
  assert.equal(c.decide(owner("grant @Viewer tas")).say, "tas: viewer granted");
  assert.equal(c.decide(owner("grant viewer tas")).say, "tas: viewer already had it");
  assert.equal(c.decide(viewer("!tas")).target, "radio_control");
  assert.deepEqual(c.decide(viewer("!down")), { refused: "down" });
  assert.equal(c.decide({ login: "channel", text: "grant viewer menu", isBroadcaster: true }).say, "menu: viewer granted");
  assert.equal(c.decide(viewer("!down")).target, "menu_control");
  assert.equal(c.decide(owner("grants")).say, "tas: viewer / menu: viewer");
  assert.match(c.decide(owner("grant viewer everything")).say, /^grant <name> <tas\|menu>$/);

  const again = createRadioChat({ owners: ["owner"], grants: createGrants({ file }) });
  assert.equal(again.decide(viewer("!tas")).target, "radio_control");
  assert.equal(again.decide(owner("revoke viewer tas")).say, "tas: viewer revoked");
  assert.deepEqual(again.decide(viewer("!tas")), { refused: "tas" });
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
