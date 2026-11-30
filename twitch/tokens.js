"use strict";

const fs = require("fs");
const path = require("path");

const ID_BASE = "https://id.twitch.tv/oauth2";
const HELIX_BASE = "https://api.twitch.tv/helix";

// Where tokens live. Not in the repo: .gitignore keeps this file out, and it is
// the one thing here that must never be committed.
const DEFAULT_STORE = path.join(__dirname, "..", "twitch-tokens.json");

// Device Code Grant. The flow for a program with no browser of its own and
// nowhere to redirect to: we ask Twitch for a code, the operator types it in
// once at the URL Twitch names, and the refresh token carries it from then on.
//
// No client secret. This is a public client, and a secret sitting on the
// streaming machine beside the code that reads it would be a secret in name
// only. Twitch does not require one for this flow.
const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";

// Twitch answers a poll made before the operator has finished with this.
const PENDING = "authorization_pending";

/// A token store over a JSON file, one entry per Twitch account.
///
/// Refresh tokens are the whole reason this is a store and not a variable. They
/// are single-use: the moment one is spent Twitch issues a replacement and
/// forgets the old, so a refresh whose result is not written down has locked
/// the account out until somebody re-authorises by hand. Every refresh here
/// writes before it returns.
function createTokenStore({ file = DEFAULT_STORE } = {}) {
  function readAll() {
    try {
      return JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (err) {
      if (err.code === "ENOENT") {
        return {};
      }
      throw err;
    }
  }

  // Written to a neighbour and renamed, so a crash halfway through leaves the
  // previous tokens rather than half of the new ones. Losing a refresh token to
  // a torn write costs a manual re-authorisation.
  function writeAll(all) {
    const temp = file + ".tmp";
    fs.writeFileSync(temp, JSON.stringify(all, null, 2) + "\n", { mode: 0o600 });
    fs.renameSync(temp, file);
  }

  function get(account) {
    return readAll()[account] || null;
  }

  function put(account, entry) {
    const all = readAll();
    all[account] = entry;
    writeAll(all);
  }

  function forget(account) {
    const all = readAll();
    delete all[account];
    writeAll(all);
  }

  return { get, put, forget, file };
}

async function form(url, params) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params).toString()
  });

  const text = await res.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = { message: text };
  }

  return { ok: res.ok, status: res.status, body };
}

/// Asks Twitch to start a device authorisation.
///
/// Returns what the operator needs to see - the code and where to type it - and
/// the device code to poll with.
async function startDeviceAuth({ clientId, scopes }) {
  const { ok, status, body } = await form(`${ID_BASE}/device`, {
    client_id: clientId,
    scopes: scopes.join(" ")
  });

  if (!ok) {
    throw new Error(`device request failed (${status}): ${body.message}`);
  }

  return {
    deviceCode: body.device_code,
    userCode: body.user_code,
    verificationUri: body.verification_uri,
    expiresInSeconds: body.expires_in,
    intervalSeconds: body.interval || 5
  };
}

/// Polls until the operator has authorised, or the code expires.
///
/// Twitch says `authorization_pending` for as long as they have not finished,
/// which is not an error - it is the normal answer while we wait.
async function awaitDeviceAuth({ clientId, scopes, device, onWait = () => {} }) {
  const deadline = Date.now() + device.expiresInSeconds * 1000;
  const waitMs = Math.max(device.intervalSeconds, 1) * 1000;

  for (;;) {
    if (Date.now() >= deadline) {
      throw new Error("the device code expired before it was authorised");
    }

    const { ok, body } = await form(`${ID_BASE}/token`, {
      client_id: clientId,
      scopes: scopes.join(" "),
      device_code: device.deviceCode,
      grant_type: DEVICE_GRANT
    });

    if (ok) {
      return body;
    }

    // Anything that is not "still waiting" is a real failure - a wrong client
    // id, a code already spent - and polling on would only repeat it.
    if (!String(body.message || "").includes(PENDING)) {
      throw new Error(`authorisation failed: ${body.message}`);
    }

    onWait(Math.max(0, Math.round((deadline - Date.now()) / 1000)));
    await new Promise((resolve) => setTimeout(resolve, waitMs));
  }
}

/// Who a token belongs to. Needed because every subscription and every chat
/// message is addressed by numeric user id, and we only ever know the login.
async function identify({ clientId, accessToken }) {
  const res = await fetch(`${HELIX_BASE}/users`, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Client-Id": clientId
    }
  });

  if (!res.ok) {
    throw new Error(`could not identify the token (${res.status})`);
  }

  const body = await res.json();
  const user = (body.data || [])[0];
  if (!user) {
    throw new Error("the token identifies no user");
  }

  return { userId: user.id, login: user.login, displayName: user.display_name };
}

/// One account's live credentials: hands out an access token, refreshes it when
/// Twitch says it is stale, and keeps the store up to date.
///
/// Twitch's own advice is to refresh on a 401 rather than on the clock, because
/// a token can stop being valid before it expires - a revoked authorisation, a
/// changed password - and `expires_in` would not know. So nothing here watches
/// the clock; `refresh()` is called by whoever got the 401.
function createCredentials({ clientId, account, store }) {
  let refreshing = null;

  function entry() {
    const found = store.get(account);
    if (!found) {
      throw new Error(
        `${account} has no Twitch token yet - run "npm run twitch-login ${account}"`
      );
    }
    return found;
  }

  function accessToken() {
    return entry().access_token;
  }

  function userId() {
    return entry().user_id;
  }

  function login() {
    return entry().login;
  }

  // Serialised. Two callers hitting 401 at the same moment would otherwise
  // spend the refresh token twice, and the second spend fails - leaving the
  // account locked out over nothing but timing.
  function refresh() {
    if (refreshing) {
      return refreshing;
    }

    refreshing = (async () => {
      const current = entry();
      const { ok, status, body } = await form(`${ID_BASE}/token`, {
        grant_type: "refresh_token",
        refresh_token: current.refresh_token,
        client_id: clientId
      });

      if (!ok) {
        throw new Error(
          `${account}'s refresh token is no longer valid (${status}: ` +
            `${body.message}) - run "npm run twitch-login ${account}" again`
        );
      }

      // Twitch may hand back a different refresh token, and the old one is
      // spent either way. Written before this returns.
      store.put(account, {
        ...current,
        access_token: body.access_token,
        refresh_token: body.refresh_token || current.refresh_token,
        scope: body.scope || current.scope,
        refreshed_at: new Date().toISOString()
      });

      return body.access_token;
    })().finally(() => {
      refreshing = null;
    });

    return refreshing;
  }

  return { account, accessToken, userId, login, refresh, clientId };
}

/// Runs a whole device authorisation and stores the result.
async function login({ clientId, account, scopes, store, report = console.log }) {
  const device = await startDeviceAuth({ clientId, scopes });

  report("");
  report(`  Authorise ${account} at: ${device.verificationUri}`);
  report(`  Code: ${device.userCode}`);
  report("");
  report("  Sign in as that account, not as whoever is signed in already.");
  report("");

  const granted = await awaitDeviceAuth({
    clientId,
    scopes,
    device,
    onWait: (left) => report(`  waiting... (${left}s left)`)
  });

  const who = await identify({ clientId, accessToken: granted.access_token });

  store.put(account, {
    user_id: who.userId,
    login: who.login,
    display_name: who.displayName,
    access_token: granted.access_token,
    refresh_token: granted.refresh_token,
    scope: granted.scope,
    authorised_at: new Date().toISOString()
  });

  return who;
}

module.exports = {
  createTokenStore,
  createCredentials,
  startDeviceAuth,
  awaitDeviceAuth,
  identify,
  login,
  DEFAULT_STORE
};
