# The operator surface

What the broadcaster can do from chat, and - more usefully - what was
deliberately left out and why. The second half is the point of this file: most
of the design work went into removing things, and without the reasons written
down they come back.

## Two surfaces, told apart by the prefix

| Typed | Who | Checked by |
|---|---|---|
| `!something` | anyone | badges, per command |
| a bare word | the broadcaster only | `chatter_user_id === broadcaster_user_id` |

The prefix says whose surface it is, so there is nothing extra to remember. A
viewer typing `sr` sends an ordinary chat message and nothing happens.

The identity check needs no configuration and no account name anywhere: the
chat event carries both ids and they are compared. `events/router.js` already
derives `isBroadcaster` this way.

## The vocabulary

```
sr                    speedrun mode
cm                    custommap mode
mode                  the whole state, in one line. Takes no arguments
send <user> <amount>  give kinerium. A negative amount corrects a mistake
```

That is all of it.

There is no command for `normal`, and it is not missing. `custommap` grants
exactly what `normal` grants - look at `profiles.js`: both hold every kinerium
group, every reward group and the radio group, and differ only in their name
and their sentence. So `sr` then `cm` restores everything, and `cm` is the
better label anyway: while a custom map is being played, "custommap" is what
the stream is, and that is the name an overlay laying itself out per mode
should see. `normal` stays as the default when no mode has been chosen yet.

### Exact match, always

A bare word runs only when the whole message matches the command's shape.

- `mode` runs. `mode はどういう意味?` does not - it is a chat message.
- `send hunter 500` runs. `send よろしく` does not.

No fuzzy matching and no "did you mean". The broadcaster talks in this chat,
and a command that fires from the middle of a sentence would fire from the
middle of a sentence.

Nothing the application itself just sent is treated as an operator command.
`say()` falls back to the broadcaster's account when the bot's send fails, so
the application's own messages can arrive under the broadcaster's id.

### Always answer

A mistyped bare word cannot produce "no such command", because a mistyped bare
word is indistinguishable from chat. So every recognised command answers with
one line. Silence therefore means "not recognised", which is a usable signal.

## `mode` is read-only by construction

Switching is `sr` / `cm`; `mode` takes no arguments at all. Reaching for
the state cannot change the state, because the command that reads has no form
that writes.

Its one line carries the mode, which overlays it shows, and what is running:

```
mode=speedrun | overlays: bar ranking | keiba: 4 bets | 2 videos queued
```

Twitch allows 500 characters and no newlines, so it stays one line.

It does not ask Twitch what is actually paused. That check would catch a mode
change that failed to reach Twitch - the mode changes either way, because the
commands obey it either way - but it puts a network call and a failure branch
behind a word typed between runs. Left out until it is wanted.

## `send`

### Naming the person

The name is the **login**, the same name `/raid` takes. Twitch logins are
always ASCII (`a-z`, `0-9`, `_`); only display names can be anything, and two
of this channel's viewers have Japanese display names. A login can therefore
always be typed without switching input method, which is the whole reason to
prefer it.

The login already arrives on every chat message (`chatter_user_login`, read at
`events/router.js:41`) and was simply never passed down - `createCommands` is
given `{userId, userName}`. So this is a column on `users` filled by the upsert
that already keeps `user_name` current, not a lookup problem.

Resolution order: login, then display name (because the broadcaster may
remember a Japanese display name and not the login), then Helix
`GET /helix/users?login=`
for somebody who has never chatted. A `@` prefix is stripped. An ambiguous
name runs nothing and answers with the candidates.

The users already in the database have no login stored. Helix takes up to 100
ids per request, so one call backfills all of them.

### Where the kinerium comes from

Minted, as a `gift` event. The broadcaster is not a participant in the economy,
so debiting a balance that means nothing would be ceremony. `point_events` is
append-only and balances are its sum, which is why a correction is just a
negative row.

Every send is announced in chat. A currency that can be minted silently is not
one anybody should trust.

Refused when the amount would take a balance below zero, so a mistyped
correction lands exactly or not at all.

## Overlay visibility rides on the mode

`bar.html` asks `/kinerium/bar/state` every second and `ranking.html` asks
`/kinerium/ranking/state` every five, so there is already a channel for this. A
`visible` field goes into `createBrowserSourceHandler` - the shared exit for
both pages - and each page hides itself in three lines.

The decision lives in the server, not in the HTML. In the HTML it would be
spread across the pages, buried in a thousand lines of game drawing, and
unreachable from chat.

Which views a mode shows is declared in `profiles.js`, beside what the mode
turns off. There is no separate toggle, so there is no new persistent state and
nothing to remember switching back.

**Hiding is not stopping.** A hidden bar does not pause a race: it still runs
and still pays out, unseen. Stopping the games is what the mode's command
groups do. The two must not be conflated, because "charged for something
nobody could see" is the worst outcome available.

## The stream going on and off air

`stream.online` and `stream.offline` are subscribed to and read. Neither needs
a scope. Only a `live` stream counts: a rerun is a recording being played back
and a premiere an uploaded video, and neither is something to turn up to.

An opening video on going live is not written yet.

### The run of streams

A streak counted in **streams, not calendar days**, so somebody who comes to
every stream keeps it whether that is daily or weekly. It pays 100 for the
first, 200 for the second in a row, 1000 at ten. No ceiling.

The daily login bonus is untouched and still works with no stream on at all -
that was asked for. The two are separate records of separate things: chatting
off air pays the daily bonus, moves no run, and breaks none.

`streams` and `stream_visits` mirror `daily_logins`: the primary key on
`(stream_id, user_id)` is what decides "first message of this stream", the way
`(user_id, day)` decides the day's. The streak itself is **never stored**, only
counted back through the streams, the same way a balance is never stored - so
it cannot drift from what happened.

Two things about streams are not tidy and are handled rather than assumed away:

- **A dropped connection.** Twitch reports off air and then on air again when
  a connection falls over for a moment. Going on air within 30 minutes of going
  off reopens the same stream, so a two-minute outage is not two streams and
  nobody who was only there for the first half has their run broken by it. The
  same comparison absorbs the same notification arriving twice.
- **A missed off-air.** If the server was not running when a stream ended, that
  stream stays open. Twitch saying "online" later than the grace is taken as
  authoritative and the stale one is closed - without that, every later stream
  would merge into it and no run would ever advance.

The order inside `recordVisit` matters and is the one bug this grew: the stream
visit has to be recorded **after** the first-time check, because recording it
writes the person's row, and the first-time bonus is decided by whether that
row exists. Recorded first, it told everybody who ever arrived during a stream
that they were not new.

## What was dropped, and why

### `chmod`

Measured against the real `chmod` it borrowed almost nothing. Real `chmod` is
`chmod <mode> <target>` where the mode has three axes - who (`u` `g` `o` `a`),
which way (`+` `-` `=`) and what (`r` `w` `x`). The proposed
`chmod rocket off 10m` used one axis, in the opposite order, and added a
duration that `chmod` has no concept of. The nearest honest analogues are
`systemctl stop` or `ip link set eth0 down`.

A version with the "who" axis restored would have been real `chmod`
(`chmod ssj mod` - usable by moderators and above). It was dropped with the
rest: there is nobody to grant anything to.

### Durations and temporary overrides

An override layer with a TTL was designed and then removed. With `chmod` gone
there was nothing left for it to carry, and it was the largest piece of
machinery in the design.

Its purpose is worth keeping in mind if it ever comes back: an override that
expires cannot silently outlive the reason it was made, so the files stay the
truth. Any permanent override invented at runtime recreates the problem this
application exists to escape - policy that cannot be read from the repository.

### `grant`, `block`, `op` / `deop`

Reserved words, unbuilt. `send` moves currency and `grant` would move
permissions; keeping them separate keeps both honest. Nobody needs permissions
granted to them today, and the bare-word surface is the broadcaster's alone, so
there is nothing for an operator tier to unlock.

### `undo`

Unnecessary once `send` accepts a negative amount. `undo` would have had to
remember the last operator action - new state - to do what one negative row
already does.

### `kill` and `send all`

Not asked for. A stuck video is rare enough to restart the server over, and
"everyone" has no definition worth choosing between.

### `ps`

Became `mode`. The information was wanted; the unix name was not.

## The layers, for whatever comes next

| | Lives in | Changed by |
|---|---|---|
| Definition - what a mode means, which views it shows | `profiles.js` (git) | editing code |
| Selection - which mode is on | `profile.state` | `sr` `cm` |
| People - balances, gifts | the database | `send` |

The rule that produced this shape: **chat selects between things defined in
source; it does not author new policy.** The repository stays readable as the
truth. That is the reason this application exists instead of Streamer.bot, and
it is the first thing a convenient new command tends to cost.
