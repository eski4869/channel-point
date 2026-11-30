"use strict";

const fs = require("fs");
const path = require("path");

const STATE_FILE = path.join(__dirname, "profile.state");

// What chat can do, in groups, and which groups each profile leaves on.
//
// The reason this exists: during a speedrun some of what chat can do has to
// stop - a Super Saiyan aura mid-run is somebody else's decision about your
// attempt - and stopping it one command at a time, in thirty separate
// Streamer.bot dialogs, was not something anybody was going to do between runs.
// One word here does it.
//
// Groups name commands rather than commands naming their group, so this file is
// the only one that knows about policy. kinerium/commands.js stays a list of
// what the commands *are*.

const GROUPS = {
  // Reach into the game and change the run. The ones a speedrun cannot have.
  jumpking: ["ssj", "kamehameha", "genkidama", "dragonball"],

  // Take over the screen for as long as the video lasts.
  videos: ["movie", "premium", "throw", "throw100", "deadge"],

  // Drawn over the stage and gone in a few seconds.
  stage: ["heart", "cake", "hanabi", "rocket"],

  // Bets. They cost the players points and cost the run nothing.
  games: ["janken", "keiba", "slot", "bet"],

  // Costs nothing, changes nothing.
  info: ["balance", "ranking", "omikuji", "commands", "help", "weather"]
};

// The kinerium overlays, by the name their page is served under. Hiding one is
// not stopping what it shows: a hidden bar does not pause a race, which still
// runs and still pays out, unseen. Stopping the games is what the kinerium
// groups above do.
const VIEWS = ["bar", "ranking"];

// The radio channel sends one kind of thing - the frame programs that are the
// channel's whole point - so it has one group.
const RADIO_GROUPS = ["program"];

// The Twitch channel point rewards still wired to this server, by the `type`
// their redemption asks for. These are real rewards with real reward ids, not
// kinerium commands, and that is the part of the bulk switch that Twitch has
// the last word on: a reward may only be changed by the application that
// created it, and these were created elsewhere.
// Reward titles, as the channel actually spells them, because the title is
// what both halves of this use: the router matches a redemption by it, and
// pausing looks a reward up by it.
const REWARD_GROUPS = {
  videos: ["Short Movie", "Throw 1", "Throw 100", "Deadge", "Premium Movie"],
  chat: ["Quiz", "News"],
  jumpking: ["Super Saiyan", "Kamehameha", "Random Emote"]
};

// The modes the stream runs in.
//
// A mode is two things at once, and the second one is why it is state rather
// than a filter applied where it is needed. It decides what chat may do, and
// it is a fact about the stream that other things can be built on: the overlay
// is meant to lay itself out differently per mode, so the mode has to be
// something a page can read and be told about, not a condition buried inside
// whatever happens to check it.
//
// Each mode's name is also its chat command, so `!speedrun` switches to
// speedrun. A mode that restricts nothing is still worth having for that
// second job.
const PROFILES = {
  // Everything on. What an ordinary stream runs.
  normal: {
    says: "everything is on",
    kinerium: Object.keys(GROUPS),
    rewards: Object.keys(REWARD_GROUPS),
    radio: RADIO_GROUPS,
    views: VIEWS
  },

  // A run that is going to be submitted. Only the things that change the game
  // itself come off: the aura, the kamehameha, the emote. Videos and stage
  // effects play on the overlay and never touch Jump King, so there is no
  // reason a run cannot have them.
  speedrun: {
    says: "speedrun: nothing that changes the game",
    kinerium: ["videos", "stage", "games", "info"],
    rewards: ["videos", "chat"],
    radio: [],

    // Both, until somebody says otherwise. Which overlays a speedrun should
    // show is a question about how the stream looks, not something to guess
    // at: take one out of this list and it is hidden in speedrun.
    views: VIEWS
  },

  // A custom map. Nothing is restricted - this is here because the mode is
  // read by more than the permission checks, and a custom map is a different
  // kind of stream to look at even when chat can do all the same things.
  custommap: {
    says: "custom map",
    kinerium: Object.keys(GROUPS),
    rewards: Object.keys(REWARD_GROUPS),
    radio: RADIO_GROUPS,
    views: VIEWS
  }
};

const DEFAULT_PROFILE = "normal";

/// Which profile is on, and what that means for a given command.
///
/// Kept in a file beside the database rather than in memory: a restart in the
/// middle of a run must not quietly turn everything back on.
function createProfiles({ file = STATE_FILE, log = () => {} } = {}) {
  let current = read();

  function read() {
    try {
      const name = fs.readFileSync(file, "utf8").trim();
      return PROFILES[name] ? name : DEFAULT_PROFILE;
    } catch {
      return DEFAULT_PROFILE;
    }
  }

  function write(name) {
    fs.writeFileSync(file, name + "\n");
  }

  function profile() {
    return PROFILES[current];
  }

  /// Whether a kinerium command may run. A command in no group is on: a new
  /// command works without this file having to hear about it first, which
  /// matters because the alternative is a command that silently does nothing.
  function isCommandOn(name) {
    const group = Object.keys(GROUPS).find((g) => GROUPS[g].includes(name));
    return group === undefined || profile().kinerium.includes(group);
  }

  /// Whether an overlay should be on screen.
  ///
  /// Asked by the handler that serves the overlay its state every second, so
  /// the page hears about a mode change on its next poll without anything
  /// having to push it. See kinerium/http.js.
  function isViewOn(name) {
    return profile().views.includes(name);
  }

  /// Whether a radio channel group may run.
  function isRadioGroupOn(group) {
    return profile().radio.includes(group);
  }

  /// Whether a channel point reward group may act.
  ///
  /// Only ever consulted after the viewer has already paid, because Twitch does
  /// not let this application take a reward off the list or give the points
  /// back - the reward belongs to whatever created it. So this answers "should
  /// it happen", never "could it have been asked for".
  function isRewardGroupOn(group) {
    return profile().rewards.includes(group);
  }

  /// The reward titles this profile wants redeemable, and the ones it does
  /// not. Both lists, because a profile change has to put back what the last
  /// one took away as well as take away its own.
  function rewardTitles() {
    const on = [];
    const off = [];

    for (const [group, titles] of Object.entries(REWARD_GROUPS)) {
      (profile().rewards.includes(group) ? on : off).push(...titles);
    }

    return { on, off };
  }

  // Told whenever the mode changes, so a page showing one mode does not have
  // to wait for its next poll to find out it is showing the wrong one.
  const watchers = new Set();

  function onChange(listener) {
    watchers.add(listener);
    return () => watchers.delete(listener);
  }

  function set(name) {
    if (!PROFILES[name]) {
      return null;
    }

    const before = current;
    current = name;
    write(name);
    log(`mode: ${name} - ${PROFILES[name].says}`);

    if (before !== name) {
      for (const watcher of watchers) {
        try {
          watcher(status());
        } catch (err) {
          log(`a mode watcher failed: ${err.message}`);
        }
      }
    }

    return PROFILES[name];
  }

  function status() {
    return {
      name: current,
      says: profile().says,
      kinerium: profile().kinerium,
      rewards: profile().rewards,
      radio: profile().radio,
      views: profile().views
    };
  }

  function names() {
    return Object.keys(PROFILES);
  }

  /// What a command that is off answers.
  ///
  /// It has to say three things, because leaving any of them out sends the
  /// viewer back to try again: that it did not run, that the mode is why, and
  /// that the mode is a thing the stream is in right now rather than a
  /// permanent state of the command. "(speedrun)" in brackets said the second
  /// of those to somebody who already knew it.
  function refusal(name) {
    return (
      `!${name} can't be used right now - the stream is in ${current} mode. ` +
      "No kinerium was spent."
    );
  }

  return {
    isCommandOn,
    isViewOn,
    isRadioGroupOn,
    isRewardGroupOn,
    rewardTitles,
    onChange,
    set,
    status,
    names,
    refusal
  };
}

module.exports = {
  createProfiles,
  GROUPS,
  PROFILES,
  RADIO_GROUPS,
  REWARD_GROUPS,
  VIEWS,
  DEFAULT_PROFILE
};
