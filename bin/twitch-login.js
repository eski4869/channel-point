#!/usr/bin/env node
"use strict";

const { createTokenStore, login } = require("../twitch/tokens");
const { ACCOUNTS, clientId } = require("../twitch/accounts");

// Authorises one account, once. After this the refresh token keeps it going and
// nobody has to come back - unless the app sits unused for thirty days, which
// is how long Twitch keeps a public client's refresh token alive.
//
//   node bin/twitch-login.js broadcaster
//   node bin/twitch-login.js bot

async function main() {
  const which = process.argv[2];
  const account = ACCOUNTS[which];

  if (!account) {
    console.error(
      `usage: node bin/twitch-login.js <${Object.keys(ACCOUNTS).join("|")}>`
    );
    process.exitCode = 1;
    return;
  }

  const store = createTokenStore();

  if (store.get(which)) {
    console.log(`${which} is already authorised. Signing in again replaces it.`);
  }

  const who = await login({
    clientId: clientId(),
    account: which,
    scopes: account.scopes,
    store
  });

  console.log(`${which} is now ${who.displayName} (${who.login}).`);
  console.log(`Tokens are in ${store.file} - keep it out of git.`);
}

main().catch((err) => {
  console.error(err.message);
  process.exitCode = 1;
});
