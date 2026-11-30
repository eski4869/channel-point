"use strict";

// Twitch cuts a chat message at 500 characters.
const MAX_MESSAGE_LENGTH = 500;

// What the server has to say in chat on its own, rather than in answer to
// someone - the result of something that finished later, for example.
// Streamer.bot asks for it every few seconds (GET /kinerium/notify) and says
// whatever it is given.
//
// Kept in memory: a restart loses only what was still waiting to be said. Any
// points involved are already in the database by the time a message is queued.
function createNotifier() {
  const waiting = [];

  function push(text) {
    waiting.push(text);
  }

  // Takes as many waiting messages, oldest first, as fit in one chat message,
  // joined with " / ". Always at least one, so a message that is too long on its
  // own cannot hold up the rest. "" when nothing is waiting.
  function take() {
    if (waiting.length === 0) {
      return "";
    }

    let said = waiting.shift();
    while (
      waiting.length > 0 &&
      said.length + 3 + waiting[0].length <= MAX_MESSAGE_LENGTH
    ) {
      said += " / " + waiting.shift();
    }
    return said;
  }

  return { push, take };
}

module.exports = { createNotifier };
