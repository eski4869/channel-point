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
sends each message to the HTTP command broker in Jump King, answers it, or
drops it ([../radio/chat.js](../radio/chat.js)). The commands are the ones
the radio stream's Streamer.bot had:

| Chat | Sent | Who |
| --- | --- | --- |
| anything starting with `j`, `l`, `r`, `w`, `o` or `p` | `radio_control`, as typed | anyone |
| `!kamehameha`, `!kame` / `!genkidama`, `!genki` / `!dragonball`, `!db` | `super_saiyan`, that attack | anyone |
| `!supersaiyan`, `!ssj` | `super_saiyan` `activate` | anyone |
| `!save`, `!load` | `keyed_save_states`, with the chatter's Twitch user id as the `key` | anyone |
| `!p1` `!p2` `!p3` `!p4` | `local_multiplayer`: which king the chatter's programs drive | anyone |
| `!tas`, `!tas on`, `!tas off` | `radio_control` `tas`, `tas on`, `tas off` | owners, moderators, grant holders |
| `!space` `!restart` `!skip_ending` (`!skip`) | `menu_control`, the same word | anyone |
| `!up` `!down` `!confirm` `!jump` `!esc` `!pause` `!cancel` | `menu_control`, the same word | owners, moderators, grant holders |
| `!jumpking` | nothing sent: starts Jump King through Steam on that PC | owners, moderators, grant holders |
| anything else | nothing | |

A command may start with `!` or the full-width `！`, as on the main channel.
`user` goes with every message as the chatter's login.

**Saves** are keyed by the Twitch user id, as Streamer.bot keyed them, so a
save made before the switch still loads, and a viewer who renames keeps theirs.

**Frame programs** are not read here. Radio Control Mod reads them, and a
second copy of its grammar would be one more thing to keep in step. Only the
first letter is looked at: a program starts with one of the six letters the
mod's lexer starts a command with, so a message that does not is dropped,
and the mod decides about the rest (it ignores what it cannot read).

**A restricted command without the permission** is answered in chat:
`@name !down needs permission`. `!space`, `!restart` and `!skip` stay open to
anyone, as they were on Streamer.bot: after a clear they are what gets past
the ending and starts the next run.

`!tas` starts or stops the TAS demo of Radio Control's `idle-tas-demo`
build. It is restricted because the demo leaves the king where it ends: anyone
who could start and stop it could have the king carried up the map.

Moderators hold everything restricted without a grant. The chat event's
badges say who they are (events/router.js reads them), as Streamer.bot's did.

## Owners, roles and grants

The **owners**, eskinesics and kineko_bot, may do everything. They are
written into radio/chat.js: this repository is the owner's alone, and a table
kept elsewhere would be one more thing to carry to another PC. (Radio
Control Mod, which others may use, names nobody; its demo reads its allowed
users from its own settings file.)

The **commands that need a permission** and the **roles** that bundle them
are defined in radio/chat.js too. There is one role for now:

| Role | Commands |
| --- | --- |
| `rajikon` | `tas`, `jumpking`, and the seven restricted menu commands |

The owners hand them out with bare words, the broadcaster's surface as on
the main channel ([operator-commands.md](operator-commands.md)), in SQL's
words and order (`GRANT`, `REVOKE`, MySQL's `SHOW GRANTS`), any case:

```
grant <role|command> to <login>      give a role, or one command
revoke <role|command> from <login>   take it back
show grants                          who holds what
show grants for <login>              one login's
```

The channel answers in chat. Anyone else typing these words sends an
ordinary message. Only who holds what is kept, in that PC's
`radio-grants.json` (not in the repository), so it lasts across a restart and
can be read or edited by hand. `grant` was a reserved word on the main
channel, kept for the day there was something to give.

## Who speaks

The channel answers as its own account. On that PC kineko_bot is the
broadcaster, and it can be signed in as the bot too
(`npm run twitch-login bot`); without that, the Twitch layer answers as the
broadcaster anyway. Either way the answers come from kineko_bot, and the
owner chats there as eskinesics from a phone, so the two never mix.

## Setting it up on the radio stream's PC

1. Node.js 22 or later; clone this repository.
2. `config.local.json`, beside `config.js`:

   ```json
   {
     "twitchClientId": "<the application's Client ID>",
     "brokerBase": "http://127.0.0.1:8081"
   }
   ```

3. `npm run twitch-login broadcaster`, signing in as the radio stream's
   account.
4. `npm run radio -- --observe` first: it logs what it would send and sends
   nothing to the game or to chat (a `grant` typed meanwhile is still kept). Then `npm run radio`. It keeps the connection up through
   Twitch's reconnects;
   messages that arrive while Jump King is closed are dropped, as the broker
   does not answer then.
5. To start it with the PC: a Task Scheduler task at log-on running
   `npm run radio` in the clone's folder.
