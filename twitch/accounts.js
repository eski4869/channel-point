"use strict";

// The accounts this server signs in as, and what each one is for.
//
// No logins here. Which Twitch account each of these is gets decided once, when
// somebody authorises it, and is then kept in the token file - which is not in
// the repository. So this file says "the broadcaster" and "the bot" and never
// whose they are.

const ACCOUNTS = {
  /// The channel itself.
  ///
  /// Holds the EventSub socket, because both things worth listening to are
  /// addressed to the channel: its chat, and its channel point redemptions.
  /// Redemptions in particular can only be subscribed to with the
  /// broadcaster's own token.
  broadcaster: {
    scopes: [
      // Read this channel's chat.
      "user:read:chat",

      // Answer in it. Normally the bot does the talking, but a token that can
      // also speak here means a bot that will not authorise is an
      // inconvenience rather than a silent channel.
      "user:write:chat",

      // Hear channel point redemptions.
      "channel:read:redemptions",

      // Change rewards: needed only for rewards this application created, and
      // asked for now so that turning them off in bulk later does not need
      // another authorisation.
      "channel:manage:redemptions",

      // Send a Shoutout. Twitch announces a raid in chat by itself, so a
      // message of our own would only repeat it; a Shoutout is the one thing
      // worth adding, because it puts a follow button for the raider in front
      // of the viewers. The manage scope also covers the shoutout EventSub
      // types, which take either read or manage.
      "moderator:manage:shoutouts"
    ]
  },

  /// The account that answers in chat.
  ///
  /// The one Streamer.bot sent every answer as - `useBot: true` on every
  /// message it said - so answers keep coming from the same name chat is used
  /// to. It needs no socket of its own: nothing is listened to as the bot, only
  /// said.
  bot: {
    scopes: ["user:write:chat"]
  }
};

/// The client id of the Twitch application these accounts authorise.
///
/// Registered once by hand at dev.twitch.tv/console, as a *public* client with
/// OAuth Redirect URL `http://localhost` - the device code flow needs no
/// working redirect, but the console will not save an application without one.
/// A public client has no secret, which is the point: a secret stored on the
/// streaming machine beside the code that reads it protects nothing.
function clientId() {
  const id = require("../config").load().twitchClientId;
  if (!id) {
    throw new Error(
      "No Twitch client id - register a public application at " +
        "https://dev.twitch.tv/console/apps, then put its Client ID in " +
        'config.local.json as {"twitchClientId": "..."} or set ' +
        "TWITCH_CLIENT_ID"
    );
  }
  return id;
}

module.exports = { ACCOUNTS, clientId };
