"use strict";

// A radio program is a string of frame-based input steps that Radio Control Mod
// plays back in Jump King: `jr35 w10 l5`, or `jr35w10l5` with the spaces left
// out where the boundaries are unambiguous.
//
// This reads the same grammar the mod does, for one reason: the kineko channel
// forwards what chat says straight to the game, and a channel's chat is mostly
// not programs. Deciding here whether a message is one keeps conversation from
// reaching the broker at all, rather than sending everything and letting the
// mod refuse most of it.
//
// The grammar, from the mod's README:
//
//   j, jr, jl, r, l, w   hold that input, for the given number of frames
//   o, p                 press Snake, press Boots - no frame count
//
// A count may be left out, and then it is 35: a full jump charges for 36
// frames, one of which is the release, so 35 is a full-power jump. Only `j`
// combines with a following `l` or `r`, so `jrl` is `jr` then `l`.

const DEFAULT_FRAMES = 35;

// Longest first, so `jr` is never read as `j` followed by a stray `r`.
const HOLDS = ["jr", "jl", "j", "r", "l", "w"];
const PRESSES = ["o", "p"];

// A step of more than this is not a jump, it is a mistake or somebody holding
// the channel hostage: ten seconds of one input at sixty frames a second.
const MAX_FRAMES_PER_STEP = 600;

// And a program cannot run for longer than this in total, for the same reason.
const MAX_FRAMES_TOTAL = 1800;

/// Reads a program into its steps.
///
/// Returns `{ steps, frames }` for something that is a program, and
/// `{ error }` for something that is not - which includes ordinary chat, so a
/// returned error is usually not worth saying out loud.
function readProgram(text) {
  const source = String(text).replace(/[\s,]+/g, "").toLowerCase();

  if (source === "") {
    return { error: "empty" };
  }

  const steps = [];
  let frames = 0;
  let at = 0;

  while (at < source.length) {
    const press = PRESSES.find((p) => source.startsWith(p, at));
    if (press) {
      steps.push({ input: press, frames: 1 });
      frames += 1;
      at += press.length;
      continue;
    }

    const hold = HOLDS.find((h) => source.startsWith(h, at));
    if (!hold) {
      return { error: `not a program at "${source.slice(at, at + 8)}"` };
    }

    at += hold.length;

    let digits = "";
    while (at < source.length && source[at] >= "0" && source[at] <= "9") {
      digits += source[at];
      at += 1;
    }

    const held = digits === "" ? DEFAULT_FRAMES : Number(digits);
    if (held < 1) {
      return { error: `${hold}${digits} holds for no frames` };
    }
    if (held > MAX_FRAMES_PER_STEP) {
      return { error: `${hold}${digits} is longer than ${MAX_FRAMES_PER_STEP} frames` };
    }

    steps.push({ input: hold, frames: held });
    frames += held;

    if (frames > MAX_FRAMES_TOTAL) {
      return { error: `the program runs longer than ${MAX_FRAMES_TOTAL} frames` };
    }
  }

  return { steps, frames };
}

/// Whether a message is a program at all. The question the chat handler asks.
function isProgram(text) {
  return readProgram(text).steps !== undefined;
}

module.exports = {
  readProgram,
  isProgram,
  DEFAULT_FRAMES,
  MAX_FRAMES_PER_STEP,
  MAX_FRAMES_TOTAL
};
