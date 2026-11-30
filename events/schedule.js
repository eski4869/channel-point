"use strict";

/// The time-driven source of events.
///
/// Two different things used to do this job from outside the app, and both are
/// here now:
///
///   - Streamer.bot's Timer triggers, which fired an action every so many
///     seconds. `every()` is that.
///   - its Delay sub-action, which held an action part-way through - the quiz
///     waits a minute between asking and answering. `wait()` is that.
///
/// `wait` is deliberately only a promise and not a stored, resumable thing. A
/// restart in the middle of one loses the rest of whatever was waiting, which
/// is what the Delay sub-action did too: the quiz would ask and never answer.
/// Making it survive a restart means a durable queue, and that is worth
/// building when something needs it, not before.
function createSchedule({ log = () => {} } = {}) {
  const jobs = new Map();
  let stopped = false;

  /// Runs `work` every `seconds`, by name.
  ///
  /// The next run is scheduled after the last one finishes rather than on a
  /// fixed interval, so a job that takes longer than its period falls behind
  /// instead of piling up copies of itself. Ten seconds of a job that takes
  /// twelve was one of the ways "every pause makes the lag worse" happened
  /// elsewhere in this project, and the fix is the same shape.
  function every(name, seconds, work) {
    if (jobs.has(name)) {
      throw new Error(`there is already a job called ${name}`);
    }

    const job = { name, seconds, timer: null, running: false };
    jobs.set(name, job);

    async function tick() {
      if (stopped) {
        return;
      }

      job.running = true;
      try {
        await work();
      } catch (err) {
        // A job throwing must not be the end of that job. It runs again next
        // time, and the reason is worth knowing about.
        log(`job ${name} failed: ${err.stack || err.message}`);
      } finally {
        job.running = false;
      }

      if (!stopped) {
        job.timer = setTimeout(tick, seconds * 1000);
      }
    }

    job.timer = setTimeout(tick, seconds * 1000);
    return job;
  }

  /// Holds for a while, part-way through an action.
  function wait(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function stop() {
    stopped = true;
    for (const job of jobs.values()) {
      if (job.timer) {
        clearTimeout(job.timer);
        job.timer = null;
      }
    }
  }

  function status() {
    return [...jobs.values()].map(({ name, seconds, running }) => ({
      name,
      seconds,
      running
    }));
  }

  return { every, wait, stop, status };
}

module.exports = { createSchedule };
