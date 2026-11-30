#!/usr/bin/env node
"use strict";

const path = require("path");

const { openDb } = require("../kinerium/db");
const { createKinerium } = require("../kinerium/kinerium");
const { createTokenStore, createCredentials } = require("../twitch/tokens");
const { createHelix } = require("../twitch/helix");
const { clientId } = require("../twitch/accounts");

// Fills in the logins of the people who were here before logins were kept.
//
// A login arrives on every chat message, so anybody who turns up fills their
// own in. This is for the rows that were already there: without it, `send`
// would not know them by the name /raid uses until their next visit.
//
//   node bin/backfill-logins.js          what it would do
//   node bin/backfill-logins.js --apply  do it
//
// Helix takes up to 100 ids per request, so this is one call for a channel of
// this size. Safe to re-run: setting a login that is already right changes
// nothing.

const PER_REQUEST = 100;

function chunk(list, size) {
  return Array.from({ length: Math.ceil(list.length / size) }, (_, i) =>
    list.slice(i * size, i * size + size)
  );
}

async function main() {
  const apply = process.argv.includes("--apply");
  const file = process.env.KINERIUM_DB || path.join(__dirname, "..", "kinerium.db");
  const kinerium = createKinerium(openDb(file));

  const waiting = kinerium.peopleWithoutLogin();
  if (waiting.length === 0) {
    console.log("Every row already has a login.");
    return;
  }

  console.log(`${waiting.length} people have no login stored.`);

  const helix = createHelix(
    createCredentials({
      clientId: clientId(),
      account: "broadcaster",
      store: createTokenStore()
    })
  );

  const found = [];
  const missing = [];

  for (const batch of chunk(waiting, PER_REQUEST)) {
    const query = batch.map(({ userId }) => `id=${encodeURIComponent(userId)}`).join("&");
    const answer = await helix.json("GET", `/users?${query}`);
    const byId = new Map((answer.data || []).map((user) => [user.id, user]));

    for (const person of batch) {
      const user = byId.get(person.userId);

      // An account that has been deleted or renamed away is simply not in the
      // answer. Left as it is: a row with no login still works everywhere
      // except being named by one.
      if (user === undefined) {
        missing.push(person);
        continue;
      }

      found.push({ userId: person.userId, login: user.login, userName: person.userName });
    }
  }

  for (const person of found) {
    console.log(`  ${person.userName} -> ${person.login}`);
  }

  for (const person of missing) {
    console.log(`  ${person.userName} - Twitch does not know this id any more`);
  }

  if (!apply) {
    console.log("");
    console.log(`Would fill in ${found.length}. Pass --apply to write.`);
    return;
  }

  const changed = kinerium.setLogins(found);
  console.log("");
  console.log(`Filled in ${changed}.`);
}

main().catch((err) => {
  console.error(err.message);
  process.exitCode = 1;
});
