"use strict";

const { DatabaseSync } = require("node:sqlite");

const schemaV1 = `
  -- Who. One row per Twitch account, keyed by Twitch's permanent numeric id.
  CREATE TABLE users (
    user_id    TEXT    PRIMARY KEY,                    -- Streamer.bot %userId%
    user_name  TEXT    NOT NULL,                       -- Streamer.bot %userName%
    created_at INTEGER NOT NULL,                       -- unix ms
    updated_at INTEGER NOT NULL                        -- unix ms, when user_name last changed
  ) STRICT;

  -- The kinds of thing that can move points. A new kind is a new row here.
  CREATE TABLE event_types (
    name TEXT PRIMARY KEY
  ) STRICT;

  INSERT INTO event_types (name) VALUES ('login_bonus');

  -- How many points moved, for whom, and why. Nothing else: what caused a
  -- movement is recorded by the table of the thing that caused it, which
  -- points here. Append-only, and the only source of a balance.
  CREATE TABLE point_events (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    TEXT    NOT NULL REFERENCES users (user_id),
    amount     INTEGER NOT NULL CHECK (amount <> 0),   -- +100 gained, -50 spent
    event_type TEXT    NOT NULL REFERENCES event_types (name),
    created_at INTEGER NOT NULL                        -- unix ms
  ) STRICT;

  -- Lets a balance be summed from the index alone, without reading the table.
  CREATE INDEX point_events_balance ON point_events (user_id, amount);

  -- Who came on which day. The primary key is what decides "first message of
  -- the day": inserting today's row either succeeds or it was already there.
  CREATE TABLE daily_logins (
    user_id        TEXT    NOT NULL REFERENCES users (user_id),
    day            TEXT    NOT NULL,                   -- JST calendar day, 'YYYY-MM-DD'
    first_chat_at  INTEGER NOT NULL,                   -- unix ms
    -- The bonus this visit was paid, or NULL if it was not paid one. Coming and
    -- being paid are separate facts. UNIQUE so one payment cannot be claimed
    -- by two visits; SQLite lets any number of rows be NULL.
    bonus_event_id INTEGER UNIQUE REFERENCES point_events (id),
    PRIMARY KEY (user_id, day)
  ) STRICT, WITHOUT ROWID;

  -- A balance is never stored, only summed, so it cannot drift from its events.
  CREATE VIEW balances AS
    SELECT user_id, SUM(amount) AS balance FROM point_events GROUP BY user_id;
`;

// Each entry takes a database from the version before it to its own number:
// entry 0 makes version 1, entry 1 makes version 2. A database records the
// version it is at (PRAGMA user_version) and is brought forward one step at a
// time, so one that is several versions behind replays every step in order.
// Entries are never edited once released - a change is a new entry.
const migrations = [
  // 1: the tables
  schemaV1,

  // 2: the omikuji command. A new kind of event is one row.
  "INSERT INTO event_types (name) VALUES ('omikuji');",

  // 3: points moved by hand, straight into the database rather than by
  // anything in chat.
  "INSERT INTO event_types (name) VALUES ('manual');",

  // 4: commands that cost points, and giving the cost back when what it paid
  // for could not happen.
  `
  INSERT INTO event_types (name) VALUES
    ('movie'), ('premium'), ('throw'), ('throw100'), ('deadge'), ('weather'),
    ('ssj'), ('kamehameha'), ('genkidama'), ('dragonball'), ('refund');

  -- A spend that was given back. Keyed by the spend, so none is refunded twice.
  CREATE TABLE refunds (
    spent_event_id  INTEGER PRIMARY KEY REFERENCES point_events (id),
    refund_event_id INTEGER NOT NULL UNIQUE REFERENCES point_events (id)
  ) STRICT;
  `,

  // 5: omikuji once a day. Like daily_logins, the primary key is the rule.
  `
  CREATE TABLE omikuji_draws (
    user_id  TEXT    NOT NULL REFERENCES users (user_id),
    day      TEXT    NOT NULL,                         -- JST calendar day, 'YYYY-MM-DD'
    event_id INTEGER NOT NULL UNIQUE REFERENCES point_events (id),
    PRIMARY KEY (user_id, day)
  ) STRICT, WITHOUT ROWID;
  `,

  // 6: a bonus for the first message ever, separate from the daily one. Who is
  // new is decided by users itself: a person's row is made by their first
  // message. The column says what that first message was paid, and is NULL for
  // everyone who was already here before this bonus existed. SQLite cannot add
  // a UNIQUE column, hence the index.
  `
  INSERT INTO event_types (name) VALUES ('first_time_bonus');

  ALTER TABLE users
    ADD COLUMN first_time_bonus_event_id INTEGER REFERENCES point_events (id);

  CREATE UNIQUE INDEX users_first_time_bonus ON users (first_time_bonus_event_id);
  `,

  // 7: people left out of !ranking - the channel's own accounts, say. Which
  // people is this channel's data, so it is added by hand, not here.
  `
  CREATE TABLE ranking_exclusions (
    user_id TEXT PRIMARY KEY REFERENCES users (user_id)
  ) STRICT, WITHOUT ROWID;
  `,

  // 8: predictions - the streamer asks a question about the game, chat bets
  // yes or no, and the game answers it.
  `
  INSERT INTO event_types (name) VALUES
    ('prediction_stake'), ('prediction_win'), ('prediction_refund');

  CREATE TABLE predictions (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    question         TEXT    NOT NULL,                 -- as the streamer typed it, e.g. 'next area in 1h'
    opened_at        INTEGER NOT NULL,                 -- unix ms
    betting_ends_at  INTEGER NOT NULL,                 -- unix ms
    deadline_at      INTEGER NOT NULL,                 -- unix ms: not answered by then is "no"
    start_attempt    INTEGER,                          -- the game's attempt when it opened
    start_area_count INTEGER NOT NULL,                 -- areas reached when it opened
    outcome          TEXT CHECK (outcome IN ('yes', 'no', 'void')),  -- NULL while open
    resolved_at      INTEGER,
    CHECK ((outcome IS NULL) = (resolved_at IS NULL))
  ) STRICT;

  -- At most one prediction is open at a time.
  CREATE UNIQUE INDEX predictions_one_open ON predictions ((outcome IS NULL))
    WHERE outcome IS NULL;

  -- One bet per person per prediction. The stake is taken when the bet is made;
  -- settled_event_id is what it was paid back (a win or a refund), NULL for a
  -- bet that lost or is not settled yet.
  CREATE TABLE prediction_bets (
    prediction_id    INTEGER NOT NULL REFERENCES predictions (id),
    user_id          TEXT    NOT NULL REFERENCES users (user_id),
    side             TEXT    NOT NULL CHECK (side IN ('yes', 'no')),
    amount           INTEGER NOT NULL CHECK (amount > 0),
    stake_event_id   INTEGER NOT NULL UNIQUE REFERENCES point_events (id),
    settled_event_id INTEGER UNIQUE REFERENCES point_events (id),
    PRIMARY KEY (prediction_id, user_id)
  ) STRICT, WITHOUT ROWID;
  `,

  // 9: what kind of movement each event type is.
  //
  //   earn    points given for being here: bonuses, omikuji
  //   redeem  points spent on something happening on stream: videos, effects
  //   refund  a redeem given back because it could not happen
  //   bet     predictions: stakes, winnings, stakes given back
  //   manual  moved by hand
  //
  // What someone has redeemed - and so their level and their place in
  // !ranking - is the sum of their redeem events that were not refunded.
  //
  // SQLite will not add a NOT NULL column without a default, and any default
  // would quietly classify a type someone forgot to classify; the tests check
  // that every type has a kind instead.
  `
  ALTER TABLE event_types
    ADD COLUMN kind TEXT CHECK (kind IN ('earn', 'redeem', 'refund', 'bet', 'manual'));

  UPDATE event_types SET kind = 'earn'
    WHERE name IN ('first_time_bonus', 'login_bonus', 'omikuji');
  UPDATE event_types SET kind = 'redeem'
    WHERE name IN ('movie', 'premium', 'throw', 'throw100', 'deadge', 'weather',
                   'ssj', 'kamehameha', 'genkidama', 'dragonball');
  UPDATE event_types SET kind = 'refund' WHERE name = 'refund';
  UPDATE event_types SET kind = 'bet'
    WHERE name IN ('prediction_stake', 'prediction_win', 'prediction_refund');
  UPDATE event_types SET kind = 'manual' WHERE name = 'manual';

  CREATE VIEW redeemed AS
    SELECT e.user_id, -SUM(e.amount) AS used
    FROM point_events e JOIN event_types t ON t.name = e.event_type
    WHERE t.kind = 'redeem'
      AND NOT EXISTS (SELECT 1 FROM refunds r WHERE r.spent_event_id = e.id)
    GROUP BY e.user_id;
  `,

  // 10: janken rounds against the bot. Anyone opens a round, chat plays a hand
  // for a minute, then the bot plays and everyone is settled against it.
  `
  INSERT INTO event_types (name, kind) VALUES
    ('janken_stake', 'bet'), ('janken_win', 'bet'), ('janken_refund', 'bet');

  CREATE TABLE janken_rounds (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    opened_by   TEXT    NOT NULL REFERENCES users (user_id),
    opened_at   INTEGER NOT NULL,                      -- unix ms
    closes_at   INTEGER NOT NULL,                      -- unix ms
    bot_hand    TEXT CHECK (bot_hand IN ('rock', 'paper', 'scissors')),  -- NULL while open
    resolved_at INTEGER,
    CHECK ((bot_hand IS NULL) = (resolved_at IS NULL))
  ) STRICT;

  -- At most one round is open at a time.
  CREATE UNIQUE INDEX janken_rounds_one_open ON janken_rounds ((bot_hand IS NULL))
    WHERE bot_hand IS NULL;

  -- One hand per person per round. The stake is taken when they play;
  -- settled_event_id is what it was paid back (a win, or the stake on a draw),
  -- NULL for a loss or while the round is open.
  CREATE TABLE janken_plays (
    round_id         INTEGER NOT NULL REFERENCES janken_rounds (id),
    user_id          TEXT    NOT NULL REFERENCES users (user_id),
    hand             TEXT    NOT NULL CHECK (hand IN ('rock', 'paper', 'scissors')),
    stake_event_id   INTEGER NOT NULL UNIQUE REFERENCES point_events (id),
    settled_event_id INTEGER UNIQUE REFERENCES point_events (id),
    PRIMARY KEY (round_id, user_id)
  ) STRICT, WITHOUT ROWID;
  `,

  // 11: XP. Saying something earns XP at most once a minute per person; this
  // is the record of which minutes each person said something in. XP itself is
  // never stored: it is counted from this, daily_logins and what was redeemed
  // (see level.js).
  `
  CREATE TABLE chat_minutes (
    user_id TEXT    NOT NULL REFERENCES users (user_id),
    minute  INTEGER NOT NULL,                          -- floor(unix ms / 60000)
    PRIMARY KEY (user_id, minute)
  ) STRICT, WITHOUT ROWID;
  `,

  // 12: items for the stage overlay. Redeems like the other paid commands.
  `
  INSERT INTO event_types (name, kind) VALUES
    ('heart', 'redeem'), ('cake', 'redeem'), ('hanabi', 'redeem'), ('rocket', 'redeem');
  `,

  // 13: the slot. A spin takes its stake and pays back what the reels say, both
  // recorded against the spin.
  `
  INSERT INTO event_types (name, kind) VALUES ('slot_stake', 'bet'), ('slot_win', 'bet');

  CREATE TABLE slot_spins (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id         TEXT    NOT NULL REFERENCES users (user_id),
    reels           TEXT    NOT NULL,                  -- e.g. 'seven,seven,seven'
    stake_event_id  INTEGER NOT NULL UNIQUE REFERENCES point_events (id),
    payout_event_id INTEGER UNIQUE REFERENCES point_events (id),  -- NULL when it paid nothing
    spun_at         INTEGER NOT NULL                   -- unix ms
  ) STRICT;
  `,

  // 14: horse races. Anyone opens one, chat bets on a runner for a minute, then
  // the race is run and a winning bet is paid its runner's odds.
  `
  INSERT INTO event_types (name, kind) VALUES ('keiba_stake', 'bet'), ('keiba_win', 'bet');

  -- Each race's odds and chances are dealt out among the runners when it
  -- opens, and kept with it: a race left open across a restart is run with
  -- the odds it was bet at.
  CREATE TABLE keiba_rounds (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    opened_by   TEXT    NOT NULL REFERENCES users (user_id),
    opened_at   INTEGER NOT NULL,                      -- unix ms
    closes_at   INTEGER NOT NULL,                      -- unix ms
    odds        TEXT    NOT NULL,  -- what a win pays per kinerium in tenths, by runner: '21,56,32,119'
    chances     TEXT    NOT NULL,  -- each runner's chance of winning in a hundred: '45,17,30,8'
    winner      INTEGER CHECK (winner >= 1),             -- the runner's number; NULL while open
    resolved_at INTEGER,
    CHECK ((winner IS NULL) = (resolved_at IS NULL))
  ) STRICT;

  -- At most one race is open at a time.
  CREATE UNIQUE INDEX keiba_rounds_one_open ON keiba_rounds ((winner IS NULL))
    WHERE winner IS NULL;

  -- One bet per person per race. The stake is taken when they bet;
  -- payout_event_id is what a winning bet was paid, NULL otherwise.
  CREATE TABLE keiba_bets (
    round_id        INTEGER NOT NULL REFERENCES keiba_rounds (id),
    user_id         TEXT    NOT NULL REFERENCES users (user_id),
    horse           INTEGER NOT NULL CHECK (horse >= 1),
    amount          INTEGER NOT NULL CHECK (amount > 0),
    stake_event_id  INTEGER NOT NULL UNIQUE REFERENCES point_events (id),
    payout_event_id INTEGER UNIQUE REFERENCES point_events (id),
    PRIMARY KEY (round_id, user_id)
  ) STRICT, WITHOUT ROWID;
  `,

  // 15: vegetables and fruits to throw at the stage. Redeems like the other
  // paid commands, though no list shows them.
  `
  INSERT INTO event_types (name, kind) VALUES
    ('tomato', 'redeem'), ('ninjin', 'redeem'), ('nasu', 'redeem'), ('toumorokoshi', 'redeem'),
    ('burokkori', 'redeem'), ('ringo', 'redeem'), ('banana', 'redeem'), ('ichigo', 'redeem'),
    ('budou', 'redeem'), ('suika', 'redeem');
  `,

  // 16: the login, and kinerium sent by hand.
  //
  // A login is what /raid takes and what somebody can type without changing
  // input method: Twitch logins are always ASCII, and only display names can
  // be anything. It arrives on every chat message and was simply never kept.
  // Nullable, so the rows already here stay valid until their next visit or
  // until bin/backfill-logins.js fills them in.
  //
  // double_charge_refund is here because the live database already has it:
  // the script that gave back ten double charges inserted its event type
  // directly instead of through a migration, which left reference data the
  // migrations did not know about and a kind of NULL - something the tests
  // forbid but could not see, because they build a fresh database. INSERT OR
  // IGNORE makes this a no-op where the row exists; the UPDATE gives it the
  // kind it should have had.
  //
  // gift is 'earn' because that is what it is from the viewer's side. The
  // only kind anything branches on is 'redeem' (the `redeemed` view), so the
  // rest is documentation - but documentation that the tests check.
  `
  ALTER TABLE users ADD COLUMN login TEXT;

  INSERT OR IGNORE INTO event_types (name, kind) VALUES
    ('gift', 'earn'),
    ('double_charge_refund', 'refund');

  UPDATE event_types SET kind = 'refund'
    WHERE name = 'double_charge_refund' AND kind IS NULL;
  `,

  // 17: turning up to a run of streams.
  //
  // The streak is counted in streams, not calendar days: somebody who comes to
  // every stream keeps it whether that is daily or weekly. The daily login
  // bonus above is untouched and still works with no stream on at all - the
  // two are separate records of separate things.
  `
  INSERT INTO event_types (name, kind) VALUES ('streak_bonus', 'earn');

  -- A stream, as Twitch reported it. ended_at is NULL while it is on air.
  -- twitch_id is the id stream.online carried, kept for looking something up
  -- later; nothing here depends on it.
  CREATE TABLE streams (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    twitch_id  TEXT,
    started_at INTEGER NOT NULL,                     -- unix ms
    ended_at   INTEGER                                -- unix ms, NULL while live
  ) STRICT;

  -- Who turned up to which stream. The primary key is what decides "first
  -- message of this stream", the same way daily_logins decides the day's.
  CREATE TABLE stream_visits (
    stream_id      INTEGER NOT NULL REFERENCES streams (id),
    user_id        TEXT    NOT NULL REFERENCES users (user_id),
    first_chat_at  INTEGER NOT NULL,                  -- unix ms
    -- The streak bonus this visit was paid, NULL if it was not paid one.
    -- UNIQUE so one payment cannot be claimed by two visits.
    bonus_event_id INTEGER UNIQUE REFERENCES point_events (id),
    PRIMARY KEY (stream_id, user_id)
  ) STRICT, WITHOUT ROWID;

  -- Walking back through the streams for one person's streak reads this.
  CREATE INDEX stream_visits_by_user ON stream_visits (user_id, stream_id);
  `
];

const SCHEMA_VERSION = migrations.length;

function migrate(db) {
  let { user_version: version } = db.prepare("PRAGMA user_version").get();

  if (version > SCHEMA_VERSION) {
    throw new Error(
      `kinerium database is schema ${version}, this build understands ${SCHEMA_VERSION}`
    );
  }

  for (; version < SCHEMA_VERSION; version++) {
    db.exec("BEGIN");
    try {
      db.exec(migrations[version]);
      db.exec(`PRAGMA user_version = ${version + 1}`);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
}

function openDb(file) {
  const db = new DatabaseSync(file);

  // Readers do not block the writer and the other way round. Harmless on an
  // in-memory database, where it simply stays "memory".
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA foreign_keys = ON");

  migrate(db);
  return db;
}

module.exports = { openDb, SCHEMA_VERSION, migrations };
