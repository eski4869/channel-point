"use strict";

const fs = require("fs");

// A page's version: when its file last changed. An overlay page compares the
// version the server reports with the one it was loaded at, and reloads itself
// when they differ, so OBS never has to be told to refresh it.
function pageVersion(file) {
  return fs.statSync(file).mtimeMs;
}

module.exports = { pageVersion };
