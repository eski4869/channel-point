"use strict";

const { formatKinerium } = require("./kinerium");
const { levelFor, requiredFor, MAX_LEVEL } = require("./level");
const { ITEMS: STAGE_ITEMS } = require("./stage");
const { STAKE: SLOT_STAKE } = require("./slot");
const { STAKE: JANKEN_STAKE } = require("./janken");

// "Lv. 4 (7500 XP, 3000 kinerium used)"
function describeScore(xp, used) {
  return `Lv. ${levelFor(xp)} (${xp} XP, ${formatKinerium(used)} used)`;
}

// What omikuji can pay: any amount from OMIKUJI_MIN to OMIKUJI_MAX, each as
// likely as the others.
const OMIKUJI_MIN = 50;
const OMIKUJI_MAX = 1000;

// Turns one random number in [0, 1) into an amount. Higher draws give higher
// amounts, so 0 is the least anyone can get and the top of the range the most.
function omikujiAmount(draw) {
  return OMIKUJI_MIN + Math.floor(draw * (OMIKUJI_MAX - OMIKUJI_MIN + 1));
}

// How many !ranking shows. Five of the longest Twitch names (25 characters)
// with seven-digit balances still leave the message well under Twitch's 500.
const RANKING_SIZE = 5;

// "!" and its full-width form, which a Japanese keyboard types in kana mode.
const PREFIXES = ["!", "！"];

// Other names for the same command.
//
// A viewer reads "Super Saiyan" on the channel point reward and types
// !supersaiyan, which was not a command, so nothing answered - and a command
// that answers nothing is indistinguishable from a broken one. The names here
// are the ones somebody would reasonably reach for, mapped onto the real
// command. The canonical name is what the answer and the command list use, so
// an alias teaches the short form rather than hiding it.
const ALIASES = {
  supersaiyan: "ssj",
  "super-saiyan": "ssj",
  saiyan: "ssj",
  kame: "kamehameha",
  genki: "genkidama",
  "dragon-ball": "dragonball",
  db: "dragonball",
  bal: "balance",
  rank: "ranking"
};

// An alias resolved to the command it names, or the name unchanged.
//
// Own properties only: an alias table is an ordinary object, and "constructor"
// must resolve to itself rather than to whatever it inherits.
function canonical(name) {
  return Object.hasOwn(ALIASES, name) ? ALIASES[name] : name;
}

// Splits a chat message into a command name and the words after it, or returns
// null when it is not a command. Words are split on any whitespace, which in
// JavaScript includes the full-width space a Japanese keyboard types.
function parse(message) {
  const words = message.trim().split(/\s+/);
  const prefix = PREFIXES.find((p) => words[0].startsWith(p));

  if (prefix === undefined) {
    return null;
  }

  return {
    name: canonical(words[0].slice(prefix.length).toLowerCase()),
    args: words.slice(1)
  };
}

// Commands that cost kinerium, by name. Each name is also the event type its
// spending is recorded under. The prices of the first ten are the channel point
// rewards they replace; the stage items' are in stage.js.
//
// `use` is given the person redeeming, makes the thing happen and returns any
// text to add to the answer. It throws when the thing cannot happen, and the
// cost is then given back.
//
// `effects` is what the rest of the server can do:
//   video(type)             queue a random video of that type; false if there is none
//   weather()               a line about the weather somewhere
//   superSaiyan(command)    send a command to the Super Saiyan mod in Jump King
//   stage(item, userName)   show an item on the stage overlay; throws when no
//                           overlay is connected
function paidCommands(effects) {
  function playVideo(type) {
    if (!effects.video(type)) {
      throw new Error(`no videos for ${type}`);
    }
  }

  return {
    movie: { cost: 30, use: () => playVideo("short-movie") },
    premium: { cost: 1000, use: () => playVideo("premium-movie") },
    throw: { cost: 30, use: () => playVideo("throw1") },
    throw100: { cost: 100, use: () => playVideo("throw100") },
    deadge: { cost: 100, use: () => playVideo("deadge") },
    weather: { cost: 10, use: () => effects.weather() },
    ssj: { cost: 300, use: () => effects.superSaiyan("activate") },
    kamehameha: { cost: 300, use: () => effects.superSaiyan("kamehameha") },
    genkidama: { cost: 300, use: () => effects.superSaiyan("genkidama") },
    dragonball: { cost: 300, use: () => effects.superSaiyan("dragon-ball") },
    // The stage items that are for sale: the others only come from cheers.
    ...Object.fromEntries(Object.entries(STAGE_ITEMS)
      .filter(([, { cost }]) => cost !== undefined)
      .map(([item, { cost }]) => [item, { cost, use: ({ userName }) => effects.stage(item, userName) }]))
  };
}

// Chat commands, by name. Adding one is adding an entry here or to
// paidCommands; nothing needs to change in Streamer.bot. Each takes the person
// who typed it and the words after the command, and returns what to say in chat.
//
// No answer may begin with "!": if the bot's own messages ever reach the server,
// one that did would be read as a command and spend the bot's points.
// `isAllowed` and `refusal` are how the profile switch reaches in: a command
// the current profile has turned off never runs and never charges. Both
// default to "everything is on", so nothing that does not pass them behaves
// any differently.
function createCommands(kinerium, effects, {
  random = Math.random,
  queue,
  janken,
  keiba,
  slot,
  isAllowed = () => true,
  refusal = (name, user) => `${user.userName}: !${name} is off right now.`
} = {}) {
  const paid = paidCommands(effects);

  // Built from the definitions, grouped by price, cheapest first, so it cannot
  // fall out of step with what the commands are and cost. Twitch cuts a message
  // at 500 characters; grouping keeps this to about 420. Hidden stage items
  // (stage.js) are left for chat to find.
  const byCost = new Map();
  for (const [name, { cost }] of Object.entries(paid)) {
    if (STAGE_ITEMS[name]?.hidden) {
      continue;
    }
    byCost.set(cost, [...(byCost.get(cost) ?? []), "!" + name]);
  }
  const paidByCost = [...byCost.entries()]
    .sort(([a], [b]) => a - b)
    .map(([cost, names]) => ({ cost, names }));

  // Everything chat can do, for the bar overlay to show when nothing else is
  // on: the same lists !commands says.
  const catalog = {
    free: ["!balance", "!ranking", "!omikuji"],
    games: [
      { command: "!janken", note: "then ✊ ✌ ✋" },
      { command: "!keiba", note: "then !bet 2 100" },
      { command: "!slot", note: formatKinerium(SLOT_STAKE) }
    ],
    paid: paidByCost
  };

  const list = "Kinerium commands: free !balance, !ranking, !omikuji (once a day) | " +
    paidByCost.map(({ cost, names }) => `${formatKinerium(cost)}: ${names.join(", ")}`).join(" | ") +
    ` | games: !janken then ✊ ✌ ✋ (${formatKinerium(JANKEN_STAKE)}), !keiba then !bet 2 100, ` +
    `predictions !bet yes 100, !slot (${formatKinerium(SLOT_STAKE)})`;

  const commands = {
    commands() {
      return list;
    },

    help() {
      return list;
    },

    // What they hold, and their level and XP with how far the next level is.
    balance({ userId, userName }) {
      const xp = kinerium.xpOf(userId);
      const level = levelFor(xp);
      const next = level === MAX_LEVEL
        ? `Lv. ${level}, ${xp} XP (max)`
        : `Lv. ${level}, ${xp} XP (${requiredFor(level + 1) - xp} XP to Lv. ${level + 1})`;

      return `${userName}'s balance: ${formatKinerium(kinerium.balanceOf(userId))} | ${next}`;
    },

    // Who has the most XP, and where the person asking stands if they are not
    // among them - unless they are left out of the ranking altogether.
    ranking({ userId, userName }) {
      const top = kinerium.ranking(RANKING_SIZE);
      if (top.length === 0) {
        return "Kinerium ranking: nobody is in it yet.";
      }

      const said = "Kinerium ranking: " + top
        .map((row) => `#${row.rank} ${row.userName} ${describeScore(row.xp, row.used)}`)
        .join(", ");

      if (top.some((row) => row.userId === userId)) {
        return said;
      }

      const own = kinerium.rankOf(userId);
      if (own === null) {
        return said;
      }

      return `${said} | ${userName}: #${own.rank}, ${describeScore(own.xp, own.used)}`;
    },

    // The games chat bets on take turns: these ask for one, which opens now or
    // waits in line (queue.js). Janken against the bot is janken.js, horse
    // races keiba.js.
    janken(user) {
      return queue.request("janken", () => janken.open(user));
    },

    keiba(user) {
      return queue.request("keiba", () => keiba.open(user));
    },

    // A bet on whichever game is on: "!bet 2 100" on a race, "!bet yes 100" on
    // a prediction. Janken is played with ✊, ✌ or ✋ instead (chat.js).
    bet(user) {
      return queue.bet(user);
    },

    // Spins the slot: see slot.js. It needs no turn - it plays out at once.
    slot(user) {
      return slot.spin(user);
    },

    // A random 50 to 1000, once a day: see OMIKUJI_MIN and OMIKUJI_MAX.
    omikuji({ userId, userName }) {
      const amount = omikujiAmount(random());

      if (!kinerium.drawOmikuji(userId, userName, amount)) {
        return `${userName} has already drawn today's omikuji. Come back tomorrow!`;
      }

      return `${userName}'s omikuji: +${formatKinerium(amount)}!` +
        ` (balance: ${formatKinerium(kinerium.balanceOf(userId))})`;
    }
  };

  for (const [name, { cost, use }] of Object.entries(paid)) {
    // Paid first and given back on failure, never the other way round: the
    // effect can take a while, and checking the balance before it and taking
    // the points after would let two commands at once spend the same points.
    commands[name] = async ({ userId, userName }) => {
      const spentEventId = kinerium.spend(userId, userName, cost, name);

      if (spentEventId === null) {
        return `${userName} doesn't have enough kinerium: !${name} costs ` +
          `${formatKinerium(cost)} (balance: ${formatKinerium(kinerium.balanceOf(userId))})`;
      }

      let shown;
      try {
        shown = await use({ userId, userName });
      } catch (error) {
        console.error(`kinerium !${name} failed, refunding`, error);
        kinerium.refund(spentEventId);
        return `${userName} got ${formatKinerium(cost)} back: !${name} is ` +
          `unavailable right now (balance: ${formatKinerium(kinerium.balanceOf(userId))})`;
      }

      const said = [
        `${userName} used !${name}: -${formatKinerium(cost)}` +
          ` (balance: ${formatKinerium(kinerium.balanceOf(userId))})`
      ];

      if (shown) {
        said.push(shown);
      }

      // A level this redeem reaches is said by chat.js, with any other XP.
      return said.join(" / ");
    };
  }

  // Takes a whole chat message. Returns what to say in chat, or "" when the
  // message was not a command.
  async function run(message, user) {
    const command = parse(message);

    // Own properties only: "!constructor" or "!__proto__" must not reach
    // whatever an ordinary object happens to inherit.
    if (command === null || !Object.hasOwn(commands, command.name)) {
      return "";
    }

    // Before the command runs, and so before it charges. A command that is
    // off has to cost nothing: the points would have to be given back, and
    // the whole reason this exists is that giving points back is the thing
    // that cannot be relied on.
    if (!isAllowed(command.name)) {
      return refusal(command.name, user);
    }

    return commands[command.name]({ ...user, args: command.args });
  }

  return { run, catalog: () => catalog };
}

module.exports = { createCommands, paidCommands, omikujiAmount, OMIKUJI_MIN, OMIKUJI_MAX };
