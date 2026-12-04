"use strict";

const { createRadioCommands } = require("./commands");

// What the radio stream's chat can send to Jump King, decided per message
// (docs/radio-stream.md). A chat item comes from events/router.js: login,
// text, isBroadcaster, isMod.

const PREFIXES = ["!", "！"];

// Super Saiyan's attacks: anyone. Names and short forms as on the main
// channel (kinerium/commands.js), so a viewer types the same thing on both.
const ATTACKS = {
  kamehameha: "kamehameha",
  kame: "kamehameha",
  genkidama: "genkidama",
  genki: "genkidama",
  dragonball: "dragon-ball",
  "dragon-ball": "dragon-ball",
  db: "dragon-ball"
};

// The menu, through Radio Control's menu_control target: moderators and the
// broadcaster only. Streamer.bot held that rule before; a viewer who could
// press escape and restart could end anybody's run.
const MENU = new Set([
  "up", "down", "space", "confirm", "jump", "esc", "pause", "cancel", "restart", "skip_ending"
]);

// Splits "!name words..." into a lower-case name and its words, or null.
function command(text) {
  const words = String(text).trim().split(/\s+/);
  const prefix = PREFIXES.find((p) => words[0].startsWith(p));
  if (prefix === undefined) {
    return null;
  }
  return { name: words[0].slice(prefix.length).toLowerCase(), args: words.slice(1) };
}

/// What to send for one chat item: { target, params } to send, { refused } when
/// the sender may not, or null when the message is not for the game.
///
/// tasUsers: the logins allowed to start and stop the TAS demo. Kept in each
/// PC's config.local.json, not here: the code never says whose accounts are
/// whose.
function createRadioChat({ tasUsers = [], isGroupOn } = {}) {
  const programs = createRadioCommands({ isGroupOn });
  const tas = new Set(tasUsers.map((u) => String(u).trim().toLowerCase()));

  function decide(item) {
    const user = item.login;
    const cmd = command(item.text);

    if (cmd !== null) {
      if (Object.hasOwn(ATTACKS, cmd.name)) {
        return { target: "super_saiyan", params: { command: ATTACKS[cmd.name], user } };
      }
      if (cmd.name === "tas") {
        if (!tas.has(String(user).toLowerCase())) {
          return { refused: "tas" };
        }
        const arg = (cmd.args[0] || "").toLowerCase();
        const text = arg === "on" || arg === "off" ? `tas ${arg}` : "tas";
        return { target: "radio_control", params: { command: text, user } };
      }
      if (MENU.has(cmd.name)) {
        if (!item.isMod && !item.isBroadcaster) {
          return { refused: cmd.name };
        }
        return { target: "menu_control", params: { command: cmd.name, user } };
      }
      return null;
    }

    const program = programs.read(item.text, { login: user });
    if (program === null || program.kind !== "program") {
      return null;
    }
    return { target: program.target, params: program.params };
  }

  return { decide };
}

module.exports = { createRadioChat, ATTACKS, MENU };
