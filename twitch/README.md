# Twitch, without Streamer.bot

This is what replaces Streamer.bot: the channel talks to Twitch itself, over an
EventSub WebSocket, and what the channel does is a file instead of a set of
dialogs.

## Why

Streamer.bot held fourteen actions. Ten of them were one channel point reward
each, and each of those was a URL typed into a dialog - `?type=throw100`,
`&command=kamehameha` - so the list of what the channel could do was not
anywhere it could be read, diffed, reviewed or put back after a mistake. The
quiz's "ask, wait a minute, answer" was three sub-actions in a GUI. None of it
was in git.

Two further things it could not do at all:

- **Turn a group of things off between runs.** During a speedrun, a Super
  Saiyan aura is somebody else's decision about your attempt. Switching that
  off one reward at a time, in the Twitch dashboard, between runs, is a thing
  nobody does. One profile does it now.
- **Keep the time-driven and chat-driven work in one place.** The notify timer
  polled this server over HTTP every ten seconds to ask what it already knew.

## The shape

```
                   ┌──────────────────────────┐
  Twitch ─socket──▶│  twitch/eventsub.js      │
                   │  one connection, kept up │
                   └────────────┬─────────────┘
                                │ every event
  the clock ──────▶┌────────────▼─────────────┐
  events/schedule  │  events/router.js        │
                   │  one intake, one shape   │
                   └────────────┬─────────────┘
                                │
                   ┌────────────▼─────────────┐
                   │  actions.js              │
                   │  what the channel does   │
                   └──┬────────┬──────────┬───┘
                      │        │          │
                   kinerium  broker    chat reply
                            (Jump King)
```

Two sources of events, one intake, one list of actions.

| File | What it is |
| --- | --- |
| `tokens.js` | Device code sign-in, and refresh. The only file that touches credentials |
| `helix.js` | The Twitch API as one account sees it |
| `eventsub.js` | One WebSocket connection, kept alive through Twitch's rules |
| `accounts.js` | Which accounts exist and what each is for. No logins |
| `connect.js` | Brings the above up together |
| `../events/router.js` | The single intake. Every event becomes one shape |
| `../events/schedule.js` | The time-driven source: repeating jobs, and waits |
| `../actions.js` | What the channel does. The replacement for `actions.json` |
| `../profiles.js` | The bulk switch |

## Setting it up

### 1. Register an application

Once, by hand, at <https://dev.twitch.tv/console/apps>:

- **OAuth Redirect URL**: `http://localhost` (the device code flow never uses
  it, but the console will not save without one)
- **Client Type**: **Public**

A public client has no secret, which is the point: a secret stored on the
streaming machine beside the code that reads it protects nothing.

Put its Client ID in the environment as `TWITCH_CLIENT_ID`.

### 2. Authorise the accounts

```
npm run twitch-login broadcaster
npm run twitch-login bot
```

Each prints a code and a URL. Sign in **as that account** - not as whoever the
browser is already signed in as - and type the code.

The `bot` account is the one answers come from, the same one Streamer.bot sent
every message as. It is optional: without it the broadcaster does the talking,
because the alternative to answers coming from the wrong name is no answers.

Tokens land in `twitch-tokens.json`, which `.gitignore` keeps out of the
repository. After this nobody signs in again, unless the app sits unused for
thirty days - Twitch keeps a public client's refresh token that long.

### 3. Look at the rewards before trusting the table

```
npm run twitch-rewards
```

This is read-only and worth doing first, because it answers two things that
cannot be answered by guessing: each reward's real title and id, and whether
this application is allowed to change it.

**Twitch only lets a reward be changed by the application that created it.** The
rewards this channel has now were made in the Twitch dashboard, so this server
can hear them redeemed but cannot enable, pause or refund them. They show as
`not ours`.

### 4. Check before switching anything

```
npm run twitch-check
```

Read-only. It opens the socket, subscribes, waits a few seconds and closes.
Every line it checks is something that would otherwise have been found out the
hard way: a scope that was not granted, an authorisation that lapsed, a reward
title in `actions.js` that matches nothing this channel has.

### 5. Watch it receive, with Streamer.bot still running

```
TWITCH_OBSERVE=1 npm start
```

Connects, subscribes, and reports every event without acting on any of it:

```
[would] chat alice: !balance -> kinerium
[would] redeem bob: Quiz (500) -> reward:quiz
```

**This is the only safe way to run both at once**, and not only because chat
would be answered twice. The kinerium handler moves real points - the login
bonus, the cost of a command - and Streamer.bot is already calling it over HTTP
for the same message, so both acting would pay every bonus twice and charge
every command twice in the live database. The notify job is not started either:
`notifier.take()` removes what it returns, so it would not duplicate messages
but steal them, half going out under each system.

### 6. Turn it on, and Streamer.bot off

With `TWITCH_CLIENT_ID` set, the server opens the socket on startup. Without
it, nothing changes and Streamer.bot keeps working exactly as before.

**Both at once would answer every message twice.** So when this goes on, these
Streamer.bot actions come off:

| Streamer.bot action | Replaced by |
| --- | --- |
| `kinerium_chat` | the `kinerium` action |
| `kinerium_notify` | the `kinerium-notify` job |
| `CP Short Movie`, `CP Throw1`, `CP Throw100`, `CP Deadge`, `CP Premium Movie` | the five video actions |
| `CP Quiz`, `CP News` | the quiz and news actions |
| `CP Super Saiyan`, `CP Kamehameha`, `CP Random Emote` | the three broker actions |

Not replaced, and left alone:

- **`rajikon`** - the radio control pass-through. It is switched off, and the
  kineko account's copy lives on a different machine. `radio/` here reads the
  same program grammar and refuses conversation, which is probably why the
  original is off, but nothing uses it yet.
- **`command-kamehameha`** - a free `!kamehameha` chat command. Kinerium
  already has `!kamehameha` at 300 kinerium, so these two disagree about the
  price. Worth deciding which is wanted before either is switched on.

## The bulk switch

```
GET /profile                     what is on
GET /profile?set=speedrun        turn that one on
```

Profiles are named in `profiles.js`. The one that is on is kept in
`profile.state`, so a restart in the middle of a run does not quietly turn
everything back on.

| Profile | What it leaves on |
| --- | --- |
| `normal` | everything |
| `speedrun` | the stage, the games, and anything free. Nothing that touches the run |
| `quiet` | only what costs nothing |

For kinerium commands the switch is complete: the server owns the command, so
it declines and says so. **For a real Twitch reward it is not**, for the
ownership reason above - the viewer has already paid, and the points cannot be
given back from here. All a profile can do is decline to act and say so.

Making the switch real for rewards means this application creating them, which
means deleting the ones that exist and losing their redemption history. That is
a decision, not a step.

## What Twitch requires, and where it is handled

Facts, not guesses - each one is why some piece of `eventsub.js` looks the way
it does.

| Rule | Where |
| --- | --- |
| WebSocket subscriptions need a **user** token; app tokens fail | `accounts.js`, `tokens.js` |
| A new connection must open a subscription within 10 seconds or it is closed | `eventsub.js`, on welcome |
| Silence is the only sign a connection died. Events during an outage are never replayed | the watchdog |
| `session_reconnect` is not a death: open the new, wait for its welcome, then close the old. Subscriptions carry over | the handover |
| Nothing may be sent to Twitch except a pong | nothing sends |
| Notifications can be delivered twice; dedupe on `message_id` | the `seen` set |
| Refresh tokens are **single use** | `tokens.js`, written before returning |
| Refresh on a 401, not on the clock | `helix.js` |
| `sender_id` on a chat message must be the token's own user | `connect.js` |

| Subscription | Scope | Condition |
| --- | --- | --- |
| `channel.chat.message` | `user:read:chat` | `broadcaster_user_id`, `user_id` |
| `channel.channel_points_custom_reward_redemption.add` | `channel:read:redemptions` | `broadcaster_user_id` |
| sending chat | `user:write:chat` | - |
| changing a reward | `channel:manage:redemptions` | - |

## Ports

`config.js`. Three layers, each beating the one before:

| Layer | For |
| --- | --- |
| the defaults in `config.js` | 8080, and the broker on 8081. What the OBS sources and the Streamer.bot actions already point at |
| `config.local.json` | this machine's own settings. Not in the repository |
| `PORT=`, `HOST=`, `BROKER_BASE=` | a one-off, which is why it beats the file |

A second copy, to try something while the live one is streaming:

```
PORT=8099 KINERIUM_DB=/tmp/try.db npm start
```

The port the server listens on is also the port the OBS overlay sources point
at, so moving the real one means changing them too.

## Tests

```
npm test
```

`twitch/twitch.test.js` covers what can be tested without Twitch: the program
grammar, the router's reading of both event shapes, the profiles, and the
schedule. The socket and the API are not mocked - what they do is Twitch's, and
a mock of them would only ever agree with whatever was assumed while writing
it.
