"use strict";

// What the channel does, as a list.
//
// This replaces Streamer.bot's actions.json: fourteen actions, each of which
// was a dialog holding a URL, triggered by a reward whose name only appeared
// inside that dialog. Nothing about the list could be read, diffed or put back
// after a mistake. Here it is a file, and the ten reward actions that each sent
// one hand-typed URL are ten entries that say what they do.
//
// Each entry is `{ name, on, run }`:
//
//   on.chat      woken by every chat message
//   on.reward    woken by a channel point redemption with that title
//   on.rewardId  the same, pinned to the reward's id instead of its name
//
// `run` is given the event and does the work. It is ordinary async code, so the
// quiz's "ask, wait a minute, answer" is an await and not three sub-actions in
// a GUI.
//
// A note on what the profile switch can and cannot do here. For kinerium
// commands it is complete: the server owns the command, so it can decline it
// and say so. For a real Twitch channel point reward it is not, and Twitch is
// the reason: a reward may only be changed by the application that created it,
// and these were created in the Twitch dashboard. So a reward that a profile
// has turned off can only be ignored - the viewer has already paid and the
// points cannot be given back from here. Making the switch real for rewards
// means this app creating them, which means replacing the ones that exist.

/// Brings the channel point rewards into line with the profile that is on.
///
/// Stands on its own because two things switch modes - the "!" command here
/// and the bare words in events/operator.js - and a second copy of this would
/// be a second answer to "what does speedrun pause".
///
/// Returns a sentence for chat, or null when there was nothing to change or
/// nothing that could be changed. Never throws: a profile change that failed
/// to reach Twitch must still have changed the profile, because the commands
/// obey it either way and half a switch is better than none.
function rewardSync({ profiles, setRewardsPaused, log = () => {} }) {
  return async function applyRewards() {
    if (!setRewardsPaused) {
      return null;
    }

    try {
      const { on, off } = profiles.rewardTitles();
      const stopped = await setRewardsPaused(off, true);
      const started = await setRewardsPaused(on, false);
      const moved = stopped.changed.length + started.changed.length;

      return moved === 0 ? null : ` (${moved} rewards followed)`;
    } catch (err) {
      log(`could not move the rewards: ${err.message}`);
      return " (the rewards could not be changed)";
    }
  };
}

function createActions({
  say,
  broker,
  video,
  quiz,
  news,
  chat,
  notifier,
  profiles,
  wait,
  setRewardsPaused = null,
  operator = null,
  streamOnline = () => ({ streamId: null, continued: false }),
  streamOffline = () => null,
  log = () => {}
}) {
  /// A reward whose only job is to play a video.
  ///
  /// Five of the old actions were this, differing in one word of a URL.
  function videoReward(title, type, group) {
    return {
      name: `reward:${type}`,
      on: { reward: title },
      async run(item) {
        if (!rewardAllowed(group, item)) {
          return "off";
        }

        if (!video(type)) {
          // The old action had nowhere to put this: Streamer.bot fetched the
          // URL, got a 404, and that was the end of it. The viewer had paid
          // and heard nothing.
          await say(
            `${item.userName}: there are no ${type} videos right now, sorry.`
          );
          return "empty";
        }

        return "played";
      }
    };
  }

  /// A reward whose only job is to send one command to Jump King.
  function brokerReward(title, target, command, group) {
    return {
      name: `reward:${command}`,
      on: { reward: title },
      async run(item) {
        if (!rewardAllowed(group, item)) {
          return "off";
        }

        await broker(target, { command });
        return "sent";
      }
    };
  }

  const applyRewards = rewardSync({ profiles, setRewardsPaused, log });

  /// Whether a reward may act under the profile that is on.
  ///
  /// Says so in chat when it may not. The viewer has spent their points either
  /// way, and silence is the one answer that makes them spend more trying
  /// again.
  function rewardAllowed(group, item) {
    if (profiles.isRewardGroupOn(group)) {
      return true;
    }

    log(`${item.rewardTitle} ignored: ${group} is off`);

    // This one should be impossible now: a reward the mode has turned off is
    // paused, so it cannot be redeemed in the first place. It survives for
    // the gap between a mode changing and Twitch applying the pause, and for
    // a reward this application does not own and therefore cannot pause.
    say(
      `${item.userName}: ${item.rewardTitle} can't be used right now - the ` +
        `stream is in ${profiles.status().name} mode. Sorry, the channel ` +
        "points for it cannot be given back."
    ).catch(() => {});

    return false;
  }

  return [
    // --- Videos. Five rewards, one behaviour. ---
    videoReward("Short Movie", "short-movie", "videos"),
    videoReward("Throw 1", "throw1", "videos"),
    videoReward("Throw 100", "throw100", "videos"),
    videoReward("Deadge", "deadge", "videos"),
    videoReward("Premium Movie", "premium-movie", "videos"),

    // --- Jump King. ---
    brokerReward("Super Saiyan", "super_saiyan", "activate", "jumpking"),
    brokerReward("Kamehameha", "super_saiyan", "kamehameha", "jumpking"),
    brokerReward("Random Emote", "emote", "random", "jumpking"),

    // --- The quiz: the one old action with logic of its own. ---
    {
      name: "reward:quiz",
      on: { reward: "Quiz" },
      async run(item) {
        if (!rewardAllowed("chat", item)) {
          return "off";
        }

        const prompt = await quiz();
        await say(`Quiz: ${prompt.question}`);

        // A minute for chat to think, then the answer. This was a Delay
        // sub-action; a restart inside it loses the answer, exactly as it did
        // before.
        await wait(60_000);
        await say(`Answer: ${prompt.answer}`);
        return "asked";
      }
    },

    {
      name: "reward:news",
      on: { reward: "News" },
      async run(item) {
        if (!rewardAllowed("chat", item)) {
          return "off";
        }

        await say(`News: ${await news()}`);
        return "said";
      }
    },

    // --- The profile switch, from chat. ---
    //
    // The whole point of the switch is that it is used between runs, when
    // nobody wants to alt-tab to a browser. So it is a chat command.
    //
    // The broadcaster and the moderators only. A viewer who could start a
    // speedrun profile could also end one, in the middle of a run, which is
    // the opposite of what it is for.
    {
      name: "profile",
      on: { chat: true },
      async run(item) {
        // Two ways in. `!speedrun` is each mode's own name, which is what
        // gets typed between runs when nobody wants to remember a syntax.
        // `!mode` is for asking what is on, and for the modes that come
        // later without this needing to hear about them.
        const word = /^[!！](\S+)\s*(\S*)/.exec(item.text);
        if (!word) {
          return null;
        }

        const named = word[1].toLowerCase();
        const isAsk = named === "mode" || named === "profile";

        if (!isAsk && !profiles.names().includes(named)) {
          return null;
        }

        const wanted = isAsk ? word[2].toLowerCase() : named;
        const now = profiles.status();

        if (wanted === "") {
          await say(
            `Mode: ${now.name} - ${now.says}. ` +
              `Switch with: ${profiles.names().map((n) => "!" + n).join(" ")}`
          );
          return "said";
        }

        if (!item.isBroadcaster && !item.isMod) {
          await say(`${item.userName}: only the streamer can change the mode.`);
          return "refused";
        }

        const set = profiles.set(wanted);
        if (!set) {
          await say(
            `${item.userName}: no mode called "${wanted}". ` +
              `Try: ${profiles.names().map((n) => "!" + n).join(" ")}`
          );
          return "unknown";
        }

        // The rewards follow the profile, so a viewer cannot spend points on
        // something that is not going to happen. Only the ones this
        // application created can be paused; the rest are reported by
        // bin/twitch-rewards.js and need migrating once.
        const paused = await applyRewards();

        await say(
          `Mode: ${wanted} - ${set.says}` +
            (paused === null ? "" : paused)
        );
        return "set";
      }
    },

    // --- The broadcaster's own commands, with no "!" in front. ---
    //
    // events/operator.js decides whether a message is one at all, and answers
    // nothing for the ones that are not - which is almost all of them.
    {
      name: "operator",
      on: { chat: true },
      async run(item) {
        const answer = operator === null ? null : await operator.run(item);
        if (answer === null) {
          return null;
        }

        await say(answer);
        return "answered";
      }
    },

    // --- The stream going on and off air. ---
    //
    // What these are for is the run of streams somebody has turned up to: a
    // streak counted in streams rather than calendar days, so coming to every
    // stream keeps it whether that is daily or weekly. The opening video goes
    // here too, when there is one.
    {
      name: "stream:online",
      on: { stream: "online" },
      async run(item) {
        // Only a live stream is one somebody can turn up to. A rerun is a
        // recording being played back, and a premiere an uploaded video.
        if (item.type !== "live") {
          log(`stream: on air as ${item.type} - not counted`);
          return "ignored";
        }

        const { streamId, continued } = streamOnline({ twitchId: item.streamId });

        log(
          continued
            ? `stream: back on air, still stream ${streamId}`
            : `stream: on air, stream ${streamId}`
        );

        return continued ? "continued" : "started";
      }
    },

    {
      name: "stream:offline",
      on: { stream: "offline" },
      async run() {
        const streamId = streamOffline();
        log(
          streamId === null
            ? "stream: off air, but none was on"
            : `stream: off air, stream ${streamId}`
        );
        return "ended";
      }
    },

    // --- Kinerium: every chat message, in and out. ---
    //
    // The one action that was always right in Streamer.bot, because it already
    // worked this way: take the whole message, let the server decide, say
    // whatever comes back. Everything above is being moved into this shape.
    {
      name: "kinerium",
      on: { chat: true },
      async run(item) {
        const { reply } = await chat({
          userId: item.userId,
          userName: item.userName,
          login: item.login,
          message: item.text
        });

        if (reply === "") {
          return "quiet";
        }

        await say(reply);
        return "answered";
      }
    }
  ];
}

/// The time-driven actions. Declared apart from the event-driven ones because
/// nothing wakes them but the clock.
function startSchedule({
  schedule,
  say,
  notifier,
  observeOnly = false,
  log = () => {}
}) {
  // Not started while only observing, and taking it out is not optional.
  // `notifier.take()` removes what it returns, so this job running beside
  // Streamer.bot's ten-second poll would not duplicate messages - it would
  // steal them. Half of what the server had to say would go out under this
  // system and half under the other, which is worse than either.
  if (observeOnly) {
    log("schedule: kinerium-notify not started (observing)");
    return;
  }

  // What the server has to say on its own - a prediction closing, a race
  // paying out. Streamer.bot asked for this every ten seconds over HTTP and
  // said whatever came back; the only change is that the question and the
  // answer are now in the same process.
  schedule.every("kinerium-notify", 10, async () => {
    const waiting = notifier.take();
    if (waiting !== "") {
      await say(waiting);
    }
  });

  log("schedule: kinerium-notify every 10s");

  // A heartbeat, for proving the time-driven path works.
  //
  // The notify job is a poor thing to test with: it only speaks when the
  // server happens to have something to say, so silence from it means either
  // "broken" or "nothing happened", and those look identical. This says
  // something every time, so silence means broken.
  //
  // Off unless asked for, because a channel that says the time every minute
  // for ever is not a feature. TWITCH_HEARTBEAT=60 for every sixty seconds.
  const beat = Number(process.env.TWITCH_HEARTBEAT);
  if (Number.isFinite(beat) && beat > 0) {
    let beats = 0;

    schedule.every("heartbeat", beat, async () => {
      beats += 1;
      const at = new Date().toLocaleTimeString("en-GB");
      await say(`heartbeat ${beats} at ${at} - the timer works.`);
    });

    log(`schedule: heartbeat every ${beat}s (TWITCH_HEARTBEAT)`);
  }
}

module.exports = { createActions, startSchedule, rewardSync };
