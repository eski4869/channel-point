"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const os = require("node:os");
const fs = require("node:fs");
const path = require("node:path");
const { createRadioChat } = require("./chat");
const { createGrants } = require("./grants");

const viewer = (text) => ({ userId: "1001", login: "viewer", userName: "Viewer", text, isMod: false, isBroadcaster: false });
const mod = (text) => ({ login: "amod", userName: "AMod", text, isMod: true, isBroadcaster: false });
const owner = (text) => ({ login: "eskinesics", userName: "eskinesics", text });
const channel = (text) => ({ login: "kineko_bot", userName: "kineko_bot", text, isBroadcaster: true });
const fresh = () => createGrants({ file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), "radio-")), "grants.json") });

test("Super Saiyan, by anyone, in either prefix and the short forms", () => {
  const chat = createRadioChat();
  assert.deepEqual(chat.decide(viewer("!kamehameha")), { target: "super_saiyan", params: { command: "kamehameha", user: "viewer" } });
  assert.equal(chat.decide(viewer("！kame")).params.command, "kamehameha");
  assert.equal(chat.decide(viewer("!genki")).params.command, "genkidama");
  assert.equal(chat.decide(viewer("!DragonBall")).params.command, "dragon-ball");
  assert.equal(chat.decide(viewer("!supersaiyan")).params.command, "activate");
  assert.equal(chat.decide(viewer("!ssj")).params.command, "activate");
});

test("space, restart and skip by anyone, as on Streamer.bot", () => {
  const chat = createRadioChat({ grants: fresh() });
  assert.deepEqual(chat.decide(viewer("!space")), { target: "menu_control", params: { command: "space", user: "viewer" } });
  assert.deepEqual(chat.decide(viewer("!restart")), { target: "menu_control", params: { command: "restart", user: "viewer" } });
  assert.deepEqual(chat.decide(viewer("!skip")), { target: "menu_control", params: { command: "skip_ending", user: "viewer" } });
  assert.equal(chat.decide(viewer("!skip_ending")).params.command, "skip_ending");
  assert.equal(createRadioChat().decide(viewer("!restart")).target, "menu_control");   // no grants file needed
});

test("save and load by anyone, each to their own slot by Twitch user id; players p1 to p4 by anyone", () => {
  const chat = createRadioChat({ grants: fresh() });
  assert.deepEqual(chat.decide(viewer("!save")), { target: "keyed_save_states", params: { command: "save", key: "1001", user: "viewer" } });
  assert.deepEqual(chat.decide(viewer("！LOAD")), { target: "keyed_save_states", params: { command: "load", key: "1001", user: "viewer" } });
  assert.equal(chat.decide({ ...viewer("!save"), userId: undefined }), null);   // no slot to put it in
  assert.deepEqual(chat.decide(viewer("!p2")), { target: "local_multiplayer", params: { command: "p2", user: "viewer" } });
  assert.equal(chat.decide(viewer("!p4")).params.command, "p4");
  assert.equal(chat.decide(viewer("!p5")), null);
  assert.equal(chat.decide(viewer("!p2-p1")), null);                              // gathering is not the radio stream's
});

test("frame programs: anything starting as a program goes as typed; the rest goes nowhere", () => {
  const chat = createRadioChat();
  assert.deepEqual(chat.decide(viewer("jr35 w10 l5")), { target: "radio_control", params: { command: "jr35 w10 l5", user: "viewer" } });
  assert.equal(chat.decide(viewer("Wow")).target, "radio_control");      // the mod decides it is not a program
  assert.equal(chat.decide(viewer("o")).target, "radio_control");
  assert.equal(chat.decide(viewer("がんばれ")), null);
  assert.equal(chat.decide(viewer("nice jump")), null);
  assert.equal(chat.decide(viewer("!balance")), null);
});

test("the owners do everything without a grant", () => {
  const chat = createRadioChat({ grants: fresh() });
  assert.deepEqual(chat.decide(owner("!tas")), { target: "radio_control", params: { command: "tas", user: "eskinesics" } });
  assert.equal(chat.decide(channel("!tas off")).params.command, "tas off");
  assert.equal(chat.decide(owner("!restart")).target, "menu_control");
  assert.deepEqual(chat.decide(owner("!skip")), { target: "menu_control", params: { command: "skip_ending", user: "eskinesics" } });
  assert.deepEqual(chat.decide(channel("!jumpking")), { launch: "jumpking" });
  assert.equal(chat.decide({ ...owner("!TAS on"), login: "EskiNesics" }).params.command, "tas on");
});

test("others are told when they need a permission", () => {
  const chat = createRadioChat({ grants: fresh() });
  assert.deepEqual(chat.decide(viewer("!tas")), { say: "@Viewer !tas needs permission" });
  assert.deepEqual(chat.decide(viewer("!down")), { say: "@Viewer !down needs permission" });
  assert.deepEqual(chat.decide(viewer("!esc")), { say: "@Viewer !esc needs permission" });
  assert.deepEqual(chat.decide(viewer("!jumpking")), { say: "@Viewer !jumpking needs permission" });
  assert.deepEqual(chat.decide(mod("!jumpking")), { launch: "jumpking" });
  assert.equal(chat.decide(mod("!down")).target, "menu_control");         // moderators hold everything
  assert.equal(chat.decide(mod("!tas")).target, "radio_control");
});

test("grant and revoke in SQL's words; show grants; it lasts across a restart; others' grant is just a word", () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "radio-")), "grants.json");
  const chat = createRadioChat({ grants: createGrants({ file }) });

  assert.equal(chat.decide(viewer("grant rajikon to viewer")), null);
  assert.equal(chat.decide(owner("GRANT tas TO @Viewer")).say, "viewer: tas granted");
  assert.equal(chat.decide(viewer("!tas")).target, "radio_control");
  assert.deepEqual(chat.decide(viewer("!down")), { say: "@Viewer !down needs permission" });
  assert.equal(chat.decide(channel("grant rajikon to viewer")).say, "viewer: rajikon granted");
  assert.equal(chat.decide(viewer("!skip_ending")).target, "menu_control");
  assert.deepEqual(chat.decide(viewer("!jumpking")), { launch: "jumpking" });
  assert.equal(chat.decide(owner("show grants")).say, "viewer: rajikon, tas");
  assert.equal(chat.decide(owner("SHOW GRANTS FOR viewer")).say, "viewer: rajikon, tas");
  assert.equal(chat.decide(owner("show grants for nobody")).say, "nobody holds nothing");
  assert.match(chat.decide(owner("grant everything to viewer")).say, /^grant <rajikon\|tas\|jumpking\|up\|down\|confirm\|/);
  assert.match(chat.decide(owner("grant tas viewer")).say, /^grant </);           // the "to" is not optional
  assert.match(chat.decide(owner("revoke tas to viewer")).say, /^grant </);       // nor is "from"

  const again = createRadioChat({ grants: createGrants({ file }) });
  assert.equal(again.decide(viewer("!down")).target, "menu_control");
  assert.equal(again.decide(owner("revoke rajikon from viewer")).say, "viewer: rajikon revoked");
  assert.deepEqual(again.decide(viewer("!down")), { say: "@Viewer !down needs permission" });
  assert.equal(again.decide(viewer("!tas")).target, "radio_control");       // the single command stays
  assert.equal(again.decide(owner("revoke tas from viewer")).say, "viewer: tas revoked");
  assert.equal(again.decide(owner("show grants")).say, "nobody holds anything");
  assert.equal(again.decide(viewer("show grants")), null);
});
