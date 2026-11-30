"use strict";

const { levelFor } = require("./level");

// How many people the ranking overlay shows: ten, with room to spare.
const BOARD_SIZE = 10;

// The rows the ranking overlay shows: the people with the most XP, with their
// rank (equal XP shares one), level, XP and how much they have redeemed.
function rankingBoard(kinerium) {
  return kinerium.ranking(BOARD_SIZE).map((row) => ({
    rank: row.rank,
    userName: row.userName,
    level: levelFor(row.xp),
    xp: row.xp,
    used: row.used
  }));
}

module.exports = { rankingBoard, BOARD_SIZE };
