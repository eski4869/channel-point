"use strict";

// The radio stream's server: its chat to Jump King, nothing else
// (docs/radio-stream.md). Run on the radio stream's own PC, signed in there as
// that channel's broadcaster.
//
//   npm run radio              sends to the broker
//   npm run radio -- --observe logs what it would send, sends nothing

const { exec } = require("child_process");
const { connectTwitch } = require("./twitch/connect");
const { createRouter } = require("./events/router");
const { createRadioChat } = require("./radio/chat");
const { createGrants } = require("./radio/grants");
const broker = require("./kinerium/broker");
const config = require("./config").load();

// Jump King on Steam, as Streamer.bot's !jumpking opened it.
const GAME = "steam://rungameid/1061090";

const observe = process.argv.includes("--observe");
const log = (line) => console.log(`${new Date().toISOString()} ${line}`);
const grants = createGrants();
const chat = createRadioChat({ grants });
let twitch = null;

const actions = [
  {
    name: "radio",
    on: { chat: true },
    async run(item) {
      const what = chat.decide(item);
      if (what === null) {
        return null;
      }
      if (what.say) {
        log(`[radio] ${item.login}: ${item.text} -> ${what.say}`);
        if (!observe && twitch) await twitch.say(what.say);
        return what;
      }
      if (what.launch) {
        log(`[radio] ${item.login}: start ${GAME}${observe ? " (observing: not started)" : ""}`);
        if (!observe) {
          exec(`start "" ${GAME}`, { windowsHide: true }, (err) => {
            if (err) log(`[radio] ${GAME} not started (${err.message})`);
          });
        }
        return what;
      }
      if (observe) {
        log(`[would] ${what.target} ${JSON.stringify(what.params)}`);
        return what;
      }
      try {
        await broker.send(what.target, what.params);
        log(`[radio] ${item.login}: ${what.target} ${what.params.command}`);
      } catch (err) {
        // The game closed, or the target's mod not loaded: the message is
        // dropped, as Streamer.bot's request was.
        log(`[radio] ${item.login}: ${what.target} not sent (${err.message})`);
      }
      return what;
    }
  }
];

const router = createRouter({ actions, log });
twitch = connectTwitch({ onEvent: router.dispatch, log, listen: ["chat"] });
twitch.start();
log(`[radio] listening${observe ? " (observing only)" : ""}; broker ${config.brokerBase}`);
