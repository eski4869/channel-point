"use strict";

const { XP_PER_DAY, XP_PER_CHAT_MINUTE, XP_PER_REDEEMED } = require("./level");

const FIRST_TIME_BONUS = 3000;
const LOGIN_BONUS = 300;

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
  const upsertUser = db.prepare(
    `INSERT INTO users (user_id, user_name, created_at, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (user_id) DO UPDATE
       SET user_name = excluded.user_name, updated_at = excluded.updated_at
       WHERE users.user_name IS NOT excluded.user_name`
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

  // The one way points move. Records the person too, so it never depends on
  // something else having created them first.
  function insertPoints(userId, userName, amount, eventType, at) {
    upsertUser.run(userId, userName, at, at);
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
  function recordVisit({ userId, userName }) {
    const at = now();
    const today = dayKeyJst(at);

    if (today !== cachedDay) {
      cachedDay = today;
      doneToday = new Set(loginsOn.all(today).map((row) => row.user_id));
    }

    if (doneToday.has(userId)) {
      return { firstTime: false, daily: false };
    }

    // Arriving and being paid happen together or not at all: a visit is never
    // recorded without its bonus, and a bonus never exists without its visit.
    const paid = transaction(() => {
      // New exactly when there is no row yet: it is made here, by the person's
      // first message, and nothing removes it.
      const firstTime = userExists.get(userId) === undefined;
      upsertUser.run(userId, userName, at, at);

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
    return paid;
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
  LOGIN_BONUS
};
