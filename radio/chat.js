"use strict";

// What the radio stream's chat sends to Jump King, decided per message
// (docs/radio-stream.md). A chat item comes from events/router.js: login,
// userId, userName, text, isBroadcaster, isMod.

const PREFIXES = ["!", "！"];

// Who may do everything here, and hand out the rest with `grant`. Written into
// the code on purpose: this repository is the owner's alone, and a table kept
// elsewhere would be one more thing to carry to another PC.
const OWNERS = new Set(["eskinesics", "kineko_bot"]);

// Super Saiyan's commands: anyone. Names and short forms as on the main
// channel (kinerium/commands.js), so a viewer types the same thing on both.
const SAIYAN = {
  kamehameha: "kamehameha",
  kame: "kamehameha",
  genkidama: "genkidama",
  genki: "genkidama",
  dragonball: "dragon-ball",
  "dragon-ball": "dragon-ball",
  db: "dragon-ball",
  supersaiyan: "activate",
  "super-saiyan": "activate",
  saiyan: "activate",
  ssj: "activate"
};

// Keyed Save States: anyone, each viewer to their own slot. The slot is the
// viewer's Twitch user id, as Streamer.bot keyed it, so saves made then load now.
const SAVES = ["save", "load"];

// Local Multiplayer: anyone picks which king their programs drive.
const PLAYERS = ["p1", "p2", "p3", "p4"];

// The menu, through Radio Control's menu_control target. `!skip` is the name
// the radio stream used for skip_ending.
const MENU = ["up", "down", "space", "confirm", "jump", "esc", "pause", "cancel", "restart", "skip_ending"];
const MENU_ALIASES = { skip: "skip_ending" };

// The menu commands anyone may use, as on the radio stream's Streamer.bot (the
// owner, 2026-12-04): what it takes after a clear to get past the ending and
// start the next run, which nobody with a permission may be there to do.
const OPEN_MENU = ["space", "restart", "skip_ending"];

// The commands that need a permission, and the roles that bundle them. The
// definitions live here; only who holds what is kept on the PC (grants.js).
// `jumpking` starts the game on the stream's PC (radio.js), for when it has
// closed.
const RESTRICTED = ["tas", "jumpking", ...MENU.filter((m) => !OPEN_MENU.includes(m))];
const ROLES = {
  // Everything the radio stream has that needs a permission.
  rajikon: RESTRICTED
};

// A frame program starts with one of these (Radio Control's lexer, which reads
// the text lower-cased). Anything else is not a program, so it is not sent.
// Whether the rest is a program is the mod's to say: a second copy of its
// grammar here would be one more thing to keep in step.
const PROGRAM_START = /^[jlrwop]/;

function command(text) {
  const words = String(text).trim().split(/\s+/);
  const prefix = PREFIXES.find((p) => words[0].startsWith(p));
  if (prefix === undefined) {
    return null;
  }
  return { name: words[0].slice(prefix.length).toLowerCase(), args: words.slice(1) };
}

/// What to do with one chat item: { target, params } to send, { say } to answer
/// in chat, { launch: "jumpking" } to start the game, or null to drop it.
///
/// grants: radio/grants.js, who holds which role or command.
/// Moderators hold everything restricted without a grant (the owner, 2026-12-04):
/// the chat event's badges say who they are.
function createRadioChat({ grants = null } = {}) {
  const isOwner = (item) => OWNERS.has(String(item.login).toLowerCase());

  function allowed(name, item) {
    if (isOwner(item) || item.isMod) return true;
    return grants !== null && grants.allows(item.login, name);
  }

  // Bare words, the owners' surface as on the main channel (docs/operator-commands.md),
  // in SQL's words and order:
  //   grant <role|command> to <login>      revoke <role|command> from <login>
  //   show grants                          show grants for <login>
  const usage = () => `grant <${Object.keys(ROLES).join("|")}|${RESTRICTED.join("|")}> to <name>, ` +
    "revoke ... from <name>, show grants [for <name>]";

  function operator(item) {
    const words = String(item.text).trim().split(/\s+/).map((w) => w.toLowerCase());
    const verb = words[0];
    const show = verb === "show" && words[1] === "grants";
    if (verb !== "grant" && verb !== "revoke" && !show) return null;
    if (!isOwner(item) || grants === null) return null;     // an ordinary word from anyone else
    const name = (w) => (w || "").replace(/^@/, "");

    if (show) {
      if (words.length === 2) return { say: grants.describe() || "nobody holds anything" };
      if (words[2] === "for" && words[3]) return { say: grants.describe(name(words[3])) || `${name(words[3])} holds nothing` };
      return { say: usage() };
    }

    const what = words[1] || "";
    const kind = Object.hasOwn(ROLES, what) ? "role" : RESTRICTED.includes(what) ? "command" : null;
    const link = verb === "grant" ? "to" : "from";
    const login = name(words[3]);
    if (kind === null || words[2] !== link || !login || words.length !== 4) {
      return { say: usage() };
    }
    const changed = grants.set(login, kind, what, verb === "grant");
    const done = verb === "grant" ? (changed ? "granted" : "already had it") : (changed ? "revoked" : "did not have it");
    return { say: `${login}: ${what} ${done}` };
  }

  function decide(item) {
    const op = operator(item);
    if (op !== null) return op;
    const user = item.login;
    const cmd = command(item.text);

    if (cmd !== null) {
      if (Object.hasOwn(SAIYAN, cmd.name)) {
        return { target: "super_saiyan", params: { command: SAIYAN[cmd.name], user } };
      }
      if (SAVES.includes(cmd.name)) {
        if (!item.userId) return null;
        return { target: "keyed_save_states", params: { command: cmd.name, key: String(item.userId), user } };
      }
      if (PLAYERS.includes(cmd.name)) {
        return { target: "local_multiplayer", params: { command: cmd.name, user } };
      }

      const name = Object.hasOwn(MENU_ALIASES, cmd.name) ? MENU_ALIASES[cmd.name] : cmd.name;
      if (OPEN_MENU.includes(name)) {
        return { target: "menu_control", params: { command: name, user } };
      }
      if (!RESTRICTED.includes(name)) return null;
      if (!allowed(name, item)) {
        return { say: `@${item.userName || user} !${cmd.name} needs permission` };
      }
      if (name === "tas") {
        const arg = (cmd.args[0] || "").toLowerCase();
        return { target: "radio_control", params: { command: arg === "on" || arg === "off" ? `tas ${arg}` : "tas", user } };
      }
      if (name === "jumpking") return { launch: "jumpking" };
      return { target: "menu_control", params: { command: name, user } };
    }

    const text = String(item.text).trim();
    if (!PROGRAM_START.test(text.toLowerCase())) return null;
    return { target: "radio_control", params: { command: text, user } };
  }

  return { decide };
}

module.exports = { createRadioChat, OWNERS, ROLES, RESTRICTED, MENU };
