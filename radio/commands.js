"use strict";

const { readProgram } = require("./program");

// What the radio channel's chat can send to Jump King.
//
// There is one thing, and it is deliberately one thing: a frame program, passed
// whole to Radio Control Mod. That is what the Streamer.bot action it replaces
// did - `target=radio_control&user=%user%&command=%message%`, on every chat
// message - and the channel's whole point is that chat says what to hold and
// for how long.
//
// What is added here is the decision of whether a message is a program at all.
// The action it replaces forwarded every line of chat to the broker, including
// conversation, and that is a plausible reason it is currently switched off.
// `readProgram` reads the same grammar the mod does, so talking in the channel
// no longer reaches the game.

/// Reads a chat message into something to send to the game, or nothing.
function createRadioCommands({ isGroupOn = () => true } = {}) {
  function read(message, sender) {
    const text = String(message).trim();

    const program = readProgram(text);
    if (program.steps === undefined) {
      // Ordinary conversation. Left alone, and not answered: a channel where
      // every message gets "that is not a program" is unusable.
      return null;
    }

    if (!isGroupOn("program")) {
      return { kind: "off", group: "program" };
    }

    return {
      kind: "program",
      frames: program.frames,

      // The message goes as typed. The mod parses it itself, and re-rendering
      // the steps here would mean two parsers that have to agree for ever.
      target: "radio_control",
      params: { command: text, user: sender.login }
    };
  }

  function groups() {
    return ["program"];
  }

  return { read, groups };
}

module.exports = { createRadioCommands };
