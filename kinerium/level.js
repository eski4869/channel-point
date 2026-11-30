"use strict";

// What earns XP. XP is never stored: it is counted from the records of each.
//
//   the day's first message    50   (daily_logins)
//   saying something            5   at most once a minute (chat_minutes)
//   redeeming                   1   per kinerium spent on a paid command and
//                                   not refunded (the redeemed view)
//
// So a redeem raises what someone has used and their XP by the same amount,
// and the day's first message raises what they hold and their XP but not what
// they have used.
const XP_PER_DAY = 50;
const XP_PER_CHAT_MINUTE = 5;
const XP_PER_REDEEMED = 1;

const MAX_LEVEL = 100;

// Each level takes 1000 XP more to reach than the one before: Lv. 2 takes
// 1000, Lv. 3 another 2000, Lv. 100 another 99,000. So reaching level L takes
// 1000 * (1 + 2 + ... + (L - 1)) = 500 * L * (L - 1) XP in all.
//
//   Lv. 2     1,000     Lv. 10      45,000     Lv. 50   1,225,000
//   Lv. 5    10,000     Lv. 20     190,000     Lv. 100  4,950,000
function requiredFor(level) {
  return 500 * level * (level - 1);
}

// The level for this much XP: the highest one whose requirement it meets.
function levelFor(xp) {
  let level = 1;
  while (level < MAX_LEVEL && requiredFor(level + 1) <= xp) {
    level++;
  }
  return level;
}

module.exports = {
  levelFor,
  requiredFor,
  MAX_LEVEL,
  XP_PER_DAY,
  XP_PER_CHAT_MINUTE,
  XP_PER_REDEEMED
};
