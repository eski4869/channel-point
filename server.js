const http = require("http");
const https = require("https");
const fs = require("fs");
const path = require("path");

const PORT = 8080;
const HOST = "127.0.0.1";
const redeemTypes = new Set([
  "short-movie",
  "premium-movie",
  "throw1",
  "throw100",
  "deadge",
  "quiz",
  "news",
  "super-saiyan",
  "kamehameha"
]);

let playId = 0;
let effectId = 0;
const queue = [];
const kamehamehaQueue = [];
const kamehamehaStatePath = path.join(__dirname, "kamehameha.state");
const superSaiyanStatePath = path.join(__dirname, "super_saiyan.state");
const kamehamehaQueueIntervalMs = 7000;
let isKamehamehaRunning = false;

function send(res, statusCode, contentType, body) {
  res.statusCode = statusCode;
  res.setHeader("Content-Type", contentType);
  res.end(body);
}

function triggerStateFile(filePath) {
  fs.writeFileSync(filePath, String(Date.now()));
}

function enqueueKamehameha() {
  effectId++;
  kamehamehaQueue.push({ id: effectId });
  processKamehamehaQueue();
  return effectId;
}

function processKamehamehaQueue() {
  if (isKamehamehaRunning) {
    return;
  }

  const item = kamehamehaQueue.shift();

  if (!item) {
    return;
  }

  isKamehamehaRunning = true;
  triggerStateFile(kamehamehaStatePath);
  console.log("kamehameha redeemed", item.id);

  setTimeout(() => {
    isKamehamehaRunning = false;
    processKamehamehaQueue();
  }, kamehamehaQueueIntervalMs);
}

function htmlDecode(text) {
  return text
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

function getText(url) {
  return new Promise((resolve, reject) => {
    https.get(url, (response) => {
      let body = "";

      response.setEncoding("utf8");
      response.on("data", (chunk) => {
        body += chunk;
      });
      response.on("end", () => {
        if (response.statusCode < 200 || response.statusCode >= 300) {
          reject(new Error(`HTTP ${response.statusCode}: ${body}`));
          return;
        }

        resolve(body);
      });
    }).on("error", reject);
  });
}

async function getJson(url) {
  return JSON.parse(await getText(url));
}

async function fetchQuizPrompt() {
  const data = await getJson("https://official-joke-api.appspot.com/jokes/random");
  const question = data && data.setup;
  const answer = data && data.punchline;

  if (typeof question !== "string" || question.length === 0) {
    throw new Error("quiz question not found");
  }

  if (typeof answer !== "string" || answer.length === 0) {
    throw new Error("quiz answer not found");
  }

  return {
    question,
    answer
  };
}

function stripCdata(text) {
  return text.replace(/^<!\[CDATA\[/, "").replace(/\]\]>$/, "");
}

async function fetchNewsTitle() {
  const rss = await getText("https://www.natureasia.com/ja-jp/rss/nature");
  const items = Array.from(rss.matchAll(/<item>[\s\S]*?<title>([\s\S]*?)<\/title>[\s\S]*?<\/item>/g));

  if (items.length === 0) {
    throw new Error("news title not found");
  }

  const item = items[Math.floor(Math.random() * items.length)];
  return htmlDecode(stripCdata(item[1]).trim());
}

function listVideos(type) {
  const dir = path.join(__dirname, "videos", type);

  if (!fs.existsSync(dir)) {
    return [];
  }

  return fs.readdirSync(dir)
    .filter((name) => {
      const lowerName = name.toLowerCase();
      return lowerName.endsWith(".mp4") || lowerName.endsWith(".webm");
    })
    .sort();
}

function pickRandomVideo(type) {
  const videos = listVideos(type);

  if (videos.length === 0) {
    return "";
  }

  const index = Math.floor(Math.random() * videos.length);
  return `/videos/${type}/${encodeURIComponent(videos[index])}`;
}

function serveStaticFile(reqPath, res) {
  const decodedPath = decodeURIComponent(reqPath);
  const root = __dirname;
  const filePath = path.normalize(path.join(root, decodedPath));

  if (!filePath.startsWith(root)) {
    send(res, 403, "text/plain", "forbidden");
    return;
  }

  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    send(res, 404, "text/plain", "not found");
    return;
  }

  const ext = path.extname(filePath).toLowerCase();
  const contentTypes = {
    ".html": "text/html",
    ".css": "text/css",
    ".js": "application/javascript",
    ".mp4": "video/mp4",
    ".webm": "video/webm",
    ".json": "application/json"
  };

  send(res, 200, contentTypes[ext] || "application/octet-stream", fs.readFileSync(filePath));
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${HOST}:${PORT}`);

  if (url.pathname === "/redeem") {
    const type = url.searchParams.get("type") || "";

    if (!redeemTypes.has(type)) {
      send(res, 400, "text/plain", "unknown type");
      return;
    }

    if (type === "quiz") {
      try {
        const prompt = await fetchQuizPrompt();
        send(res, 200, "application/json; charset=utf-8", JSON.stringify(prompt));
      } catch (error) {
        console.error("quiz redeem failed", error);
        send(res, 502, "text/plain", "quiz fetch failed");
      }
      return;
    }

    if (type === "news") {
      try {
        const title = await fetchNewsTitle();
        send(res, 200, "text/plain; charset=utf-8", title);
      } catch (error) {
        console.error("news redeem failed", error);
        send(res, 502, "text/plain", "news fetch failed");
      }
      return;
    }

    if (type === "super-saiyan") {
      triggerStateFile(superSaiyanStatePath);
      send(res, 200, "text/plain", "ok");
      return;
    }

    if (type === "kamehameha") {
      enqueueKamehameha();
      send(res, 200, "text/plain", "ok");
      return;
    }

    const video = pickRandomVideo(type);

    if (video.length === 0) {
      send(res, 404, "text/plain", `no mp4 files for ${type}`);
      return;
    }

    playId++;
    queue.push({ id: playId, type, video });
    console.log(`${type} redeemed`, playId, video);
    send(res, 200, "text/plain", "ok");
    return;
  }

  if (url.pathname === "/state") {
    send(res, 200, "application/json", JSON.stringify({
      playId,
      queueLength: queue.length,
      kamehamehaQueueLength: kamehamehaQueue.length + (isKamehamehaRunning ? 1 : 0)
    }));
    return;
  }

  if (url.pathname === "/next") {
    send(res, 200, "application/json", JSON.stringify(
      queue.shift() || null
    ));
    return;
  }

  if (url.pathname === "/" || url.pathname === "/overlay.html") {
    serveStaticFile("/public/overlay.html", res);
    return;
  }

  serveStaticFile(url.pathname, res);
});

server.listen(PORT, HOST, () => {
  console.log(`http://${HOST}:${PORT}/overlay.html`);
});
