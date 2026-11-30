"use strict";

const path = require("path");
const { openDb } = require("./db");
const { createKinerium } = require("./kinerium");
const {
  createHandler,
  createNotifyHandler,
  createBarHandler,
  createRankingOverlayHandler,
  createStageHandler
} = require("./http");
const { rankingBoard } = require("./ranking-board");
const { createCommands } = require("./commands");
const { createChat } = require("./chat");
const { createNotifier } = require("./notify");
const { createPredictions } = require("./prediction");
const { createJanken } = require("./janken");
const { createStage, ITEM_DIR } = require("./stage");
const { createCheers } = require("./cheers");
const { createSlot } = require("./slot");
const { createKeiba, HORSE_DIR } = require("./keiba");
const { createQueue } = require("./queue");
const { createBroadcast } = require("./broadcast");
const { sendCommand, readState } = require("./broker");

const file = process.env.KINERIUM_DB || path.join(__dirname, "..", "kinerium.db");

// Wires kinerium together for server.js, which passes in what the rest of the
// server can do: video(type) queues a video, weather() describes some weather.
//
// The database is opened here, when the server starts, and not when this file
// is loaded: a mere require - a test, a script, a typo - must not create the
// real one. It cannot wait for the first chat message any more, because a
// prediction left open by the last run has to be picked up straight away.
function createKineriumRoute({ video, weather, profiles }) {
  const kinerium = createKinerium(openDb(file));
  const notifier = createNotifier();
  const predictions = createPredictions({
    kinerium,
    notifier,
    readProgress: () => readState("jk_metrics_lite")
  });
  const bar = createBroadcast();
  const janken = createJanken({ kinerium, notifier, bar });
  const slot = createSlot({ kinerium, bar, notifier });
  const keiba = createKeiba({ kinerium, notifier, bar });
  const stage = createStage();
  const effects = {
    video,
    weather,
    superSaiyan: (command) => sendCommand("super_saiyan", command),
    stage: (item, userName) => stage.show(item, userName)
  };

  // The games chat bets on take turns, and !bet goes to the one that is on.
  const queue = createQueue({ games: { prediction: predictions, janken, keiba }, notifier });
  // The profile switch, when there is one. A command it has turned off is
  // refused before it charges, because points taken for something that did
  // not happen would have to be given back - and channel points cannot be,
  // which is the whole reason the switch exists.
  const commands = createCommands(kinerium, effects, {
    queue,
    janken,
    keiba,
    slot,
    isAllowed: profiles ? profiles.isCommandOn : undefined,
    refusal: profiles
      ? (name, user) => `${user.userName}: ${profiles.refusal(name)}`
      : undefined
  });

  // The streamer opening a prediction asks for its turn like any other game.
  const predictionOpening = {
    isOpening: predictions.isOpening,
    open: (message) => queue.request("prediction", () => predictions.open(message))
  };

  // What the bar overlay shows when nothing has just happened: the game that
  // is on - at most one is - and what is waiting, or else the command list.
  const barState = () => ({
    now: Date.now(),
    janken: janken.status(),
    keiba: keiba.status(),
    prediction: predictions.status().prediction,
    line: queue.line(),
    commands: commands.catalog(),

    // The mode the stream is in, for an overlay that lays itself out
    // differently per mode. It rides along with the state the bar already
    // asks for every second rather than being a request of its own, so a
    // page that wants it has nothing extra to poll.
    mode: profiles ? profiles.status().name : "normal"
  });

  // One chat handler, reached two ways: over HTTP by whatever is forwarding
  // messages from outside, and directly by the Twitch connection in this
  // process. Two of these over the same kinerium would behave the same, but
  // "the same" is a thing that has to be kept true, and one of them does not.
  const chat = createChat(
    kinerium,
    commands,
    predictionOpening,
    createCheers({ stage }),
    janken
  );

  // Both overlays are on when there is no profile switch at all, which is how
  // this server ran before there was one.
  const view = (name) => (profiles ? profiles.isViewOn(name) : true);

  const handlers = [
    createNotifyHandler(notifier),
    createBarHandler(bar, barState, HORSE_DIR, () => view("bar")),
    createRankingOverlayHandler(() => rankingBoard(kinerium), () => view("ranking")),
    createStageHandler(stage, ITEM_DIR),
    createHandler(chat)
  ];

  predictions.start();
  janken.start();
  keiba.start();
  queue.start();

  return {
    // The route's answer is a promise only for /kinerium/chat; server.js
    // awaits whatever comes back.
    handle(req, res, url) {
      for (const handle of handlers) {
        const handled = handle(req, res, url);
        if (handled !== false) {
          return handled;
        }
      }
      return false;
    },

    // The same two things the HTTP routes above expose, for a caller that is
    // in this process rather than on the other end of a request.
    //
    // They are the whole of what Streamer.bot used: a chat message in, an
    // answer out, and "anything to say?" on a timer. Reaching them directly
    // means the Twitch connection no longer asks this server over HTTP what
    // this server already knows.
    chat: chat.onMessage,
    notifier,

    // What the operator commands need: the same state the bar overlay is sent
    // every second, and the two ways kinerium moves by hand.
    status: barState,
    people: kinerium.findPeople,
    gift: kinerium.gift,

    // The stream going on and off air, which is what a run of streams is
    // counted in. Only a live stream is one: a rerun is not a stream somebody
    // can turn up to.
    streamOnline: kinerium.streamOnline,
    streamOffline: kinerium.streamOffline
  };
}

module.exports = { createKineriumRoute };
