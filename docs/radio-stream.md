# The radio stream

The always-on Jump King stream where chat plays the king through Radio
Control Mod runs on a PC of its own, under a Twitch account of its own. On
that PC, that account is the main one: it is the channel. Streamer.bot used
to read its chat and forward it to the game; `npm run radio` does that now,
with the same Twitch layer as the main channel and none of the rest.

## Accounts

The Twitch layer knows two roles, the broadcaster and the bot, and never whose
they are: that is decided by who signs in on each PC (see
[../twitch/README.md](../twitch/README.md)). The account that runs the radio
stream is the bot on the main channel's PC and the broadcaster on its own:

| PC | broadcaster | bot |
| --- | --- | --- |
| the main channel's | the main channel | the radio stream's account (answers in chat) |
| the radio stream's | the radio stream's account | none |

So on the radio stream's PC:

- sign the radio stream's account in as `broadcaster`
  (`npm run twitch-login broadcaster`); no `bot` is signed in, and the main
  channel's account never is;
- the tokens stay in that PC's `twitch-tokens.json`, outside the repository,
  so the two PCs never mix;
- the Twitch application (its Client ID in `config.local.json`) is the same
  one; one account can hold a sign-in on each PC.

## What it does

It listens to one thing, the channel's chat (`channel.chat.message`), and
sends each message to the HTTP command broker in Jump King, or drops it:

| Chat | Sent | Who |
| --- | --- | --- |
| `!kamehameha`, `!kame` | `super_saiyan` `kamehameha` | anyone |
| `!genkidama`, `!genki` | `super_saiyan` `genkidama` | anyone |
| `!dragonball`, `!db`, `!dragon-ball` | `super_saiyan` `dragon-ball` | anyone |
| `!tas`, `!tas on`, `!tas off` | `radio_control` `tas`, `tas on`, `tas off` | the owners, and those granted `tas` |
| `!up`, `!down`, `!space`, `!confirm`, `!jump`, `!esc`, `!pause`, `!cancel`, `!restart`, `!skip_ending` | `menu_control`, the same word | moderators, the owners, and those granted `menu` (Streamer.bot held the moderator rule before) |
| a frame program (`jr35 w10 l5`) | `radio_control`, the message as typed | anyone |
| anything else | nothing | |

A command may start with `!` or the full-width `！`, as on the main channel.
`user` goes with every message as the chatter's login. Nothing is said back
in chat, but for the owners' bare words below.

## Owners and grants

The owners are the channel's broadcaster and the logins in `radioOwners`
(config.local.json). They may do everything above, and hand out permissions
with bare words, the broadcaster's surface as on the main channel
([operator-commands.md](operator-commands.md)):

```
grant <login> <tas|menu>    give one
revoke <login> <tas|menu>   take it back
grants                      who holds what
```

The channel answers each in chat, as its own account. Anyone else typing
these words sends an ordinary message. What has been granted is kept in that
PC's `radio-grants.json` (not in the repository), so it lasts across a
restart and can be read or edited by hand. `grant` was a reserved word on the
main channel, kept for the day there was something to give; on the radio
stream there is: the TAS demo and the menu. `--observe` sends nothing to the
game or to chat, but a grant typed meanwhile is still recorded.

A frame program is recognised with the grammar Radio Control Mod reads
([../radio/program.js](../radio/program.js)), so conversation never reaches
the game. Streamer.bot forwarded every line.

`!tas` starts or stops the TAS demo of Radio Control's `idle-tas-demo`
build. It is limited because the demo leaves the king where it ends: anyone
who could start and stop it could have the king carried up the map.

Not here: channel points, kinerium and its database, overlays, the schedule,
going on and off air, Super Saiyan's aura (`activate`, `deactivate`).

## Setting it up on the radio stream's PC

1. Node.js 22 or later; clone this repository.
2. `config.local.json`, beside `config.js`:

   ```json
   {
     "twitchClientId": "<the application's Client ID>",
     "brokerBase": "http://127.0.0.1:8081",
     "radioOwners": ["<login>"]
   }
   ```

3. `npm run twitch-login broadcaster`, signing in as the radio stream's
   account.
4. `npm run radio -- --observe` first: it logs what it would send and sends
   nothing. Then `npm run radio`. It keeps the connection up through
   Twitch's reconnects;
   messages that arrive while Jump King is closed are dropped, as the broker
   does not answer then.
5. To start it with the PC: a Task Scheduler task at log-on running
   `npm run radio` in the clone's folder.
