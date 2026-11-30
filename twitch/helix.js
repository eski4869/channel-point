"use strict";

const HELIX_BASE = "https://api.twitch.tv/helix";

// Twitch cuts a chat message at 500 characters, and answers 422 for anything
// longer rather than trimming it.
const MAX_MESSAGE_LENGTH = 500;

/// The Helix API as one account sees it.
///
/// Every call goes through `request`, which exists for one reason: a 401 means
/// the access token has gone stale, and the cure is to refresh and try the same
/// call again. Exactly once - a second 401 after a fresh token is a real
/// refusal (a missing scope, a ban) and retrying it would loop.
function createHelix(credentials) {
  async function request(method, pathAndQuery, body) {
    async function attempt(token) {
      const options = {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          "Client-Id": credentials.clientId
        }
      };

      if (body !== undefined) {
        options.headers["Content-Type"] = "application/json";
        options.body = JSON.stringify(body);
      }

      return fetch(`${HELIX_BASE}${pathAndQuery}`, options);
    }

    let res = await attempt(credentials.accessToken());
    if (res.status === 401) {
      res = await attempt(await credentials.refresh());
    }

    return res;
  }

  async function json(method, pathAndQuery, body) {
    const res = await request(method, pathAndQuery, body);

    if (res.status === 204) {
      return null;
    }

    const text = await res.text();
    if (!res.ok) {
      throw new Error(
        `${method} ${pathAndQuery} answered ${res.status}: ${text}`
      );
    }

    return text === "" ? null : JSON.parse(text);
  }

  /// Opens an EventSub subscription on an already-connected WebSocket session.
  ///
  /// The session id comes from the welcome message. Twitch closes a connection
  /// that has no subscription ten seconds after welcoming it, so this is the
  /// first thing that happens on every connection.
  async function subscribe({ type, version = "1", condition, sessionId }) {
    const body = await json("POST", "/eventsub/subscriptions", {
      type,
      version,
      condition,
      transport: { method: "websocket", session_id: sessionId }
    });

    return (body.data || [])[0] || null;
  }

  function unsubscribe(id) {
    return json(
      "DELETE",
      `/eventsub/subscriptions?id=${encodeURIComponent(id)}`
    );
  }

  function subscriptions() {
    return json("GET", "/eventsub/subscriptions");
  }

  /// Says something in a channel's chat, as this account.
  ///
  /// `sender_id` has to be this account: a user token can only speak as its own
  /// user. Answering in a channel as somebody else means holding that
  /// somebody's token, which is why each account here reads and answers its own
  /// chat rather than one bot speaking everywhere.
  ///
  /// Returns what Twitch did with it. A message can be accepted by the API and
  /// still dropped - AutoMod held it, the account is in follower-only mode -
  /// and that arrives as `is_sent: false` with a reason, not as an error.
  async function sendChatMessage({ broadcasterId, message, replyTo }) {
    const text = String(message);
    if (text === "") {
      return { sent: false, reason: "empty" };
    }

    if (text.length > MAX_MESSAGE_LENGTH) {
      // Twitch answers 422 for this. Catching it here says which message was
      // too long, which the 422 on its own does not.
      throw new Error(
        `message is ${text.length} characters, over Twitch's ${MAX_MESSAGE_LENGTH}`
      );
    }

    const body = {
      broadcaster_id: broadcasterId,
      sender_id: credentials.userId(),
      message: text
    };

    if (replyTo) {
      body.reply_parent_message_id = replyTo;
    }

    const answer = await json("POST", "/chat/messages", body);
    const result = (answer && answer.data ? answer.data : [])[0] || {};

    return {
      sent: result.is_sent === true,
      messageId: result.message_id || null,
      reason: result.drop_reason ? result.drop_reason.message : null
    };
  }

  /// A channel's own channel point rewards.
  ///
  /// `only_manageable_rewards` limits the answer to the ones this application
  /// created, which is also the only ones it may change: Twitch lets a reward
  /// be updated by its creating application and no other. Rewards made by hand
  /// in the Twitch dashboard, or by another tool, can be read but not touched.
  async function customRewards({ broadcasterId, onlyMine = false } = {}) {
    const query =
      `?broadcaster_id=${encodeURIComponent(broadcasterId)}` +
      (onlyMine ? "&only_manageable_rewards=true" : "");

    const body = await json("GET", `/channel_points/custom_rewards${query}`);
    return body ? body.data || [] : [];
  }

  /// Turns one reward on or off.
  ///
  /// Twitch has two ways to take a reward away and they are not the same:
  /// `is_enabled: false` takes it off the list, and `is_paused: true` leaves it
  /// listed but unredeemable. Which one a caller wants is theirs to say.
  ///
  /// One reward per request - the `id` parameter is singular and Twitch
  /// documents no batch form - so a group is a group of requests.
  async function updateCustomReward({ broadcasterId, rewardId, changes }) {
    const body = await json(
      "PATCH",
      `/channel_points/custom_rewards` +
        `?broadcaster_id=${encodeURIComponent(broadcasterId)}` +
        `&id=${encodeURIComponent(rewardId)}`,
      changes
    );

    return (body && body.data ? body.data : [])[0] || null;
  }

  return {
    request,
    json,
    subscribe,
    unsubscribe,
    subscriptions,
    sendChatMessage,
    customRewards,
    updateCustomReward
  };
}

module.exports = { createHelix, MAX_MESSAGE_LENGTH };
