"use strict";

const WS_URL = "wss://eventsub.wss.twitch.tv/ws";

// How long Twitch may stay silent before we take the connection for dead. Ten
// is the shortest it allows; a shorter window finds a dropped connection
// sooner, and finding it sooner is the whole point - events that happen while
// we are disconnected are never replayed.
const KEEPALIVE_SECONDS = 10;

// The watchdog allows a little over the window it was promised. A keepalive
// that is merely late must not look like a death.
const KEEPALIVE_GRACE_MS = 3000;

// Reconnection backs off to here and no further. A stream can be live for
// hours; retrying twice a minute forever is fine, giving up is not.
const MAX_BACKOFF_MS = 30000;

// Twitch may deliver the same notification more than once, and says to treat
// message ids as the way to tell. Remembering this many is enough: duplicates
// arrive close together, not an hour apart.
const SEEN_LIMIT = 500;

/// One EventSub WebSocket connection, kept alive for as long as it is wanted.
///
/// What this has to get right, all of it from Twitch's rules rather than
/// invention:
///
///   - A new connection is welcomed with a session id, and must have opened a
///     subscription within ten seconds or it is closed as unused.
///   - Silence is the only signal that a connection has died. Every
///     notification and every keepalive resets the clock; nothing arriving
///     inside the promised window means reconnect and subscribe again, because
///     whatever happened meanwhile is gone.
///   - A `session_reconnect` is not a death. Twitch sends it thirty seconds
///     before it closes a connection on purpose, with the URL of its
///     replacement. The old connection keeps delivering events until the new
///     one is welcomed, so the handover is: open the new, wait for its welcome,
///     then close the old. Subscriptions carry over, so they are not made
///     again - doing that would double every event.
///   - Nothing may be sent to Twitch. Any message from the client, apart from
///     answering a ping, closes the connection.
function createEventSubSession({ name, helix, subscriptions, onEvent, log }) {
  let socket = null;
  let watchdog = null;
  let backoffMs = 1000;
  let stopped = false;

  // Message ids already handled, oldest first, so duplicates can be dropped.
  const seen = new Set();

  function note(text) {
    if (log) {
      log(`[${name}] ${text}`);
    }
  }

  function clearWatchdog() {
    if (watchdog) {
      clearTimeout(watchdog);
      watchdog = null;
    }
  }

  // Restarted by anything arriving. Fires only if Twitch has gone quiet for
  // longer than it said it would.
  function resetWatchdog(seconds) {
    clearWatchdog();
    watchdog = setTimeout(() => {
      note(`silent for ${seconds}s - reconnecting`);
      reopen();
    }, seconds * 1000 + KEEPALIVE_GRACE_MS);
  }

  function remember(messageId) {
    if (seen.has(messageId)) {
      return false;
    }

    seen.add(messageId);
    if (seen.size > SEEN_LIMIT) {
      seen.delete(seen.values().next().value);
    }
    return true;
  }

  async function openSubscriptions(sessionId) {
    for (const wanted of subscriptions) {
      try {
        await helix.subscribe({ ...wanted, sessionId });
        note(`subscribed to ${wanted.type}`);
      } catch (err) {
        // One subscription failing is worth saying plainly and is not worth
        // tearing the connection down over: the others may be the ones that
        // matter, and a missing scope will not fix itself on a retry.
        note(`could NOT subscribe to ${wanted.type}: ${err.message}`);
      }
    }
  }

  // `handover` is the socket this one replaces, if any. On a handover Twitch
  // keeps the subscriptions, so they are not opened again.
  function connect(url, handover) {
    const ws = new WebSocket(url);
    let welcomed = false;

    ws.addEventListener("open", () => {
      note(handover ? "reconnect socket open" : "connected");
    });

    ws.addEventListener("message", (event) => {
      let frame;
      try {
        frame = JSON.parse(event.data);
      } catch {
        note("ignored a frame that was not JSON");
        return;
      }

      const meta = frame.metadata || {};
      const payload = frame.payload || {};

      switch (meta.message_type) {
        case "session_welcome": {
          welcomed = true;
          const session = payload.session || {};
          const seconds = session.keepalive_timeout_seconds || KEEPALIVE_SECONDS;
          resetWatchdog(seconds);

          if (handover) {
            // Only now is the old one safe to close: until this moment it was
            // the one delivering events.
            note("handover complete");
            socket = ws;
            try {
              handover.close();
            } catch {
              // Already gone, which is just as good.
            }
          } else {
            socket = ws;
            backoffMs = 1000;
            openSubscriptions(session.id);
          }
          break;
        }

        case "session_keepalive":
          resetWatchdog(KEEPALIVE_SECONDS);
          break;

        case "notification": {
          resetWatchdog(KEEPALIVE_SECONDS);
          if (!remember(meta.message_id)) {
            return;
          }

          try {
            onEvent({
              type: meta.subscription_type,
              event: payload.event || {},
              subscription: payload.subscription || {}
            });
          } catch (err) {
            // A handler throwing must not take the connection with it.
            note(`handler failed on ${meta.subscription_type}: ${err.stack}`);
          }
          break;
        }

        case "session_reconnect": {
          const url = (payload.session || {}).reconnect_url;
          if (!url) {
            note("reconnect message carried no URL - reopening instead");
            reopen();
            return;
          }

          // Used exactly as given: Twitch says not to alter it.
          note("told to reconnect");
          connect(url, ws);
          break;
        }

        case "revocation": {
          const sub = payload.subscription || {};
          note(
            `subscription to ${sub.type} was revoked (${sub.status}) - ` +
              "it will not come back on its own"
          );
          break;
        }

        default:
          note(`ignored message type ${meta.message_type}`);
      }
    });

    ws.addEventListener("error", () => {
      // The close event follows and carries the reason; acting here as well
      // would reconnect twice.
      note("socket error");
    });

    ws.addEventListener("close", (event) => {
      if (handover && !welcomed) {
        // The replacement never came up. The old socket is still live, and its
        // own close will be what starts a reconnect.
        note(`reconnect socket closed before welcome (${event.code})`);
        return;
      }

      if (ws !== socket) {
        // An old socket closing after a completed handover. Expected.
        return;
      }

      socket = null;
      clearWatchdog();

      if (stopped) {
        return;
      }

      note(`closed (${event.code}) - reopening in ${backoffMs}ms`);
      setTimeout(reopen, backoffMs);
      backoffMs = Math.min(backoffMs * 2, MAX_BACKOFF_MS);
    });

    return ws;
  }

  function reopen() {
    clearWatchdog();

    const old = socket;
    socket = null;
    if (old) {
      try {
        old.close();
      } catch {
        // Nothing to do about a socket that will not close.
      }
    }

    if (!stopped) {
      connect(`${WS_URL}?keepalive_timeout_seconds=${KEEPALIVE_SECONDS}`, null);
    }
  }

  function start() {
    stopped = false;
    connect(`${WS_URL}?keepalive_timeout_seconds=${KEEPALIVE_SECONDS}`, null);
  }

  function stop() {
    stopped = true;
    clearWatchdog();
    if (socket) {
      try {
        socket.close();
      } catch {
        // Shutting down either way.
      }
      socket = null;
    }
  }

  function isConnected() {
    return socket !== null && socket.readyState === WebSocket.OPEN;
  }

  return { start, stop, isConnected, name };
}

module.exports = { createEventSubSession, WS_URL, KEEPALIVE_SECONDS };
