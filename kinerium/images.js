"use strict";

const fs = require("fs");
const path = require("path");

// The kinds of picture an overlay can show, in the order they are preferred:
// dropping a cake.gif next to cake.svg replaces it without touching any code.
const IMAGE_TYPES = {
  ".gif": "image/gif",
  ".png": "image/png",
  ".webp": "image/webp",
  ".svg": "image/svg+xml"
};

// The file in `dir` that pictures `name`: the first of name.gif, .png, .webp
// and .svg that exists.
function findImage(dir, name) {
  for (const type of Object.keys(IMAGE_TYPES)) {
    if (fs.existsSync(path.join(dir, name + type))) {
      return name + type;
    }
  }
  throw new Error(`no image for ${name} in ${dir}`);
}

// A plain file name with a picture's extension: nothing in it can reach
// outside the folder it is looked up in.
const IMAGE_FILE = /^[a-z0-9_-]+\.(gif|png|webp|svg)$/;

// Answers with `file` from `dir`. False when the name is not a picture's.
function serveImage(res, dir, file) {
  if (!IMAGE_FILE.test(file)) {
    return false;
  }

  const full = path.join(dir, file);
  if (!fs.existsSync(full)) {
    res.statusCode = 404;
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.end("no such image");
    return true;
  }

  res.statusCode = 200;
  res.setHeader("Content-Type", IMAGE_TYPES[path.extname(file)]);
  res.end(fs.readFileSync(full));
  return true;
}

module.exports = { findImage, serveImage };
