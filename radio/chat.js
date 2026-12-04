"use strict";

// What the radio stream's chat sends to Jump King, decided per message
// (docs/radio-stream.md). A chat item comes from events/router.js: login,
// userName, text, isBroadcaster, isMod.

const PREFIXES = ["!", "！"];

// Who may do everything here, and hand out the rest with `grant`. Written into
// the code on purpose: this repository is the owner's alone, and a table kept
// elsewhere would be one more thing to carry to another PC.
const OWNERS = new Set(["eskinesics", "kineko_bot"]);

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

// The menu, through Radio Control's menu_control target.
const MENU = ["up", "down", "space", "confirm", "jump", "esc", "pause", "cancel", "restart", "skip_ending"];

// The commands that need a permission, and the roles that bundle them. The
// definitions live here; only who holds what is kept on the PC (grants.js).
const RESTRICTED = ["tas", ...MENU];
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
/// in chat, or null to drop it.
///
/// grants: radio/grants.js, who holds which role or command.
/// modsUseMenu: moderators drive the menu without a grant (Streamer.bot's rule).
function createRadioChat({ grants = null, modsUseMenu = true } = {}) {
  const isOwner = (item) => OWNERS.has(String(item.login).toLowerCase());

  function allowed(name, item) {
    if (isOwner(item)) return true;
    if (modsUseMenu && item.isMod && MENU.includes(name)) return true;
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
      if (Object.hasOwn(ATTACKS, cmd.name)) {
        return { target: "super_saiyan", params: { command: ATTACKS[cmd.name], user } };
      }
      if (!RESTRICTED.includes(cmd.name)) return null;
      if (!allowed(cmd.name, item)) {
        return { say: `@${item.userName || user} !${cmd.name} needs permission` };
      }
      if (cmd.name === "tas") {
        const arg = (cmd.args[0] || "").toLowerCase();
        return { target: "radio_control", params: { command: arg === "on" || arg === "off" ? `tas ${arg}` : "tas", user } };
      }
      return { target: "menu_control", params: { command: cmd.name, user } };
    }

    const text = String(item.text).trim();
    if (!PROGRAM_START.test(text.toLowerCase())) return null;
    return { target: "radio_control", params: { command: text, user } };
  }

  return { decide };
}

module.exports = { createRadioChat, OWNERS, ROLES, RESTRICTED, MENU, ATTACKS };
