"use strict";

// Things said in chat that send something across the stage overlay, free,
// every time: a whole message that is just one of these, checked after
// trimming and in lower case. Nothing is said in chat and nothing is recorded
// - they are not redeems - so nobody spends kinerium by accident.
//
//   "gg", "GG", "ｇｇ", "gg!", "ggg", "ggs", "!gg"           a rocket, a cracker or balloons, at random
//   "おめでとう", "おめでとうございます", "おめ", "congrats",
//   "gz", "🎉"                                              a cracker
//   "gl", "GL", "!gl", "がんばれ", "がんばって", "頑張れ",
//   "ファイト", and any of them with "です" ("がんばです")    penlights
//   "おはようございます", "こんにちは", "こんばんは", "Hi"     the greeting itself, thrown as words
//
// Adding one is adding a line: what it can send, the pattern, and whether the
// words said are what is shown (`says`).
const CHEERS = [
  { items: ["rocket", "cracker", "balloon"], pattern: /^[!！]?[gｇ]{2,}[sｓ]?[!！]*$/ },
  {
    items: ["cracker"],
    pattern: /^(おめでとうございます|おめでとう|おめでとー|おめでと|おめ|omedetou|omedeto|congratulations|congrats|grats|gz|🎉+)[!！~～〜ー]*$/u
  },
  {
    items: ["penlight"],
    pattern: /^([!！]?[gｇ][lｌ]|がんばって|がんばれ|がんば|ガンバッテ|ガンバレ|ガンバ|頑張って|頑張れ|ファイト|ふぁいと)(です)?[!！~～〜ー]*$/u
  },
  {
    items: ["greeting"],
    pattern: /^(おはようございます|おはよう|こんにちは|こんにちわ|こんばんは|こんばんわ|hi|hello)[!！~～〜ー]*$/u,
    says: true
  }
];

// The cheer a chat message is - { items, says } - or null.
function cheerFor(message) {
  const said = message.trim().toLowerCase();
  return CHEERS.find((cheer) => cheer.pattern.test(said)) ?? null;
}

// Free, a cheer carries no name: the stage is sent none.
function createCheers({ stage, random = Math.random }) {
  function onMessage({ message }) {
    const cheer = cheerFor(message);

    // With no overlay open nobody would see it.
    if (cheer === null || stage.connected() === 0) {
      return;
    }

    const item = cheer.items[Math.floor(random() * cheer.items.length)];
    stage.show(item, null, cheer.says ? message.trim() : undefined);
  }

  return { onMessage };
}

module.exports = { createCheers, cheerFor, CHEERS };
