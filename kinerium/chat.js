"use strict";

const {
  FIRST_TIME_BONUS,
  LOGIN_BONUS,
  STREAK_STEP,
  formatKinerium
} = require("./kinerium");
const { levelFor } = require("./level");
const { handFor } = require("./janken");

// One chat message, from arrival to answer. Everything that happens because
// somebody said something in chat happens here, in this order:
//
//   1. they are recorded as here today, and paid the first-time bonus if this
//      is their first message ever, the login bonus if it is their first of
//      the day, and the streak bonus if it is their first of the stream;
//   2. they are recorded as having said something this minute, which earns XP;
//   3. the message is read as the streamer opening a prediction ("next area in
//      1h"), as a janken hand (✊, ✌, ✋), or as a command, if it is any of
//      them;
//   4. a cheer - "gg", "おめでとう" - sends something across the stage, free
//      (cheers.js);
//   5. if all of that took them into a new level, that is said last.
//
// The bonuses come first so that a first message which is also a command - a
// "!balance" to start the day - already counts them.
function createChat(kinerium, commands, predictions, cheers, janken) {
  // Returns which bonuses were paid ({ firstTime, daily }), and what to say in
  // chat ("" for nothing). Streamer.bot sends one message per chat message, so
  // when several things have something to say they share it.
  // `login` is Twitch's own name for the account, which arrives on every chat
  // message. It is kept so somebody can be named here the way /raid names
  // them: a login is always ASCII, while a display name can be anything.
  async function onMessage({ userId, userName, login = null, message }) {
    const said = [];
    const levelBefore = levelFor(kinerium.xpOf(userId));

    const paid = kinerium.recordVisit({ userId, userName, login });
    const bonuses = [];
    if (paid.firstTime) {
      bonuses.push(`the first-time bonus: +${formatKinerium(FIRST_TIME_BONUS)}`);
    }
    if (paid.daily) {
      bonuses.push(`the daily login bonus: +${formatKinerium(LOGIN_BONUS)}`);
    }
    if (paid.streak > 0) {
      // Counted in streams, not days: coming to every stream keeps the run
      // whether that is daily or weekly.
      const run = paid.streak === 1
        ? "for turning up"
        : `for ${paid.streak} streams in a row`;
      bonuses.push(`${run}: +${formatKinerium(STREAK_STEP * paid.streak)}`);
    }
    if (bonuses.length > 0) {
      said.push(
        `${userName} got ${bonuses.join(" and ")}` +
          ` (balance: ${formatKinerium(kinerium.balanceOf(userId))})`
      );
    }

    kinerium.recordChatMinute(userId);

    const hand = handFor(message);
    const answer = predictions.isOpening(userId, message)
      ? await predictions.open(message)
      : hand !== null
        ? janken.play({ userId, userName }, hand)
        : await commands.run(message, { userId, userName });
    if (answer !== "") {
      said.push(answer);
    }

    cheers.onMessage({ userId, userName, message });

    // Whatever raised their XP - coming back today, saying something, a
    // redeem - the level it reached is said once, by the message that did it.
    const levelAfter = levelFor(kinerium.xpOf(userId));
    if (levelAfter > levelBefore) {
      said.push(`${userName} reached Lv. ${levelAfter}!`);
    }

    return { paid, reply: said.join(" / ") };
  }

  return { onMessage };
}

module.exports = { createChat };
