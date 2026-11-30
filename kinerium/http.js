"use strict";

const fs = require("fs");
const path = require("path");
const { serveImage } = require("./images");
const { pageVersion } = require("./page-version");

// Twitch's permanent account id: digits only.
const USER_ID_PATTERN = /^\d{1,20}$/;

// Twitch login names are letters, digits and underscores. This is Streamer.bot's
// %userName% - "the login name of the user". %user% is the display name, which
// can be anything; refusing it here keeps it from being stored as if it were a
// login name when the wrong variable is configured.
const USER_NAME_PATTERN = /^\w{1,64}$/;

// A Twitch chat message is at most 500 characters. Anything far past that is
// not one.
const MAX_MESSAGE_LENGTH = 2000;

function respond(res, statusCode, text) {
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  res.end(text);
}

// Turns an HTTP request into one chat message for the chat module, and its
// answer back into an HTTP response. Nothing about what a message means is
// decided here.
//
// Returns true when the request was this module's and has been answered, false
// when the router should carry on.
//
// GET, not POST, because Streamer.bot's Fetch URL can only send GET; anything
// else needs a C# sub-action on the Streamer.bot side. The message arrives
// URL-encoded by Streamer.bot (%rawInputUrlEncoded%), which is what makes it
// safe to carry in a URL whatever was typed.
function createHandler(chat) {
  return async function handle(req, res, url) {
    if (url.pathname !== "/kinerium/chat") {
      return false;
    }

    if (req.method !== "GET") {
      respond(res, 405, "GET only");
      return true;
    }

    const userId = url.searchParams.get("user_id");
    const userName = url.searchParams.get("user_name");
    const message = url.searchParams.get("message");

    if (userId === null || !USER_ID_PATTERN.test(userId)) {
      respond(res, 400, "user_id must be digits");
      return true;
    }

    if (userName === null || !USER_NAME_PATTERN.test(userName)) {
      respond(res, 400, "user_name must be letters, digits or _");
      return true;
    }

    if (message === null || message.length > MAX_MESSAGE_LENGTH) {
      respond(res, 400, "message is required and at most 2000 characters");
      return true;
    }

    const { paid, reply } = await chat.onMessage({ userId, userName, message });

    if (paid.firstTime) {
      console.log(`kinerium first-time bonus ${userId} (${userName})`);
    }

    if (paid.daily) {
      console.log(`kinerium login bonus ${userId} (${userName})`);
    }

    if (reply !== "") {
      console.log(`kinerium reply to ${userName}: ${reply}`);
    }

    // The body is what Streamer.bot says in chat. Empty means "say nothing".
    // The message itself is not stored or logged.
    respond(res, 200, reply);
    return true;
  };
}

// GET /kinerium/notify: what the server has to say on its own, for Streamer.bot
// to say in chat. Streamer.bot asks every few seconds; the body is one chat
// message, or empty for nothing.
//
// The two endpoints are the two directions: /kinerium/chat carries chat to the
// server and its answer straight back, /kinerium/notify carries what the server
// says unprompted.
function createNotifyHandler(notifier) {
  return function handle(req, res, url) {
    if (url.pathname !== "/kinerium/notify") {
      return false;
    }

    if (req.method !== "GET") {
      respond(res, 405, "GET only");
      return true;
    }

    const said = notifier.take();
    if (said !== "") {
      console.log(`kinerium notify: ${said}`);
    }

    respond(res, 200, said);
    return true;
  };
}

// An OBS browser source: GET <route> is the page, and the page asks
// GET <route>/state, every few seconds, for what to show - and the page's
// version (`page`), to reload itself when that changes (see page-version.js).
//
// `visible` rides along with the state the page already asks for, so whether
// an overlay is on screen is decided here rather than in the page: in the page
// it would be spread across the files, buried in the drawing code, and out of
// reach of anything but an edit. The page only obeys. See profiles.js for
// which mode shows which.
function createBrowserSourceHandler(route, pageFile, state, isVisible = () => true) {
  const page = path.join(__dirname, pageFile);

  return function handle(req, res, url) {
    if (url.pathname !== route && url.pathname !== route + "/state") {
      return false;
    }

    if (req.method !== "GET") {
      respond(res, 405, "GET only");
      return true;
    }

    if (url.pathname === route) {
      res.statusCode = 200;
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.end(fs.readFileSync(page));
      return true;
    }

    res.statusCode = 200;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.end(JSON.stringify({
      ...state(),
      page: pageVersion(page),
      visible: isVisible()
    }));
    return true;
  };
}

const HORSE_IMAGES = "/kinerium/bar/horses/";

// The bar overlay, below the game: GET /kinerium/bar is the page; it asks
// GET /kinerium/bar/state every second for what is going on - an open janken
// round or race, a prediction, the command list - holds GET /kinerium/bar/events
// open to be sent what happens at a moment (a slot spin, a janken result, a
// race), and loads the runners' pictures from GET /kinerium/bar/horses/<file>.
function createBarHandler(bar, state, horseDir, isVisible) {
  const page = createBrowserSourceHandler("/kinerium/bar", "bar.html", state, isVisible);

  return function handle(req, res, url) {
    const horse = url.pathname.startsWith(HORSE_IMAGES);
    if (url.pathname !== "/kinerium/bar/events" && !horse) {
      return page(req, res, url);
    }

    if (req.method !== "GET") {
      respond(res, 405, "GET only");
      return true;
    }

    if (horse) {
      return serveImage(res, horseDir, url.pathname.slice(HORSE_IMAGES.length));
    }

    bar.subscribe(res);
    return true;
  };
}

// The ranking overlay: who has redeemed the most. `board()` gives the rows.
function createRankingOverlayHandler(board, isVisible) {
  return createBrowserSourceHandler(
    "/kinerium/ranking", "ranking.html", () => ({ ranking: board() }), isVisible
  );
}

const ITEM_IMAGES = "/kinerium/stage/items/";

// The stage overlay: GET /kinerium/stage is the full-screen page, which holds
// GET /kinerium/stage/events open to be sent items as they are redeemed, and
// loads their images from GET /kinerium/stage/items/<file>. Only plain file
// names in the items folder are served, so no path can reach anything else.
function createStageHandler(stage, itemDir) {
  const page = path.join(__dirname, "stage.html");

  return function handle(req, res, url) {
    const item = url.pathname.startsWith(ITEM_IMAGES);
    if (url.pathname !== "/kinerium/stage" && url.pathname !== "/kinerium/stage/events" && !item) {
      return false;
    }

    if (req.method !== "GET") {
      respond(res, 405, "GET only");
      return true;
    }

    if (url.pathname === "/kinerium/stage") {
      res.statusCode = 200;
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.end(fs.readFileSync(page));
      return true;
    }

    if (url.pathname === "/kinerium/stage/events") {
      stage.subscribe(res);
      return true;
    }

    return serveImage(res, itemDir, url.pathname.slice(ITEM_IMAGES.length));
  };
}

module.exports = {
  createHandler,
  createNotifyHandler,
  createBarHandler,
  createRankingOverlayHandler,
  createStageHandler
};
