"use strict";

const { pageVersion } = require("./page-version");

// A Server-Sent Events channel to the overlay pages that hold it open: each
// page keeps GET .../events open and is sent every event as it happens, so it
// shows at once instead of on the page's next poll. Pages reconnect by
// themselves after the server restarts.
//
// With `page`, the file the page is, each page is also told the page's version
// when it connects and every so often after, and reloads itself when that
// changes (see page-version.js).
function createBroadcast({ page } = {}) {
  const listeners = new Set();

  // What keeps an idle connection from being dropped: word of the page's
  // version, or else a comment.
  function ping(res) {
    res.write(page === undefined
      ? ": ping\n\n"
      : `data: ${JSON.stringify({ type: "page", version: pageVersion(page) })}\n\n`);
  }

  function subscribe(res) {
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store",
      Connection: "keep-alive"
    });
    // How soon the page reconnects after the server restarts.
    res.write("retry: 2000\n\n");
    if (page !== undefined) {
      ping(res);
    }
    listeners.add(res);

    const timer = setInterval(() => ping(res), 15000);
    res.on("close", () => {
      clearInterval(timer);
      listeners.delete(res);
    });
  }

  function send(event) {
    const data = `data: ${JSON.stringify(event)}\n\n`;
    for (const res of listeners) {
      res.write(data);
    }
  }

  return { subscribe, send, connected: () => listeners.size };
}

module.exports = { createBroadcast };
