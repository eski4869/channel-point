"use strict";

// A reply's text arrives with the parent's display name stuck on the front -
// "@alice !balance" - and a /me is wrapped in these control characters. Both
// have to come off before anything reads the message as a command, or a
// command typed as a reply would never be one.
const ACTION_WRAP = /^\u0001ACTION\s*|\u0001$/g;
const REPLY_MENTION = /^@[^\s]+\s+/;

/// The one place every Twitch event arrives.
///
/// This is the whole point of leaving Streamer.bot. There, each channel point
/// reward was its own action with its own URL typed into its own dialog - ten
/// of them, each knowing one thing, none of them anywhere you could read as a
/// list. Here every event comes in through `dispatch`, is turned into one
/// shape, and is handed to whichever actions asked for it. The list of what the
/// channel does is a file.
///
/// Events arrive from two sources and both end up here: chat and redemptions
/// come over the EventSub socket, and the time-driven ones come from the
/// schedule. An action cannot tell which source woke it, and does not need to.
/// `observeOnly` runs nothing. It reports what each event would have woken and
/// stops there, which is the only safe way to watch this system while
/// Streamer.bot is still running.
///
/// Not just because chat would be answered twice. The kinerium handler moves
/// real points - the login bonus, the cost of a command - and Streamer.bot is
/// already calling it over HTTP for the same message. Running both would pay
/// every bonus twice and charge every command twice, in the live database.
/// Suppressing only the chat sending would have left that happening quietly.
function createRouter({ actions, log = () => {}, observeOnly = false }) {
  /// Turns a chat notification into the shape actions see.
  function readChat(event) {
    const raw = String((event.message || {}).text || "");
    const text = raw.replace(ACTION_WRAP, "").replace(REPLY_MENTION, "").trim();

    return {
      kind: "chat",
      broadcasterId: event.broadcaster_user_id,
      userId: event.chatter_user_id,
      login: event.chatter_user_login,
      userName: event.chatter_user_name,
      messageId: event.message_id,
      text,

      // What was typed, mention and all. Anything that echoes the message back
      // wants this rather than the trimmed form.
      raw,

      // Set when the message itself was sent through a channel point reward -
      // a highlighted message, for example. Not the same thing as a
      // redemption event.
      rewardId: event.channel_points_custom_reward_id || null,
      bits: event.cheer ? event.cheer.bits : 0,
      replyTo: event.reply ? event.reply.parent_message_id : null,

      // Read from the badges Twitch attaches, which is the only thing in a
      // chat message that says who someone is. Needed because some commands
      // must not be open to everybody: a viewer who could put the channel
      // into speedrun mode could also take it out of it, mid-run.
      isBroadcaster: hasBadge(event, "broadcaster") ||
        event.chatter_user_id === event.broadcaster_user_id,
      isMod: hasBadge(event, "moderator")
    };
  }

  function hasBadge(event, setId) {
    return (event.badges || []).some((badge) => badge.set_id === setId);
  }

  /// Turns a redemption notification into the shape actions see.
  function readRedemption(event) {
    const reward = event.reward || {};

    return {
      kind: "redeem",
      broadcasterId: event.broadcaster_user_id,
      redemptionId: event.id,
      userId: event.user_id,
      login: event.user_login,
      userName: event.user_name,

      // Whatever the viewer typed into the reward, "" when it takes no input.
      input: event.user_input || "",
      status: event.status,
      rewardId: reward.id,
      rewardTitle: reward.title,
      cost: reward.cost,
      redeemedAt: event.redeemed_at
    };
  }

  /// Turns a stream going on or off air into the shape actions see.
  ///
  /// `type` is "live", "playlist", "watch_party", "premiere" or "rerun" when
  /// going on air, and absent when going off.
  function readStream(event, going) {
    return {
      kind: "stream",
      going,
      broadcasterId: event.broadcaster_user_id,
      login: event.broadcaster_user_login,
      userName: event.broadcaster_user_name,
      streamId: event.id,
      type: event.type || null,
      startedAt: event.started_at || null
    };
  }

  const READERS = {
    "channel.chat.message": readChat,
    "channel.channel_points_custom_reward_redemption.add": readRedemption,
    "stream.online": (event) => readStream(event, "online"),
    "stream.offline": (event) => readStream(event, "offline")
  };

  /// Whether an action wants this event.
  ///
  /// A redemption is matched by reward title or by reward id. Title is what a
  /// person reads and what the table is written in; id is what survives a
  /// rename. Either may be given, and an action that gives both matches on
  /// either, so pinning an id later does not mean rewriting the table.
  function wants(action, item) {
    const on = action.on || {};

    if (on.chat && item.kind === "chat") {
      return true;
    }

    if (item.kind === "stream") {
      return on.stream === item.going;
    }

    if (item.kind !== "redeem") {
      return false;
    }

    if (on.rewardId && on.rewardId === item.rewardId) {
      return true;
    }

    if (on.reward && sameTitle(on.reward, item.rewardTitle)) {
      return true;
    }

    return false;
  }

  function sameTitle(a, b) {
    return String(a).trim().toLowerCase() === String(b || "").trim().toLowerCase();
  }

  /// Hands one event to every action that wants it.
  ///
  /// Actions run side by side rather than one after another, because one of
  /// them holding - the quiz waits a minute between asking and answering -
  /// must not hold up everything else that the same event woke. Each one's
  /// failure is its own.
  async function dispatch({ type, event }) {
    const read = READERS[type];
    if (!read) {
      log(`no reader for ${type}`);
      return [];
    }

    const item = read(event);
    const woken = actions.filter((action) => wants(action, item));

    if (observeOnly) {
      log(
        `[would] ${describeItem(item)} -> ` +
          (woken.length === 0
            ? "nothing"
            : woken.map((a) => a.name).join(", "))
      );
      return woken.map((action) => ({ action: action.name, result: "observed" }));
    }

    if (woken.length === 0) {
      return [];
    }

    return Promise.all(
      woken.map(async (action) => {
        try {
          return { action: action.name, result: await action.run(item) };
        } catch (err) {
          log(`action ${action.name} failed: ${err.stack || err.message}`);
          return { action: action.name, error: err.message };
        }
      })
    );
  }

  /// One line describing an event, for watching it go past.
  function describeItem(item) {
    if (item.kind === "chat") {
      return `chat ${item.userName}: ${item.text}`;
    }

    if (item.kind === "stream") {
      return `stream ${item.going}${item.type ? ` (${item.type})` : ""}`;
    }

    return `redeem ${item.userName}: ${item.rewardTitle} (${item.cost})`;
  }

  /// What the channel does, as a list. The thing actions.json was not.
  function describe() {
    return actions.map(({ name, on }) => ({
      name,
      on: on.chat
        ? "chat"
        : on.stream
          ? `stream ${on.stream}`
          : on.reward || on.rewardId || "?"
    }));
  }

  return { dispatch, describe };
}

module.exports = { createRouter };
