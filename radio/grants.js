"use strict";

const fs = require("fs");
const path = require("path");

// Permissions handed out on the radio stream (docs/radio-stream.md), kept in a
// file on that PC so they survive a restart and can be read, or edited, by
// hand: who may start and stop the TAS demo, and who may drive the menu
// besides the moderators. Not in the repository: whose permissions they are
// is that PC's business, as its sign-in is.

const KINDS = ["tas", "menu"];
const FILE = path.join(__dirname, "..", "radio-grants.json");

function createGrants({ file = FILE } = {}) {
  const held = Object.fromEntries(KINDS.map((k) => [k, new Set()]));

  try {
    const saved = JSON.parse(fs.readFileSync(file, "utf8"));
    for (const kind of KINDS) {
      for (const login of saved[kind] || []) held[kind].add(String(login).toLowerCase());
    }
  } catch (err) {
    if (err.code !== "ENOENT") {
      throw new Error(`${file} is not valid JSON: ${err.message}`);
    }
  }

  function save() {
    const out = Object.fromEntries(KINDS.map((k) => [k, [...held[k]].sort()]));
    fs.writeFileSync(file + ".tmp", JSON.stringify(out, null, 2) + "\n");
    fs.renameSync(file + ".tmp", file);
  }

  /// Whether a login holds a kind.
  function has(kind, login) {
    return held[kind] !== undefined && held[kind].has(String(login).toLowerCase());
  }

  /// Gives (on) or takes back (off) a kind; false when nothing changed.
  function set(kind, login, on) {
    const name = String(login).toLowerCase();
    const before = held[kind].has(name);
    if (before === on) {
      return false;
    }
    if (on) held[kind].add(name);
    else held[kind].delete(name);
    save();
    return true;
  }

  function list() {
    return Object.fromEntries(KINDS.map((k) => [k, [...held[k]].sort()]));
  }

  return { has, set, list, KINDS };
}

module.exports = { createGrants, KINDS };
