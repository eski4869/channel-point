# Kinerium

Kinerium is the channel's own point currency, kept in a local SQLite database
by the ChannelPoint server. It is separate from Twitch channel points: Twitch
neither knows about it nor spends it.

## What it does

Streamer.bot forwards every chat message to the server. For each one, in this
order:

1. **Bonuses.**
   - **First-time bonus**: on someone's first message ever, **3000 kinerium**.
   - **Login bonus**: on their first message of the day, **300 kinerium**.
     "A day" is the Japanese calendar day: it turns over at midnight JST.

   A newcomer's first message is both, and the server answers
   `alice got the first-time bonus: +3000 kinerium and the daily login bonus: +300 kinerium (balance: 3300 kinerium)`.
   After that, each day's first message answers
   `alice got the daily login bonus: +300 kinerium (balance: 3600 kinerium)`.

   "New" means not yet in `users`, which a person's first message adds them
   to. Everyone who chatted before the first-time bonus existed is already
   there and does not get it.
2. **Commands.** If the message is a command, it runs and answers.

Every answer is in English, and every amount in it carries the unit
`kinerium`.

### Free commands

| Command | Does | Answers |
| --- | --- | --- |
| `!commands`, `!help` | Nothing. | The list of commands and prices, below. |
| `!balance` | Nothing. | The balance, the level and XP: `alice's balance: 1890 kinerium \| Lv. 4, 7500 XP (2500 XP to Lv. 5)` |
| `!ranking` | Nothing. | The five with the most XP, and the asker's own place if they are not among them: `Kinerium ranking: #1 bob Lv. 10 (52000 XP, 48000 kinerium used), #2 carol Lv. 6 (16500 XP, 15000 kinerium used), ... \| alice: #12, Lv. 2 (1350 XP, 1000 kinerium used)` |
| `!omikuji` | Gives a random 50 to 1000 kinerium, once a day (below). | `alice's omikuji: +527 kinerium! (balance: 2527 kinerium)` |

The list `!commands` and `!help` answer is built from the commands themselves,
paid ones cheapest first, so it changes with them:

```
Kinerium commands: free !balance, !ranking, !omikuji (once a day) | 10 kinerium: !weather, !heart | 30 kinerium: !movie, !throw | 50 kinerium: !cake | 100 kinerium: !throw100, !deadge, !hanabi | 200 kinerium: !rocket | 300 kinerium: !ssj, !kamehameha, !genkidama, !dragonball | 1000 kinerium: !premium | games: !janken then ✊ ✌ ✋ (100 kinerium), !keiba then !bet 2 100, predictions !bet yes 100, !slot (50 kinerium)
```

Twitch cuts a chat message at 500 characters; this is about 420.

### XP, levels and the ranking

Everyone earns **XP** for taking part, not only for spending:

| For | XP |
| --- | ---: |
| The day's first message | 50 |
| Saying something | 5, at most once a minute |
| Each kinerium redeemed on a paid command | 1 |

So a redeem raises what someone has used and their XP by the same amount, and
the day's first message raises what they hold and their XP but not what they
have used. Bonuses' points, omikuji, the games and the slot earn no XP, and a
redeem that was refunded counts for nothing. XP is never stored: it is counted
from the records of each, so everything recorded before XP existed - every
day's first message and every redeem - already counts. Messages were never
recorded, so XP for saying something starts from when XP did.

Levels go from 1 to 100, each taking 1,000 XP more to reach than the one
before: Lv. 2 takes 1,000, Lv. 3 another 2,000, Lv. 100 another 99,000. The
weights and the formula are in `level.js`.

| Level | XP in all |
| --- | ---: |
| Lv. 2 | 1,000 |
| Lv. 5 | 10,000 |
| Lv. 10 | 45,000 |
| Lv. 20 | 190,000 |
| Lv. 50 | 1,225,000 |
| Lv. 100 | 4,950,000 |

Whatever message takes someone into a new level - a redeem, the day's first
message, or just saying something - adds it to its answer:
`alice used !premium: -1000 kinerium (balance: 2300 kinerium) / alice reached Lv. 2!`

The ranking is in order of XP, and shows what each person has redeemed beside
it; two people who have redeemed the same are ordered by their XP.

In the ranking, equal XP shares a place and the next one is skipped
(1, 2, 2, 4). When several tie for the last place shown, the first of them by
name is shown.

People in `ranking_exclusions` - the channel's own accounts, for example - are
left out of the ranking: not shown, not counted in anyone's place, and given no
place of their own when they ask. Add someone by hand:

```sql
INSERT INTO ranking_exclusions (user_id)
SELECT user_id FROM users WHERE user_name = 'alice';
```

A second `!omikuji` on the same day answers
`alice has already drawn today's omikuji. Come back tomorrow!` and gives
nothing.

What a draw pays (`OMIKUJI_MIN` and `OMIKUJI_MAX` in `commands.js`): any amount
from 50 to 1000, each as likely as the others, so a draw is worth 525 on
average.

### Commands that cost kinerium

These replace the channel point rewards of the same purpose, at the same
prices.

| Command | Cost | Does | Was the reward |
| --- | ---: | --- | --- |
| `!weather` | 10 | Says the current weather in a random city of the world. | News |
| `!movie` | 30 | Plays a random video from `videos/short-movie`. | Short Movie |
| `!throw` | 30 | Plays a random video from `videos/throw1`. | Throw 1 |
| `!throw100` | 100 | Plays a random video from `videos/throw100`. | Throw 100 |
| `!deadge` | 100 | Plays a random video from `videos/deadge`. | Deadge |
| `!ssj` | 300 | Super Saiyan aura in Jump King. | Super Saiyan |
| `!kamehameha` | 300 | Kamehameha in Jump King. | Kamehameha |
| `!genkidama` | 300 | Genkidama in Jump King. | (none) |
| `!dragonball` | 300 | Throws one dragon ball in Jump King. | (none) |
| `!premium` | 1000 | Plays a random video from `videos/premium-movie`. | Premium Movie |
| `!heart` | 10 | A heart is thrown up at the stage overlay: it hits the screen with a squash, sticks there wobbling, then drops away. The sender's name shows where it hit (about 3 seconds). | (none) |
| `!cake` | 50 | A small cake bounces in in the middle of the stage overlay, a few sparkles twinkling around it and a little confetti popping out of it: `alice sent a cake!` (5 seconds). | (none) |
| `!hanabi` | 100 | Six fireworks shoot up and burst one after another across the stage overlay, in different colours: `alice sent hanabi!` (5 seconds). | (none) |
| `!rocket` | 200 | A big rocket flies diagonally across the whole stage overlay, trailing sparks, with the sender's name riding along (about 5 seconds). Any number can fly at once. | (none) |

The answers:

| When | Answer |
| --- | --- |
| It worked | `alice used !movie: -30 kinerium (balance: 1970 kinerium)` |
| `!weather` worked | `alice used !weather: -10 kinerium (balance: 1990 kinerium) / Weather in Dakar: 30.9°C, partly cloudy` |
| Balance too low | `alice doesn't have enough kinerium: !premium costs 1000 kinerium (balance: 300 kinerium)` |
| It could not happen | `alice got 300 kinerium back: !ssj is unavailable right now (balance: 3300 kinerium)` |

The cost is taken first and given back if the thing cannot happen: there is
no video of that kind, the weather service did not answer, or Jump King is not
running. Taking it afterwards instead would let two commands sent at once both
pass the balance check and spend the same points.

The four Jump King commands go to the game through the Jump King HTTP Command
Broker mod (`127.0.0.1:8081`), which the Super Saiyan mod receives them from.
The broker answers once it has queued a command, before the game runs it, so
a command the game then ignores is not given back. The one known case is
`!dragonball` while seven are already out or the dragon is on screen.

### Games and !bet

Three games are bet on: predictions, janken and horse races. They take turns:

- **One game is on at a time.** It takes bets, then plays out its result, and
  only then is it over: janken once its result has played out on the bar
  (about eleven seconds), a horse race once it has been run there (about 25
  seconds), a prediction once its answer has been on the bar for a minute -
  so a prediction holds the line for as long as it waits for the game.
- **A game asked for meanwhile waits in line**, and opens by itself when the
  one before it is over, saying so in chat through `/kinerium/notify`:
  `A horse race is in line: it opens after janken.` Each game can be in line
  once: asking again answers `A horse race is already in line.`, or
  `... is already on.` while it is the one on.
- **`!bet` bets on whichever game is on**, in that game's own way:
  `!bet yes 100` on a prediction, `!bet 2 100` on a race. One bet per person
  per game, taken from their balance straight away. With nothing on, it
  answers `Nothing is taking bets right now. Start a game with !janken or !keiba`.
  Janken is played with an emoji instead (below), and `!bet` while it is on
  says so.

The line is kept in memory: a restart loses the games that were waiting, and
nothing had been bet on them. The game that is on is read from the database,
so a restart finishes it as usual.

The games are bets: they do not count toward levels or the ranking.

### Janken

Rounds of janken against the bot.

1. **Anyone opens a round** with `!janken`:
   `Janken! Post ✊, ✌ or ✋ within 60 seconds to play (100 kinerium).`
   For that minute, anyone plays a hand by posting just `✊`, `✌` or `✋` -
   no `!` - and puts in 100 kinerium:
   `alice plays ✊ (balance: 3200 kinerium, 42s left)`. One hand per person.
   The emoji counts with a skin tone or the emoji presentation mark (`✌️`)
   too; anything more in the message (`✊✊`, `✊ 100`) is just chat. With no
   round open, an emoji is only an emoji, and nothing is said.
2. **After the minute the bot plays**, and everyone is settled against it:

   | Against the bot | Result |
   | --- | --- |
   | Lose | the stake is lost |
   | Draw | 0 (the stake comes back) |
   | Win | + the stake, plus a share of everything the losers put in, in proportion to the stake |

   Alone against the bot, a hand is even. The more the others lose, the more
   each winner gets: one winner and two losers is +300 for the winner. When
   nobody wins, what the losers put in is simply gone.
3. **The result goes to chat** through `/kinerium/notify`:
   `Janken: the bot played ✊! ✋ wins: alice +300 kinerium / ✌ loses: bob -100 kinerium, carol -100 kinerium / ✊ draws: dave`,
   and to the bar overlay, where the bot's hand rolls before it is shown.

A round left open when the server stops is finished when it starts again.

### Horse races

Four runners race on the bar overlay, and chat bets on which wins.

1. **Anyone opens a race** with `!keiba`. Each race deals out the odds among
   the runners afresh:
   `Horse race! Bet with !bet <runner> <amount> within 60 seconds: 1 Red 3.2x, 2 Blue 5.6x, 3 Green 11.9x, 4 Gold 2.1x`
2. **Chat bets for a minute** with `!bet <runner> <amount>`:
   `alice bet 100 kinerium on 3 Green at 11.9x (balance: 3200 kinerium, 42s left)`.
3. **The race is run on the bar**: the runners leave the gate, the lead
   changes on the way, and the winner crosses the line about 13 seconds
   later. It is then shown big, the full height of the bar, with its odds,
   for about ten seconds. A bet on the winner is paid its odds, the stake included (100 on
   3.2x is 320); the others keep nothing. Once the winner is across, chat is
   told through `/kinerium/notify`:
   `Race: 1 Red wins at 3.2x! Paid: alice +320 kinerium, bob +160 kinerium`.
   With no bar overlay open, it is said straight away.

The odds each race deals out, and how likely each is to win:

| Odds | Chance of winning |
| ---: | ---: |
| 2.1x | 45% |
| 3.2x | 30% |
| 5.6x | 17% |
| 11.9x | 8% |

Every pick returns about 95% of what is put in on average, the favourite and
the outsider alike: one is safe and the other is not, and neither is a way to
make points. The table is `FIELD` in `keiba.js`. A race keeps the odds it
was opened with, so one left open when the server stops is run with them when
it starts again.

The runners' names are `HORSES` in `keiba.js`, and each one's picture is
`horse<number>` in `kinerium/horses/`: the first of `.gif`, `.png`, `.webp`
and `.svg` there, so a `horse1.png` is used over `horse1.svg` without any
code changing. `horse1.png` to `horse4.png` are the `.svg` horses drawn out at
240 × 200, for a rider to be drawn on top of; deleting one brings back its
`.svg`. A picture faces right, has a transparent background, and is shown
about 50 pixels high and 60 wide.

### Slot

`!slot` spins three reels for **50 kinerium**. Each reel stops on a symbol
with these chances:

| Symbol | Chance per reel |
| --- | ---: |
| 7 | 5% |
| ⭐ star | 10% |
| 🔔 bell | 15% |
| 🍋 lemon | 30% |
| 🍒 cherry | 40% |

What a spin pays back, the 50 included:

| Reels | Pays | Chance |
| --- | ---: | ---: |
| 7 7 7 | 1000 | 1 in 8000 |
| ⭐ ⭐ ⭐ | 500 | 1 in 1000 |
| 🔔 🔔 🔔 | 250 | 0.34% |
| 🍋 🍋 🍋 | 150 | 2.7% |
| 🍒 🍒 🍒 | 100 | 6.4% |
| Two 🍒 | 75 | 28.8% |
| Two of anything else | 50 | 28.1% |
| Nothing | 0 | 33.6% |

Something comes back two spins in three, and on average 95% of what is put in:
the slot takes a little, so it cannot become a way to make points. The table
is `SYMBOLS` and the payouts in `slot.js`.

The points move the moment the command is read. With the bar overlay open,
the reels spin there for a little over two seconds before stopping on the
result, and nothing is answered: the screen shows it. A spin that comes out
ahead - more back than the 50 - is also said in chat through
`/kinerium/notify` once the reels have stopped, saying it straight away would
give the ending away:
`alice's slot: 🍒 🍒 🍋 - 75 back, +25 kinerium (balance: 3325 kinerium)`.
With no bar overlay open, every result is the answer straight away, a loss
included. Too little to spin answers
`alice needs 50 kinerium to spin (balance: 20 kinerium)`.

The slot is a bet: it does not count toward levels or the ranking.

### Predictions

The streamer asks chat a question about the game, chat bets on it, and the
game answers it.

1. **The streamer opens one** by saying, in chat, exactly
   `next area in <n>h` or `next area in <n>m` - for example `next area in 1h`.
   Nobody else can, and it is not a command, so there is no `!`. Like any
   game it waits its turn when another is on, and opens from where the game
   is when it does. The server answers
   `Prediction: next area in 1h? Bet with !bet yes <amount> or !bet no <amount> in the next 3 minutes. Right answers pay double.`
2. **Chat bets** for three minutes with `!bet yes <amount>` or
   `!bet no <amount>`. The streamer bets like anyone else.
3. **Betting closes** and the server says so through `/kinerium/notify`:
   `Betting closed: next area in 1h? yes: 350 kinerium from 2, no: 120 kinerium from 1`.
4. **The game answers.** Yes as soon as Player 1 reaches an area they had not
   reached in this run when the prediction opened; no when the time is up.
   Right guesses get double their bet back; wrong ones get nothing:
   `Prediction "next area in 1h": YES! Paid double: alice +600 kinerium, carol +100 kinerium`.

When the game cannot answer, every bet is refunded: another save was loaded,
Jump King was not running at the deadline, or the server was down when the
deadline passed. A game that is away for a while before the deadline is simply
waited for.

Opening a prediction needs Jump King running with
JK Metrics Lite 1.6.0 or later and the HTTP Command Broker: the areas come from
JK Metrics Lite's progress (`GET http://127.0.0.1:8081/states?target=jk_metrics_lite`),
checked every five seconds. Excluding an area in JK Metrics Lite while a
prediction is open takes it out of the count, so do not.

### Answers in chat

Commands start with `!`, or the full-width `！` a Japanese keyboard types in
kana mode. They ignore case and anything typed after them.

Streamer.bot says one message per chat message, so when a first message of the
day is also a command, both answers are joined with ` / `:

```
bob got the daily login bonus: +300 kinerium (balance: 1300 kinerium) / bob's balance: 1300 kinerium
```

Any other message gets no answer.

No answer begins with `!`. If the bot's own messages ever reach the server, an
answer that did would be read as a command and spend the bot's points.

## Streamer.bot setup

Two actions, one for each direction:

| Action | Runs on | Calls | Says |
| --- | --- | --- | --- |
| `Kinerium chat` | every chat message | `/kinerium/chat` | the answer to that message |
| `Kinerium notify` | a timer, every 10 seconds | `/kinerium/notify` | whatever the server has to say on its own |

Everything else is decided by the server, so new features need no new
Streamer.bot setup.

### Kinerium chat

It receives every chat message in the channel, forwards it to the server, and
says the server's answer in chat when there is one.

1. **Action**: create a new action, for example `Kinerium chat`.
2. **Trigger**: `Twitch > Chat > Chat Message`.
3. **Exclude the bot's own messages** (recommended). Add an `If/Else`
   sub-action:

   | Field | Value |
   | --- | --- |
   | Input | `%userName%` |
   | Operator | `Equals (Ignore Case)` |
   | Value | the bot account's user name |

   When it matches, stop the action. Without this, the bot earns the bonuses
   like anyone else. How the true branch is configured differs between
   Streamer.bot versions, so check it in the dialog.
4. **Forward the message**: add `Core > Network > Fetch URL`:

   | Field | Value |
   | --- | --- |
   | URL | `http://127.0.0.1:8080/kinerium/chat?user_id=%userId%&user_name=%userName%&message=%rawInputUrlEncoded%` |
   | Variable Name | `kineriumResult` |
   | Parse result as JSON | Off |

5. **Skip empty answers**: add another `If/Else`:

   | Field | Value |
   | --- | --- |
   | Input | `%kineriumResult%` |
   | Operator | `Is Null or Empty` |

   When it matches, stop the action. Most messages get no answer.
6. **Say the answer**: add `Twitch > Chat > Send Message` with Message
   `%kineriumResult%`. Choose whether it is sent by the bot or the broadcaster
   account with its `Send using bot account` toggle.

The channel point rewards these commands replace are untouched: `/redeem`
still works for them. Turn the rewards off in Twitch when the commands should
take over.

### Kinerium notify

It asks the server every ten seconds whether it has anything to say - a
prediction closing or being answered, for example - and says it.

1. **Timer**: in `Services > Timers`, add one with Interval `10`, **Repeat on**
   and Lines `0`. Without Repeat it fires once and switches itself off; with
   Lines above 0 it waits for that many chat messages.
2. **Action**: create `Kinerium notify` with the trigger
   `Core > Timed Actions`, selecting that timer.
3. **Ask**: `Core > Network > Fetch URL` with URL
   `http://127.0.0.1:8080/kinerium/notify`, Variable Name `kineriumNotify`,
   Parse result as JSON off.
4. **Skip empty answers**: `If/Else` on `%kineriumNotify%` with
   `Is Null or Empty`, stopping the action when it matches. Nearly every
   answer is empty.
5. **Say it**: `Twitch > Chat > Send Message` with Message `%kineriumNotify%`.

The server keeps what it has to say in memory and hands it over once, as much
as fits in one chat message at a time. A restart loses only what had not been
said yet; points are already in the database by then.

### The variables

All three come from the Chat Message trigger. Their definitions are in
Streamer.bot's documentation source:
[`TwitchUser`](https://github.com/Streamerbot/docs/blob/main/streamerbot/3.api/.variables/twitch/TwitchUser.md)
and
[`TwitchChat`](https://github.com/Streamerbot/docs/blob/main/streamerbot/3.api/.variables/twitch/TwitchChat.md),
both of which the Chat Message trigger includes.

| Variable | Definition |
| --- | --- |
| `%userId%` | "Unique user identifier" |
| `%userName%` | "The login name of the user" |
| `%rawInputUrlEncoded%` | "The message URL encoded" |

Use `%userName%`, **not** `%user%`, which is "the display name of the user"
and may contain Japanese or other characters. The server only accepts login
names (letters, digits and `_`) and answers `400` to anything else, so a
display name sent by mistake is refused instead of being stored as if it were
a login name.

Use `%rawInputUrlEncoded%`, **not** `%message%`. Streamer.bot puts variables
into the URL exactly as they are, so an unencoded message containing `&` or
`#` would break the URL, and one containing `&user_id=...` could change whose
points are being moved.

### Why GET

Streamer.bot's Fetch URL can only send `GET`
([docs](https://docs.streamer.bot/api/sub-actions/core/network/fetch-url)).
Anything else needs a C# sub-action.

## OBS overlays

### The stage

The stage overlay covers the whole screen and shows the items chat sends.
The cake and the hanabi take the screen one at a time, in the order they were
sent, each for five seconds with `<name> sent <item>!`: the cake - small, to
keep out of the way of the game - bounces in in the middle, with a few
sparkles and a little confetti, and the hanabi burst across the top. Hearts and rockets do not wait their turn: hearts
are thrown at the screen (below), and each rocket flies
straight across the whole screen on the diagonal - from
below one bottom corner to beyond the opposite top corner, its start, angle and
speed a little different each time - so a clear can be met with a sky full of
rockets. There is no sound.

Three more items are not for sale, and only come from what chat says: a
**cracker** - one party popper goes off somewhere along the bottom, pointing up
and in, and is gone within a second, its small burst of confetti fluttering on
for a couple more - **balloons**, three in
different colours rising slowly from the bottom and swaying (about seven
seconds) - and **penlights**, fourteen in different colours rising from the
bottom in a row and waving from side to side together like a crowd cheering
(four seconds). Each on its own is small: it takes several people cheering at
once to fill the screen. Like rockets, any number can be on screen at once.

Saying just one of these sends something, free, every time (`cheers.js`):

| Said | Sends |
| --- | --- |
| `gg` - `GG`, `ｇｇ`, `gg!`, `ggg`, `ggs`, `!gg` | a rocket, a cracker or balloons, at random |
| `おめでとう`, `おめでとうございます`, `おめでとー`, `おめ`, `omedetou`, `congrats`, `congratulations`, `grats`, `gz`, `🎉` - with any `!`, `～` or `ー` after | a cracker |
| `gl` - `GL`, `ｇｌ`, `gl!`, `!gl` - and `がんば`, `がんばれ`, `がんばって`, `ガンバ`, `ガンバレ`, `頑張れ`, `頑張って`, `ファイト` - also with `です` (`がんばです`, `ｇｌです`), and with any `!`, `～` or `ー` after | penlights |
| `おはようございます`, `おはよう`, `こんにちは`, `こんにちわ`, `こんばんは`, `こんばんわ`, `Hi`, `hello` - with any `!`, `～` or `ー` after | the greeting itself, as it was typed, in big letters of a random colour, thrown at the screen the way hearts are, with no name |

The whole message has to be just that: `gg wp` sends nothing. Nothing is said
in chat and nothing is spent or recorded, so nobody uses kinerium by accident;
the message still earns the usual XP for saying something. Being free, what
it sends carries no name - a rocket from `gg` flies without one, where one
bought with `!rocket` carries the buyer's. With no stage
overlay open, nothing is sent. Like the vegetables and fruits (below), these
are in no list - not `!commands`, not the bar - for chat to find. Adding a
word is one line in `cheers.js`.

Items are sent to the page the moment they are redeemed, over a Server-Sent
Events stream (`/kinerium/stage/events`) the page keeps open and reopens by
itself after a restart. An item redeemed while no stage overlay is connected
would be seen by nobody, so it is refunded like any other paid command that
cannot happen.

Each item's image is the first of `<item>.gif`, `.png`, `.webp` or `.svg` in
`kinerium/items/`. The SVGs are drawn simply; dropping in a `cake.gif`
replaces the cake without any code changing. Items, prices, how long each
shows and how (`style`) are in `stage.js`.

### Things to throw

Anything with a simple picture can be thrown at the screen, the way hearts
are: it flies up from below the screen spinning and growing as it comes, hits
the screen with a squash and a flash, sticks there wobbling, then drops away.
`count` of them go in a quick volley. The page needs nothing new for each
one.

Ten vegetables and fruits are thrown this way, at 10 kinerium each, as
**hidden commands**: no list shows them - not `!commands`, not the bar - for
chat to find. One of each is thrown, but three strawberries.

| Command | Thrown |
| --- | --- |
| `!tomato` | a tomato |
| `!ninjin` | a carrot |
| `!nasu` | an eggplant |
| `!toumorokoshi` | a corn cob |
| `!burokkori` | broccoli |
| `!ringo` | an apple |
| `!banana` | a banana |
| `!ichigo` | three strawberries |
| `!budou` | a bunch of grapes |
| `!suika` | a slice of watermelon |

Their pictures are `<command>.png` in `kinerium/items/`, 256 × 256, to be
redrawn as wanted. To add another, say a pumpkin as `!kabocha`:

1. **The picture**: `kinerium/items/kabocha.png`, with a transparent
   background. It is shown about 160 pixels across, so 256 × 256 is plenty;
   any of the others is one to start from.
2. **The item**, a line in `ITEMS` in `stage.js`:
   `kabocha: { cost: 10, seconds: 3, big: false, style: "throw", count: 1, hidden: true }`.
   That makes it `!kabocha`; without `hidden`, it is also in the command list
   and on the bar.
3. **Its event type**, as for any paid command: a new migration at the end of
   the list in `db.js`,
   `"INSERT INTO event_types (name, kind) VALUES ('kabocha', 'redeem');"`.

Then restart the server.


### The bar

The bar is a long strip for below the game, for what is going on. It shows one
thing at a time, the first of:

1. **A moment**, as it happens: a slot spin (the reels spinning and stopping,
   then the result, five seconds), a janken result (the bot's hand rolling,
   then who won and lost, about eleven seconds) or a race (the runners from the gate
   to the line, then the winner shown big, about 25 seconds). Several in a row play one
   after another.
2. **The game that is on**, taking bets: janken's hands, a race's runners
   with their odds, or a prediction - from when it opens until a minute after
   it is answered: the question, the time left, how much is on each side,
   then the answer. Each with the time left and what has been bet.
3. **The commands**, otherwise: the free ones and the games, then the paid
   effects by price, taking turns every seven seconds. They come from the
   commands themselves, so the bar shows a new command without changing.

Under the title, `NEXT:` names the games waiting in line.

Moments are sent to the page over a Server-Sent Events stream
(`/kinerium/bar/events`), like the stage's items; the rest the page asks for
every second (`/kinerium/bar/state`).

### Sources

Three Browser sources, all with transparent backgrounds:

| URL | Size | Shows |
| --- | --- | --- |
| `http://127.0.0.1:8080/kinerium/bar` | 1216 × 140 | The bar, above. |
| `http://127.0.0.1:8080/kinerium/ranking` | 180 × 1080 | A column of the ten with the most XP, three lines each: rank and name; XP and level; kinerium redeemed. Refreshed every five seconds. |
| `http://127.0.0.1:8080/kinerium/stage` | 1920 × 1080 | The whole screen, for the items chat sends (`!heart`, `!cake`, `!hanabi`, `!rocket`) and what it cheers with (`gg`, `おめでとう`, `gl`, `こんばんは`). Nothing otherwise. |

The bar and ranking overlays are drawn at a fixed size in the top-left corner, so OBS's default
800 × 600 source works too; set the source to the size above to leave no empty
area, then scale it in OBS to the space it goes in - the text scales with it.
Long names are cut short with an ellipsis. The ranking leaves out the same
people `!ranking` does, and shows empty places until ten people are in it.

The pages reload themselves when they change, so OBS never needs refreshing.
The server reports each page's version - when its file last changed - and a
page that sees a different version from the one it was loaded at reloads: the
bar within a second, once nothing is playing on it; the ranking within five
seconds; the stage within fifteen. The video overlay (`public/overlay.js`,
outside kinerium) does the same through `GET /overlay-version`, between
videos. A page loaded before this existed has to be refreshed in OBS once.

## Endpoints

| Endpoint | For |
| --- | --- |
| `GET /kinerium/chat` | Streamer.bot, on every chat message (below). |
| `GET /kinerium/notify` | Streamer.bot's timer. `200` with one chat message, or with an empty body when there is nothing to say. |
| `GET /kinerium/bar` | The bar Browser source. |
| `GET /kinerium/bar/state` | The bar page, every second: `{"now":…,"janken":null,"keiba":null,"prediction":null,"line":[],"commands":{…},"page":…}`, with the game that is on - janken (`closesAt`, `players`), a race (`closesAt`, `runners`, `bets`, `pool`) or the prediction - the games in line, and the page's version. |
| `GET /kinerium/bar/events` | The bar page's event stream: one `data:` line of JSON per slot spin, janken result or race. |
| `GET /kinerium/bar/horses/<file>` | The runners' pictures. Only plain file names in `kinerium/horses/`. |
| `GET /kinerium/ranking` | The ranking Browser source. |
| `GET /kinerium/stage` | The stage Browser source. |
| `GET /kinerium/stage/events` | The stage page's event stream: one `data:` line of JSON per item, and the page's version (`{"type":"page","version":…}`) on connecting and every fifteen seconds. |
| `GET /kinerium/stage/items/<file>` | Item images. Only plain file names in `kinerium/items/`. |
| `GET /kinerium/ranking/state` | The ranking page, every five seconds: `{"ranking":[{"rank":1,"userName":"…","level":10,"xp":52000,"used":48000}, …],"page":…}`, with the page's version. |

### /kinerium/chat

`GET /kinerium/chat?user_id=<digits>&user_name=<letters, digits, _>&message=<url-encoded text>`

| Status | Meaning |
| --- | --- |
| `200` | Accepted. The body is what to say in chat; empty means nothing. |
| `400` | A parameter is missing or malformed, or the message is over 2000 characters. Nothing is recorded. |
| `405` | Not a `GET`. |

A paid command answers once its effect has happened or failed, so `!weather`
takes as long as the weather service does.

The message is read and then forgotten: it is not stored or logged.

The server listens on `127.0.0.1` only.

## Code

| File | Does |
| --- | --- |
| `http.js` | The endpoints: checks a request's parameters and hands it on. Decides nothing about what a message means. |
| `chat.js` | Handles one chat message: the bonuses, then a prediction being opened or a command. |
| `commands.js` | The commands and their prices, and splitting a message into a command and the words after it. |
| `prediction.js` | Predictions: opening, betting, and asking the game for the answer. |
| `queue.js` | The games taking turns, and `!bet` going to the one that is on. |
| `janken.js` | Janken rounds: playing hands, the bot's hand, and what each result pays. |
| `keiba.js` | Horse races: the runners, dealing out the odds, drawing the winner, and paying it. |
| `slot.js` | The slot: the reels' chances, what each spin pays, and when the result is said. |
| `notify.js` | What the server has to say on its own, waiting for `/kinerium/notify`. |
| `kinerium.js` | Everything that moves points or reads them, predictions included. |
| `broker.js` | Talks to Jump King through the HTTP Command Broker: sends commands, reads mods' states. |
| `db.js` | The schema and its migrations. |
| `level.js` | XP: what earns it, and how much each level takes. |
| `ranking-board.js` | The rows of the ranking overlay. |
| `cheers.js` | What chat says that sends something across the stage, free: `gg`, `おめでとう`, `gl`, greetings. |
| `stage.js` | The stage overlay: its items and prices, and sending items to the page. |
| `stage.html` | The stage overlay page. |
| `items/` | The stage items' images. |
| `horses/` | The runners' pictures. |
| `images.js` | Which file pictures an item or a runner, and serving it. |
| `broadcast.js` | A Server-Sent Events channel to the overlay pages that keep one open. |
| `page-version.js` | A page's version, for the overlay pages to reload themselves when they change. |
| `bar.html` | The bar overlay page. |
| `ranking.html` | The ranking overlay page. |
| `index.js` | Wires the above together for `server.js`, opening the database when the server starts. |

`server.js` gives kinerium what the rest of the server can do: queue a video
(`enqueueVideo`, shared with `/redeem`) and describe some weather in English
(`fetchWorldWeatherEn`).

## Storage

The database is `kinerium.db` next to `server.js`, created when the server
starts. Set `KINERIUM_DB` to use another file. It is ignored by git.

| Table | Holds |
| --- | --- |
| `users` | One row per Twitch account: `user_id`, `user_name`, and when the name last changed (`updated_at`). Whether a row exists is what decides "first message ever"; `first_time_bonus_event_id` points at the bonus that message was paid, and is empty for those who were here before the bonus existed. |
| `daily_logins` | Who came on which day. Its primary key `(user_id, day)` is what decides "first message of the day". `bonus_event_id` points at the bonus that visit was paid. |
| `omikuji_draws` | Who drew omikuji on which day. Its primary key `(user_id, day)` is the once-a-day rule. `event_id` points at what the draw paid. |
| `ranking_exclusions` | Who is left out of `!ranking`. Added by hand. |
| `predictions` | Each prediction: the question, when betting ends and the deadline, the game's attempt and reached-area count when it opened, and its `outcome` (`yes`, `no`, `void`; empty while open). At most one is open, which a unique index enforces. |
| `janken_rounds` | Each janken round: who opened it, when it closes, and the bot's hand once it has played. At most one is open, which a unique index enforces. |
| `chat_minutes` | Which minutes each person said something in, one row per person per minute: the XP for saying something. |
| `janken_plays` | One hand per person per round, the stake it took (`stake_event_id`) and what it was paid back (`settled_event_id`: a win, or the stake on a draw; empty for a loss). |
| `keiba_rounds` | Each horse race: who opened it, when betting closes, the odds and chances it dealt each runner (`odds`, `chances`, by runner number), and its `winner` once run. At most one is open, which a unique index enforces. |
| `keiba_bets` | One bet per person per race: the runner, the amount, the stake it took (`stake_event_id`) and what a win paid (`payout_event_id`; empty otherwise). |
| `slot_spins` | Each spin: who, where the reels stopped (`reels`), the stake it took (`stake_event_id`) and what it paid (`payout_event_id`; empty for nothing). |
| `prediction_bets` | One bet per person per prediction: side, amount, the stake it took (`stake_event_id`) and what it was paid back (`settled_event_id`: a win or a refund; empty for a bet that lost). |
| `refunds` | A spend that was given back. `spent_event_id` is its primary key, so no spend is given back twice; `refund_event_id` is the giving back. |
| `point_events` | Every movement of points: who, `amount` (+ gained, − spent) and `event_type`. Append-only. |
| `event_types` | The kinds of event that can move points, each with its `kind` (below). |

Every event type has a `kind`:

| Kind | Event types | Means |
| --- | --- | --- |
| `earn` | `first_time_bonus`, `login_bonus`, `omikuji` | Points given for being here. |
| `redeem` | one per paid command, named after it (`movie`, `ssj`, …) | Points spent on something happening on stream. Counts toward levels and the ranking. |
| `refund` | `refund` | A redeem given back because it could not happen. |
| `bet` | `prediction_stake`, `prediction_win`, `prediction_refund`, `janken_stake`, `janken_win`, `janken_refund`, `keiba_stake`, `keiba_win`, `slot_stake`, `slot_win` | The games and the slot. |
| `manual` | `manual` | Moved by hand. |

A new event type is given its kind in the migration that adds it.

Neither a balance, XP nor a level is stored anywhere. A balance is the sum of
a person's `point_events`, available through the `balances` view; what they
have redeemed is the sum of their `redeem` events that were not refunded,
available through the `redeemed` view; XP is counted from `daily_logins`,
`chat_minutes` and `redeemed` (`level.js`):

```sql
SELECT u.user_name, b.balance, r.used
FROM balances b JOIN users u USING (user_id) LEFT JOIN redeemed r USING (user_id)
ORDER BY r.used DESC;
```

### Moving points by hand

Insert an event of type `manual`. With the server stopped or running, either
is fine:

```sql
INSERT INTO point_events (user_id, amount, event_type, created_at)
SELECT user_id, 10000, 'manual', CAST(unixepoch('subsec') * 1000 AS INTEGER)
FROM users WHERE user_name = 'alice';
```

A negative amount takes points away. Never edit or delete an existing row:
correct a mistake with another `manual` event.

### Changing the schema

`db.js` holds a list of migrations, one per schema version. A database records
which version it is at and is brought forward one step at a time when the
server opens it. To change the schema, add a new entry at the end of the list;
never edit one that has been released. A new kind of event is one new entry:

```js
"INSERT INTO event_types (name, kind) VALUES ('something_new', 'redeem');"
```

A database from a newer build than the one running is refused rather than
misread.

## Adding a command

A free command is an entry in the `commands` object in `commands.js`. Its name
is the command without the `!`; it receives `{ userId, userName, args }`, where
`args` is the words after the command, and returns what to say in chat.

A paid command is an entry in `paidCommands` in `commands.js`: its `cost`, and
a `use` that makes the thing happen, returns any text to add to the answer,
and throws when the thing cannot happen. Its name is also its event type, so
add that to `event_types` with a migration (see above). Taking the cost,
checking the balance, giving it back on failure and the answers are shared by
all paid commands.

## Tests

```
npm test
```

The server has to be restarted to pick up changes to this folder.
