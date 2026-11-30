"use strict";

// The broadcaster's own commands, typed with no "!" in front.
//
// Two surfaces, told apart by the prefix: "!something" is public and checked
// per command, a bare word is the broadcaster's alone. The prefix says whose
// surface it is, so there is nothing extra to remember, and a viewer typing
// "sr" has sent an ordinary chat message.
//
// Whose it is comes from the event itself - the chat notification carries both
// the chatter's id and the broadcaster's - so this needs no configuration and
// no account name anywhere. See events/router.js.
//
// Two rules keep this from firing on ordinary speech:
//
//   - Whole-message exact match. "mode" runs; "mode はどういう意味?" is a
//     chat message. No fuzzy matching and no "did you mean": the broadcaster
//     talks in this chat, and a command that fired from the middle of a
//     sentence would fire from the middle of a sentence.
//   - Every recognised command answers. A mistyped bare word cannot produce
//     "no such command", because a mistyped bare word is indistinguishable
//     from chat - so silence means "not recognised", which is usable.

// Each mode's own name is its command. There is no command for `normal`, and
// it is not missing: `custommap` grants exactly what `normal` grants, so `sr`
// then `cm` restores everything, and `cm` is the better label while a custom
// map is being played. See profiles.js.
const SWITCHES = { sr: "speedrun", cm: "custommap" };

// Reading the state cannot change the state, because the command that reads
// has no form that writes - `mode` takes no arguments at all.
const MODE = /^mode$/i;

// A name, then an amount. A leading "@" is allowed because Twitch's own chat
// box completes names that way.
const SEND = /^send\s+@?(\S+)\s+([+-]?\d{1,9})$/i;

/// The operator surface.
///
/// `run(item)` answers with the one line to say, or null when the message was
/// not an operator command - which is almost every message.
function createOperator({
  profiles,
  applyRewards = async () => null,
  running = () => [],
  people,
  gift,
  format = (amount) => String(amount),
  log = () => {}
}) {
  async function run(item) {
    if (item.kind !== "chat" || !item.isBroadcaster) {
      return null;
    }

    const text = String(item.text || "").trim();
    if (text === "") {
      return null;
    }

    const switched = SWITCHES[text.toLowerCase()];
    if (switched !== undefined) {
      return setMode(switched);
    }

    if (MODE.test(text)) {
      return describe();
    }

    const sent = SEND.exec(text);
    if (sent !== null) {
      return send(sent[1], Number(sent[2]));
    }

    return null;
  }

  /// Switches the mode and brings the rewards with it.
  ///
  /// Typing the same word twice is safe: setting the mode it is already in
  /// changes nothing and re-applies the same pauses, which matters because the
  /// answer is the only confirmation there is.
  async function setMode(name) {
    const set = profiles.set(name);

    // Only reachable if SWITCHES and PROFILES disagree, which would be a bug
    // here rather than a mistake of the broadcaster's.
    if (!set) {
      return `there is no mode called "${name}" - this is a bug in operator.js.`;
    }

    const moved = await applyRewards();
    log(`operator: mode ${name}`);
    return `mode: ${name} - ${set.says}${moved ?? ""}`;
  }

  /// The whole state, in one line.
  ///
  /// One line because Twitch allows no newlines and 500 characters. The reason
  /// this command exists: before it, the only ways to check what the stream was
  /// in were the overlay, the server log and Twitch's dashboard, and none of
  /// those is something to reach for between runs.
  function describe() {
    const now = profiles.status();
    const views = now.views ?? [];

    const parts = [
      `mode=${now.name}`,
      views.length === 0 ? "overlays: all hidden" : `overlays: ${views.join(" ")}`,
      ...running()
    ];

    return parts.join(" | ");
  }

  /// Gives kinerium, or takes it back.
  ///
  /// A negative amount is the correction, and it is the same operation in the
  /// other direction rather than a separate `undo` command - which would have
  /// had to remember the last thing done to do what one negative row already
  /// does.
  function send(name, amount) {
    const found = people(name);

    if (found.length === 0) {
      return `nobody here is called "${name}".`;
    }

    if (found.length > 1) {
      // A name is matched as a login or as a display name, because a login is
      // what /raid takes but a display name is what chat shows - and for the
      // viewers whose display name is not ASCII, the display name is the only
      // one the broadcaster can see. Which means one person's login can be
      // another's display name, and guessing which was meant must not happen
      // when the answer moves a balance.
      const names = found
        .map((one) => (one.login ? `${one.userName} (${one.login})` : one.userName))
        .join(", ");
      return `"${name}" could be ${names} - use the login.`;
    }

    const who = found[0];
    const result = gift({ ...who, amount });

    if (!result.ok) {
      return result.why === "balance"
        ? `${who.userName} has ${format(result.balance)} - ` +
            `that would take it below zero.`
        : `${amount} is not an amount I can send.`;
    }

    log(`operator: send ${who.login ?? who.userId} ${amount}`);

    const moved = amount > 0 ? `+${format(amount)}` : `-${format(-amount)}`;
    return `${who.userName}: ${moved} (balance: ${format(result.balance)})`;
  }

  return { run };
}

module.exports = { createOperator, SWITCHES, SEND, MODE };
