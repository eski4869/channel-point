"use strict";

const { XP_PER_DAY, XP_PER_CHAT_MINUTE, XP_PER_REDEEMED } = require("./level");

const FIRST_TIME_BONUS = 3000;
const LOGIN_BONUS = 300;

// What one stream of a run is worth: 100 for the first, 200 for the second in
// a row, and so on - ten streams in a row pays 1000. No ceiling.
const STREAK_STEP = 100;

// How long after a stream goes off air another going on counts as the same
// stream rather than a new one.
//
// Twitch sends offline and then online again when a connection drops for a
// moment. Without this a two-minute outage would be two streams, and anybody
// who only turned up to the first half would have their run broken by it.
const STREAK_GRACE_MS = 30 * 60 * 1000;

// Japan has no daylight saving, so a fixed offset is exact.
const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

// "The day" is the Japanese calendar day. UTC would roll over at nine in the
// morning here, which hands a late-night streamer two bonuses across midnight
// and takes the morning one away.
function dayKeyJst(nowMs) {
  return new Date(nowMs + JST_OFFSET_MS).toISOString().slice(0, 10);
}

// Every amount shown in chat carries the unit: the name is the point.
function formatKinerium(amount) {
  return `${amount} kinerium`;
}

function createKinerium(db, { now = Date.now } = {}) {
  // updated_at moves only when the name really changed, so it means "when the
  // name last changed" rather than duplicating daily_logins.
  // A login is kept when one is given and left alone when it is not, so the
  // calls that do not have one cannot wipe it. updated_at moves when either
  // the name or the login really changed, not on every message.
  const upsertUser = db.prepare(
    `INSERT INTO users (user_id, user_name, login, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (user_id) DO UPDATE
       SET user_name = excluded.user_name,
           login = COALESCE(excluded.login, users.login),
           updated_at = excluded.updated_at
       WHERE users.user_name IS NOT excluded.user_name
          OR (excluded.login IS NOT NULL AND users.login IS NOT excluded.login)`
  );
  const insertLogin = db.prepare(
    `INSERT OR IGNORE INTO daily_logins (user_id, day, first_chat_at)
     VALUES (?, ?, ?)`
  );
  const insertEvent = db.prepare(
    `INSERT INTO point_events (user_id, amount, event_type, created_at)
     VALUES (?, ?, ?, ?)`
  );
  const markPaid = db.prepare(
    "UPDATE daily_logins SET bonus_event_id = ? WHERE user_id = ? AND day = ?"
  );
  const userExists = db.prepare("SELECT 1 FROM users WHERE user_id = ?");
  const markFirstTimePaid = db.prepare(
    "UPDATE users SET first_time_bonus_event_id = ? WHERE user_id = ?"
  );
  const loginsOn = db.prepare("SELECT user_id FROM daily_logins WHERE day = ?");
  const sumBalance = db.prepare(
    "SELECT COALESCE(SUM(amount), 0) AS balance FROM point_events WHERE user_id = ?"
  );
  const drawnOn = db.prepare(
    "SELECT 1 FROM omikuji_draws WHERE user_id = ? AND day = ?"
  );
  const insertDraw = db.prepare(
    "INSERT INTO omikuji_draws (user_id, day, event_id) VALUES (?, ?, ?)"
  );
  const eventById = db.prepare(
    "SELECT user_id, amount FROM point_events WHERE id = ?"
  );
  const insertRefund = db.prepare(
    "INSERT INTO refunds (spent_event_id, refund_event_id) VALUES (?, ?)"
  );
  const sumRedeemed = db.prepare(
    "SELECT COALESCE(SUM(used), 0) AS used FROM redeemed WHERE user_id = ?"
  );
  // XP, counted from its records with the weights in level.js; never stored.
  const selectXp = db.prepare(
    `SELECT :perDay * (SELECT COUNT(*) FROM daily_logins WHERE user_id = :userId)
          + :perMinute * (SELECT COUNT(*) FROM chat_minutes WHERE user_id = :userId)
          + :perRedeemed * (SELECT COALESCE(SUM(used), 0) FROM redeemed WHERE user_id = :userId)
       AS xp`
  );
  // Everyone the ranking counts, with their XP and what they have redeemed.
  // The ranking is by XP, so saying something and coming back move people up
  // as well as redeeming does; holding on to points does not. Equal XP shares
  // a rank and the next rank is skipped (1, 2, 2, 4), the same as rankOf counts
  // it. Those in ranking_exclusions are neither shown nor counted.
  const SCORES = `
    WITH scores AS (
      SELECT u.user_id, u.user_name, COALESCE(r.used, 0) AS used,
             :perDay * (SELECT COUNT(*) FROM daily_logins d WHERE d.user_id = u.user_id)
           + :perMinute * (SELECT COUNT(*) FROM chat_minutes c WHERE c.user_id = u.user_id)
           + :perRedeemed * COALESCE(r.used, 0) AS xp
      FROM users u LEFT JOIN redeemed r USING (user_id)
      WHERE u.user_id NOT IN (SELECT user_id FROM ranking_exclusions)
    )`;
  const topXp = db.prepare(
    SCORES +
    ` SELECT user_id, user_name, used, xp, RANK() OVER (ORDER BY xp DESC) AS rank
      FROM scores ORDER BY xp DESC, user_name LIMIT :limit`
  );
  const countAbove = db.prepare(SCORES + " SELECT COUNT(*) AS n FROM scores WHERE xp > :xp");
  const insertChatMinute = db.prepare(
    "INSERT OR IGNORE INTO chat_minutes (user_id, minute) VALUES (?, ?)"
  );
  const XP_WEIGHTS = {
    perDay: XP_PER_DAY,
    perMinute: XP_PER_CHAT_MINUTE,
    perRedeemed: XP_PER_REDEEMED
  };
  const isExcluded = db.prepare(
    "SELECT 1 FROM ranking_exclusions WHERE user_id = ?"
  );

  // Every chat message in the channel comes through here, and all but the first
  // of a person's day have nothing to do. This remembers who is done for today so
  // that those messages never touch the database. It is only a shortcut: the
  // daily_logins primary key is what actually forbids a second bonus, so losing
  // this set - a restart, a second process - costs a lookup and never a double.
  let cachedDay = null;
  let doneToday = new Set();

  function transaction(work) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  /// Writes down who somebody is. `login` may be null: most callers do not
  /// have one, and a null leaves whatever is already stored.
  function rememberUser(userId, userName, login, at) {
    upsertUser.run(userId, userName, login ?? null, at, at);
  }

  // The one way points move. Records the person too, so it never depends on
  // something else having created them first.
  function insertPoints(userId, userName, amount, eventType, at) {
    rememberUser(userId, userName, null, at);
    return insertEvent.run(userId, amount, eventType, at).lastInsertRowid;
  }

  function balanceOf(userId) {
    return sumBalance.get(userId).balance;
  }

  // How much this person has redeemed, refunds not counted.
  function redeemedBy(userId) {
    return sumRedeemed.get(userId).used;
  }

  // This person's XP: see level.js for what earns it.
  function xpOf(userId) {
    return selectXp.get({ ...XP_WEIGHTS, userId }).xp;
  }

  // The `limit` with the most XP: { userId, userName, xp, used, rank }.
  function ranking(limit) {
    return topXp.all({ ...XP_WEIGHTS, limit }).map((row) => ({
      userId: row.user_id,
      userName: row.user_name,
      xp: row.xp,
      used: row.used,
      rank: row.rank
    }));
  }

  // This person's rank, XP and how much they have redeemed: the rank is one
  // more than how many have more XP. Null for someone left out of the ranking.
  function rankOf(userId) {
    if (isExcluded.get(userId) !== undefined) {
      return null;
    }

    const xp = xpOf(userId);
    return { rank: countAbove.get({ ...XP_WEIGHTS, xp }).n + 1, xp, used: redeemedBy(userId) };
  }

  // The minute each person last said something in, so that further messages
  // in the same minute never touch the database. Only a shortcut: the
  // chat_minutes primary key is what keeps it to once a minute.
  const lastChatMinute = new Map();

  // Records that this person said something this minute, which earns XP once
  // a minute.
  function recordChatMinute(userId) {
    const minute = Math.floor(now() / 60000);
    if (lastChatMinute.get(userId) === minute) {
      return;
    }
    insertChatMinute.run(userId, minute);
    lastChatMinute.set(userId, minute);
  }

  // Records that this person is here today, and pays the first-time bonus if
  // this is their first message ever and the login bonus if it is their first
  // of the day - both, on someone's very first message. Returns which it paid.
  function recordVisit({ userId, userName, login = null }) {
    const at = now();
    const today = dayKeyJst(at);

    if (today !== cachedDay) {
      cachedDay = today;
      doneToday = new Set(loginsOn.all(today).map((row) => row.user_id));
    }

    // Turning up to the stream is recorded after the bonuses below, and in
    // both paths out of here. After, because it writes the person's row, and
    // the first-time bonus is decided by whether that row exists - recording
    // the visit first told everybody who ever arrived during a stream that
    // they were not new. In both paths, because the stream visit has to happen
    // whether or not today's login bonus has already been paid: a stream can
    // start after somebody has been chatting all afternoon.
    if (doneToday.has(userId)) {
      return {
        firstTime: false,
        daily: false,
        streak: recordStreamVisit(userId, userName, login, at)
      };
    }

    // Arriving and being paid happen together or not at all: a visit is never
    // recorded without its bonus, and a bonus never exists without its visit.
    const paid = transaction(() => {
      // New exactly when there is no row yet: it is made here, by the person's
      // first message, and nothing removes it.
      const firstTime = userExists.get(userId) === undefined;
      rememberUser(userId, userName, login, at);

      if (firstTime) {
        const eventId = insertEvent.run(
          userId, FIRST_TIME_BONUS, "first_time_bonus", at
        ).lastInsertRowid;
        markFirstTimePaid.run(eventId, userId);
      }

      if (insertLogin.run(userId, today, at).changes === 0) {
        return { firstTime, daily: false };
      }

      const eventId = insertPoints(userId, userName, LOGIN_BONUS, "login_bonus", at);
      markPaid.run(eventId, userId, today);
      return { firstTime, daily: true };
    });

    // Only after the write is settled: an exception above leaves this person
    // eligible on their next message instead of silently skipped for the day.
    doneToday.add(userId);
    return { ...paid, streak: recordStreamVisit(userId, userName, login, at) };
  }

  // Pays an omikuji draw unless this person has already drawn today. Returns
  // whether it paid.
  function drawOmikuji(userId, userName, amount) {
    const at = now();
    const today = dayKeyJst(at);

    return transaction(() => {
      if (drawnOn.get(userId, today) !== undefined) {
        return false;
      }

      insertDraw.run(userId, today, insertPoints(userId, userName, amount, "omikuji", at));
      return true;
    });
  }

  // Takes `cost` if the balance covers it. The check and the taking are one
  // transaction, so two commands at once cannot both spend the same points.
  // Returns the spend's event id, or null when the balance is short.
  function spend(userId, userName, cost, eventType) {
    const at = now();

    return transaction(() => {
      if (balanceOf(userId) < cost) {
        return null;
      }

      return insertPoints(userId, userName, -cost, eventType, at);
    });
  }

  // Gives back a spend in full, recording which spend it gives back.
  function refund(spentEventId) {
    const at = now();

    transaction(() => {
      const spent = eventById.get(spentEventId);
      const refundId = insertEvent.run(spent.user_id, -spent.amount, "refund", at).lastInsertRowid;
      insertRefund.run(spentEventId, refundId);
    });
  }

  // --- streams, and turning up to a run of them ---------------------------

  const insertStream = db.prepare(
    "INSERT INTO streams (twitch_id, started_at) VALUES (?, ?)"
  );
  const selectLastStream = db.prepare(
    "SELECT id, started_at, ended_at FROM streams ORDER BY id DESC LIMIT 1"
  );
  const reopenStream = db.prepare("UPDATE streams SET ended_at = NULL WHERE id = ?");
  const closeStream = db.prepare("UPDATE streams SET ended_at = ? WHERE id = ?");
  const insertStreamVisit = db.prepare(
    `INSERT OR IGNORE INTO stream_visits (stream_id, user_id, first_chat_at)
     VALUES (?, ?, ?)`
  );
  const markStreakPaid = db.prepare(
    "UPDATE stream_visits SET bonus_event_id = ? WHERE stream_id = ? AND user_id = ?"
  );
  // Every stream, newest first, and whether this person was at it. Walking it
  // is how the streak is worked out - it is never stored, the same way a
  // balance is never stored, so it cannot drift from what happened.
  const selectAttendance = db.prepare(
    `SELECT (v.user_id IS NOT NULL) AS came
       FROM streams s
       LEFT JOIN stream_visits v ON v.stream_id = s.id AND v.user_id = ?
      ORDER BY s.id DESC`
  );

  // Which stream is on air, and who has already been counted for it. The set
  // is only a way of not opening a transaction per message: the primary key on
  // stream_visits is what actually decides, so losing the set to a restart
  // costs nothing.
  let onAir = (selectLastStream.get() ?? {}).ended_at === null
    ? selectLastStream.get().id
    : null;
  let countedThisStream = new Set();

  /// A stream went on air. Returns its id, and whether it continued the last
  /// one rather than starting a new one.
  ///
  /// Three cases, all from the one comparison:
  ///   - the same notification twice, or a reconnection inside the grace:
  ///     the last stream is reopened and nobody's run is broken
  ///   - a stream that is still open but started long ago: we missed its
  ///     offline, so Twitch saying "online" is taken as authoritative and the
  ///     stale one is closed
  ///   - anything else: a new stream
  function streamOnline({ twitchId = null, at = now() } = {}) {
    const result = transaction(() => {
      const last = selectLastStream.get();

      if (last !== undefined) {
        const finished = last.ended_at ?? last.started_at;

        if (at - finished <= STREAK_GRACE_MS) {
          reopenStream.run(last.id);
          return { streamId: last.id, continued: true };
        }

        if (last.ended_at === null) {
          closeStream.run(finished, last.id);
        }
      }

      return {
        streamId: Number(insertStream.run(twitchId, at).lastInsertRowid),
        continued: false
      };
    });

    onAir = result.streamId;
    countedThisStream = new Set();
    return result;
  }

  /// A stream went off air. Returns its id, or null when none was on.
  function streamOffline({ at = now() } = {}) {
    const last = selectLastStream.get();

    if (last === undefined || last.ended_at !== null) {
      onAir = null;
      return null;
    }

    closeStream.run(at, last.id);
    onAir = null;
    return last.id;
  }

  /// How many streams in a row this person has turned up to, counting back
  /// from the most recent.
  function streakOf(userId) {
    let streak = 0;

    for (const row of selectAttendance.all(userId)) {
      if (!row.came) {
        break;
      }
      streak += 1;
    }

    return streak;
  }

  /// Records somebody as here for the stream that is on, and pays the run
  /// bonus if this is their first message of it. Returns the run they are on,
  /// or 0 when nothing was paid - no stream on air, or already counted.
  ///
  /// Chat outside a stream moves none of this: no stream is on, so there is
  /// nothing to turn up to and nothing to break.
  function recordStreamVisit(userId, userName, login, at) {
    if (onAir === null || countedThisStream.has(userId)) {
      return 0;
    }

    const streak = transaction(() => {
      rememberUser(userId, userName, login, at);

      // Already recorded, by an earlier message this stream that this process
      // did not see - before a restart, say.
      if (insertStreamVisit.run(onAir, userId, at).changes === 0) {
        return 0;
      }

      const run = streakOf(userId);
      const eventId = insertPoints(userId, userName, STREAK_STEP * run, "streak_bonus", at);
      markStreakPaid.run(eventId, onAir, userId);
      return run;
    });

    countedThisStream.add(userId);
    return streak;
  }

  // --- kinerium sent by hand --------------------------------------------------

  // Either of the two names somebody might be called by, case-insensitively.
  // NOCASE only folds ASCII, which is all a login can be; a display name that
  // is not ASCII has to match exactly, and does.
  const selectByName = db.prepare(
    `SELECT user_id, user_name, login FROM users
      WHERE login = ? COLLATE NOCASE OR user_name = ? COLLATE NOCASE
      ORDER BY user_name`
  );
  const selectUserById = db.prepare(
    "SELECT user_id, user_name, login FROM users WHERE user_id = ?"
  );
  const selectWithoutLogin = db.prepare(
    "SELECT user_id, user_name FROM users WHERE login IS NULL ORDER BY user_id"
  );
  const setLoginOf = db.prepare(
    "UPDATE users SET login = ? WHERE user_id = ? AND login IS NOT ?"
  );

  function person(row) {
    return row === undefined || row === null
      ? null
      : { userId: row.user_id, userName: row.user_name, login: row.login };
  }

  /// Everybody who could be meant by what was typed.
  ///
  /// A list rather than one answer, because two people can collide - one
  /// person's login can be another's display name - and guessing which was
  /// meant is the one thing that must not happen when the result moves
  /// somebody's balance. The caller refuses anything but a single match.
  ///
  /// A login is tried before an id: a login may be all digits, so reading a
  /// number as an id first could reach past a real person of that name.
  function findPeople(name) {
    const wanted = String(name ?? "").trim().replace(/^@/, "");
    if (wanted === "") {
      return [];
    }

    const found = selectByName.all(wanted, wanted).map(person);
    if (found.length > 0) {
      return found;
    }

    return /^\d+$/.test(wanted)
      ? [person(selectUserById.get(wanted))].filter((one) => one !== null)
      : [];
  }

  /// Kinerium given or taken back by hand.
  ///
  /// One function for both directions on purpose: a correction has to be the
  /// same operation the other way round, recorded the same way, or the two can
  /// disagree about what happened. point_events is append-only and a balance
  /// is its sum, so a negative row is what undoing a gift *is*.
  ///
  /// Refuses an amount that would take the balance below zero, so a mistyped
  /// correction lands exactly or not at all.
  function gift({ userId, userName, login = null, amount }) {
    if (!Number.isSafeInteger(amount) || amount === 0) {
      return { ok: false, why: "amount", balance: balanceOf(userId) };
    }

    const at = now();

    return transaction(() => {
      rememberUser(userId, userName, login, at);

      const before = balanceOf(userId);
      if (before + amount < 0) {
        return { ok: false, why: "balance", balance: before };
      }

      insertEvent.run(userId, amount, "gift", at);
      return { ok: true, balance: before + amount };
    });
  }

  /// Who has no login stored yet. The rows that were here before logins were
  /// kept; bin/backfill-logins.js asks Twitch for theirs.
  function peopleWithoutLogin() {
    return selectWithoutLogin.all().map((row) => ({
      userId: row.user_id,
      userName: row.user_name
    }));
  }

  /// Fills in logins in bulk. Returns how many rows actually changed.
  function setLogins(pairs) {
    return transaction(() =>
      pairs.reduce(
        (changed, { userId, login }) =>
          changed + setLoginOf.run(login, userId, login).changes,
        0
      )
    );
  }

  // --- janken -----------------------------------------------------------------

  const insertJankenRound = db.prepare(
    "INSERT INTO janken_rounds (opened_by, opened_at, closes_at) VALUES (?, ?, ?)"
  );
  const selectOpenJankenRound = db.prepare(
    "SELECT * FROM janken_rounds WHERE bot_hand IS NULL"
  );
  const selectJankenPlay = db.prepare(
    "SELECT hand FROM janken_plays WHERE round_id = ? AND user_id = ?"
  );
  const insertJankenPlay = db.prepare(
    "INSERT INTO janken_plays (round_id, user_id, hand, stake_event_id) VALUES (?, ?, ?, ?)"
  );
  // What each play put in is its stake event.
  const selectJankenPlays = db.prepare(
    `SELECT p.user_id, u.user_name, p.hand, -e.amount AS amount
     FROM janken_plays p
     JOIN users u USING (user_id)
     JOIN point_events e ON e.id = p.stake_event_id
     WHERE p.round_id = ?
     ORDER BY u.user_name`
  );
  const markJankenResolved = db.prepare(
    "UPDATE janken_rounds SET bot_hand = ?, resolved_at = ? WHERE id = ? AND bot_hand IS NULL"
  );
  const markJankenPlaySettled = db.prepare(
    "UPDATE janken_plays SET settled_event_id = ? WHERE round_id = ? AND user_id = ?"
  );

  // Opens a round that takes hands until `closesAt`. Returns its id, or null
  // when one is already open.
  function openJankenRound(userId, closesAt) {
    const at = now();

    return transaction(() => {
      if (selectOpenJankenRound.get() !== undefined) {
        return null;
      }
      return insertJankenRound.run(userId, at, closesAt).lastInsertRowid;
    });
  }

  // The round that is open, or undefined.
  function openJankenRoundRow() {
    return selectOpenJankenRound.get();
  }

  // Takes the stake and records the hand together. Returns "joined",
  // { already: hand } (one hand per person) or "short" (the balance does not
  // cover the stake).
  function joinJanken(roundId, userId, userName, hand, amount) {
    const at = now();

    return transaction(() => {
      const played = selectJankenPlay.get(roundId, userId);
      if (played !== undefined) {
        return { already: played.hand };
      }

      if (balanceOf(userId) < amount) {
        return "short";
      }

      insertJankenPlay.run(
        roundId, userId, hand, insertPoints(userId, userName, -amount, "janken_stake", at)
      );
      return "joined";
    });
  }

  function jankenPlays(roundId) {
    return selectJankenPlays.all(roundId).map((row) => ({
      userId: row.user_id,
      userName: row.user_name,
      hand: row.hand,
      amount: row.amount
    }));
  }

  // Closes a round with the bot's hand and pays what `payments` says:
  // [{ userId, amount, eventType }], amount > 0. Returns false when the round
  // was already closed, and pays nothing then.
  function resolveJankenRound(roundId, botHand, payments) {
    const at = now();

    return transaction(() => {
      if (markJankenResolved.run(botHand, at, roundId).changes === 0) {
        return false;
      }

      for (const { userId, amount, eventType } of payments) {
        const eventId = insertEvent.run(userId, amount, eventType, at).lastInsertRowid;
        markJankenPlaySettled.run(eventId, roundId, userId);
      }
      return true;
    });
  }

  // --- the slot ---------------------------------------------------------------

  const insertSlotSpin = db.prepare(
    `INSERT INTO slot_spins (user_id, reels, stake_event_id, payout_event_id, spun_at)
     VALUES (?, ?, ?, ?, ?)`
  );

  // Takes a spin's stake and pays what it won, if the balance covers the stake,
  // recording the spin with both. Returns "played", or "short".
  function playSlot(userId, userName, stake, payout, reels) {
    const at = now();

    return transaction(() => {
      if (balanceOf(userId) < stake) {
        return "short";
      }

      const stakeId = insertPoints(userId, userName, -stake, "slot_stake", at);
      const payoutId = payout > 0
        ? insertEvent.run(userId, payout, "slot_win", at).lastInsertRowid
        : null;
      insertSlotSpin.run(userId, reels.join(","), stakeId, payoutId, at);
      return "played";
    });
  }

  // --- horse races ------------------------------------------------------------

  const insertKeibaRound = db.prepare(
    `INSERT INTO keiba_rounds (opened_by, opened_at, closes_at, odds, chances)
     VALUES (?, ?, ?, ?, ?)`
  );
  const selectOpenKeibaRound = db.prepare(
    "SELECT * FROM keiba_rounds WHERE winner IS NULL"
  );
  const selectKeibaBet = db.prepare(
    "SELECT horse FROM keiba_bets WHERE round_id = ? AND user_id = ?"
  );
  const insertKeibaBet = db.prepare(
    `INSERT INTO keiba_bets (round_id, user_id, horse, amount, stake_event_id)
     VALUES (?, ?, ?, ?, ?)`
  );
  const selectKeibaBets = db.prepare(
    `SELECT b.user_id, u.user_name, b.horse, b.amount
     FROM keiba_bets b JOIN users u USING (user_id)
     WHERE b.round_id = ?
     ORDER BY b.amount DESC, u.user_name`
  );
  const markKeibaResolved = db.prepare(
    "UPDATE keiba_rounds SET winner = ?, resolved_at = ? WHERE id = ? AND winner IS NULL"
  );
  const markKeibaBetPaid = db.prepare(
    "UPDATE keiba_bets SET payout_event_id = ? WHERE round_id = ? AND user_id = ?"
  );

  // Opens a race that takes bets until `closesAt`, with each runner's odds (in
  // tenths) and chance (in a hundred), by number. Returns its id, or null when
  // one is already open.
  function openKeibaRound(userId, closesAt, odds, chances) {
    const at = now();

    return transaction(() => {
      if (selectOpenKeibaRound.get() !== undefined) {
        return null;
      }
      return insertKeibaRound.run(
        userId, at, closesAt, odds.join(","), chances.join(",")
      ).lastInsertRowid;
    });
  }

  // The race that is open, or undefined.
  function openKeibaRoundRow() {
    return selectOpenKeibaRound.get();
  }

  // Takes the stake and records the bet together. Returns "placed",
  // { already: horse } (one bet per person) or "short" (the balance does not
  // cover it).
  function betKeiba(roundId, userId, userName, horse, amount) {
    const at = now();

    return transaction(() => {
      const placed = selectKeibaBet.get(roundId, userId);
      if (placed !== undefined) {
        return { already: placed.horse };
      }

      if (balanceOf(userId) < amount) {
        return "short";
      }

      insertKeibaBet.run(
        roundId, userId, horse, amount, insertPoints(userId, userName, -amount, "keiba_stake", at)
      );
      return "placed";
    });
  }

  // The bets on a race, biggest first.
  function keibaBets(roundId) {
    return selectKeibaBets.all(roundId).map((row) => ({
      userId: row.user_id,
      userName: row.user_name,
      horse: row.horse,
      amount: row.amount
    }));
  }

  // Closes a race with its winner and pays what `payments` says:
  // [{ userId, amount }], amount > 0. Returns false when the race was already
  // closed, and pays nothing then.
  function resolveKeibaRound(roundId, winner, payments) {
    const at = now();

    return transaction(() => {
      if (markKeibaResolved.run(winner, at, roundId).changes === 0) {
        return false;
      }

      for (const { userId, amount } of payments) {
        const eventId = insertEvent.run(userId, amount, "keiba_win", at).lastInsertRowid;
        markKeibaBetPaid.run(eventId, roundId, userId);
      }
      return true;
    });
  }

  // --- predictions ------------------------------------------------------------

  const insertPrediction = db.prepare(
    `INSERT INTO predictions
       (question, opened_at, betting_ends_at, deadline_at, start_attempt, start_area_count)
     VALUES (?, ?, ?, ?, ?, ?)`
  );
  const selectOpenPrediction = db.prepare(
    "SELECT * FROM predictions WHERE outcome IS NULL"
  );
  const selectLatestResolved = db.prepare(
    "SELECT * FROM predictions WHERE outcome IS NOT NULL ORDER BY resolved_at DESC, id DESC LIMIT 1"
  );
  const selectBet = db.prepare(
    "SELECT 1 FROM prediction_bets WHERE prediction_id = ? AND user_id = ?"
  );
  const insertBet = db.prepare(
    `INSERT INTO prediction_bets (prediction_id, user_id, side, amount, stake_event_id)
     VALUES (?, ?, ?, ?, ?)`
  );
  const selectBets = db.prepare(
    `SELECT b.user_id, u.user_name, b.side, b.amount
     FROM prediction_bets b JOIN users u USING (user_id)
     WHERE b.prediction_id = ?
     ORDER BY b.amount DESC, u.user_name`
  );
  const markResolved = db.prepare(
    "UPDATE predictions SET outcome = ?, resolved_at = ? WHERE id = ? AND outcome IS NULL"
  );
  const markBetSettled = db.prepare(
    "UPDATE prediction_bets SET settled_event_id = ? WHERE prediction_id = ? AND user_id = ?"
  );

  function openPrediction({ question, bettingEndsAt, deadlineAt, startAttempt, startAreaCount }) {
    return insertPrediction.run(
      question, now(), bettingEndsAt, deadlineAt, startAttempt, startAreaCount
    ).lastInsertRowid;
  }

  // The prediction that is open, or undefined.
  function openPredictionRow() {
    return selectOpenPrediction.get();
  }

  // The most recently answered prediction, or undefined.
  function latestResolvedPrediction() {
    return selectLatestResolved.get();
  }

  function predictionBets(predictionId) {
    return selectBets.all(predictionId).map((row) => ({
      userId: row.user_id,
      userName: row.user_name,
      side: row.side,
      amount: row.amount
    }));
  }

  // Takes the stake and records the bet together. Returns "placed", "already"
  // (one bet per person) or "short" (the balance does not cover it).
  function placeBet(predictionId, userId, userName, side, amount) {
    const at = now();

    return transaction(() => {
      if (selectBet.get(predictionId, userId) !== undefined) {
        return "already";
      }

      if (balanceOf(userId) < amount) {
        return "short";
      }

      const stake = insertPoints(userId, userName, -amount, "prediction_stake", at);
      insertBet.run(predictionId, userId, side, amount, stake);
      return "placed";
    });
  }

  // Answers a prediction and settles every bet on it: a right guess is paid
  // double its stake, a wrong one keeps nothing, and "void" gives every stake
  // back. Returns the bets with what each was paid, or null when the
  // prediction was already answered.
  function resolvePrediction(predictionId, outcome) {
    const at = now();

    return transaction(() => {
      if (markResolved.run(outcome, at, predictionId).changes === 0) {
        return null;
      }

      return predictionBets(predictionId).map((bet) => {
        let paid = 0;
        let eventType = null;

        if (outcome === "void") {
          paid = bet.amount;
          eventType = "prediction_refund";
        } else if (bet.side === outcome) {
          paid = bet.amount * 2;
          eventType = "prediction_win";
        }

        if (paid > 0) {
          const eventId = insertEvent.run(bet.userId, paid, eventType, at).lastInsertRowid;
          markBetSettled.run(eventId, predictionId, bet.userId);
        }

        return { ...bet, paid };
      });
    });
  }

  return {
    recordVisit,
    drawOmikuji,
    spend,
    refund,
    gift,
    streamOnline,
    streamOffline,
    streakOf,
    findPeople,
    peopleWithoutLogin,
    setLogins,
    balanceOf,
    redeemedBy,
    xpOf,
    recordChatMinute,
    ranking,
    rankOf,
    openJankenRound,
    openJankenRoundRow,
    joinJanken,
    playSlot,
    jankenPlays,
    resolveJankenRound,
    openKeibaRound,
    openKeibaRoundRow,
    betKeiba,
    keibaBets,
    resolveKeibaRound,
    openPrediction,
    openPredictionRow,
    latestResolvedPrediction,
    predictionBets,
    placeBet,
    resolvePrediction
  };
}

module.exports = {
  createKinerium,
  dayKeyJst,
  formatKinerium,
  FIRST_TIME_BONUS,
  LOGIN_BONUS,
  STREAK_STEP,
  STREAK_GRACE_MS
};
