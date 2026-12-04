"use strict";

const fs = require("fs");
const path = require("path");

// Who holds which role or command on the radio stream (docs/radio-stream.md).
// What a role and a command are is defined in radio/chat.js; only who holds
// them is kept here, in a file on that PC, so it survives a restart and can be
// read or edited by hand. Not in the repository.
//
//   { "someone": { "roles": ["rajikon"], "commands": ["tas"] } }

const FILE = path.join(__dirname, "..", "radio-grants.json");

function createGrants({ file = FILE, roles = () => require("./chat").ROLES } = {}) {
  let held = {};

  try {
    held = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    if (err.code !== "ENOENT") {
      throw new Error(`${file} is not valid JSON: ${err.message}`);
    }
  }

  function save() {
    fs.writeFileSync(file + ".tmp", JSON.stringify(held, null, 2) + "\n");
    fs.renameSync(file + ".tmp", file);
  }

  /// Whether a login may use a command: holds it, or a role that has it.
  function allows(login, name) {
    const entry = held[String(login).toLowerCase()];
    if (!entry) return false;
    if ((entry.commands || []).includes(name)) return true;
    const defined = roles();
    return (entry.roles || []).some((r) => Object.hasOwn(defined, r) && defined[r].includes(name));
  }

  /// Gives (on) or takes back a role or a command; false when nothing changed.
  function set(login, kind, name, on) {
    const key = String(login).toLowerCase();
    const list = kind === "role" ? "roles" : "commands";
    const entry = held[key] || { roles: [], commands: [] };
    const has = (entry[list] || []).includes(name);
    if (has === on) return false;
    entry[list] = on ? [...(entry[list] || []), name].sort() : entry[list].filter((n) => n !== name);
    if (entry.roles.length === 0 && entry.commands.length === 0) delete held[key];
    else held[key] = entry;
    save();
    return true;
  }

  /// One line: who holds what; one login's alone when given.
  function describe(only) {
    const logins = only === undefined ? Object.keys(held).sort() : [String(only).toLowerCase()].filter((l) => held[l]);
    return logins.map((login) =>
      `${login}: ${[...held[login].roles, ...held[login].commands].join(", ")}`
    ).join(" / ");
  }

  return { allows, set, describe };
}

module.exports = { createGrants };
