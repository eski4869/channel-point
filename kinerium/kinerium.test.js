"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");

const { openDb } = require("./db");
const {
  createKinerium,
  dayKeyJst,
  FIRST_TIME_BONUS,
  LOGIN_BONUS
} = require("./kinerium");
const { createHandler } = require("./http");
const { createChat } = require("./chat");
const { createCommands, paidCommands, omikujiAmount, OMIKUJI_MIN, OMIKUJI_MAX } = require("./commands");
const { sendCommand } = require("./broker");
const { migrations } = require("./db");
const { DatabaseSync } = require("node:sqlite");

// 2026-10-04 12:00 JST
const NOON = Date.UTC(2026, 9, 4, 3, 0, 0);
const DAY = 24 * 60 * 60 * 1000;

function fresh(startAt = NOON) {
  const clock = { at: startAt };
  const db = openDb(":memory:");
  const kinerium = createKinerium(db, { now: () => clock.at });
  return { db, kinerium, clock };
}

// Whether the day's login bonus was paid.
function chat(kinerium, userId, userName = "u" + userId) {
  return kinerium.recordVisit({ userId, userName }).daily;
}

// What someone has after their very first message: both bonuses.
const FIRST_DAY = FIRST_TIME_BONUS + LOGIN_BONUS;

// Sets someone's balance to exactly `amount`, the way the owner would by hand.
function give(db, userId, amount) {
  db.prepare(
    "INSERT OR IGNORE INTO users (user_id, user_name, created_at, updated_at) VALUES (?, ?, 0, 0)"
  ).run(userId, "u" + userId);
  db.prepare(
    "INSERT INTO point_events (user_id, amount, event_type, created_at) VALUES (?, ?, 'manual', 0)"
  ).run(userId, amount);
}

// Stands in for the rest of the server, and remembers what it was asked to do.
function stubEffects(overrides = {}) {
  const calls = [];
  return {
    calls,
    video(type) {
      calls.push(["video", type]);
      return true;
    },
    async weather() {
      calls.push(["weather"]);
      return "Weather in Testville: 20°C, clear sky";
    },
    async superSaiyan(command) {
      calls.push(["superSaiyan", command]);
    },
    stage(item, userName) {
      calls.push(["stage", item, userName]);
    },
    ...overrides
  };
}

// For chat tests that are not about predictions: nobody is opening one.
const noPredictions = { isOpening: () => false };

// For chat tests that are not about "gg".
const noCheers = { onMessage() {} };

const bonusLine = (name, balance) =>
  `${name} got the daily login bonus: +${LOGIN_BONUS} kinerium (balance: ${balance} kinerium)`;
const firstLine = (name) =>
  `${name} got the first-time bonus: +${FIRST_TIME_BONUS} kinerium and the daily login bonus: ` +
  `+${LOGIN_BONUS} kinerium (balance: ${FIRST_DAY} kinerium)`;

// --- the login bonus ------------------------------------------------------

test("the first message of the day earns the bonus and the rest do not", () => {
  const { kinerium } = fresh();

  assert.equal(chat(kinerium, "1"), true);
  assert.equal(chat(kinerium, "1"), false);
  assert.equal(chat(kinerium, "1"), false);
  assert.equal(kinerium.balanceOf("1"), FIRST_DAY);
});

test("each person has their own day", () => {
  const { kinerium } = fresh();

  chat(kinerium, "1");
  assert.equal(chat(kinerium, "2"), true);
  assert.equal(kinerium.balanceOf("1"), FIRST_DAY);
  assert.equal(kinerium.balanceOf("2"), FIRST_DAY);
});

test("the next day pays again", () => {
  const { kinerium, clock } = fresh();

  chat(kinerium, "1");
  clock.at += DAY;

  assert.equal(chat(kinerium, "1"), true);
  assert.equal(kinerium.balanceOf("1"), FIRST_DAY + LOGIN_BONUS);
});

test("the day turns over at midnight in Japan, not in UTC", () => {
  // 23:59:59 JST and one second later. Neither is anywhere near a UTC boundary,
  // so a UTC day would pay once across them.
  const justBefore = Date.UTC(2026, 9, 4, 14, 59, 59);
  const justAfter = Date.UTC(2026, 9, 4, 15, 0, 0);

  assert.equal(dayKeyJst(justBefore), "2026-10-04");
  assert.equal(dayKeyJst(justAfter), "2026-10-05");

  const { kinerium, clock } = fresh(justBefore);
  assert.equal(chat(kinerium, "1"), true);
  clock.at = justAfter;
  assert.equal(chat(kinerium, "1"), true);
});

test("a restarted process learns from daily_logins who is already paid", () => {
  // A second instance on the same database stands in for a restart: it starts
  // with an empty set of who is done today and has to learn it from the table.
  const { db, kinerium } = fresh();
  const restarted = createKinerium(db, { now: () => NOON });

  assert.equal(chat(kinerium, "1"), true);
  assert.equal(chat(restarted, "1"), false);
  assert.equal(restarted.balanceOf("1"), FIRST_DAY);
});

test("two instances racing past a cold cache still pay once", () => {
  // Both have already settled what today is, and neither has seen the other's
  // row for this person. Only the daily_logins primary key can stop the second.
  const db = openDb(":memory:");
  const a = createKinerium(db, { now: () => NOON });
  const b = createKinerium(db, { now: () => NOON });

  chat(a, "0");
  chat(b, "0");

  const results = [chat(a, "1"), chat(b, "1")];

  assert.deepEqual(results.sort(), [false, true]);
  // Neither bonus twice: the first-time one is decided by the users row, which
  // the first transaction made.
  assert.equal(a.balanceOf("1"), FIRST_DAY);
});

test("the first-time bonus comes with the first message ever, and never again", () => {
  const { kinerium, clock } = fresh();
  const visit = () => kinerium.recordVisit({ userId: "1", userName: "alice" });

  assert.deepEqual(visit(), { firstTime: true, daily: true, streak: 0 });
  assert.deepEqual(visit(), { firstTime: false, daily: false, streak: 0 });

  clock.at += DAY;
  assert.deepEqual(visit(), { firstTime: false, daily: true, streak: 0 });

  assert.equal(kinerium.balanceOf("1"), FIRST_TIME_BONUS + 2 * LOGIN_BONUS);
});

test("someone already in users is not new, even on their first visit of a day", () => {
  // The people who were here before the first-time bonus existed.
  const { db, kinerium } = fresh();
  db.prepare(
    "INSERT INTO users (user_id, user_name, created_at, updated_at) VALUES ('1', 'alice', 0, 0)"
  ).run();

  assert.deepEqual(
    kinerium.recordVisit({ userId: "1", userName: "alice" }),
    { firstTime: false, daily: true, streak: 0 }
  );
  assert.equal(kinerium.balanceOf("1"), LOGIN_BONUS);
});

// --- what the tables record ------------------------------------------------

test("a paid visit points at the event that paid it", () => {
  const { db, kinerium } = fresh();
  chat(kinerium, "1");

  const login = db.prepare(
    "SELECT user_id, day, first_chat_at, bonus_event_id FROM daily_logins"
  ).get();
  const event = db.prepare(
    "SELECT user_id, amount, event_type, created_at FROM point_events WHERE id = ?"
  ).get(login.bonus_event_id);

  assert.equal(login.day, "2026-10-04");
  assert.equal(login.first_chat_at, NOON);
  assert.equal(event.user_id, "1");
  assert.equal(event.amount, LOGIN_BONUS);
  assert.equal(event.event_type, "login_bonus");
  assert.equal(event.created_at, NOON);
});

test("every bonus has exactly one visit and every visit at most one bonus", () => {
  const { db, kinerium, clock } = fresh();

  for (let day = 0; day < 5; day++) {
    for (const id of ["1", "2", "3"]) {
      chat(kinerium, id);
      chat(kinerium, id);
    }
    clock.at += DAY;
  }

  const visits = db.prepare("SELECT COUNT(*) AS n FROM daily_logins").get().n;
  const bonuses = db.prepare(
    "SELECT COUNT(*) AS n FROM point_events WHERE event_type = 'login_bonus'"
  ).get().n;
  const orphans = db.prepare(
    `SELECT COUNT(*) AS n FROM point_events e
     WHERE e.event_type = 'login_bonus'
       AND NOT EXISTS (SELECT 1 FROM daily_logins l WHERE l.bonus_event_id = e.id)`
  ).get().n;

  assert.equal(visits, 15);
  assert.equal(bonuses, 15);
  assert.equal(orphans, 0);

  // One first-time bonus per person, each the one their users row points at.
  const firstTime = db.prepare(
    `SELECT u.user_id, e.amount, e.event_type FROM users u
     JOIN point_events e ON e.id = u.first_time_bonus_event_id ORDER BY u.user_id`
  ).all().map((row) => ({ ...row }));
  assert.deepEqual(firstTime, ["1", "2", "3"].map((user_id) => (
    { user_id, amount: FIRST_TIME_BONUS, event_type: "first_time_bonus" }
  )));
  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM point_events WHERE event_type = 'first_time_bonus'").get().n,
    3
  );
});

test("the balances view and balanceOf agree", () => {
  const { db, kinerium, clock } = fresh();

  for (let day = 0; day < 3; day++) {
    chat(kinerium, "1");
    if (day > 0) chat(kinerium, "2");
    clock.at += DAY;
  }

  const view = Object.fromEntries(
    db.prepare("SELECT user_id, balance FROM balances").all()
      .map((row) => [row.user_id, row.balance])
  );

  assert.equal(view["1"], kinerium.balanceOf("1"));
  assert.equal(view["2"], kinerium.balanceOf("2"));
  assert.equal(view["1"], FIRST_TIME_BONUS + 3 * LOGIN_BONUS);
  assert.equal(view["2"], FIRST_TIME_BONUS + 2 * LOGIN_BONUS);
  assert.equal(kinerium.balanceOf("nobody"), 0);
});

test("the name follows the person, and updated_at moves only when it changes", () => {
  const { db, kinerium, clock } = fresh();
  const row = () =>
    db.prepare("SELECT user_name, created_at, updated_at FROM users").get();

  chat(kinerium, "1", "old_name");
  assert.deepEqual({ ...row() }, {
    user_name: "old_name",
    created_at: NOON,
    updated_at: NOON
  });

  clock.at += DAY;
  chat(kinerium, "1", "old_name");
  assert.equal(row().updated_at, NOON, "same name: updated_at must not move");

  clock.at += DAY;
  chat(kinerium, "1", "new_name");
  assert.equal(row().user_name, "new_name");
  assert.equal(row().updated_at, NOON + 2 * DAY);
  assert.equal(row().created_at, NOON);
});

test("the schema itself forbids what the design says it forbids", () => {
  const { db } = fresh();
  db.prepare(
    "INSERT INTO users (user_id, user_name, created_at, updated_at) VALUES ('1', 'a', 0, 0)"
  ).run();

  const event = db.prepare(
    "INSERT INTO point_events (user_id, amount, event_type, created_at) VALUES (?, ?, ?, 0)"
  );
  const login = db.prepare(
    "INSERT INTO daily_logins (user_id, day, first_chat_at, bonus_event_id) VALUES (?, ?, 0, ?)"
  );
  const draw = db.prepare(
    "INSERT INTO omikuji_draws (user_id, day, event_id) VALUES (?, ?, ?)"
  );
  const refund = db.prepare(
    "INSERT INTO refunds (spent_event_id, refund_event_id) VALUES (?, ?)"
  );

  const paid = event.run("1", 100, "login_bonus").lastInsertRowid;

  // point_events
  assert.throws(() => event.run("1", 0, "login_bonus"), /CHECK/);
  assert.throws(() => event.run("1", 5, "no_such_type"), /FOREIGN KEY/);
  assert.throws(() => event.run("99", 5, "login_bonus"), /FOREIGN KEY/);

  // daily_logins
  login.run("1", "2026-10-04", paid);
  assert.throws(() => login.run("1", "2026-10-04", null), /UNIQUE|PRIMARY KEY/);
  assert.throws(() => login.run("1", "2026-10-05", paid), /UNIQUE/);
  assert.throws(() => login.run("1", "2026-10-06", 9999), /FOREIGN KEY/);

  // A visit with no bonus is allowed, any number of times: coming and being
  // paid are separate facts.
  login.run("1", "2026-10-07", null);
  login.run("1", "2026-10-08", null);

  // omikuji_draws: once a day, and a draw is never without its payment.
  const drawn = event.run("1", 50, "omikuji").lastInsertRowid;
  draw.run("1", "2026-10-04", drawn);
  assert.throws(() => draw.run("1", "2026-10-04", event.run("1", 60, "omikuji").lastInsertRowid), /UNIQUE|PRIMARY KEY/);
  assert.throws(() => draw.run("1", "2026-10-05", null), /NOT NULL/);
  assert.throws(() => draw.run("1", "2026-10-06", drawn), /UNIQUE/);

  // refunds: a spend is given back at most once.
  const spent = event.run("1", -30, "movie").lastInsertRowid;
  refund.run(spent, event.run("1", 30, "refund").lastInsertRowid);
  assert.throws(() => refund.run(spent, event.run("1", 30, "refund").lastInsertRowid), /UNIQUE|PRIMARY KEY/);
  assert.throws(() => refund.run(9999, event.run("1", 30, "refund").lastInsertRowid), /FOREIGN KEY/);

  // users.first_time_bonus_event_id: one payment cannot be two people's.
  const welcome = event.run("1", 3000, "first_time_bonus").lastInsertRowid;
  const setFirst = db.prepare("UPDATE users SET first_time_bonus_event_id = ? WHERE user_id = ?");
  setFirst.run(welcome, "1");
  db.prepare("INSERT INTO users (user_id, user_name, created_at, updated_at) VALUES ('2', 'b', 0, 0)").run();
  assert.throws(() => setFirst.run(welcome, "2"), /UNIQUE/);
  assert.throws(() => setFirst.run(9999, "2"), /FOREIGN KEY/);
});

test("a file on disk survives being opened again", () => {
  const os = require("node:os");
  const path = require("node:path");
  const fs = require("node:fs");
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "kin-")), "k.db");

  chat(createKinerium(openDb(file), { now: () => NOON }), "1");

  const reopened = createKinerium(openDb(file), { now: () => NOON });
  assert.equal(chat(reopened, "1"), false);
  assert.equal(reopened.balanceOf("1"), FIRST_DAY);
});

// --- HTTP -------------------------------------------------------------------

async function withServer(work, { random = () => 0.5, effects = stubEffects() } = {}) {
  const { db, kinerium } = fresh();
  const handle = createHandler(
    createChat(kinerium, createCommands(kinerium, effects, { random }), noPredictions, noCheers)
  );
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    if (!(await handle(req, res, url))) {
      res.statusCode = 404;
      res.end("not here");
    }
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = "http://127.0.0.1:" + server.address().port;

  try {
    await work(base, kinerium, db);
  } finally {
    // close() waits for every open connection, so one a failing test left
    // hanging would hold the whole run instead of letting it report the failure.
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

// Builds the query the way Streamer.bot fills in the URL: message is the
// whole chat message, URL-encoded (%rawInputUrlEncoded%).
function query(userId, userName, message) {
  return "user_id=" + userId + "&user_name=" + encodeURIComponent(userName) +
    "&message=" + encodeURIComponent(message);
}

function hit(base, query) {
  return fetch(base + "/kinerium/chat?" + query);
}

test("http: the day's first message is paid and answered, the second is not", async () => {
  await withServer(async (base, kinerium) => {
    const first = await hit(base, query("123456", "alice_01", "hello"));
    assert.equal(first.status, 200);
    assert.equal(
      await first.text(),
      "alice_01 got the first-time bonus: +3000 kinerium and the daily login bonus: +300 kinerium (balance: 3300 kinerium)"
    );

    const second = await hit(base, query("123456", "alice_01", "again"));
    assert.equal(second.status, 200);
    assert.equal(await second.text(), "");

    assert.equal(kinerium.balanceOf("123456"), FIRST_DAY);
  });
});

test("http: bad input is refused and changes nothing", async () => {
  await withServer(async (base, kinerium) => {
    assert.equal((await hit(base, "user_name=a&message=hi")).status, 400);
    assert.equal((await hit(base, query("abc", "a", "hi"))).status, 400);
    assert.equal((await hit(base, "user_id=1&message=hi")).status, 400);
    assert.equal((await hit(base, query("1", "", "hi"))).status, 400);

    // The message is part of what a chat message is. A request without it is
    // a misconfigured action, and saying so beats quietly paying a bonus.
    assert.equal((await hit(base, "user_id=1&user_name=a")).status, 400);
    assert.equal((await hit(base, query("1", "a", "x".repeat(2001)))).status, 400);

    // A display name sent by mistake instead of the user name: not letters,
    // digits or underscore, so it is refused rather than stored under the
    // wrong meaning.
    assert.equal(
      (await hit(base, query("1", "エスキ", "hi"))).status,
      400
    );

    assert.equal(kinerium.balanceOf("1"), 0);
  });
});

test("http: only GET, and other paths are left to the router", async () => {
  await withServer(async (base) => {
    const post = await fetch(base + "/kinerium/chat?user_id=1&user_name=a", {
      method: "POST"
    });
    assert.equal(post.status, 405);
    assert.equal((await fetch(base + "/redeem?type=x")).status, 404);
  });
});

// --- commands -----------------------------------------------------------------

function withCommands({ random = () => 0.5, effects = stubEffects() } = {}) {
  const setup = fresh();
  return {
    ...setup,
    effects,
    commands: createCommands(setup.kinerium, effects, { random })
  };
}

const alice = { userId: "1", userName: "alice" };

test("!balance names the person and shows their balance in kinerium", async () => {
  const { kinerium, commands } = withCommands();
  chat(kinerium, "1", "alice");

  assert.equal(await commands.run("!balance", alice), "alice's balance: 3300 kinerium | Lv. 1, 50 XP (950 XP to Lv. 2)");
});

test("!balance answers for someone with nothing yet", async () => {
  const { commands } = withCommands();

  assert.equal(await commands.run("!balance", alice), "alice's balance: 0 kinerium | Lv. 1, 0 XP (1000 XP to Lv. 2)");
});

test("!omikuji pays between 50 and 1000, both ends included", async () => {
  // random() is in [0, 1): 0 must give the bottom and the largest value just
  // under 1 the top, or one end of the range can never come up.
  for (const [draw, expected] of [[0, 50], [0.999999, 1000]]) {
    const { db, kinerium, commands } = withCommands({ random: () => draw });

    const reply = await commands.run("!omikuji", alice);

    assert.equal(kinerium.balanceOf("1"), expected);
    assert.equal(
      reply,
      `alice's omikuji: +${expected} kinerium! (balance: ${expected} kinerium)`
    );

    const event = db.prepare("SELECT amount, event_type FROM point_events").get();
    assert.deepEqual({ ...event }, { amount: expected, event_type: "omikuji" });
  }
});

test("omikuji: every amount from 50 to 1000 is as likely as the others", () => {
  assert.equal(OMIKUJI_MIN, 50);
  assert.equal(OMIKUJI_MAX, 1000);

  // A draw in the middle of each step of an even grid, 1000 per amount, so
  // each comes out exact and none sits on a boundary where rounding decides.
  const amounts = OMIKUJI_MAX - OMIKUJI_MIN + 1;
  const steps = amounts * 1000;
  const counts = new Map();
  let total = 0;
  for (let i = 0; i < steps; i++) {
    const amount = omikujiAmount((i + 0.5) / steps);
    counts.set(amount, (counts.get(amount) ?? 0) + 1);
    total += amount;
  }

  assert.equal(counts.size, amounts);
  for (const [amount, count] of counts) {
    assert.ok(amount >= 50 && amount <= 1000, amount);
    assert.equal(count, 1000, `${amount} came up ${count} times`);
  }
  // What a draw is worth on average: the economy has to carry it.
  assert.equal(total / steps, 525);
});

test("!omikuji pays once a day", async () => {
  const { db, kinerium, clock, commands } = withCommands({ random: () => 0 }); // 50

  await commands.run("!omikuji", alice);
  assert.equal(
    await commands.run("!omikuji", alice),
    "alice has already drawn today's omikuji. Come back tomorrow!"
  );
  assert.equal(kinerium.balanceOf("1"), 50);

  clock.at += DAY;
  await commands.run("!omikuji", alice);
  assert.equal(kinerium.balanceOf("1"), 100);

  // Each draw points at the payment it made.
  const draws = db.prepare(
    `SELECT d.day, e.amount, e.event_type FROM omikuji_draws d
     JOIN point_events e ON e.id = d.event_id ORDER BY d.day`
  ).all().map((row) => ({ ...row }));
  assert.deepEqual(draws, [
    { day: "2026-10-04", amount: 50, event_type: "omikuji" },
    { day: "2026-10-05", amount: 50, event_type: "omikuji" }
  ]);
});

test("commands ignore case and accept the full-width exclamation mark", async () => {
  const { kinerium, commands } = withCommands();
  chat(kinerium, "1", "alice");

  const expected = "alice's balance: 3300 kinerium | Lv. 1, 50 XP (950 XP to Lv. 2)";
  assert.equal(await commands.run("!BALANCE", alice), expected);
  assert.equal(await commands.run("！balance", alice), expected);
});

test("anything that is not a command says nothing and changes nothing", async () => {
  const { db, effects, commands } = withCommands();

  for (const message of ["", "   ", "hello", "balance please", "movie", "!", "! balance", "!nope", "!constructor", "!__proto__", "!toString", "hello !balance", "hello !movie"]) {
    assert.equal(await commands.run(message, alice), "", JSON.stringify(message));
  }

  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM point_events").get().n, 0);
  assert.deepEqual(effects.calls, []);
});

test("commands read past surrounding space and ignore the words after them", async () => {
  const { kinerium, commands } = withCommands();
  chat(kinerium, "1", "alice");

  const expected = "alice's balance: 3300 kinerium | Lv. 1, 50 XP (950 XP to Lv. 2)";
  assert.equal(await commands.run("  !balance  ", alice), expected);
  assert.equal(await commands.run("!balance please and thanks", alice), expected);
  assert.equal(await commands.run("！balance　ちょうだい", alice), expected); // full-width space
});

test("!commands and !help list every command, the paid ones cheapest first with their price", async () => {
  const { commands } = withCommands();

  const list = await commands.run("!commands", alice);

  assert.equal(
    list,
    "Kinerium commands: free !balance, !ranking, !omikuji (once a day) | " +
      "10 kinerium: !weather, !heart | 30 kinerium: !movie, !throw | 50 kinerium: !cake | " +
      "100 kinerium: !throw100, !deadge, !hanabi | 200 kinerium: !rocket | " +
      "300 kinerium: !ssj, !kamehameha, !genkidama, !dragonball | " +
      "1000 kinerium: !premium | " +
      "games: !janken then ✊ ✌ ✋ (100 kinerium), !keiba then !bet 2 100, " +
      "predictions !bet yes 100, !slot (50 kinerium)"
  );
  assert.equal(await commands.run("!help", alice), list);

  // Twitch cuts a chat message at 500 characters.
  assert.ok(list.length <= 500, list.length);
});

// Records that someone redeemed `amount`, as a paid command would.
function redeemed(db, userId, amount, eventType = "movie") {
  db.prepare(
    "INSERT OR IGNORE INTO users (user_id, user_name, created_at, updated_at) VALUES (?, ?, 0, 0)"
  ).run(userId, "u" + userId);
  return db.prepare(
    "INSERT INTO point_events (user_id, amount, event_type, created_at) VALUES (?, ?, ?, 0)"
  ).run(userId, -amount, eventType).lastInsertRowid;
}

test("!ranking is by XP, equal XP sharing a rank", async () => {
  const { db, commands } = withCommands();
  for (const [id, amount] of [["1", 5000], ["2", 9000], ["3", 7000], ["4", 7000], ["5", 1000], ["6", 500]]) {
    redeemed(db, id, amount);
  }

  assert.equal(
    await commands.run("!ranking", { userId: "3", userName: "u3" }),
    "Kinerium ranking: #1 u2 Lv. 4 (9000 XP, 9000 kinerium used), #2 u3 Lv. 4 (7000 XP, 7000 kinerium used), " +
      "#2 u4 Lv. 4 (7000 XP, 7000 kinerium used), #4 u1 Lv. 3 (5000 XP, 5000 kinerium used), " +
      "#5 u5 Lv. 2 (1000 XP, 1000 kinerium used)"
  );
});

test("XP: 50 a day, 5 a minute of chat, 1 per kinerium redeemed and not refunded", () => {
  const { db, kinerium, clock } = fresh();

  // Day one: the visit, three messages in one minute and one in the next.
  kinerium.recordVisit({ userId: "1", userName: "alice" });
  kinerium.recordChatMinute("1");
  kinerium.recordChatMinute("1");
  clock.at += 30 * 1000;
  kinerium.recordChatMinute("1");
  clock.at += 60 * 1000;
  kinerium.recordChatMinute("1");
  assert.equal(kinerium.xpOf("1"), 50 + 2 * 5);

  // Redeems count; a refunded one does not; holdings, bonuses and bets never do.
  redeemed(db, "1", 300);
  kinerium.refund(redeemed(db, "1", 1000, "ssj"));
  give(db, "1", 100000);
  db.prepare(
    "INSERT INTO point_events (user_id, amount, event_type, created_at) VALUES ('1', 1000, 'prediction_win', 0)"
  ).run();
  assert.equal(kinerium.xpOf("1"), 60 + 300);

  // Day two.
  clock.at += DAY;
  kinerium.recordVisit({ userId: "1", userName: "alice" });
  assert.equal(kinerium.xpOf("1"), 410);
});

test("XP: a minute is counted once even across a restart", () => {
  const { db, kinerium } = fresh();
  kinerium.recordVisit({ userId: "1", userName: "alice" });
  kinerium.recordChatMinute("1");

  // A second instance has no memory of the minute; the primary key does.
  const restarted = createKinerium(db, { now: () => NOON });
  restarted.recordChatMinute("1");

  assert.equal(kinerium.xpOf("1"), 55);
});

test("!ranking orders equal redeemers by XP, and shows both", async () => {
  const { db, kinerium, clock, commands } = withCommands();
  redeemed(db, "1", 500);
  redeemed(db, "2", 500);
  kinerium.recordVisit({ userId: "2", userName: "u2" });
  kinerium.recordChatMinute("2");

  assert.equal(
    await commands.run("!ranking", { userId: "1", userName: "u1" }),
    "Kinerium ranking: #1 u2 Lv. 1 (555 XP, 500 kinerium used), #2 u1 Lv. 1 (500 XP, 500 kinerium used)"
  );

  // Someone who never redeemed but keeps coming back is ranked too.
  for (let day = 0; day < 12; day++) {
    clock.at += DAY;
    kinerium.recordVisit({ userId: "3", userName: "u3" });
  }
  assert.match(
    await commands.run("!ranking", { userId: "1", userName: "u1" }),
    /^Kinerium ranking: #1 u3 Lv\. 1 \(600 XP, 0 kinerium used\)/
  );
});

test("!ranking adds where the person asking stands when they are not in it", async () => {
  const { db, commands } = withCommands();
  for (const [id, amount] of [["1", 5000], ["2", 9000], ["3", 7000], ["4", 7000], ["5", 1000], ["6", 500], ["7", 500]]) {
    redeemed(db, id, amount);
  }

  const reply = await commands.run("!ranking", { userId: "7", userName: "u7" });
  assert.ok(reply.endsWith(" | u7: #6, Lv. 1 (500 XP, 500 kinerium used)"), reply);
});

test("!ranking says so when there is nobody to rank", async () => {
  const { commands } = withCommands();

  assert.equal(await commands.run("!ranking", alice), "Kinerium ranking: nobody is in it yet.");
});

test("!ranking leaves out ranking_exclusions, from the list and from the counting", async () => {
  const { db, commands } = withCommands();
  for (const [id, amount] of [["1", 90000], ["2", 9000], ["3", 7000], ["4", 5000], ["5", 3000], ["6", 1000], ["7", 500], ["8", 80000]]) {
    redeemed(db, id, amount);
  }
  const exclude = db.prepare("INSERT INTO ranking_exclusions (user_id) VALUES (?)");
  exclude.run("1");
  exclude.run("8");

  const top =
    "Kinerium ranking: #1 u2 Lv. 4 (9000 XP, 9000 kinerium used), #2 u3 Lv. 4 (7000 XP, 7000 kinerium used), " +
    "#3 u4 Lv. 3 (5000 XP, 5000 kinerium used), #4 u5 Lv. 3 (3000 XP, 3000 kinerium used), " +
    "#5 u6 Lv. 2 (1000 XP, 1000 kinerium used)";

  // Those above someone but left out do not push them down.
  assert.equal(
    await commands.run("!ranking", { userId: "7", userName: "u7" }),
    top + " | u7: #6, Lv. 1 (500 XP, 500 kinerium used)"
  );

  // Someone left out sees the ranking without a place of their own.
  assert.equal(await commands.run("!ranking", { userId: "1", userName: "u1" }), top);

  // Only people who exist can be left out.
  assert.throws(() => exclude.run("999"), /FOREIGN KEY/);
});

test("!ranking fits in one Twitch message at its longest", async () => {
  const { db, commands } = withCommands();
  for (let i = 1; i <= 6; i++) {
    const id = String(i);
    db.prepare(
      "INSERT INTO users (user_id, user_name, created_at, updated_at) VALUES (?, ?, 0, 0)"
    ).run(id, String(i).repeat(25)); // Twitch's longest name
    redeemed(db, id, 9999999 - i);
  }

  const reply = await commands.run("!ranking", { userId: "6", userName: "6".repeat(25) });
  assert.ok(reply.length <= 500, reply.length);
});

// --- levels ------------------------------------------------------------------------

const { levelFor, requiredFor, MAX_LEVEL } = require("./level");

test("levels: each one costs 1000 more than the last, up to 100", () => {
  assert.equal(MAX_LEVEL, 100);
  assert.equal(requiredFor(1), 0);
  assert.equal(requiredFor(2), 1000);
  assert.equal(requiredFor(3), 3000);
  assert.equal(requiredFor(100), 4950000);

  for (let level = 2; level < MAX_LEVEL; level++) {
    assert.equal(
      requiredFor(level + 1) - requiredFor(level),
      1000 * level,
      `Lv. ${level} to ${level + 1}`
    );
  }
});

test("levels: exactly the requirement reaches a level, one short does not", () => {
  for (let level = 2; level <= MAX_LEVEL; level++) {
    assert.equal(levelFor(requiredFor(level)), level);
    assert.equal(levelFor(requiredFor(level) - 1), level - 1);
  }
  assert.equal(levelFor(0), 1);
  assert.equal(levelFor(1e12), MAX_LEVEL);
});

test("!balance shows the level and how far the next one is", async () => {
  const { db, kinerium, commands } = withCommands();
  chat(kinerium, "1", "alice");
  give(db, "1", 10000);
  redeemed(db, "1", 4500);

  assert.equal(
    await commands.run("!balance", alice),
    "alice's balance: 8800 kinerium | Lv. 3, 4550 XP (1450 XP to Lv. 4)"
  );

  redeemed(db, "1", 4945450);
  assert.match(await commands.run("!balance", alice), /\| Lv\. 100, 4950000 XP \(max\)$/);
});

test("the message that crosses into a new level says so, whatever raised the XP", async () => {
  const { db, kinerium, commands } = withCommands();
  const chatter = createChat(kinerium, commands, noPredictions, noCheers);
  const say = async (message) => (await chatter.onMessage({ ...alice, message })).reply;
  kinerium.recordVisit(alice); // 50 XP

  // A redeem: 50 + 920 + 5 for the minute + 30 for the movie = 1005.
  redeemed(db, "1", 920);
  assert.equal(
    await say("!movie"),
    "alice used !movie: -30 kinerium (balance: 2350 kinerium) / alice reached Lv. 2!"
  );
  assert.equal(await say("!movie"), "alice used !movie: -30 kinerium (balance: 2320 kinerium)");
});

test("saying something can be what reaches a level", async () => {
  const { db, kinerium, commands } = withCommands();
  const chatter = createChat(kinerium, commands, noPredictions, noCheers);
  kinerium.recordVisit(alice); // 50 XP
  redeemed(db, "1", 945);    // 995 XP

  assert.deepEqual(
    await chatter.onMessage({ ...alice, message: "hello" }),
    { paid: { firstTime: false, daily: false, streak: 0 }, reply: "alice reached Lv. 2!" }
  );
});

test("a redeem that was refunded does not count toward the level", async () => {
  const { kinerium, commands } = withCommands({ effects: stubEffects({ video: () => false }) });
  chat(kinerium, "1", "alice");

  const originalError = console.error;
  console.error = () => {};
  try {
    await commands.run("!premium", alice);
  } finally {
    console.error = originalError;
  }

  assert.equal(kinerium.redeemedBy("1"), 0);
});

test("every event type is classified", () => {
  const { db } = fresh();
  const kinds = Object.fromEntries(
    db.prepare("SELECT name, kind FROM event_types").all().map((row) => [row.name, row.kind])
  );

  for (const [name, kind] of Object.entries(kinds)) {
    assert.ok(kind !== null, `${name} has no kind`);
  }

  // The paid commands are exactly the redeems.
  assert.deepEqual(
    Object.keys(kinds).filter((name) => kinds[name] === "redeem").sort(),
    Object.keys(paidCommands(stubEffects())).sort()
  );
  assert.equal(kinds.login_bonus, "earn");
  assert.equal(kinds.prediction_win, "bet");
});

// --- commands that cost kinerium -------------------------------------------------

// Every paid command: what it costs and what it asks the server to do.
const PAID = {
  movie: [30, ["video", "short-movie"]],
  premium: [1000, ["video", "premium-movie"]],
  throw: [30, ["video", "throw1"]],
  throw100: [100, ["video", "throw100"]],
  deadge: [100, ["video", "deadge"]],
  weather: [10, ["weather"]],
  ssj: [300, ["superSaiyan", "activate"]],
  kamehameha: [300, ["superSaiyan", "kamehameha"]],
  genkidama: [300, ["superSaiyan", "genkidama"]],
  dragonball: [300, ["superSaiyan", "dragon-ball"]],
  heart: [10, ["stage", "heart", "alice"]],
  cake: [50, ["stage", "cake", "alice"]],
  hanabi: [100, ["stage", "hanabi", "alice"]],
  rocket: [200, ["stage", "rocket", "alice"]],
  // Hidden: no list shows them.
  ...Object.fromEntries(
    ["tomato", "ninjin", "nasu", "toumorokoshi", "burokkori", "ringo", "banana", "ichigo", "budou", "suika"]
      .map((food) => [food, [10, ["stage", food, "alice"]]])
  )
};

test("the vegetables and fruits, gg and gl are hidden: no list shows them", async () => {
  const { commands } = withCommands();
  const list = await commands.run("!commands", alice);
  for (const food of ["tomato", "ninjin", "nasu", "toumorokoshi", "burokkori", "ringo", "banana", "ichigo", "budou", "suika"]) {
    assert.ok(!list.includes("!" + food), food);
    assert.ok(!commands.catalog().paid.some(({ names }) => names.includes("!" + food)), food);
  }

  const catalog = JSON.stringify(commands.catalog());
  for (const cheer of ["gg", "gl"]) {
    assert.ok(!new RegExp(`\\b${cheer}\\b`).test(list), cheer);
    assert.ok(!new RegExp(`\\b${cheer}\\b`).test(catalog), cheer);
  }
});

test("the paid commands are exactly the ones listed here", () => {
  assert.deepEqual(
    Object.keys(paidCommands(stubEffects())).sort(),
    Object.keys(PAID).sort()
  );
});

test("each paid command does its thing, costs its price, and is recorded under its name", async () => {
  for (const [name, [cost, call]] of Object.entries(PAID)) {
    const { db, kinerium, effects, commands } = withCommands();
    chat(kinerium, "1", "alice");

    const reply = await commands.run("!" + name, alice);

    assert.deepEqual(effects.calls, [call], name);
    assert.equal(kinerium.balanceOf("1"), FIRST_DAY - cost, name);
    assert.ok(
      reply.startsWith(
        `alice used !${name}: -${cost} kinerium (balance: ${FIRST_DAY - cost} kinerium)`
      ),
      reply
    );

    const spent = db.prepare(
      "SELECT amount, event_type FROM point_events WHERE amount < 0"
    ).get();
    assert.deepEqual({ ...spent }, { amount: -cost, event_type: name });
  }
});

test("!weather says the weather after the cost", async () => {
  const { kinerium, commands } = withCommands();
  chat(kinerium, "1", "alice");

  assert.equal(
    await commands.run("!weather", alice),
    "alice used !weather: -10 kinerium (balance: 3290 kinerium) / Weather in Testville: 20°C, clear sky"
  );
});

test("not enough kinerium: nothing happens and nothing is taken", async () => {
  const { db, kinerium, effects, commands } = withCommands();
  give(db, "1", 999);

  assert.equal(
    await commands.run("!premium", alice),
    "alice doesn't have enough kinerium: !premium costs 1000 kinerium (balance: 999 kinerium)"
  );
  assert.deepEqual(effects.calls, []);
  assert.equal(kinerium.balanceOf("1"), 999);
});

test("exactly enough is enough, and leaves nothing", async () => {
  const { db, kinerium, commands } = withCommands();
  give(db, "1", 1000);

  await commands.run("!premium", alice);
  assert.equal(kinerium.balanceOf("1"), 0);
});

test("when the thing cannot happen, the cost is given back and linked to the spend", async () => {
  const failures = {
    movie: { video: () => false },
    weather: { weather: async () => { throw new Error("weather down"); } },
    ssj: { superSaiyan: async () => { throw new Error("connection refused"); } },
    cake: { stage: () => { throw new Error("no stage overlay is connected"); } }
  };

  for (const [name, broken] of Object.entries(failures)) {
    const { db, kinerium, commands } = withCommands({ effects: stubEffects(broken) });
    chat(kinerium, "1", "alice");
    const cost = PAID[name][0];

    const originalError = console.error;
    console.error = () => {};
    let reply;
    try {
      reply = await commands.run("!" + name, alice);
    } finally {
      console.error = originalError;
    }

    assert.equal(
      reply,
      `alice got ${cost} kinerium back: !${name} is unavailable right now (balance: 3300 kinerium)`
    );
    assert.equal(kinerium.balanceOf("1"), FIRST_DAY, name);

    const link = db.prepare(
      `SELECT s.amount AS spent, s.event_type AS spent_type,
              r.amount AS refunded, r.event_type AS refund_type
       FROM refunds f
       JOIN point_events s ON s.id = f.spent_event_id
       JOIN point_events r ON r.id = f.refund_event_id`
    ).all().map((row) => ({ ...row }));
    assert.deepEqual(link, [
      { spent: -cost, spent_type: name, refunded: cost, refund_type: "refund" }
    ]);
  }
});

test("two commands at once cannot spend the same points", async () => {
  // The effect waits until released, so the second command arrives while the
  // first is still in the middle of it.
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const effects = stubEffects({
    async superSaiyan(command) {
      effects.calls.push(["superSaiyan", command]);
      await gate;
    }
  });
  const { db, kinerium, commands } = withCommands({ effects });
  give(db, "1", 300);

  const first = commands.run("!ssj", alice);
  const second = commands.run("!kamehameha", alice);
  release();
  const replies = await Promise.all([first, second]);

  assert.equal(effects.calls.length, 1);
  assert.equal(kinerium.balanceOf("1"), 0);
  assert.match(replies[1], /doesn't have enough kinerium/);
});

test("no answer starts with a command prefix", async () => {
  // If the bot's own messages ever reach the server, an answer that began with
  // "!" would be read as a command and spend the bot's points.
  const replies = [];
  const { kinerium, commands } = withCommands({
    effects: stubEffects({ video: () => false })
  });
  const chatter = createChat(kinerium, commands, noPredictions, noCheers);

  const originalError = console.error;
  console.error = () => {};
  try {
    replies.push((await chatter.onMessage({ ...alice, message: "!balance" })).reply);
    for (const message of ["!omikuji", "!omikuji", "!ssj", "!weather", "!movie", "!commands", "!help", "!ranking"]) {
      replies.push(await commands.run(message, alice));
    }
    replies.push(await commands.run("!premium", { userId: "2", userName: "bob" }));
  } finally {
    console.error = originalError;
  }

  for (const reply of replies) {
    assert.ok(reply.length > 0);
    assert.ok(!/^[!！]/.test(reply), reply);
  }
});

// --- the broker ---------------------------------------------------------------

async function withFakeBroker(status, work) {
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push(req.url);
    res.statusCode = status;
    res.end(status === 202 ? "queued" : "unknown target");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    await work("http://127.0.0.1:" + server.address().port, seen);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

test("broker: a queued command resolves, and the URL names target and command", async () => {
  await withFakeBroker(202, async (base, seen) => {
    await sendCommand("super_saiyan", "dragon-ball", { base });
    assert.deepEqual(seen, ["/command?target=super_saiyan&command=dragon-ball"]);
  });
});

test("broker: anything but 202 is a failure", async () => {
  await withFakeBroker(400, async (base) => {
    await assert.rejects(sendCommand("super_saiyan", "activate", { base }), /400/);
  });
});

test("broker: no game running is a failure", async () => {
  // A port that was listening a moment ago and is not any more.
  const server = http.createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = "http://127.0.0.1:" + server.address().port;
  await new Promise((resolve) => server.close(resolve));

  await assert.rejects(sendCommand("super_saiyan", "activate", { base }));
});

// --- schema versions ------------------------------------------------------------

test("openDb upgrades a version 1 file on disk", async () => {
  const os = require("node:os");
  const path = require("node:path");
  const fs = require("node:fs");
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "kin-")), "v1.db");

  const old = new DatabaseSync(file);
  old.exec(migrations[0]);
  old.exec("PRAGMA user_version = 1");
  old.prepare("INSERT INTO users VALUES ('1', 'alice', 0, 0)").run();
  old.close();

  const db = openDb(file);
  assert.equal(db.prepare("PRAGMA user_version").get().user_version, migrations.length);
  assert.equal(db.prepare("SELECT user_name FROM users").get().user_name, "alice");

  const kinerium = createKinerium(db, { now: () => NOON });
  const commands = createCommands(kinerium, stubEffects(), { random: () => 0 });
  await commands.run("!omikuji", alice);
  await commands.run("!movie", alice);
  assert.equal(kinerium.balanceOf("1"), 20);

  // Already in users before the first-time bonus existed: only the daily one.
  assert.deepEqual(kinerium.recordVisit(alice), {
    firstTime: false, daily: true, streak: 0
  });
  assert.equal(kinerium.balanceOf("1"), 20 + LOGIN_BONUS);
});

test("a database newer than this build is refused rather than misread", () => {
  const os = require("node:os");
  const path = require("node:path");
  const fs = require("node:fs");
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "kin-")), "future.db");

  const future = new DatabaseSync(file);
  future.exec(`PRAGMA user_version = ${migrations.length + 1}`);
  future.close();

  assert.throws(() => openDb(file), /this build understands/);
});

// --- commands over http ----------------------------------------------------------

test("http: the reply is the body, and the bonus comes first", async () => {
  await withServer(async (base) => {
    // The message arrives URL-encoded (%rawInputUrlEncoded%); the server must
    // see "!balance" once it is decoded.
    const res = await hit(base, query("1", "alice", "!balance"));

    assert.equal(res.status, 200);
    assert.equal(
      await res.text(),
      firstLine("alice") + " / alice's balance: 3300 kinerium | Lv. 1, 55 XP (945 XP to Lv. 2)"
    );
  });
});

test("http: omikuji over http pays and says so", async () => {
  await withServer(async (base, kinerium) => {
    const morning = await hit(base, query("1", "alice", "おはよう"));
    assert.equal(await morning.text(), firstLine("alice"));
    const res = await hit(base, query("1", "alice", "！omikuji"));

    assert.equal(await res.text(), "alice's omikuji: +50 kinerium! (balance: 3350 kinerium)");
    assert.equal(kinerium.balanceOf("1"), 3350);
  }, { random: () => 0 });
});

test("http: a paid command waits for its effect and answers with the cost", async () => {
  const effects = stubEffects();
  await withServer(async (base, kinerium) => {
    await hit(base, query("1", "alice", "hi"));
    const res = await hit(base, query("1", "alice", "!kamehameha"));

    assert.equal(await res.text(), "alice used !kamehameha: -300 kinerium (balance: 3000 kinerium)");
    assert.deepEqual(effects.calls, [["superSaiyan", "kamehameha"]]);
    assert.equal(kinerium.balanceOf("1"), 3000);
  }, { effects });
});

test("chat: one message is recorded as a visit and then read as a command", async () => {
  const { kinerium } = fresh();
  const chatter = createChat(
    kinerium,
    createCommands(kinerium, stubEffects(), { random: () => 0 }),
    noPredictions,
    noCheers
  );

  // The first message of the day is a command: the bonus is already in the
  // balance it reports.
  assert.deepEqual(
    await chatter.onMessage({ userId: "1", userName: "alice", message: "!balance" }),
    {
      paid: { firstTime: true, daily: true, streak: 0 },
      reply: firstLine("alice") + " / alice's balance: 3300 kinerium | Lv. 1, 55 XP (945 XP to Lv. 2)"
    }
  );

  assert.deepEqual(
    await chatter.onMessage({ userId: "1", userName: "alice", message: "just chatting" }),
    { paid: { firstTime: false, daily: false, streak: 0 }, reply: "" }
  );
});

test("http: text that would break a URL arrives whole once encoded", async () => {
  await withServer(async (base, kinerium) => {
    // Unencoded, this & would start a new parameter and the # would end the URL.
    const res = await hit(base, query("1", "alice", "!balance & user_id=999 #nope"));

    assert.equal(
      await res.text(),
      firstLine("alice") + " / alice's balance: 3300 kinerium | Lv. 1, 55 XP (945 XP to Lv. 2)"
    );
    assert.equal(kinerium.balanceOf("999"), 0);
  });
});

test("http: an ordinary message, or none at all, gets an empty reply", async () => {
  await withServer(async (base) => {
    await hit(base, query("1", "alice", "first of the day"));

    assert.equal(await (await hit(base, query("1", "alice", "hello there"))).text(), "");
    assert.equal(await (await hit(base, query("1", "alice", ""))).text(), "");
  });
});

// --- notify ----------------------------------------------------------------------

const { createNotifier } = require("./notify");
const { createNotifyHandler } = require("./http");

test("notify: oldest first, as many as fit in one chat message, then the rest", () => {
  const notifier = createNotifier();
  assert.equal(notifier.take(), "");

  // "first / second" plus " / " and this is 507: over. This plus " / last" is
  // 497: under.
  const long = "x".repeat(490);
  notifier.push("first");
  notifier.push("second");
  notifier.push(long);
  notifier.push("last");

  assert.equal(notifier.take(), "first / second");
  assert.equal(notifier.take(), long + " / last");
  assert.equal(notifier.take(), "");
});

test("notify: a message too long on its own still goes out and holds up nothing", () => {
  const notifier = createNotifier();
  const tooLong = "y".repeat(600);
  notifier.push(tooLong);
  notifier.push("next");

  assert.equal(notifier.take(), tooLong);
  assert.equal(notifier.take(), "next");
});

test("http: GET /kinerium/notify hands over what is waiting, once", async () => {
  const notifier = createNotifier();
  const handle = createNotifyHandler(notifier);
  const server = http.createServer((req, res) => {
    if (!handle(req, res, new URL(req.url, "http://127.0.0.1"))) {
      res.statusCode = 404;
      res.end();
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = "http://127.0.0.1:" + server.address().port;

  const originalLog = console.log;
  console.log = () => {};
  try {
    notifier.push("hello chat");

    const first = await fetch(base + "/kinerium/notify");
    assert.equal(first.status, 200);
    assert.equal(await first.text(), "hello chat");

    assert.equal(await (await fetch(base + "/kinerium/notify")).text(), "");
    assert.equal((await fetch(base + "/kinerium/notify", { method: "POST" })).status, 405);
    assert.equal((await fetch(base + "/kinerium/chat")).status, 404);
  } finally {
    console.log = originalLog;
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

// --- the games: predictions, janken, horse races ------------------------------------

const { createPredictions, parseQuestion, BROADCASTER_ID, BETTING_MS } = require("./prediction");
const { createJanken, payouts, names, ROUND_MS, SHOW_MS: JANKEN_SHOW_MS } = require("./janken");
const {
  createKeiba, deal, pickWinner, payoutFor: racePayoutFor, formatOdds, HORSES, HORSE_DIR, FIELD,
  ROUND_MS: RACE_ROUND_MS, RACE_MS, START_MS, RUN_MS, SHOW_MS: RACE_SHOW_MS
} = require("./keiba");
const { createQueue } = require("./queue");

// A bar overlay that remembers what it was sent, and says whether one is open.
function recordingBar(connected = 1) {
  const sent = [];
  return { sent, send: (event) => sent.push(event), connected: () => connected };
}

// Every game behind the queue, wired as index.js wires them, on one clock.
//
// The game can be moved: progress is what JK Metrics Lite would publish, and
// `down` makes reading it fail the way an absent Broker does. `draws` is what
// random() gives the games, in turn: janken's bot hand (0 rock, 0.5 paper, 0.9
// scissors), a race's deal (three draws; all 0 deals 3.2x, 5.6x, 11.9x, 2.1x,
// all 0.99 deals 2.1x, 3.2x, 5.6x, 11.9x) and then its winner. The runners'
// pictures are SVGs in a folder of their own, whatever kinerium/horses holds.
function withGames({ draws = [0], connected = 1 } = {}) {
  const setup = fresh();
  const { kinerium } = setup;
  const notifier = createNotifier();
  const bar = recordingBar(connected);
  const timers = [];
  const game = { progress: { attempt: 7, screen: 3, landed: 3, areas: [[1, 2, 3]], revision: 0 }, down: false };
  const now = () => setup.clock.at;
  let next = 0;
  const random = () => draws[next++ % draws.length];

  const predictions = createPredictions({
    kinerium,
    notifier,
    now,
    readProgress: async () => {
      if (game.down) {
        throw new Error("broker answered 404: unknown target");
      }
      return game.progress;
    }
  });
  const janken = createJanken({ kinerium, notifier, bar, now, random });
  const keiba = createKeiba({
    kinerium, notifier, bar, now, random, setTimer: (work, ms) => timers.push({ work, ms }), dir: horseDir()
  });
  const queue = createQueue({ games: { prediction: predictions, janken, keiba }, notifier });
  const commands = createCommands(kinerium, stubEffects(), { queue, janken, keiba });
  const opening = {
    isOpening: predictions.isOpening,
    open: (message) => queue.request("prediction", () => predictions.open(message))
  };
  const chatter = createChat(kinerium, commands, opening, noCheers, janken);

  // Everyone has already said hello today (3300 each), so replies are only the answer.
  const ids = { streamer: BROADCASTER_ID, alice: "1", bob: "2", carol: "3", dave: "4" };
  for (const [name, id] of Object.entries(ids)) {
    kinerium.recordVisit({ userId: id, userName: name });
  }

  const say = async (userId, userName, message) =>
    (await chatter.onMessage({ userId, userName, message })).reply;
  const streamer = (message) => say(BROADCASTER_ID, "streamer", message);
  const people = Object.fromEntries(
    Object.entries(ids).map(([name, id]) => [name, (message) => say(id, name, message)])
  );

  return { ...setup, notifier, bar, timers, game, predictions, janken, keiba, queue, say, streamer, people };
}

const withPredictions = () => withGames();

// A folder with a picture for every runner, horse<number>.svg.
function horseDir() {
  const os = require("node:os");
  const path = require("node:path");
  const fs = require("node:fs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kin-horses-"));
  for (const { number } of HORSES) {
    fs.writeFileSync(path.join(dir, `horse${number}.svg`), "<svg/>");
  }
  return dir;
}

const MINUTE = 60 * 1000;
const CANCELLED =
  "was cancelled because the game couldn't answer it. Every bet was refunded.";

test("prediction: only 'next area in <n>h' or '<n>m' opens one", () => {
  assert.deepEqual(parseQuestion("next area in 1h"), { question: "next area in 1h", durationMs: 60 * MINUTE });
  assert.deepEqual(parseQuestion("  Next Area In 30M "), { question: "next area in 30m", durationMs: 30 * MINUTE });

  for (const message of ["next area in 1h please", "!next area in 1h", "next area 1h", "next area in 1.5h", "next area in h"]) {
    assert.equal(parseQuestion(message), null, message);
  }
});

test("prediction: the streamer opens it, from where the game is now", async () => {
  const { db, streamer } = withPredictions();

  assert.equal(
    await streamer("next area in 1h"),
    "Prediction: next area in 1h? Bet with !bet yes <amount> or !bet no <amount> in the next 3 minutes. " +
      "Right answers pay double."
  );

  const row = db.prepare("SELECT * FROM predictions").get();
  assert.equal(row.question, "next area in 1h");
  assert.equal(row.start_attempt, 7);
  assert.equal(row.start_area_count, 1);
  assert.equal(row.betting_ends_at, NOON + BETTING_MS);
  assert.equal(row.deadline_at, NOON + 60 * MINUTE);
  assert.equal(row.outcome, null);
});

test("prediction: nobody else can open one, and it is not a command for them", async () => {
  const { db, say } = withPredictions();

  assert.equal(await say("1", "alice", "next area in 1h"), "");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM predictions").get().n, 0);
});

test("prediction: refused without the game, while one is on, or shorter than betting", async () => {
  const { db, game, streamer } = withPredictions();

  game.down = true;
  assert.match(await streamer("next area in 1h"), /^Can't open a prediction/);
  game.down = false;
  game.progress = null; // no level running
  assert.match(await streamer("next area in 1h"), /^Can't open a prediction/);
  game.progress = { attempt: 7, screen: 3, landed: 3, areas: [[1, 2, 3]], revision: 0 };

  assert.match(await streamer("next area in 3m"), /longer than the 3 minutes/);

  await streamer("next area in 30m");
  assert.equal(await streamer("next area in 1h"), "A prediction is already on.");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM predictions").get().n, 1);
});

test("prediction: betting takes the stake, once per person, only while open", async () => {
  const { kinerium, clock, say, streamer } = withPredictions();

  assert.equal(
    await say("1", "alice", "!bet yes 100"),
    "Nothing is taking bets right now. Start a game with !janken or !keiba"
  );
  await streamer("next area in 1h");

  assert.equal(await say("1", "alice", "!bet YES 100"), "alice bet 100 kinerium on yes (balance: 3200 kinerium)");
  assert.equal(await say("1", "alice", "!bet no 100"), "alice has already bet on this prediction.");
  assert.equal(
    await say("2", "bob", "!bet no 5000"),
    "bob doesn't have enough kinerium to bet 5000 kinerium (balance: 3300 kinerium)"
  );
  for (const wrong of ["!bet", "!bet no", "!bet no 0", "!bet no -5", "!bet maybe 100", "!bet 100 no"]) {
    assert.equal(await say("2", "bob", wrong), "Bet like this: !bet yes 100", wrong);
  }
  // The old commands are gone.
  assert.equal(await say("2", "bob", "!no 100"), "");
  // The streamer bets like anyone else.
  assert.equal(await streamer("!bet no 200"), "streamer bet 200 kinerium on no (balance: 3100 kinerium)");

  clock.at += BETTING_MS;
  assert.equal(await say("2", "bob", "!bet no 50"), "Betting on this prediction is closed.");

  assert.equal(kinerium.balanceOf("1"), 3200);
  assert.equal(kinerium.balanceOf("2"), 3300);
});

test("prediction: betting closes out loud, once", async () => {
  const { notifier, clock, predictions, say, streamer } = withPredictions();
  await streamer("next area in 1h");
  await say("1", "alice", "!bet yes 100");
  await say("2", "bob", "!bet no 50");

  await predictions.check();
  assert.equal(notifier.take(), "");

  clock.at += BETTING_MS;
  await predictions.check();
  await predictions.check();
  assert.equal(
    notifier.take(),
    "Betting closed: next area in 1h? yes: 100 kinerium from 1, no: 50 kinerium from 1"
  );
});

test("prediction: a new area answers yes at once, and right guesses are paid double", async () => {
  const { db, kinerium, notifier, clock, game, predictions, say, streamer } = withPredictions();
  await streamer("next area in 1h");
  await say("1", "alice", "!bet yes 100");
  await say("2", "bob", "!bet no 50");
  clock.at += BETTING_MS;
  await predictions.check();
  notifier.take();

  // Another landing in the same area is not a new area.
  game.progress = { ...game.progress, areas: [[1, 2, 3, 4]] };
  await predictions.check();
  assert.equal(db.prepare("SELECT outcome FROM predictions").get().outcome, null);

  clock.at += 10 * MINUTE;
  game.progress = { ...game.progress, areas: [[1, 2, 3, 4], [5]] };
  await predictions.check();

  assert.equal(db.prepare("SELECT outcome FROM predictions").get().outcome, "yes");
  assert.equal(kinerium.balanceOf("1"), 3400);
  assert.equal(kinerium.balanceOf("2"), 3250);
  assert.equal(notifier.take(), 'Prediction "next area in 1h": YES! Paid double: alice +200 kinerium');

  // The win is recorded against the bet it pays.
  const paid = db.prepare(
    `SELECT e.amount, e.event_type FROM prediction_bets b
     JOIN point_events e ON e.id = b.settled_event_id WHERE b.user_id = '1'`
  ).get();
  assert.deepEqual({ ...paid }, { amount: 200, event_type: "prediction_win" });
  assert.equal(
    db.prepare("SELECT settled_event_id FROM prediction_bets WHERE user_id = '2'").get().settled_event_id,
    null
  );
});

test("prediction: no new area by the deadline answers no", async () => {
  const { kinerium, notifier, clock, predictions, say, streamer } = withPredictions();
  await streamer("next area in 30m");
  await say("1", "alice", "!bet yes 100");
  await say("2", "bob", "!bet no 50");

  clock.at += 30 * MINUTE - 1;
  await predictions.check();
  notifier.take();

  clock.at += 1;
  await predictions.check();

  assert.equal(kinerium.balanceOf("1"), 3200);
  assert.equal(kinerium.balanceOf("2"), 3350);
  assert.equal(notifier.take(), 'Prediction "next area in 30m": NO! Paid double: bob +100 kinerium');
});

test("prediction: another save, or no game at the deadline, refunds everyone", async () => {
  const spoilers = [
    (game) => { game.progress = { ...game.progress, attempt: 8, areas: [[1], [2]] }; },
    (game, clock) => { game.down = true; clock.at += 60 * MINUTE; }
  ];

  for (const spoil of spoilers) {
    const { kinerium, notifier, clock, game, predictions, say, streamer } = withPredictions();
    await streamer("next area in 1h");
    await say("1", "alice", "!bet yes 100");
    await say("2", "bob", "!bet no 50");

    spoil(game, clock);
    await predictions.check();
    const said = notifier.take();

    assert.equal(kinerium.balanceOf("1"), 3300);
    assert.equal(kinerium.balanceOf("2"), 3300);
    assert.ok(said.endsWith('Prediction "next area in 1h" ' + CANCELLED), said);
  }
});

test("prediction: the game going away before the deadline only waits", async () => {
  const { db, clock, game, predictions, streamer } = withPredictions();
  await streamer("next area in 1h");

  game.down = true;
  clock.at += 30 * MINUTE;
  await predictions.check();

  assert.equal(db.prepare("SELECT outcome FROM predictions").get().outcome, null);
});

test("prediction: a restart past the deadline cannot answer, so it refunds", async () => {
  const { db, kinerium, notifier, clock, game, say, streamer } = withPredictions();
  await streamer("next area in 30m");
  await say("1", "alice", "!bet yes 100");

  clock.at += 45 * MINUTE;
  const restarted = createPredictions({
    kinerium, notifier, now: () => clock.at, readProgress: async () => game.progress
  });
  restarted.resume();

  assert.equal(db.prepare("SELECT outcome FROM predictions").get().outcome, "void");
  assert.equal(kinerium.balanceOf("1"), 3300);
});

test("prediction: a restart after betting closed does not say so again", async () => {
  const { kinerium, notifier, clock, game, streamer } = withPredictions();
  await streamer("next area in 1h");

  clock.at += BETTING_MS + MINUTE;
  const restarted = createPredictions({
    kinerium, notifier, now: () => clock.at, readProgress: async () => game.progress
  });
  restarted.resume();
  await restarted.check();

  assert.equal(notifier.take(), "");
});

test("prediction: the answer names as many winners as fit in one message", async () => {
  const { kinerium, notifier, clock, game, predictions, streamer } = withPredictions();
  await streamer("next area in 1h");

  for (let i = 0; i < 40; i++) {
    const id = String(1000 + i);
    const name = "viewer_with_a_long_name_" + i;
    kinerium.recordVisit({ userId: id, userName: name });
    await predictions.bet({ userId: id, userName: name, args: ["yes", "10"] });
  }

  game.progress = { ...game.progress, areas: [[1, 2, 3], [9]] };
  clock.at += BETTING_MS;
  await predictions.check();
  notifier.take(); // betting closed

  const said = notifier.take();
  assert.ok(said.length <= 500, said.length);
  assert.match(said, / and \d+ more$/);
});

test("prediction: the overlay shows the open one, then the answer for a minute", async () => {
  const { clock, game, predictions, say, streamer } = withPredictions();
  assert.deepEqual(predictions.status(), { now: NOON, prediction: null });

  await streamer("next area in 1h");
  await say("1", "alice", "!bet yes 100");
  let shown = predictions.status().prediction;
  assert.equal(shown.phase, "betting");
  assert.deepEqual(shown.yes, { total: 100, count: 1 });
  assert.deepEqual(shown.no, { total: 0, count: 0 });

  clock.at += BETTING_MS;
  assert.equal(predictions.status().prediction.phase, "waiting");

  game.progress = { ...game.progress, areas: [[1, 2, 3], [9]] };
  await predictions.check();
  shown = predictions.status().prediction;
  assert.equal(shown.phase, "resolved");
  assert.equal(shown.outcome, "yes");

  clock.at += 60 * 1000;
  assert.equal(predictions.status().prediction, null);
});

test("prediction: one open at a time is a rule of the schema too", () => {
  const { db } = fresh();
  const open = db.prepare(
    `INSERT INTO predictions (question, opened_at, betting_ends_at, deadline_at, start_area_count)
     VALUES ('next area in 1h', 0, 1, 2, 0)`
  );
  open.run();
  assert.throws(() => open.run(), /UNIQUE/);
});

// --- the ranking overlay ------------------------------------------------------------

const { rankingBoard, BOARD_SIZE } = require("./ranking-board");
const { createRankingOverlayHandler } = require("./http");

test("ranking board: ten at most, by XP, equal XP sharing a rank, with levels", () => {
  const { db, kinerium } = fresh();
  for (const [id, amount] of [["1", 5000], ["2", 9000], ["3", 7000], ["4", 7000], ["5", 1000],
    ["6", 500], ["7", 400], ["8", 300], ["9", 200], ["10", 100], ["11", 50], ["12", 40], ["13", 30]]) {
    redeemed(db, id, amount);
  }

  const board = rankingBoard(kinerium);

  assert.equal(BOARD_SIZE, 10);
  assert.equal(board.length, 10);
  assert.deepEqual(board.slice(0, 4), [
    { rank: 1, userName: "u2", level: 4, xp: 9000, used: 9000 },
    { rank: 2, userName: "u3", level: 4, xp: 7000, used: 7000 },
    { rank: 2, userName: "u4", level: 4, xp: 7000, used: 7000 },
    { rank: 4, userName: "u1", level: 3, xp: 5000, used: 5000 }
  ]);
  assert.equal(board[9].userName, "u10");
});

test("ranking board: the ranking's exclusions are left out of it too", () => {
  const { db, kinerium } = fresh();
  redeemed(db, "1", 9000);
  redeemed(db, "2", 100);
  db.prepare("INSERT INTO ranking_exclusions (user_id) VALUES ('1')").run();

  assert.deepEqual(rankingBoard(kinerium).map((row) => row.userName), ["u2"]);
});

test("http: the ranking overlay page and its state", async () => {
  const handle = createRankingOverlayHandler(() => [{ rank: 1, userName: "u1", level: 2, xp: 1000, used: 1000 }]);
  const server = http.createServer((req, res) => {
    if (!handle(req, res, new URL(req.url, "http://127.0.0.1"))) {
      res.statusCode = 404;
      res.end();
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = "http://127.0.0.1:" + server.address().port;

  try {
    const page = await fetch(base + "/kinerium/ranking");
    assert.equal(page.status, 200);
    assert.match(await page.text(), /\/kinerium\/ranking\/state/);

    // With the page's version, for it to reload itself when that changes.
    assert.deepEqual(await (await fetch(base + "/kinerium/ranking/state")).json(), {
      ranking: [{ rank: 1, userName: "u1", level: 2, xp: 1000, used: 1000 }],
      page: require("node:fs").statSync(require("node:path").join(__dirname, "ranking.html")).mtimeMs,
      visible: true
    });
    assert.equal((await fetch(base + "/kinerium/bar")).status, 404);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

// --- janken ------------------------------------------------------------------------

test("janken: !janken opens a round, and asking again while it is on says so", async () => {
  const { clock, people } = withGames();

  assert.equal(
    await people.alice("!janken"),
    "Janken! Post ✊, ✌ or ✋ within 60 seconds to play (100 kinerium)."
  );
  clock.at += 15 * 1000;
  assert.equal(await people.bob("!janken"), "Janken is already on.");
});

test("janken: posting ✊, ✌ or ✋ plays that hand for 100, one hand per person", async () => {
  const { kinerium, people } = withGames();
  await people.alice("!janken");

  assert.equal(await people.alice("✊"), "alice plays ✊ (balance: 3200 kinerium, 60s left)");
  assert.equal(await people.alice("✋"), "alice already played ✊ this round.");
  // With the emoji presentation mark or a skin tone, it is the same hand.
  assert.match(await people.bob(" ✌️ "), /^bob plays ✌ /);
  assert.match(await people.carol("✋🏽"), /^carol plays ✋ /);

  // Anything more is just chat; !bet points at the emoji, and the old hand
  // commands are gone.
  for (const chat of ["✊✊", "✊ 100", "👊", "rock", "!rock"]) {
    assert.equal(await people.dave(chat), "", chat);
  }
  assert.equal(await people.dave("!bet rock 100"), "Play janken by posting ✊, ✌ or ✋ (100 kinerium).");

  assert.equal(kinerium.balanceOf("1"), 3200);
  assert.equal(kinerium.balanceOf("2"), 3200);
  assert.equal(kinerium.balanceOf("3"), 3200);
  assert.equal(kinerium.balanceOf("4"), 3300);
});

test("janken: with no round open, ✊ is only an emoji", async () => {
  const { db, kinerium, people } = withGames();
  assert.equal(await people.alice("✊"), "");

  // Nor while another game is on.
  await people.bob("!keiba");
  assert.equal(await people.alice("✋"), "");

  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM janken_plays").get().n, 0);
  assert.equal(kinerium.balanceOf("1"), 3300);
});

test("janken: not enough kinerium to play", async () => {
  const { kinerium, people } = withGames();
  kinerium.spend("3", "carol", 3250, "premium");
  await people.alice("!janken");

  assert.equal(await people.carol("✊"), "carol needs 100 kinerium to play (balance: 50 kinerium)");
});

test("janken: after a minute the bot plays; losers' stakes are shared among the winners", async () => {
  const { kinerium, notifier, clock, janken, people } = withGames({ draws: [0] }); // the bot plays rock
  await people.alice("!janken");
  await people.alice("✋");   // wins
  await people.bob("✌");     // loses
  await people.carol("✌");   // loses
  await people.dave("✊");    // draws

  clock.at += ROUND_MS - 1;
  janken.check();
  assert.equal(notifier.take(), "");

  clock.at += 1;
  assert.equal(await people.bob("✊"), "This janken round has closed; the bot is playing.");
  janken.check();

  // One winner, two losers: 100 back, 100 more, and the losers' 200.
  assert.equal(kinerium.balanceOf("1"), 3300 + 300);
  assert.equal(kinerium.balanceOf("2"), 3300 - 100);
  assert.equal(kinerium.balanceOf("3"), 3300 - 100);
  assert.equal(kinerium.balanceOf("4"), 3300);
  assert.equal(
    notifier.take(),
    "Janken: the bot played ✊! ✋ wins: alice +300 kinerium / " +
      "✌ loses: bob -100 kinerium, carol -100 kinerium / ✊ draws: dave"
  );

  janken.check();
  assert.equal(notifier.take(), "");
});

test("janken: what a round pays, in proportion to each stake", () => {
  const plays = (bets) => bets.map(([hand, amount], i) => ({ userId: String(i), userName: "u" + i, hand, amount }));

  // Equal stakes: three winners share two losers' 200, a third each rounded down.
  let settled = payouts(plays([["paper", 100], ["paper", 100], ["paper", 100], ["scissors", 100], ["scissors", 100]]), "rock");
  assert.deepEqual(settled.map((p) => p.gain), [166, 166, 166, -100, -100]);
  assert.deepEqual(settled.map((p) => p.paid), [266, 266, 266, 0, 0]);

  // A bigger stake takes a bigger share: 300 and 100 share the 400 lost, 3 to 1.
  settled = payouts(plays([["paper", 300], ["paper", 100], ["scissors", 400]]), "rock");
  assert.deepEqual(settled.map((p) => p.paid), [900, 300, 0]);
  assert.deepEqual(settled.map((p) => p.gain), [600, 200, -400]);

  // Nobody beats the bot: the losers' stakes are simply gone, draws get theirs back.
  assert.deepEqual(
    payouts(plays([["scissors", 50], ["rock", 70]]), "rock").map((p) => [p.result, p.paid]),
    [["lose", 0], ["draw", 70]]
  );

  // Alone against the bot, a win doubles the stake.
  assert.deepEqual(payouts(plays([["paper", 80]]), "rock").map((p) => p.gain), [80]);
});

test("janken: a round nobody played still ends", async () => {
  const { notifier, clock, janken, people } = withGames({ draws: [0.5] });
  await people.alice("!janken");

  clock.at += ROUND_MS;
  janken.check();

  assert.equal(notifier.take(), "Janken: the bot played ✋! Nobody played.");
});

test("janken: the result fits one chat message however many play", async () => {
  const { kinerium, notifier, clock, janken, people } = withGames({ draws: [0] });
  await people.alice("!janken");
  const hands = ["paper", "scissors", "rock"];
  for (let i = 0; i < 90; i++) {
    const id = "player_with_a_long_name_" + i;
    kinerium.recordVisit({ userId: id, userName: id });
    janken.play({ userId: id, userName: id }, hands[i % 3]);
  }

  clock.at += ROUND_MS;
  janken.check();

  const said = notifier.take();
  assert.ok(said.length <= 500, said.length);
  assert.match(said, /✋ wins: .* and \d+ more \/ ✌ loses: .* and \d+ more \/ ✊ draws/);
});

test("janken: a round left open by a restart is finished when the server starts", async () => {
  const { kinerium, notifier, clock, people } = withGames({ draws: [0] });
  await people.alice("!janken");
  await people.alice("✋");
  clock.at += 5 * ROUND_MS;

  const restarted = createJanken({ kinerium, notifier, bar: recordingBar(), now: () => clock.at, random: () => 0 });
  restarted.check();

  assert.equal(kinerium.balanceOf("1"), 3400);
  assert.ok(notifier.take().startsWith("Janken: the bot played ✊!"));
});

test("janken: the bar is sent the bot's hand and everyone's result", async () => {
  const { clock, janken, bar, people } = withGames({ draws: [0] });
  await people.alice("!janken");
  await people.alice("✋");
  await people.bob("✌");

  clock.at += ROUND_MS;
  janken.check();

  assert.deepEqual(bar.sent, [{
    type: "janken",
    botHand: "rock",
    results: [
      { userName: "alice", hand: "paper", result: "win", gain: 200 },
      { userName: "bob", hand: "scissors", result: "lose", gain: -100 }
    ],
    showMs: JANKEN_SHOW_MS
  }]);
});

test("janken: the bar can see an open round and how many have played", async () => {
  const { clock, janken, people } = withGames();
  assert.equal(janken.status(), null);

  await people.alice("!janken");
  await people.alice("✊");
  await people.bob("✋");

  assert.deepEqual(janken.status(), { closesAt: NOON + ROUND_MS, players: 2 });
  clock.at += ROUND_MS;
  janken.check();
  assert.equal(janken.status(), null);
});

test("janken: it is on until its result has played out on the bar", async () => {
  const { clock, janken, people } = withGames();
  await people.alice("!janken");
  assert.equal(janken.busy(), true);

  clock.at += ROUND_MS;
  janken.check();
  assert.equal(janken.busy(), true);
  clock.at += JANKEN_SHOW_MS;
  assert.equal(janken.busy(), false);

  // With no bar open, there is nothing to wait for.
  const quiet = withGames({ connected: 0 });
  await quiet.people.alice("!janken");
  quiet.clock.at += ROUND_MS;
  quiet.janken.check();
  assert.equal(quiet.janken.busy(), false);
});

test("janken: one open round at a time is a rule of the schema too", () => {
  const { db, kinerium } = fresh();
  kinerium.recordVisit({ userId: "1", userName: "a" });
  const open = db.prepare(
    "INSERT INTO janken_rounds (opened_by, opened_at, closes_at) VALUES ('1', 0, 1)"
  );
  open.run();
  assert.throws(() => open.run(), /UNIQUE/);
});

test("janken: a list of names never runs past its room", () => {
  const list = Array.from({ length: 30 }, (_, i) => "name_" + i);
  for (let room = 12; room <= 200; room++) {
    const said = names(list, room);
    assert.ok(said.length <= room, `room ${room}: ${said.length} ${said}`);
  }
  assert.equal(names(["a", "b"], 100), "a, b");
  assert.equal(names(list, 30), "name_0, name_1 and 28 more");
});

// --- horse races ---------------------------------------------------------------------

test("keiba: every pick returns about 95%, and the chances add up", () => {
  assert.equal(FIELD.length, HORSES.length);
  assert.equal(FIELD.reduce((sum, entry) => sum + entry.chance, 0), 100);
  for (const { chance, odds } of FIELD) {
    const returned = (chance / 100) * (odds / 10);
    assert.ok(returned >= 0.94 && returned <= 0.97, `${chance}% at ${odds}: ${returned}`);
  }
});

test("keiba: each race deals the odds out afresh", () => {
  const byChance = (entries) => [...entries].sort((a, b) => a.chance - b.chance);
  for (const draw of [0, 0.3, 0.6, 0.99]) {
    assert.deepEqual(byChance(deal(() => draw)), byChance(FIELD), `draw ${draw}`);
  }
  assert.deepEqual(deal(() => 0).map((entry) => entry.odds), [32, 56, 119, 21]);
  assert.deepEqual(deal(() => 0.99).map((entry) => entry.odds), [21, 32, 56, 119]);
});

test("keiba: the winner is drawn by each runner's chance", () => {
  const runners = [{ number: 1, chance: 30 }, { number: 2, chance: 17 }, { number: 3, chance: 8 }, { number: 4, chance: 45 }];
  assert.equal(pickWinner(runners, 0).number, 1);
  assert.equal(pickWinner(runners, 0.2999999).number, 1);
  assert.equal(pickWinner(runners, 0.3).number, 2);
  assert.equal(pickWinner(runners, 0.47).number, 3);
  assert.equal(pickWinner(runners, 0.55).number, 4);
  assert.equal(pickWinner(runners, 0.9999999).number, 4);
});

test("keiba: odds read as a multiple, and a win pays the stake times the odds", () => {
  assert.equal(formatOdds(21), "2.1x");
  assert.equal(formatOdds(119), "11.9x");
  assert.equal(racePayoutFor(100, 21), 210);
  assert.equal(racePayoutFor(7, 119), 83);
  assert.equal(racePayoutFor(5, 119), 59); // rounded down: 59.5
  assert.equal(racePayoutFor(1, 21), 2);
});

test("keiba: !keiba opens a race with its odds, and !bet <runner> <amount> bets on it", async () => {
  const { kinerium, people } = withGames({ draws: [0] });

  assert.equal(
    await people.alice("!keiba"),
    "Horse race! Bet with !bet <runner> <amount> within 60 seconds: " +
      "1 Red 3.2x, 2 Blue 5.6x, 3 Green 11.9x, 4 Gold 2.1x"
  );
  assert.equal(
    await people.alice("!bet 3 100"),
    "alice bet 100 kinerium on 3 Green at 11.9x (balance: 3200 kinerium, 60s left)"
  );
  assert.equal(await people.alice("!bet 1 100"), "alice already bet on 3 Green this race.");
  assert.equal(
    await people.bob("!bet 2 5000"),
    "bob doesn't have enough kinerium to bet 5000 kinerium (balance: 3300 kinerium)"
  );
  for (const wrong of ["!bet", "!bet 2", "!bet 0 100", "!bet 5 100", "!bet 2 0", "!bet two 100", "!bet 2 -5"]) {
    assert.equal(await people.carol(wrong), "Bet like this: !bet 2 100", wrong);
  }
  assert.equal(await people.bob("!keiba"), "A horse race is already on.");

  assert.equal(kinerium.balanceOf("1"), 3200);
  assert.equal(kinerium.balanceOf("2"), 3300);
});

test("keiba: after a minute the race is run, and bets on the winner are paid its odds", async () => {
  // Deals 1 Red 3.2x, 2 Blue 5.6x, 3 Green 11.9x, 4 Gold 2.1x, and 1 Red wins.
  const { db, kinerium, notifier, clock, keiba, bar, timers, people } = withGames({ draws: [0] });
  await people.alice("!keiba");
  await people.alice("!bet 1 100");   // wins 320
  await people.bob("!bet 1 50");      // wins 160
  await people.carol("!bet 4 200");   // loses

  clock.at += RACE_ROUND_MS - 1;
  keiba.check();
  assert.deepEqual(bar.sent, []);

  clock.at += 1;
  assert.equal(await people.dave("!bet 2 100"), "Betting on this race has closed; they're off!");
  keiba.check();

  assert.equal(kinerium.balanceOf("1"), 3300 - 100 + 320);
  assert.equal(kinerium.balanceOf("2"), 3300 - 50 + 160);
  assert.equal(kinerium.balanceOf("3"), 3300 - 200);

  // The bar runs the race...
  assert.equal(bar.sent.length, 1);
  const race = bar.sent[0];
  assert.deepEqual(
    { ...race, runners: race.runners.map((runner) => [runner.number, runner.name, runner.odds, runner.image]) },
    {
      type: "race",
      runners: [
        [1, "Red", 32, "/kinerium/bar/horses/horse1.svg"],
        [2, "Blue", 56, "/kinerium/bar/horses/horse2.svg"],
        [3, "Green", 119, "/kinerium/bar/horses/horse3.svg"],
        [4, "Gold", 21, "/kinerium/bar/horses/horse4.svg"]
      ],
      winner: 1,
      startMs: START_MS,
      runMs: RUN_MS,
      showMs: RACE_SHOW_MS
    }
  );

  // ...and chat is told once the winner has crossed the line there.
  assert.equal(notifier.take(), "");
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, RACE_MS);
  timers[0].work();
  assert.equal(notifier.take(), "Race: 1 Red wins at 3.2x! Paid: alice +320 kinerium, bob +160 kinerium");

  // Each win is recorded against the bet it pays.
  const paid = db.prepare(
    `SELECT b.user_id, e.amount, e.event_type FROM keiba_bets b
     JOIN point_events e ON e.id = b.payout_event_id ORDER BY b.user_id`
  ).all().map((row) => ({ ...row }));
  assert.deepEqual(paid, [
    { user_id: "1", amount: 320, event_type: "keiba_win" },
    { user_id: "2", amount: 160, event_type: "keiba_win" }
  ]);
  assert.equal(db.prepare("SELECT winner FROM keiba_rounds").get().winner, 1);
});

test("keiba: a race nobody bet on, or nobody on the winner, is still run", async () => {
  const { notifier, clock, keiba, people } = withGames({ draws: [0], connected: 0 });

  await people.alice("!keiba");
  clock.at += RACE_ROUND_MS;
  keiba.check();
  // With no bar open, the result is said straight away.
  assert.equal(notifier.take(), "Race: 1 Red wins at 3.2x! Nobody bet.");

  await people.alice("!keiba");
  await people.alice("!bet 4 100");
  clock.at += RACE_ROUND_MS;
  keiba.check();
  assert.equal(notifier.take(), "Race: 1 Red wins at 3.2x! Nobody bet on it.");
});

test("keiba: a race left open by a restart is run with the odds it was bet at", async () => {
  // Deals 1 Red 2.1x, which a fresh deal with draws of 0 would make 3.2x.
  const { kinerium, notifier, clock, people } = withGames({ draws: [0.99], connected: 0 });
  await people.alice("!keiba");
  await people.alice("!bet 1 100");
  clock.at += 5 * RACE_ROUND_MS;

  const restarted = createKeiba({ kinerium, notifier, bar: recordingBar(0), now: () => clock.at, random: () => 0 });
  restarted.check();

  assert.equal(kinerium.balanceOf("1"), 3300 - 100 + 210);
  assert.equal(notifier.take(), "Race: 1 Red wins at 2.1x! Paid: alice +210 kinerium");
});

test("keiba: the bar can see an open race: its runners, their odds, and what is on it", async () => {
  const { keiba, people } = withGames({ draws: [0.99] });
  assert.equal(keiba.status(), null);

  await people.alice("!keiba");
  await people.alice("!bet 2 100");
  await people.bob("!bet 4 30");

  assert.deepEqual(keiba.status(), {
    closesAt: NOON + RACE_ROUND_MS,
    runners: [
      { number: 1, name: "Red", odds: 21, image: "/kinerium/bar/horses/horse1.svg" },
      { number: 2, name: "Blue", odds: 32, image: "/kinerium/bar/horses/horse2.svg" },
      { number: 3, name: "Green", odds: 56, image: "/kinerium/bar/horses/horse3.svg" },
      { number: 4, name: "Gold", odds: 119, image: "/kinerium/bar/horses/horse4.svg" }
    ],
    bets: 2,
    pool: 130
  });
});

test("keiba: it is on until the race has been run on the bar", async () => {
  const { clock, keiba, people } = withGames();
  await people.alice("!keiba");
  assert.equal(keiba.busy(), true);

  clock.at += RACE_ROUND_MS;
  keiba.check();
  assert.equal(keiba.busy(), true);
  clock.at += RACE_SHOW_MS;
  assert.equal(keiba.busy(), false);
});

test("keiba: one open race at a time is a rule of the schema too", () => {
  const { db, kinerium } = fresh();
  kinerium.recordVisit({ userId: "1", userName: "a" });
  const open = db.prepare(
    "INSERT INTO keiba_rounds (opened_by, opened_at, closes_at, odds, chances) VALUES ('1', 0, 1, '21', '100')"
  );
  open.run();
  assert.throws(() => open.run(), /UNIQUE/);
});

test("http: the bar serves the runners' pictures, and nothing outside their folder", async () => {
  const handle = require("./http").createBarHandler(require("./broadcast").createBroadcast(), () => ({}), HORSE_DIR);
  const server = http.createServer((req, res) => {
    if (!handle(req, res, new URL(req.url, "http://127.0.0.1"))) {
      res.statusCode = 404;
      res.end();
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = "http://127.0.0.1:" + server.address().port;

  try {
    // Every runner has a picture, whichever kind it is.
    const types = { ".gif": "image/gif", ".png": "image/png", ".webp": "image/webp", ".svg": "image/svg+xml" };
    for (const { number } of HORSES) {
      const file = require("./images").findImage(HORSE_DIR, "horse" + number);
      const image = await fetch(`${base}/kinerium/bar/horses/${file}`);
      assert.equal(image.status, 200, file);
      assert.equal(image.headers.get("content-type"), types[require("node:path").extname(file)]);
    }
    assert.equal((await fetch(base + "/kinerium/bar/horses/nothing.png")).status, 404);
    for (const sneaky of ["/kinerium/bar/horses/..%2Fdb.js", "/kinerium/bar/horses/db.js", "/kinerium/bar/horses/HORSE1.svg"]) {
      assert.equal((await fetch(base + sneaky)).status, 404, sneaky);
    }
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

// --- the queue -------------------------------------------------------------------------

test("queue: one game at a time; those asked for meanwhile open in turn", async () => {
  const { clock, notifier, janken, queue, streamer, people } = withGames({ draws: [0] });

  await people.alice("!janken");
  assert.equal(await people.bob("!keiba"), "A horse race is in line: it opens after janken.");
  assert.equal(await people.carol("!keiba"), "A horse race is already in line.");
  assert.equal(
    await streamer("next area in 1h"),
    "A prediction is in line: it opens after janken, then a horse race."
  );
  assert.deepEqual(queue.line(), ["keiba", "prediction"]);

  // A hand goes to janken while it is on.
  assert.match(await people.dave("✊"), /^dave plays ✊/);

  await queue.tick();
  assert.deepEqual(queue.line(), ["keiba", "prediction"]);

  clock.at += ROUND_MS;
  janken.check();
  notifier.take();
  await queue.tick();
  // Its result is still playing out on the bar.
  assert.deepEqual(queue.line(), ["keiba", "prediction"]);

  clock.at += JANKEN_SHOW_MS;
  await queue.tick();
  assert.deepEqual(queue.line(), ["prediction"]);
  assert.match(notifier.take(), /^Horse race! Bet with !bet <runner> <amount>/);
  assert.match(await people.alice("!bet 2 100"), /^alice bet 100 kinerium on 2 Blue/);
});

test("queue: with nothing on, there is nothing to bet on", async () => {
  const { people } = withGames();
  assert.equal(
    await people.alice("!bet 2 100"),
    "Nothing is taking bets right now. Start a game with !janken or !keiba"
  );
});

test("queue: a prediction holds the line until its answer has been shown", async () => {
  const { clock, game, notifier, predictions, queue, streamer, people } = withGames();
  await streamer("next area in 30m");
  assert.equal(await people.alice("!janken"), "Janken is in line: it opens after a prediction.");

  clock.at += BETTING_MS;
  await predictions.check();
  notifier.take();
  await queue.tick();
  // Waiting for the game to answer.
  assert.deepEqual(queue.line(), ["janken"]);

  game.progress = { ...game.progress, areas: [[1, 2, 3], [9]] };
  await predictions.check();
  notifier.take();
  await queue.tick();
  // The answer is on the bar for a minute.
  assert.deepEqual(queue.line(), ["janken"]);

  clock.at += 60 * 1000;
  await queue.tick();
  assert.deepEqual(queue.line(), []);
  assert.equal(notifier.take(), "Janken! Post ✊, ✌ or ✋ within 60 seconds to play (100 kinerium).");
});

test("queue: the streamer's prediction waits its turn, and opens from where the game is then", async () => {
  const { db, clock, game, janken, notifier, queue, streamer, people } = withGames({ connected: 0 });
  await people.alice("!janken");
  assert.equal(await streamer("next area in 1h"), "A prediction is in line: it opens after janken.");

  game.progress = { ...game.progress, areas: [[1], [2]] };
  clock.at += ROUND_MS;
  janken.check();
  notifier.take();
  await queue.tick();

  assert.match(notifier.take(), /^Prediction: next area in 1h\?/);
  const row = db.prepare("SELECT * FROM predictions").get();
  assert.equal(row.start_area_count, 2);
  assert.equal(row.betting_ends_at, clock.at + BETTING_MS);
});

// --- the stage overlay ----------------------------------------------------------------

const { createStage, imageFor, ITEMS, ITEM_DIR } = require("./stage");
const { createStageHandler } = require("./http");

test("stage: every item has an image, and a gif or png beats the svg", () => {
  for (const item of Object.keys(ITEMS).filter((name) => ITEMS[name].style !== "word")) {
    assert.match(imageFor(item), new RegExp("^/kinerium/stage/items/" + item + "\\."));
  }

  const os = require("node:os");
  const path = require("node:path");
  const fs = require("node:fs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kin-items-"));
  fs.writeFileSync(path.join(dir, "cake.svg"), "<svg/>");
  assert.equal(imageFor("cake", dir), "/kinerium/stage/items/cake.svg");
  fs.writeFileSync(path.join(dir, "cake.gif"), "GIF89a");
  assert.equal(imageFor("cake", dir), "/kinerium/stage/items/cake.gif");
  assert.throws(() => imageFor("heart", dir), /no image for heart/);
});

test("stage: the page can show every item's style, and things to throw say how many", () => {
  const html = require("node:fs").readFileSync(require("node:path").join(__dirname, "stage.html"), "utf8");
  const keys = (name) => {
    const match = new RegExp(`const ${name} = \\{ ([^}]*) \\};`).exec(html);
    return match[1].split(",").map((entry) => entry.split(":")[0].trim());
  };
  const big = keys("SHOWS");
  const together = keys("TOGETHER");

  for (const [item, { style, big: isBig, count }] of Object.entries(ITEMS)) {
    assert.ok((isBig ? big : together).includes(style), `${item}: ${style}`);
    if (style === "throw") {
      assert.ok(Number.isInteger(count) && count >= 1, `${item}: count ${count}`);
    }
  }
  assert.deepEqual(together, ["throw", "word", "rocket", "cracker", "balloon", "penlight"]);
});

test("stage: with no overlay connected an item cannot be shown", () => {
  assert.throws(() => createStage().show("cake", "alice"), /no stage overlay is connected/);
});

// A server with the stage handler, and a way to listen to its event stream.
async function withStage(work) {
  const stage = createStage();
  const handle = createStageHandler(stage, ITEM_DIR);
  const server = http.createServer((req, res) => {
    if (!handle(req, res, new URL(req.url, "http://127.0.0.1"))) {
      res.statusCode = 404;
      res.end();
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = "http://127.0.0.1:" + server.address().port;
  try {
    await work(base, stage);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

function listen(base) {
  return new Promise((resolve) => {
    http.get(base + "/kinerium/stage/events", (res) => {
      const stream = { res, text: "" };
      res.setEncoding("utf8");
      res.on("data", (chunk) => { stream.text += chunk; });
      resolve(stream);
    });
  });
}

const until = async (check) => {
  for (let i = 0; i < 100 && !check(); i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

test("stage: a redeemed item reaches every connected overlay at once", async () => {
  await withStage(async (base, stage) => {
    const one = await listen(base);
    const two = await listen(base);
    await until(() => stage.connected() === 2);

    assert.equal(one.res.headers["content-type"], "text/event-stream; charset=utf-8");
    stage.show("cake", "alice");
    await until(() => one.text.includes('"item"') && two.text.includes('"item"'));

    // First the page's version, for it to reload itself when that changes; then the item.
    const version = require("node:fs").statSync(require("node:path").join(__dirname, "stage.html")).mtimeMs;
    for (const stream of [one, two]) {
      const events = stream.text.split("\n").filter((l) => l.startsWith("data: ")).map((l) => JSON.parse(l.slice(6)));
      assert.deepEqual(events, [
        { type: "page", version },
        {
          type: "item", item: "cake", userName: "alice",
          image: "/kinerium/stage/items/cake.svg", seconds: 5, big: true, style: "cake"
        }
      ]);
    }

    // A closed page stops counting.
    one.res.destroy();
    two.res.destroy();
    await until(() => stage.connected() === 0);
    assert.equal(stage.connected(), 0);
  });
});

test("stage: the page and item images, and nothing outside the items folder", async () => {
  await withStage(async (base) => {
    const page = await fetch(base + "/kinerium/stage");
    assert.equal(page.status, 200);
    assert.match(await page.text(), /\/kinerium\/stage\/events/);

    const image = await fetch(base + "/kinerium/stage/items/heart.svg");
    assert.equal(image.status, 200);
    assert.equal(image.headers.get("content-type"), "image/svg+xml");

    assert.equal((await fetch(base + "/kinerium/stage/items/nothing.png")).status, 404);
    for (const sneaky of ["/kinerium/stage/items/..%2Fdb.js", "/kinerium/stage/items/db.js", "/kinerium/stage/items/HEART.svg"]) {
      assert.equal((await fetch(base + sneaky)).status, 404, sneaky);
    }
  });
});

// --- cheers: what chat says that sends something across the stage ----------------------

const { createCheers, cheerFor } = require("./cheers");

const GG_ITEMS = ["rocket", "cracker", "balloon"];

test("cheers: gg in its forms, and nothing that only looks like it", () => {
  for (const message of [
    "gg", "GG", "Gg", "ggg", "gg!", "gg!!", " gg ", "ｇｇ", "ＧＧ", "gg！", "ggs", "GGs", "ggs!", "ｇｇｓ",
    "!gg", "！gg", "!GG", "!ggs", "!gg!"
  ]) {
    assert.deepEqual(cheerFor(message)?.items, GG_ITEMS, message);
  }
  for (const message of ["g", "gg wp", "egg", "!!gg", "!g", "!", "good game", "gg gg", "ggez", "ggss", "gs", "s", ""]) {
    assert.equal(cheerFor(message), null, message);
  }
});

test("cheers: good luck in its forms sends penlights", () => {
  for (const message of [
    "gl", "GL", "Gl", "gl!", "!gl", "！gl", "ｇｌ", " gl ",
    "がんば", "がんばれ", "がんばれー", "がんばれ！！", "がんばって", "がんばってー", "ガンバ", "ガンバレ",
    "頑張れ", "頑張って！", "ファイト", "ファイトー", "ふぁいと",
    "がんばです", "ふぁいとです", "ｇｌです", "glです！", "ファイトです〜", "頑張ってです"
  ]) {
    assert.deepEqual(cheerFor(message)?.items, ["penlight"], message);
  }
  for (const message of [
    "glhf", "gll", "glad", "gl hf", "がんばったね", "頑張る", "ファイト一発", "g l",
    "です", "がんばでした", "glですか", "がんばですです"
  ]) {
    assert.equal(cheerFor(message), null, message);
  }
});

test("cheers: congratulations in its forms send a cracker", () => {
  for (const message of [
    "おめでとう", "おめでとう！", "おめでとうございます", "おめでとうございます!!", "おめでとー", "おめでと",
    "おめ", "おめー", "おめでとう〜", "omedetou", "Omedetou!", "congrats", "Congratulations!", "grats", "GZ",
    "🎉", "🎉🎉🎉"
  ]) {
    assert.deepEqual(cheerFor(message)?.items, ["cracker"], message);
  }
  for (const message of ["おめでとうって言って", "あけましておめでとう", "おめが", "congrats on the clear", "gzz", "🎂"]) {
    assert.equal(cheerFor(message), null, message);
  }
});

// A stage that remembers what it was asked to show.
function stubStage(connected = 1) {
  const shown = [];
  return { shown, connected: () => connected, show: (item, userName) => shown.push([item, userName]) };
}

test("cheers: gg sends a rocket, a cracker or balloons, at random, every time, with no name", () => {
  const stage = stubStage();
  const draws = [0, 0.4, 0.8, 0.99];
  let next = 0;
  const cheers = createCheers({ stage, random: () => draws[next++] });

  cheers.onMessage({ userName: "alice", message: "gg" });
  cheers.onMessage({ userName: "alice", message: "GG" });
  cheers.onMessage({ userName: "bob", message: "ggs" });
  cheers.onMessage({ userName: "carol", message: "gg wp" });
  cheers.onMessage({ userName: "dave", message: "おめでとう" });

  assert.deepEqual(stage.shown, [
    ["rocket", null], ["cracker", null], ["balloon", null], ["cracker", null]
  ]);
});

test("cheers: with no overlay open nothing is sent", () => {
  let connected = 0;
  const shown = [];
  const cheers = createCheers({
    stage: {
      connected: () => connected,
      // Like the real stage: showing with nobody connected is an error.
      show: (item, userName) => {
        if (connected === 0) throw new Error("no stage overlay is connected");
        shown.push([item, userName]);
      }
    },
    random: () => 0
  });

  cheers.onMessage({ userName: "alice", message: "gg" });
  connected = 1;
  cheers.onMessage({ userName: "alice", message: "gg" });

  assert.deepEqual(shown, [["rocket", null]]);
});

test("cheers: say nothing in chat and spend nothing", async () => {
  const { db, kinerium } = fresh();
  const stage = stubStage();
  const chatter = createChat(
    kinerium,
    createCommands(kinerium, stubEffects()),
    noPredictions,
    createCheers({ stage, random: () => 0 })
  );
  kinerium.recordVisit(alice);

  // "!gg" is read as a command first; there is no such command, so it too
  // only sends something.
  for (const message of ["gg", "!gg", "おめでとう"]) {
    const result = await chatter.onMessage({ ...alice, message });
    assert.equal(result.reply, "", message);
  }

  assert.deepEqual(stage.shown, [["rocket", null], ["rocket", null], ["cracker", null]]);
  assert.equal(kinerium.balanceOf("1"), FIRST_DAY);
  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM point_events WHERE amount < 0").get().n,
    0
  );
});

test("cheers: a greeting is thrown as the words said", () => {
  for (const message of [
    "おはようございます", "おはよう", "おはよう！", "こんにちは", "こんにちわ", "こんばんは", "こんばんわー",
    "Hi", "hi!", "HELLO", "Hello~"
  ]) {
    assert.deepEqual(cheerFor(message)?.items, ["greeting"], message);
    assert.equal(cheerFor(message).says, true, message);
  }
  for (const message of ["おはようございますー！みんな", "hi there", "high", "こんばんはです", "おは"]) {
    assert.equal(cheerFor(message), null, message);
  }

  // The stage is sent the words as they were said.
  const shown = [];
  const cheers = createCheers({
    stage: { connected: () => 1, show: (...args) => shown.push(args) },
    random: () => 0
  });
  cheers.onMessage({ userName: "alice", message: " こんばんは！ " });
  cheers.onMessage({ userName: "bob", message: "gg" });
  assert.deepEqual(shown, [["greeting", null, "こんばんは！"], ["rocket", null, undefined]]);
});

test("stage: words are sent as text, with no picture", async () => {
  await withStage(async (base, stage) => {
    const stream = await listen(base);
    await until(() => stage.connected() === 1);
    stage.show("greeting", "alice", "こんばんは！");
    await until(() => stream.text.includes('"item"'));

    const sent = stream.text.split("\n").filter((l) => l.startsWith("data: ")).map((l) => JSON.parse(l.slice(6)));
    assert.deepEqual(sent[1], {
      type: "item", item: "greeting", userName: "alice", text: "こんばんは！", seconds: 3, big: false, style: "word"
    });
    stream.res.destroy();
  });
});

test("cheers: the cracker, balloons and penlights are not for sale", async () => {
  const paid = paidCommands(stubEffects());
  assert.equal(paid.cracker, undefined);
  assert.equal(paid.balloon, undefined);
  assert.equal(paid.penlight, undefined);
  assert.equal(paid.greeting, undefined);
  assert.equal(paid.rocket.cost, 200);

  const { commands } = withCommands();
  assert.equal(await commands.run("!cracker", alice), "");
  assert.equal(await commands.run("!balloon", alice), "");
  assert.equal(await commands.run("!penlight", alice), "");
});

// --- the slot ------------------------------------------------------------------------

const { createSlot, reelStop, payoutFor, SYMBOLS: SLOT_SYMBOLS, STAKE: SLOT_STAKE, SPIN_MS } = require("./slot");

test("slot: each reel stops on a symbol by its weight", () => {
  assert.equal(SLOT_SYMBOLS.reduce((sum, s) => sum + s.weight, 0), 100);
  assert.equal(reelStop(0), "seven");
  assert.equal(reelStop(0.0499999), "seven");
  assert.equal(reelStop(0.05), "star");
  assert.equal(reelStop(0.15), "bell");
  assert.equal(reelStop(0.30), "lemon");
  assert.equal(reelStop(0.60), "cherry");
  assert.equal(reelStop(0.9999999), "cherry");
});

test("slot: what each spin pays", () => {
  assert.equal(payoutFor(["seven", "seven", "seven"]), 1000);
  assert.equal(payoutFor(["star", "star", "star"]), 500);
  assert.equal(payoutFor(["bell", "bell", "bell"]), 250);
  assert.equal(payoutFor(["lemon", "lemon", "lemon"]), 150);
  assert.equal(payoutFor(["cherry", "cherry", "cherry"]), 100);
  assert.equal(payoutFor(["cherry", "seven", "cherry"]), 75);
  assert.equal(payoutFor(["seven", "lemon", "seven"]), 50);
  assert.equal(payoutFor(["seven", "star", "bell"]), 0);
});

test("slot: on average 95% comes back, something two spins in three, 7 7 7 one in 8000", () => {
  let returned = 0;
  let hit = 0;
  let jackpot = 0;
  for (const a of SLOT_SYMBOLS) {
    for (const b of SLOT_SYMBOLS) {
      for (const c of SLOT_SYMBOLS) {
        const chance = (a.weight * b.weight * c.weight) / 1e6;
        const payout = payoutFor([a.symbol, b.symbol, c.symbol]);
        returned += chance * payout;
        if (payout > 0) hit += chance;
        if (payout === 1000) jackpot += chance;
      }
    }
  }
  assert.ok(Math.abs(returned / SLOT_STAKE - 0.95) < 0.005, returned / SLOT_STAKE);
  assert.ok(Math.abs(hit - 0.664) < 0.001, hit);
  assert.equal(Math.round(1 / jackpot), 8000);
});

// A slot whose reels stop where `draws` say, one draw per reel.
function withSlot(draws, { connected = 1 } = {}) {
  const setup = fresh();
  const notifier = createNotifier();
  const bar = recordingBar(connected);
  const timers = [];
  let next = 0;
  const slot = createSlot({
    kinerium: setup.kinerium,
    bar,
    notifier,
    random: () => draws[next++ % draws.length],
    setTimer: (work, ms) => timers.push({ work, ms })
  });
  const commands = createCommands(setup.kinerium, stubEffects(), { slot });
  setup.kinerium.recordVisit(alice);
  return { ...setup, notifier, bar, timers, commands };
}

test("slot: a spin takes 50, pays what the reels say, and the bar shows it", async () => {
  const { db, kinerium, notifier, bar, timers, commands } = withSlot([0, 0, 0]); // 7 7 7

  assert.equal(await commands.run("!slot", alice), "");
  assert.equal(kinerium.balanceOf("1"), FIRST_DAY - 50 + 1000);
  assert.deepEqual(bar.sent, [
    { type: "slot", userName: "alice", reels: ["seven", "seven", "seven"], payout: 1000, gain: 950 }
  ]);

  // The result is said in chat once the reels have stopped on screen.
  assert.equal(notifier.take(), "");
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, SPIN_MS);
  timers[0].work();
  assert.equal(notifier.take(), "alice's slot: 7 7 7 - 1000 back, +950 kinerium (balance: 4250 kinerium)");

  const spin = db.prepare(
    `SELECT s.reels, st.amount AS stake, st.event_type AS stake_type, w.amount AS won, w.event_type AS won_type
     FROM slot_spins s
     JOIN point_events st ON st.id = s.stake_event_id
     LEFT JOIN point_events w ON w.id = s.payout_event_id`
  ).get();
  assert.deepEqual({ ...spin }, {
    reels: "seven,seven,seven", stake: -50, stake_type: "slot_stake", won: 1000, won_type: "slot_win"
  });
});

test("slot: with the bar open, a spin that does not come out ahead is not said in chat", async () => {
  const { db, kinerium, bar, timers, commands } = withSlot([0, 0.05, 0.15]); // 7 star bell: nothing
  assert.equal(await commands.run("!slot", alice), "");
  assert.equal(kinerium.balanceOf("1"), FIRST_DAY - 50);
  assert.equal(db.prepare("SELECT payout_event_id FROM slot_spins").get().payout_event_id, null);
  assert.equal(bar.sent.length, 1);
  assert.equal(timers.length, 0);

  const even = withSlot([0.3, 0.3, 0]); // lemon lemon 7: the stake back
  assert.equal(await even.commands.run("!slot", alice), "");
  assert.equal(even.kinerium.balanceOf("1"), FIRST_DAY);
  assert.equal(even.timers.length, 0);
});

test("slot: each win keeps the balance it left, however soon the next spin", async () => {
  const { notifier, timers, commands } = withSlot([0.6, 0.6, 0.3, 0, 0.05, 0.15, 0.6, 0.6, 0.6]);
  await commands.run("!slot", alice); // cherry cherry lemon: 75
  await commands.run("!slot", alice); // 7 star bell: nothing
  await commands.run("!slot", alice); // cherry cherry cherry: 100
  timers.forEach((timer) => timer.work());

  assert.equal(
    notifier.take(),
    "alice's slot: 🍒 🍒 🍋 - 75 back, +25 kinerium (balance: 3325 kinerium) / " +
      "alice's slot: 🍒 🍒 🍒 - 100 back, +50 kinerium (balance: 3325 kinerium)"
  );
});

test("slot: without the bar open, the result is said in chat at once", async () => {
  const { bar, commands } = withSlot([0.6, 0.6, 0.3], { connected: 0 });

  assert.equal(
    await commands.run("!slot", alice),
    "alice's slot: 🍒 🍒 🍋 - 75 back, +25 kinerium (balance: 3325 kinerium)"
  );
  assert.deepEqual(bar.sent, []);

  const even = withSlot([0.3, 0.3, 0], { connected: 0 }); // lemon lemon 7: the stake back
  assert.equal(
    await even.commands.run("!slot", alice),
    "alice's slot: 🍋 🍋 7 - 50 back, even (balance: 3300 kinerium)"
  );
});

test("slot: not enough kinerium to spin", async () => {
  const { kinerium, commands } = withSlot([0, 0, 0]);
  kinerium.spend("1", "alice", FIRST_DAY - 20, "premium");

  assert.equal(await commands.run("!slot", alice), "alice needs 50 kinerium to spin (balance: 20 kinerium)");
  assert.equal(kinerium.balanceOf("1"), 20);
});

// --- the bar overlay -------------------------------------------------------------------

const { createBarHandler } = require("./http");
const { createBroadcast } = require("./broadcast");

test("http: the bar page, its state, and its event stream", async () => {
  const bar = createBroadcast();
  const handle = createBarHandler(bar, () => ({ now: 1, janken: null, prediction: null, commands: { free: [] } }));
  const server = http.createServer((req, res) => {
    if (!handle(req, res, new URL(req.url, "http://127.0.0.1"))) {
      res.statusCode = 404;
      res.end();
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = "http://127.0.0.1:" + server.address().port;

  try {
    const page = await fetch(base + "/kinerium/bar");
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /\/kinerium\/bar\/state/);
    assert.match(html, /\/kinerium\/bar\/events/);

    assert.deepEqual(await (await fetch(base + "/kinerium/bar/state")).json(), {
      now: 1, janken: null, prediction: null, commands: { free: [] },
      page: require("node:fs").statSync(require("node:path").join(__dirname, "bar.html")).mtimeMs,
      visible: true
    });

    const stream = await listenTo(base + "/kinerium/bar/events");
    await until(() => bar.connected() === 1);
    bar.send({ type: "slot", userName: "alice" });
    await until(() => stream.text.includes("data:"));
    assert.match(stream.text, /data: {"type":"slot","userName":"alice"}/);
    stream.res.destroy();
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

function listenTo(url) {
  return new Promise((resolve) => {
    http.get(url, (res) => {
      const stream = { res, text: "" };
      res.setEncoding("utf8");
      res.on("data", (chunk) => { stream.text += chunk; });
      resolve(stream);
    });
  });
}

// --- Logins, and kinerium sent by hand ------------------------------------
//
// A login is what /raid takes and what can be typed without changing input
// method: Twitch logins are always ASCII, while a display name can be
// anything - and two of this channel's viewers have Japanese display names.

test("the login is stored on the visit that records somebody", () => {
  const { db, kinerium } = fresh();

  kinerium.recordVisit({ userId: "9", userName: "Alice", login: "alice" });

  assert.deepEqual(kinerium.findPeople("alice"), [
    { userId: "9", userName: "Alice", login: "alice" }
  ]);
  assert.strictEqual(
    db.prepare("SELECT login FROM users WHERE user_id = '9'").get().login,
    "alice"
  );
});

test("a visit with no login does not wipe the one already stored", () => {
  const { kinerium, clock } = fresh();

  kinerium.recordVisit({ userId: "9", userName: "Alice", login: "alice" });
  clock.at += DAY;
  kinerium.recordVisit({ userId: "9", userName: "Alice" });

  assert.strictEqual(kinerium.findPeople("alice")[0].login, "alice");
});

test("a changed display name is followed, and so is a changed login", () => {
  const { kinerium, clock } = fresh();

  kinerium.recordVisit({ userId: "9", userName: "Alice", login: "alice" });
  clock.at += DAY;
  kinerium.recordVisit({ userId: "9", userName: "アリス", login: "alice2" });

  assert.deepEqual(kinerium.findPeople("alice2"), [
    { userId: "9", userName: "アリス", login: "alice2" }
  ]);
  assert.deepEqual(kinerium.findPeople("alice"), []);
});

test("somebody is found by login or display name, and a login ignores case", () => {
  const { kinerium } = fresh();
  kinerium.recordVisit({ userId: "9", userName: "憤怒マン", login: "angryman" });

  for (const name of ["angryman", "ANGRYMAN", "AngryMan", "憤怒マン"]) {
    assert.deepEqual(
      kinerium.findPeople(name),
      [{ userId: "9", userName: "憤怒マン", login: "angryman" }],
      name
    );
  }

  assert.deepEqual(kinerium.findPeople("somebodyelse"), []);
  assert.deepEqual(kinerium.findPeople(""), []);
  assert.deepEqual(kinerium.findPeople("  "), []);
});

test("a name that could be two people returns both, so the caller can refuse", () => {
  const { kinerium } = fresh();
  kinerium.recordVisit({ userId: "9", userName: "Alice", login: "alice" });
  kinerium.recordVisit({ userId: "8", userName: "alice", login: "bobby" });

  assert.strictEqual(kinerium.findPeople("alice").length, 2);
});

test("a login is tried before an id, because a login may be all digits", () => {
  const { kinerium } = fresh();

  // Somebody whose login is a number, and somebody else whose id is that same
  // number. The login must win: reading it as an id would reach past a real
  // person of that name.
  kinerium.recordVisit({ userId: "9", userName: "Numbers", login: "12345" });
  kinerium.recordVisit({ userId: "12345", userName: "Other", login: "other" });

  assert.deepEqual(kinerium.findPeople("12345"), [
    { userId: "9", userName: "Numbers", login: "12345" }
  ]);
});

test("an id finds somebody when no login or name matches", () => {
  const { kinerium } = fresh();
  kinerium.recordVisit({ userId: "9", userName: "Alice", login: "alice" });

  assert.deepEqual(kinerium.findPeople("9"), [
    { userId: "9", userName: "Alice", login: "alice" }
  ]);
});

test("gift adds kinerium and reports the balance it left", () => {
  const { kinerium } = fresh();
  kinerium.recordVisit({ userId: "9", userName: "Alice", login: "alice" });
  const before = kinerium.balanceOf("9");

  assert.deepEqual(kinerium.gift({ userId: "9", userName: "Alice", amount: 500 }), {
    ok: true,
    balance: before + 500
  });
  assert.strictEqual(kinerium.balanceOf("9"), before + 500);
});

test("a negative gift takes it back, which is how a mistake is corrected", () => {
  const { kinerium } = fresh();
  kinerium.recordVisit({ userId: "9", userName: "Alice", login: "alice" });
  kinerium.gift({ userId: "9", userName: "Alice", amount: 5000 });
  const tooMuch = kinerium.balanceOf("9");

  assert.deepEqual(kinerium.gift({ userId: "9", userName: "Alice", amount: -4500 }), {
    ok: true,
    balance: tooMuch - 4500
  });
});

test("a gift that would take a balance below zero is refused entirely", () => {
  const { kinerium } = fresh();
  kinerium.recordVisit({ userId: "9", userName: "Alice", login: "alice" });
  const before = kinerium.balanceOf("9");

  assert.deepEqual(
    kinerium.gift({ userId: "9", userName: "Alice", amount: -(before + 1) }),
    { ok: false, why: "balance", balance: before }
  );
  assert.strictEqual(kinerium.balanceOf("9"), before);
});

test("a gift of nothing, or of something that is not a whole number, is refused", () => {
  const { kinerium } = fresh();
  kinerium.recordVisit({ userId: "9", userName: "Alice", login: "alice" });
  const before = kinerium.balanceOf("9");

  for (const amount of [0, 1.5, NaN, Infinity, "500"]) {
    const answer = kinerium.gift({ userId: "9", userName: "Alice", amount });
    assert.strictEqual(answer.ok, false, String(amount));
    assert.strictEqual(answer.why, "amount", String(amount));
  }

  assert.strictEqual(kinerium.balanceOf("9"), before);
});

test("a gift is recorded as a gift, so the history says where it came from", () => {
  const { db, kinerium } = fresh();
  kinerium.recordVisit({ userId: "9", userName: "Alice", login: "alice" });
  kinerium.gift({ userId: "9", userName: "Alice", amount: 500 });

  assert.deepEqual(
    db
      .prepare("SELECT amount FROM point_events WHERE event_type = 'gift'")
      .all()
      .map((row) => row.amount),
    [500]
  );
});

test("a gift can reach somebody who has never chatted, and remembers their login", () => {
  const { kinerium } = fresh();

  assert.deepEqual(
    kinerium.gift({ userId: "9", userName: "Alice", login: "alice", amount: 500 }),
    { ok: true, balance: 500 }
  );
  assert.deepEqual(kinerium.findPeople("alice"), [
    { userId: "9", userName: "Alice", login: "alice" }
  ]);
});

test("the rows that predate logins are listed, and can be filled in in bulk", () => {
  const { db, kinerium } = fresh();

  // How the table looked before there was a login column.
  give(db, "7", 100);
  give(db, "8", 100);
  kinerium.recordVisit({ userId: "9", userName: "Alice", login: "alice" });

  assert.deepEqual(kinerium.peopleWithoutLogin(), [
    { userId: "7", userName: "u7" },
    { userId: "8", userName: "u8" }
  ]);

  assert.strictEqual(
    kinerium.setLogins([
      { userId: "7", login: "seven" },
      { userId: "8", login: "eight" }
    ]),
    2
  );

  assert.deepEqual(kinerium.peopleWithoutLogin(), []);
  assert.strictEqual(kinerium.findPeople("seven")[0].userId, "7");

  // Setting the same login again changes nothing, so this can be re-run.
  assert.strictEqual(kinerium.setLogins([{ userId: "7", login: "seven" }]), 0);
});

// --- Turning up to a run of streams ---------------------------------------
//
// The streak is counted in streams, not calendar days: somebody who comes to
// every stream keeps it whether that is daily or weekly. The daily login bonus
// is untouched and still works with no stream on at all.

const { STREAK_STEP, STREAK_GRACE_MS } = require("./kinerium");

// What the streak bonus has paid this person, in the order it was paid.
function streakPayments(db, userId) {
  return db
    .prepare(
      `SELECT amount FROM point_events
        WHERE user_id = ? AND event_type = 'streak_bonus' ORDER BY id`
    )
    .all(userId)
    .map((row) => row.amount);
}

// A whole stream: on air, these people say something, off air.
function stream(kinerium, clock, who, { minutes = 120 } = {}) {
  kinerium.streamOnline({});
  for (const userId of who) {
    kinerium.recordVisit({ userId, userName: "u" + userId, login: "u" + userId });
  }
  clock.at += minutes * 60 * 1000;
  kinerium.streamOffline({});
}

test("the first stream somebody turns up to pays one step", () => {
  const { db, kinerium, clock } = fresh();
  stream(kinerium, clock, ["9"]);

  assert.deepEqual(streakPayments(db, "9"), [STREAK_STEP]);
  assert.strictEqual(kinerium.streakOf("9"), 1);
});

test("the run grows by one step per stream in a row", () => {
  const { db, kinerium, clock } = fresh();

  for (let i = 0; i < 3; i++) {
    stream(kinerium, clock, ["9"]);
    clock.at += DAY;
  }

  assert.deepEqual(streakPayments(db, "9"), [100, 200, 300]);
  assert.strictEqual(kinerium.streakOf("9"), 3);
});

test("ten streams in a row pays a thousand, as asked", () => {
  const { db, kinerium, clock } = fresh();

  for (let i = 0; i < 10; i++) {
    stream(kinerium, clock, ["9"]);
    clock.at += DAY;
  }

  assert.strictEqual(streakPayments(db, "9").at(-1), 1000);
  assert.strictEqual(kinerium.streakOf("9"), 10);
});

test("a run counts streams, so a weekly one keeps it as well as a daily one", () => {
  const { kinerium, clock } = fresh();

  for (let i = 0; i < 4; i++) {
    stream(kinerium, clock, ["9"]);
    clock.at += 7 * DAY;
  }

  assert.strictEqual(kinerium.streakOf("9"), 4);
});

test("missing a stream starts the run again", () => {
  const { db, kinerium, clock } = fresh();

  stream(kinerium, clock, ["9"]);
  clock.at += DAY;
  stream(kinerium, clock, ["9"]);
  clock.at += DAY;

  // Somebody else turns up and this person does not.
  stream(kinerium, clock, ["8"]);
  clock.at += DAY;

  stream(kinerium, clock, ["9"]);

  assert.deepEqual(streakPayments(db, "9"), [100, 200, 100]);
  assert.strictEqual(kinerium.streakOf("9"), 1);
});

test("the run bonus is paid once a stream, however much somebody says", () => {
  const { db, kinerium } = fresh();
  kinerium.streamOnline({});

  for (let i = 0; i < 5; i++) {
    kinerium.recordVisit({ userId: "9", userName: "u9", login: "u9" });
  }

  assert.deepEqual(streakPayments(db, "9"), [STREAK_STEP]);
});

test("chatting with no stream on pays nothing and breaks nothing", () => {
  const { db, kinerium, clock } = fresh();

  stream(kinerium, clock, ["9"]);
  clock.at += DAY;

  // Off air. The daily login bonus still works - that was asked for - but
  // there is no stream to turn up to.
  const paid = kinerium.recordVisit({ userId: "9", userName: "u9", login: "u9" });
  assert.strictEqual(paid.daily, true);
  assert.strictEqual(paid.streak, 0);

  clock.at += DAY;
  stream(kinerium, clock, ["9"]);

  // The run continued: a day off air is not a stream missed.
  assert.deepEqual(streakPayments(db, "9"), [100, 200]);
});

test("a stream starting after somebody has chatted all day still counts them", () => {
  const { db, kinerium, clock } = fresh();

  // Today's login bonus is already paid, off air.
  kinerium.recordVisit({ userId: "9", userName: "u9", login: "u9" });
  clock.at += 3 * 60 * 60 * 1000;

  // Then the stream starts. The early return for "already paid today" must not
  // skip the stream visit.
  kinerium.streamOnline({});
  const paid = kinerium.recordVisit({ userId: "9", userName: "u9", login: "u9" });

  assert.strictEqual(paid.daily, false);
  assert.strictEqual(paid.streak, 1);
  assert.deepEqual(streakPayments(db, "9"), [STREAK_STEP]);
});

test("the daily bonus and the run bonus can be paid by the same message", () => {
  const { kinerium } = fresh();
  kinerium.streamOnline({});

  const paid = kinerium.recordVisit({ userId: "9", userName: "u9", login: "u9" });
  assert.deepEqual(paid, { firstTime: true, daily: true, streak: 1 });
  assert.strictEqual(
    kinerium.balanceOf("9"),
    FIRST_TIME_BONUS + LOGIN_BONUS + STREAK_STEP
  );
});

test("a reconnection inside the grace is the same stream", () => {
  const { db, kinerium, clock } = fresh();

  kinerium.streamOnline({});
  kinerium.recordVisit({ userId: "9", userName: "u9", login: "u9" });

  // The connection drops for two minutes, which Twitch reports as off air and
  // then on air again.
  clock.at += 60 * 1000;
  kinerium.streamOffline({});
  clock.at += 2 * 60 * 1000;
  const back = kinerium.streamOnline({});

  assert.strictEqual(back.continued, true);
  assert.strictEqual(back.streamId, 1);

  // Somebody there only for the second half is on the same stream, and the
  // person from the first half is not paid twice.
  kinerium.recordVisit({ userId: "8", userName: "u8", login: "u8" });
  kinerium.recordVisit({ userId: "9", userName: "u9", login: "u9" });

  assert.deepEqual(streakPayments(db, "9"), [STREAK_STEP]);
  assert.deepEqual(streakPayments(db, "8"), [STREAK_STEP]);
  assert.strictEqual(db.prepare("SELECT COUNT(*) n FROM streams").get().n, 1);
});

test("going on air again after the grace is a new stream", () => {
  const { db, kinerium, clock } = fresh();

  kinerium.streamOnline({});
  kinerium.recordVisit({ userId: "9", userName: "u9", login: "u9" });
  kinerium.streamOffline({});

  clock.at += STREAK_GRACE_MS + 1;
  const again = kinerium.streamOnline({});
  assert.strictEqual(again.continued, false);

  kinerium.recordVisit({ userId: "9", userName: "u9", login: "u9" });
  assert.deepEqual(streakPayments(db, "9"), [100, 200]);
  assert.strictEqual(db.prepare("SELECT COUNT(*) n FROM streams").get().n, 2);
});

test("the same on-air notification twice does not make two streams", () => {
  const { db, kinerium } = fresh();

  kinerium.streamOnline({ twitchId: "s1" });
  const again = kinerium.streamOnline({ twitchId: "s1" });

  assert.strictEqual(again.continued, true);
  assert.strictEqual(db.prepare("SELECT COUNT(*) n FROM streams").get().n, 1);
});

test("a stream left open because its off-air was missed is closed by the next", () => {
  const { db, kinerium, clock } = fresh();

  kinerium.streamOnline({});
  kinerium.recordVisit({ userId: "9", userName: "u9", login: "u9" });

  // No streamOffline: the server was not running when it ended. Unhandled,
  // every later stream would merge into this one and no run would advance.
  clock.at += DAY;
  const next = kinerium.streamOnline({});

  assert.strictEqual(next.continued, false);
  assert.strictEqual(db.prepare("SELECT COUNT(*) n FROM streams").get().n, 2);
  assert.notStrictEqual(
    db.prepare("SELECT ended_at FROM streams WHERE id = 1").get().ended_at,
    null
  );

  kinerium.recordVisit({ userId: "9", userName: "u9", login: "u9" });
  assert.deepEqual(streakPayments(db, "9"), [100, 200]);
});

test("off air with nothing on air changes nothing", () => {
  const { db, kinerium } = fresh();
  assert.strictEqual(kinerium.streamOffline({}), null);
  assert.strictEqual(db.prepare("SELECT COUNT(*) n FROM streams").get().n, 0);
});

test("a process that restarts mid-stream picks the stream back up", () => {
  const { db, kinerium, clock } = fresh();
  kinerium.streamOnline({});
  kinerium.recordVisit({ userId: "9", userName: "u9", login: "u9" });

  // A second instance on the same database, as a restart would be.
  const restarted = createKinerium(db, { now: () => clock.at });
  restarted.recordVisit({ userId: "8", userName: "u8", login: "u8" });

  assert.deepEqual(streakPayments(db, "8"), [STREAK_STEP]);
  assert.strictEqual(db.prepare("SELECT COUNT(*) n FROM streams").get().n, 1);

  // And the person already counted is not paid again by the new instance.
  restarted.recordVisit({ userId: "9", userName: "u9", login: "u9" });
  assert.deepEqual(streakPayments(db, "9"), [STREAK_STEP]);
});

test("every run bonus belongs to exactly one visit", () => {
  const { db, kinerium, clock } = fresh();

  for (let i = 0; i < 3; i++) {
    stream(kinerium, clock, ["9", "8"]);
    clock.at += DAY;
  }

  const visits = db
    .prepare("SELECT COUNT(*) n FROM stream_visits WHERE bonus_event_id IS NOT NULL")
    .get().n;
  const events = db
    .prepare("SELECT COUNT(*) n FROM point_events WHERE event_type = 'streak_bonus'")
    .get().n;

  assert.strictEqual(visits, 6);
  assert.strictEqual(events, 6);
});
