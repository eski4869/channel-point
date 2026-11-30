"use strict";

const path = require("path");
const { createBroadcast } = require("./broadcast");
const { findImage } = require("./images");

// Items chat can send to the stage overlay, each an image on the stream. One
// with a cost is a paid command (a redeem); the others are only sent by what
// chat says (cheers.js), as a rocket is too.
//
// `style` is how the page shows it. `big` items take the screen one at a time,
// in the order they were sent; the others - thrown at the screen, rockets
// flying across on paths of their own, crackers going off in the corners,
// balloons rising - can be on screen together, so a clear can be met with a
// sky full of rockets.
//
// "throw" is for anything with a simple picture: it is thrown up at the
// screen, spinning, hits it and sticks there wobbling, then drops away;
// `count` of them are thrown at once. A new thing to throw is its picture in
// items/ and a line here (and, to sell it, its event type: see README.md).
//
// A `hidden` item is a paid command that no list shows - not !commands, not
// the bar - for chat to find: the vegetables and fruits.
//
// "word" is thrown the same way, but it is the words said - "こんばんは" -
// rather than a picture.
const ITEMS = {
  heart: { cost: 10, seconds: 3, big: false, style: "throw", count: 1 },
  cake: { cost: 50, seconds: 5, big: true, style: "cake" },
  hanabi: { cost: 100, seconds: 5, big: true, style: "hanabi" },
  rocket: { cost: 200, seconds: 5, big: false, style: "rocket" },
  cracker: { seconds: 3, big: false, style: "cracker" },
  balloon: { seconds: 8, big: false, style: "balloon" },
  penlight: { seconds: 4, big: false, style: "penlight" },
  greeting: { seconds: 3, big: false, style: "word" },

  tomato: { cost: 10, seconds: 3, big: false, style: "throw", count: 1, hidden: true },
  ninjin: { cost: 10, seconds: 3, big: false, style: "throw", count: 1, hidden: true },
  nasu: { cost: 10, seconds: 3, big: false, style: "throw", count: 1, hidden: true },
  toumorokoshi: { cost: 10, seconds: 3, big: false, style: "throw", count: 1, hidden: true },
  burokkori: { cost: 10, seconds: 3, big: false, style: "throw", count: 1, hidden: true },
  ringo: { cost: 10, seconds: 3, big: false, style: "throw", count: 1, hidden: true },
  banana: { cost: 10, seconds: 3, big: false, style: "throw", count: 1, hidden: true },
  ichigo: { cost: 10, seconds: 3, big: false, style: "throw", count: 3, hidden: true },
  budou: { cost: 10, seconds: 3, big: false, style: "throw", count: 1, hidden: true },
  suika: { cost: 10, seconds: 3, big: false, style: "throw", count: 1, hidden: true }
};

// Where item images live: see images.js for which file pictures an item.
const ITEM_DIR = path.join(__dirname, "items");

function imageFor(item, dir = ITEM_DIR) {
  return `/kinerium/stage/items/${findImage(dir, item)}`;
}

// The stage overlay's connection: the page holds a Server-Sent Events stream
// open (GET /kinerium/stage/events) and is sent each item as it is redeemed.
function createStage({ dir = ITEM_DIR } = {}) {
  const channel = createBroadcast({ page: path.join(__dirname, "stage.html") });

  // Shows an item on every connected overlay - for a "word" item, `text`.
  // Throws when none is connected: nobody would see it, so the redeem is given
  // back.
  function show(item, userName, text) {
    if (channel.connected() === 0) {
      throw new Error("no stage overlay is connected");
    }

    const { seconds, big, style, count } = ITEMS[item];
    const image = style === "word" ? undefined : imageFor(item, dir);
    channel.send({ type: "item", item, userName, image, text, seconds, big, style, count });
  }

  return { subscribe: channel.subscribe, show, connected: channel.connected };
}

module.exports = { createStage, imageFor, ITEMS, ITEM_DIR };
