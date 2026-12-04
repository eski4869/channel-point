"use strict";

const { createTokenStore, createCredentials } = require("./tokens");
const { createHelix } = require("./helix");
const { createEventSubSession } = require("./eventsub");
const { ACCOUNTS, clientId } = require("./accounts");

/// Brings up the Twitch side: the socket that hears things and the way to
/// answer.
///
/// One socket, on the broadcaster's token, carrying every subscription. Chat,
/// redemptions and the stream going on or off air are all addressed to the
/// channel, and redemptions can only be subscribed to as the broadcaster, so
/// there is nothing a second connection would do. The bot account is only ever
/// spoken through.
/// listen: which of the subscriptions below to hold ("chat", "redemptions",
/// "stream"); all by default. The radio stream listens to its chat only: it
/// has no channel point rewards to hear.
function connectTwitch({ onEvent, log = console.log, store = createTokenStore(), listen = null }) {
  const id = clientId();

  const broadcaster = createCredentials({
    clientId: id,
    account: "broadcaster",
    store
  });

  const asBroadcaster = createHelix(broadcaster);
  const channelId = broadcaster.userId();

  // The bot is optional on purpose. Without it the channel still works, with
  // the broadcaster doing the talking - which is worth having, because the
  // alternative to "answers come from the wrong name" is "nothing is answered".
  let bot = null;
  let asBot = null;
  if (store.get("bot")) {
    bot = createCredentials({ clientId: id, account: "bot", store });
    asBot = createHelix(bot);
  } else {
    log("[twitch] no bot account authorised - answering as the broadcaster");
  }

  // Which account has already failed to speak, so a channel whose bot cannot
  // post does not try it again on every single message.
  let botSpeaks = asBot !== null;

  /// Says something in the channel's chat.
  ///
  /// As the bot when there is one, because that is the name chat has always
  /// seen answers come from. A bot that is refused - an authorisation that has
  /// lapsed, a scope Twitch wants that it has not been given - falls back to
  /// the broadcaster rather than dropping the message, and says so once.
  async function say(message) {
    if (botSpeaks) {
      try {
        const result = await asBot.sendChatMessage({
          broadcasterId: channelId,
          message
        });

        if (result.sent) {
          return result;
        }

        // Accepted by the API and then dropped: AutoMod held it, or the
        // channel is in a mode the bot does not satisfy. Not a reason to stop
        // using the bot.
        log(`[twitch] message dropped: ${result.reason}`);
        return result;
      } catch (err) {
        log(
          `[twitch] the bot could not speak (${err.message}) - ` +
            "answering as the broadcaster from now on"
        );
        botSpeaks = false;
      }
    }

    return asBroadcaster.sendChatMessage({ broadcasterId: channelId, message });
  }

  const wanted = (group) => listen === null || listen.includes(group);
  const session = createEventSubSession({
    name: "twitch",
    helix: asBroadcaster,
    subscriptions: [
      wanted("chat") && {
        type: "channel.chat.message",
        condition: {
          broadcaster_user_id: channelId,

          // Read chat *as the broadcaster*. The condition's user_id has to be
          // whoever the token belongs to, and the token here is the
          // broadcaster's.
          user_id: channelId
        }
      },
      wanted("redemptions") && {
        type: "channel.channel_points_custom_reward_redemption.add",
        condition: { broadcaster_user_id: channelId }
      },

      // Going on and off air. Neither needs a scope, so they cost nothing but
      // the two rows in the subscription list.
      wanted("stream") && {
        type: "stream.online",
        condition: { broadcaster_user_id: channelId }
      },
      wanted("stream") && {
        type: "stream.offline",
        condition: { broadcaster_user_id: channelId }
      }
    ].filter(Boolean),
    onEvent,
    log
  });

  /// The channel's own rewards, for pinning reward ids and for seeing which of
  /// them this application is allowed to change.
  async function rewards() {
    const all = await asBroadcaster.customRewards({ broadcasterId: channelId });
    const mine = await asBroadcaster.customRewards({
      broadcasterId: channelId,
      onlyMine: true
    });

    const ours = new Set(mine.map((r) => r.id));

    return all.map((reward) => ({
      id: reward.id,
      title: reward.title,
      cost: reward.cost,
      enabled: reward.is_enabled,
      paused: reward.is_paused,

      // Twitch only lets the application that made a reward change it. False
      // here means this server can hear the reward but cannot turn it off.
      manageable: ours.has(reward.id)
    }));
  }

  /// Pauses or unpauses every reward this application owns whose title is in
  /// `titles`.
  ///
  /// Pausing is the only honest way to turn a channel point reward off. The
  /// alternative - hearing the redemption and declining to act - leaves the
  /// viewer having paid for nothing, and Twitch gives no way to hand the
  /// points back that works here either. A paused reward cannot be redeemed,
  /// so nothing is taken in the first place.
  ///
  /// Silently skips what this application did not create, because it cannot
  /// change those and saying so on every profile change would be noise. The
  /// migrate tool is what fixes that, once.
  async function setPaused(titles, paused) {
    const wanted = new Set(titles.map((t) => t.trim().toLowerCase()));
    const mine = await asBroadcaster.customRewards({
      broadcasterId: channelId,
      onlyMine: true
    });

    const changed = [];
    const failed = [];

    for (const reward of mine) {
      if (!wanted.has(reward.title.trim().toLowerCase())) {
        continue;
      }

      if (reward.is_paused === paused) {
        continue;
      }

      try {
        await asBroadcaster.updateCustomReward({
          broadcasterId: channelId,
          rewardId: reward.id,
          changes: { is_paused: paused }
        });
        changed.push(reward.title);
      } catch (err) {
        failed.push(`${reward.title} (${err.message})`);
      }
    }

    if (failed.length > 0) {
      log(`[twitch] could not pause: ${failed.join(", ")}`);
    }

    return { changed, failed };
  }

  return {
    say,
    rewards,
    setPaused,
    channelId,
    helix: asBroadcaster,
    start: session.start,
    stop: session.stop,
    isConnected: session.isConnected,
    who: () => ({
      broadcaster: broadcaster.login(),
      bot: bot ? bot.login() : null
    })
  };
}

module.exports = { connectTwitch, ACCOUNTS };
