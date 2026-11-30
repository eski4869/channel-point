const http = require("http");
const https = require("https");
const fs = require("fs");
const path = require("path");
const { createKineriumRoute } = require("./kinerium");

// See config.js. Defaults to 8080, which is what the OBS overlay sources and
// the Streamer.bot actions point at; config.local.json or PORT= moves it, so a
// second copy can be started to try something while the live one is streaming.
const CONFIG = require("./config").load();
const PORT = CONFIG.port;
const HOST = CONFIG.host;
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
  const holidays = await getJson("https://holidays-jp.github.io/api/v1/date.json");
  const entries = Object.entries(holidays);

  if (entries.length === 0) {
    throw new Error("quiz holiday not found");
  }

  const [dateString, name] = entries[Math.floor(Math.random() * entries.length)];
  const [, month, day] = dateString.split("-").map(Number);

  return {
    question: `${month}月${day}日は日本の何の日？`,
    answer: name
  };
}

const worldCities = [
  // 東アジア・東南アジア
  { name: "東京", nameEn: "Tokyo", latitude: 35.6762, longitude: 139.6503 },
  { name: "大阪", nameEn: "Osaka", latitude: 34.6937, longitude: 135.5023 },
  { name: "札幌", nameEn: "Sapporo", latitude: 43.0618, longitude: 141.3545 },
  { name: "那覇", nameEn: "Naha", latitude: 26.2124, longitude: 127.6809 },
  { name: "ソウル", nameEn: "Seoul", latitude: 37.5665, longitude: 126.978 },
  { name: "平壌", nameEn: "Pyongyang", latitude: 39.0392, longitude: 125.7625 },
  { name: "北京", nameEn: "Beijing", latitude: 39.9042, longitude: 116.4074 },
  { name: "上海", nameEn: "Shanghai", latitude: 31.2304, longitude: 121.4737 },
  { name: "香港", nameEn: "Hong Kong", latitude: 22.3193, longitude: 114.1694 },
  { name: "台北", nameEn: "Taipei", latitude: 25.033, longitude: 121.5654 },
  { name: "ウランバートル", nameEn: "Ulaanbaatar", latitude: 47.8864, longitude: 106.9057 },
  { name: "ハノイ", nameEn: "Hanoi", latitude: 21.0278, longitude: 105.8342 },
  { name: "バンコク", nameEn: "Bangkok", latitude: 13.7563, longitude: 100.5018 },
  { name: "ヤンゴン", nameEn: "Yangon", latitude: 16.8409, longitude: 96.1735 },
  { name: "プノンペン", nameEn: "Phnom Penh", latitude: 11.5564, longitude: 104.9282 },
  { name: "ビエンチャン", nameEn: "Vientiane", latitude: 17.9757, longitude: 102.6331 },
  { name: "クアラルンプール", nameEn: "Kuala Lumpur", latitude: 3.139, longitude: 101.6869 },
  { name: "シンガポール", nameEn: "Singapore", latitude: 1.3521, longitude: 103.8198 },
  { name: "ジャカルタ", nameEn: "Jakarta", latitude: -6.2088, longitude: 106.8456 },
  { name: "マニラ", nameEn: "Manila", latitude: 14.5995, longitude: 120.9842 },
  { name: "ダバオ", nameEn: "Davao", latitude: 7.1907, longitude: 125.4553 },
  { name: "ディリ", nameEn: "Dili", latitude: -8.5569, longitude: 125.5603 },
  { name: "バンダルスリブガワン", nameEn: "Bandar Seri Begawan", latitude: 4.9031, longitude: 114.9398 },
  // 南アジア・中央アジア
  { name: "ムンバイ", nameEn: "Mumbai", latitude: 19.076, longitude: 72.8777 },
  { name: "デリー", nameEn: "Delhi", latitude: 28.7041, longitude: 77.1025 },
  { name: "コルカタ", nameEn: "Kolkata", latitude: 22.5726, longitude: 88.3639 },
  { name: "チェンナイ", nameEn: "Chennai", latitude: 13.0827, longitude: 80.2707 },
  { name: "ティンプー", nameEn: "Thimphu", latitude: 27.4728, longitude: 89.639 },
  { name: "カトマンズ", nameEn: "Kathmandu", latitude: 27.7172, longitude: 85.324 },
  { name: "ダッカ", nameEn: "Dhaka", latitude: 23.8103, longitude: 90.4125 },
  { name: "コロンボ", nameEn: "Colombo", latitude: 6.9271, longitude: 79.8612 },
  { name: "マレ", nameEn: "Malé", latitude: 4.1755, longitude: 73.5093 },
  { name: "イスラマバード", nameEn: "Islamabad", latitude: 33.6844, longitude: 73.0479 },
  { name: "カブール", nameEn: "Kabul", latitude: 34.5553, longitude: 69.2075 },
  { name: "タシケント", nameEn: "Tashkent", latitude: 41.2995, longitude: 69.2401 },
  { name: "アシガバット", nameEn: "Ashgabat", latitude: 37.9601, longitude: 58.3261 },
  { name: "ビシュケク", nameEn: "Bishkek", latitude: 42.8746, longitude: 74.5698 },
  { name: "ドゥシャンベ", nameEn: "Dushanbe", latitude: 38.5598, longitude: 68.787 },
  { name: "アスタナ", nameEn: "Astana", latitude: 51.1694, longitude: 71.4491 },
  { name: "アルマトイ", nameEn: "Almaty", latitude: 43.222, longitude: 76.8512 },
  // 中東・コーカサス
  { name: "テヘラン", nameEn: "Tehran", latitude: 35.6892, longitude: 51.389 },
  { name: "バグダッド", nameEn: "Baghdad", latitude: 33.3152, longitude: 44.3661 },
  { name: "リヤド", nameEn: "Riyadh", latitude: 24.7136, longitude: 46.6753 },
  { name: "ドーハ", nameEn: "Doha", latitude: 25.2854, longitude: 51.531 },
  { name: "マナーマ", nameEn: "Manama", latitude: 26.2285, longitude: 50.586 },
  { name: "クウェートシティ", nameEn: "Kuwait City", latitude: 29.3759, longitude: 47.9774 },
  { name: "アブダビ", nameEn: "Abu Dhabi", latitude: 24.4539, longitude: 54.3773 },
  { name: "マスカット", nameEn: "Muscat", latitude: 23.5859, longitude: 58.4059 },
  { name: "サナア", nameEn: "Sanaa", latitude: 15.3694, longitude: 44.191 },
  { name: "アンマン", nameEn: "Amman", latitude: 31.9454, longitude: 35.9284 },
  { name: "ベイルート", nameEn: "Beirut", latitude: 33.8938, longitude: 35.5018 },
  { name: "ダマスカス", nameEn: "Damascus", latitude: 33.5138, longitude: 36.2765 },
  { name: "エルサレム", nameEn: "Jerusalem", latitude: 31.7683, longitude: 35.2137 },
  { name: "アンカラ", nameEn: "Ankara", latitude: 39.9334, longitude: 32.8597 },
  { name: "ニコシア", nameEn: "Nicosia", latitude: 35.1856, longitude: 33.3823 },
  { name: "エレバン", nameEn: "Yerevan", latitude: 40.1792, longitude: 44.4991 },
  { name: "トビリシ", nameEn: "Tbilisi", latitude: 41.7151, longitude: 44.8271 },
  { name: "バクー", nameEn: "Baku", latitude: 40.4093, longitude: 49.8671 },
  // ヨーロッパ
  { name: "モスクワ", nameEn: "Moscow", latitude: 55.7558, longitude: 37.6173 },
  { name: "サンクトペテルブルク", nameEn: "Saint Petersburg", latitude: 59.9343, longitude: 30.3351 },
  { name: "ノリリスク", nameEn: "Norilsk", latitude: 69.3535, longitude: 88.2027 },
  { name: "ヤクーツク", nameEn: "Yakutsk", latitude: 62.0355, longitude: 129.6755 },
  { name: "オイミャコン", nameEn: "Oymyakon", latitude: 63.4608, longitude: 142.7858 },
  { name: "ウラジオストク", nameEn: "Vladivostok", latitude: 43.1198, longitude: 131.8869 },
  { name: "キーウ", nameEn: "Kyiv", latitude: 50.4501, longitude: 30.5234 },
  { name: "ミンスク", nameEn: "Minsk", latitude: 53.9006, longitude: 27.559 },
  { name: "ワルシャワ", nameEn: "Warsaw", latitude: 52.2297, longitude: 21.0122 },
  { name: "プラハ", nameEn: "Prague", latitude: 50.0755, longitude: 14.4378 },
  { name: "ブラチスラバ", nameEn: "Bratislava", latitude: 48.1486, longitude: 17.1077 },
  { name: "ブダペスト", nameEn: "Budapest", latitude: 47.4979, longitude: 19.0402 },
  { name: "ウィーン", nameEn: "Vienna", latitude: 48.2082, longitude: 16.3738 },
  { name: "ベルリン", nameEn: "Berlin", latitude: 52.52, longitude: 13.405 },
  { name: "パリ", nameEn: "Paris", latitude: 48.8566, longitude: 2.3522 },
  { name: "ロンドン", nameEn: "London", latitude: 51.5072, longitude: -0.1276 },
  { name: "ダブリン", nameEn: "Dublin", latitude: 53.3498, longitude: -6.2603 },
  { name: "レイキャビク", nameEn: "Reykjavik", latitude: 64.1466, longitude: -21.9426 },
  { name: "トルスハウン", nameEn: "Torshavn", latitude: 62.0079, longitude: -6.7716 },
  { name: "ロングイェールビーン", nameEn: "Longyearbyen", latitude: 78.2232, longitude: 15.6469 },
  { name: "オスロ", nameEn: "Oslo", latitude: 59.9139, longitude: 10.7522 },
  { name: "ストックホルム", nameEn: "Stockholm", latitude: 59.3293, longitude: 18.0686 },
  { name: "ヘルシンキ", nameEn: "Helsinki", latitude: 60.1699, longitude: 24.9384 },
  { name: "コペンハーゲン", nameEn: "Copenhagen", latitude: 55.6761, longitude: 12.5683 },
  { name: "アムステルダム", nameEn: "Amsterdam", latitude: 52.3676, longitude: 4.9041 },
  { name: "ブリュッセル", nameEn: "Brussels", latitude: 50.8503, longitude: 4.3517 },
  { name: "ルクセンブルク", nameEn: "Luxembourg", latitude: 49.6116, longitude: 6.1319 },
  { name: "ベルン", nameEn: "Bern", latitude: 46.948, longitude: 7.4474 },
  { name: "ファドゥーツ", nameEn: "Vaduz", latitude: 47.141, longitude: 9.5209 },
  { name: "ローマ", nameEn: "Rome", latitude: 41.9028, longitude: 12.4964 },
  { name: "バチカン市国", nameEn: "Vatican City", latitude: 41.9029, longitude: 12.4534 },
  { name: "サンマリノ", nameEn: "San Marino", latitude: 43.9424, longitude: 12.4578 },
  { name: "マドリード", nameEn: "Madrid", latitude: 40.4168, longitude: -3.7038 },
  { name: "リスボン", nameEn: "Lisbon", latitude: 38.7223, longitude: -9.1393 },
  { name: "アンドラ・ラ・ベリャ", nameEn: "Andorra la Vella", latitude: 42.5063, longitude: 1.5218 },
  { name: "モナコ", nameEn: "Monaco", latitude: 43.7384, longitude: 7.4246 },
  { name: "アテネ", nameEn: "Athens", latitude: 37.9838, longitude: 23.7275 },
  { name: "ソフィア", nameEn: "Sofia", latitude: 42.6977, longitude: 23.3219 },
  { name: "ブカレスト", nameEn: "Bucharest", latitude: 44.4268, longitude: 26.1025 },
  { name: "ベオグラード", nameEn: "Belgrade", latitude: 44.7866, longitude: 20.4489 },
  { name: "ザグレブ", nameEn: "Zagreb", latitude: 45.815, longitude: 15.9819 },
  { name: "サラエボ", nameEn: "Sarajevo", latitude: 43.8563, longitude: 18.4131 },
  { name: "スコピエ", nameEn: "Skopje", latitude: 41.9973, longitude: 21.428 },
  { name: "ティラナ", nameEn: "Tirana", latitude: 41.3275, longitude: 19.8187 },
  { name: "ポドゴリツァ", nameEn: "Podgorica", latitude: 42.4304, longitude: 19.2594 },
  { name: "リュブリャナ", nameEn: "Ljubljana", latitude: 46.0569, longitude: 14.5058 },
  { name: "ヴィリニュス", nameEn: "Vilnius", latitude: 54.6872, longitude: 25.2797 },
  { name: "リガ", nameEn: "Riga", latitude: 56.9496, longitude: 24.1052 },
  { name: "タリン", nameEn: "Tallinn", latitude: 59.437, longitude: 24.7536 },
  { name: "キシナウ", nameEn: "Chisinau", latitude: 47.0105, longitude: 28.8638 },
  { name: "ジブラルタル", nameEn: "Gibraltar", latitude: 36.1408, longitude: -5.3536 },
  // アフリカ
  { name: "カイロ", nameEn: "Cairo", latitude: 30.0444, longitude: 31.2357 },
  { name: "トリポリ", nameEn: "Tripoli", latitude: 32.8872, longitude: 13.1913 },
  { name: "チュニス", nameEn: "Tunis", latitude: 36.8065, longitude: 10.1815 },
  { name: "アルジェ", nameEn: "Algiers", latitude: 36.7538, longitude: 3.0588 },
  { name: "ラバト", nameEn: "Rabat", latitude: 34.0209, longitude: -6.8416 },
  { name: "ヌアクショット", nameEn: "Nouakchott", latitude: 18.0735, longitude: -15.9582 },
  { name: "ダカール", nameEn: "Dakar", latitude: 14.7167, longitude: -17.4677 },
  { name: "バンジュール", nameEn: "Banjul", latitude: 13.4549, longitude: -16.579 },
  { name: "ビサウ", nameEn: "Bissau", latitude: 11.8636, longitude: -15.5977 },
  { name: "コナクリ", nameEn: "Conakry", latitude: 9.6412, longitude: -13.5784 },
  { name: "フリータウン", nameEn: "Freetown", latitude: 8.4657, longitude: -13.2317 },
  { name: "モンロビア", nameEn: "Monrovia", latitude: 6.2907, longitude: -10.7605 },
  { name: "ヤムスクロ", nameEn: "Yamoussoukro", latitude: 6.8276, longitude: -5.2893 },
  { name: "アクラ", nameEn: "Accra", latitude: 5.6037, longitude: -0.187 },
  { name: "ロメ", nameEn: "Lome", latitude: 6.1725, longitude: 1.2314 },
  { name: "ポルトノボ", nameEn: "Porto-Novo", latitude: 6.4969, longitude: 2.6289 },
  { name: "ニアメ", nameEn: "Niamey", latitude: 13.5137, longitude: 2.1098 },
  { name: "ワガドゥグー", nameEn: "Ouagadougou", latitude: 12.3714, longitude: -1.5197 },
  { name: "バマコ", nameEn: "Bamako", latitude: 12.6392, longitude: -8.0029 },
  { name: "トンブクトゥ", nameEn: "Timbuktu", latitude: 16.7666, longitude: -3.0026 },
  { name: "ンジャメナ", nameEn: "N'Djamena", latitude: 12.1348, longitude: 15.0557 },
  { name: "ハルツーム", nameEn: "Khartoum", latitude: 15.5007, longitude: 32.5599 },
  { name: "ジュバ", nameEn: "Juba", latitude: 4.8594, longitude: 31.5713 },
  { name: "アディスアベバ", nameEn: "Addis Ababa", latitude: 9.025, longitude: 38.7469 },
  { name: "アスマラ", nameEn: "Asmara", latitude: 15.3229, longitude: 38.9251 },
  { name: "ジブチ", nameEn: "Djibouti", latitude: 11.5721, longitude: 43.1456 },
  { name: "モガディシュ", nameEn: "Mogadishu", latitude: 2.0469, longitude: 45.3182 },
  { name: "ナイロビ", nameEn: "Nairobi", latitude: -1.2921, longitude: 36.8219 },
  { name: "カンパラ", nameEn: "Kampala", latitude: 0.3476, longitude: 32.5825 },
  { name: "キガリ", nameEn: "Kigali", latitude: -1.9441, longitude: 30.0619 },
  { name: "ブジュンブラ", nameEn: "Bujumbura", latitude: -3.3822, longitude: 29.3644 },
  { name: "ドドマ", nameEn: "Dodoma", latitude: -6.163, longitude: 35.7516 },
  { name: "ザンジバル", nameEn: "Zanzibar", latitude: -6.1659, longitude: 39.2026 },
  { name: "キンシャサ", nameEn: "Kinshasa", latitude: -4.4419, longitude: 15.2663 },
  { name: "ブラザビル", nameEn: "Brazzaville", latitude: -4.2634, longitude: 15.2429 },
  { name: "リーブルビル", nameEn: "Libreville", latitude: 0.4162, longitude: 9.4673 },
  { name: "マラボ", nameEn: "Malabo", latitude: 3.7523, longitude: 8.7742 },
  { name: "サントメ", nameEn: "Sao Tome", latitude: 0.3365, longitude: 6.7273 },
  { name: "ヤウンデ", nameEn: "Yaounde", latitude: 3.848, longitude: 11.5021 },
  { name: "バンギ", nameEn: "Bangui", latitude: 4.3947, longitude: 18.5582 },
  { name: "ルアンダ", nameEn: "Luanda", latitude: -8.839, longitude: 13.2894 },
  { name: "ルサカ", nameEn: "Lusaka", latitude: -15.3875, longitude: 28.3228 },
  { name: "リロングウェ", nameEn: "Lilongwe", latitude: -13.9626, longitude: 33.7741 },
  { name: "ハラレ", nameEn: "Harare", latitude: -17.8252, longitude: 31.0335 },
  { name: "ガボローネ", nameEn: "Gaborone", latitude: -24.6282, longitude: 25.9231 },
  { name: "ウィントフック", nameEn: "Windhoek", latitude: -22.5609, longitude: 17.0658 },
  { name: "マプト", nameEn: "Maputo", latitude: -25.9692, longitude: 32.5732 },
  { name: "アンタナナリボ", nameEn: "Antananarivo", latitude: -18.8792, longitude: 47.5079 },
  { name: "ポートルイス", nameEn: "Port Louis", latitude: -20.1609, longitude: 57.5012 },
  { name: "ビクトリア", nameEn: "Victoria", latitude: -4.6191, longitude: 55.4513 },
  { name: "モロニ", nameEn: "Moroni", latitude: -11.7022, longitude: 43.2551 },
  { name: "ムババーネ", nameEn: "Mbabane", latitude: -26.3054, longitude: 31.1367 },
  { name: "マセル", nameEn: "Maseru", latitude: -29.3151, longitude: 27.4869 },
  { name: "プレトリア", nameEn: "Pretoria", latitude: -25.7479, longitude: 28.2293 },
  { name: "ケープタウン", nameEn: "Cape Town", latitude: -33.9249, longitude: 18.4241 },
  { name: "プライア", nameEn: "Praia", latitude: 14.933, longitude: -23.5133 },
  // 北アメリカ・カリブ海
  { name: "ニューヨーク", nameEn: "New York", latitude: 40.7128, longitude: -74.006 },
  { name: "ロサンゼルス", nameEn: "Los Angeles", latitude: 34.0522, longitude: -118.2437 },
  { name: "シカゴ", nameEn: "Chicago", latitude: 41.8781, longitude: -87.6298 },
  { name: "アンカレッジ", nameEn: "Anchorage", latitude: 61.2181, longitude: -149.9003 },
  { name: "ウトキアグヴィク", nameEn: "Utqiagvik", latitude: 71.2906, longitude: -156.7886 },
  { name: "ホノルル", nameEn: "Honolulu", latitude: 21.3069, longitude: -157.8583 },
  { name: "トロント", nameEn: "Toronto", latitude: 43.6532, longitude: -79.3832 },
  { name: "オタワ", nameEn: "Ottawa", latitude: 45.4215, longitude: -75.6972 },
  { name: "イカルイト", nameEn: "Iqaluit", latitude: 63.7467, longitude: -68.517 },
  { name: "ホワイトホース", nameEn: "Whitehorse", latitude: 60.7212, longitude: -135.0568 },
  { name: "メキシコシティ", nameEn: "Mexico City", latitude: 19.4326, longitude: -99.1332 },
  { name: "グアテマラシティ", nameEn: "Guatemala City", latitude: 14.6349, longitude: -90.5069 },
  { name: "サンサルバドル", nameEn: "San Salvador", latitude: 13.6929, longitude: -89.2182 },
  { name: "テグシガルパ", nameEn: "Tegucigalpa", latitude: 14.0723, longitude: -87.1921 },
  { name: "マナグア", nameEn: "Managua", latitude: 12.1364, longitude: -86.2514 },
  { name: "サンホセ", nameEn: "San Jose", latitude: 9.9281, longitude: -84.0907 },
  { name: "パナマシティ", nameEn: "Panama City", latitude: 8.9824, longitude: -79.5199 },
  { name: "ハバナ", nameEn: "Havana", latitude: 23.1136, longitude: -82.3666 },
  { name: "キングストン", nameEn: "Kingston", latitude: 18.0179, longitude: -76.8099 },
  { name: "ナッソー", nameEn: "Nassau", latitude: 25.0343, longitude: -77.3963 },
  { name: "サントドミンゴ", nameEn: "Santo Domingo", latitude: 18.4861, longitude: -69.9312 },
  { name: "ポルトープランス", nameEn: "Port-au-Prince", latitude: 18.5944, longitude: -72.3074 },
  { name: "サンフアン", nameEn: "San Juan", latitude: 18.4655, longitude: -66.1057 },
  { name: "ブリッジタウン", nameEn: "Bridgetown", latitude: 13.1132, longitude: -59.5988 },
  // 南アメリカ
  { name: "ボゴタ", nameEn: "Bogota", latitude: 4.711, longitude: -74.0721 },
  { name: "カラカス", nameEn: "Caracas", latitude: 10.4806, longitude: -66.9036 },
  { name: "ジョージタウン", nameEn: "Georgetown", latitude: 6.8013, longitude: -58.1551 },
  { name: "パラマリボ", nameEn: "Paramaribo", latitude: 5.852, longitude: -55.2038 },
  { name: "キト", nameEn: "Quito", latitude: -0.1807, longitude: -78.4678 },
  { name: "リマ", nameEn: "Lima", latitude: -12.0464, longitude: -77.0428 },
  { name: "ラパス", nameEn: "La Paz", latitude: -16.5, longitude: -68.15 },
  { name: "アスンシオン", nameEn: "Asuncion", latitude: -25.2637, longitude: -57.5759 },
  { name: "サンティアゴ", nameEn: "Santiago", latitude: -33.4489, longitude: -70.6693 },
  { name: "ブエノスアイレス", nameEn: "Buenos Aires", latitude: -34.6037, longitude: -58.3816 },
  { name: "モンテビデオ", nameEn: "Montevideo", latitude: -34.9011, longitude: -56.1645 },
  { name: "ブラジリア", nameEn: "Brasilia", latitude: -15.8267, longitude: -47.9218 },
  { name: "リオデジャネイロ", nameEn: "Rio de Janeiro", latitude: -22.9068, longitude: -43.1729 },
  { name: "マナウス", nameEn: "Manaus", latitude: -3.119, longitude: -60.0217 },
  { name: "ウシュアイア", nameEn: "Ushuaia", latitude: -54.8019, longitude: -68.303 },
  // オセアニア・太平洋の島々
  { name: "シドニー", nameEn: "Sydney", latitude: -33.8688, longitude: 151.2093 },
  { name: "キャンベラ", nameEn: "Canberra", latitude: -35.2809, longitude: 149.13 },
  { name: "パース", nameEn: "Perth", latitude: -31.9505, longitude: 115.8605 },
  { name: "アリススプリングス", nameEn: "Alice Springs", latitude: -23.698, longitude: 133.8807 },
  { name: "ウェリントン", nameEn: "Wellington", latitude: -41.2865, longitude: 174.7762 },
  { name: "ポートモレスビー", nameEn: "Port Moresby", latitude: -9.4438, longitude: 147.1803 },
  { name: "ホニアラ", nameEn: "Honiara", latitude: -9.428, longitude: 159.9498 },
  { name: "ポートビラ", nameEn: "Port Vila", latitude: -17.7333, longitude: 168.3273 },
  { name: "スバ", nameEn: "Suva", latitude: -18.1416, longitude: 178.4419 },
  { name: "アピア", nameEn: "Apia", latitude: -13.8506, longitude: -171.7513 },
  { name: "ヌクアロファ", nameEn: "Nuku'alofa", latitude: -21.1393, longitude: -175.2049 },
  { name: "タラワ", nameEn: "Tarawa", latitude: 1.4518, longitude: 172.9717 },
  { name: "フナフティ", nameEn: "Funafuti", latitude: -8.5211, longitude: 179.1983 },
  { name: "マジュロ", nameEn: "Majuro", latitude: 7.1164, longitude: 171.1858 },
  { name: "ヤレン", nameEn: "Yaren", latitude: -0.5477, longitude: 166.9209 },
  { name: "パリキール", nameEn: "Palikir", latitude: 6.9248, longitude: 158.1611 },
  { name: "ヌゲルルムッド", nameEn: "Ngerulmud", latitude: 7.5006, longitude: 134.6242 },
  { name: "アバルア", nameEn: "Avarua", latitude: -21.2078, longitude: -159.775 },
  { name: "アロフィ", nameEn: "Alofi", latitude: -19.0595, longitude: -169.9187 },
  { name: "パペーテ", nameEn: "Papeete", latitude: -17.5516, longitude: -149.5585 },
  { name: "ヌメア", nameEn: "Noumea", latitude: -22.2758, longitude: 166.458 }
];

const weatherCodeDescriptions = {
  0: "快晴",
  1: "ほぼ晴れ",
  2: "一部曇り",
  3: "曇り",
  45: "霧",
  48: "着氷性の霧",
  51: "弱い霧雨",
  53: "霧雨",
  55: "強い霧雨",
  56: "弱い着氷性の霧雨",
  57: "着氷性の霧雨",
  61: "弱い雨",
  63: "雨",
  65: "強い雨",
  66: "弱い着氷性の雨",
  67: "着氷性の雨",
  71: "弱い雪",
  73: "雪",
  75: "強い雪",
  77: "雪粒",
  80: "弱いにわか雨",
  81: "にわか雨",
  82: "激しいにわか雨",
  85: "弱いにわか雪",
  86: "激しいにわか雪",
  95: "雷雨",
  96: "雹を伴う雷雨",
  99: "激しい雹を伴う雷雨"
};

const weatherCodeDescriptionsEn = {
  0: "clear sky",
  1: "mainly clear",
  2: "partly cloudy",
  3: "overcast",
  45: "fog",
  48: "freezing fog",
  51: "light drizzle",
  53: "drizzle",
  55: "heavy drizzle",
  56: "light freezing drizzle",
  57: "freezing drizzle",
  61: "light rain",
  63: "rain",
  65: "heavy rain",
  66: "light freezing rain",
  67: "freezing rain",
  71: "light snow",
  73: "snow",
  75: "heavy snow",
  77: "snow grains",
  80: "light rain showers",
  81: "rain showers",
  82: "violent rain showers",
  85: "light snow showers",
  86: "heavy snow showers",
  95: "thunderstorm",
  96: "thunderstorm with hail",
  99: "thunderstorm with heavy hail"
};

async function fetchRandomCityWeather() {
  const city = worldCities[Math.floor(Math.random() * worldCities.length)];
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${city.latitude}&longitude=${city.longitude}&current_weather=true`;
  const data = await getJson(url);
  const weather = data && data.current_weather;

  if (!weather || typeof weather.temperature !== "number") {
    throw new Error("weather data not found");
  }

  return { city, temperature: weather.temperature, code: weather.weathercode };
}

async function fetchWorldWeather() {
  const { city, temperature, code } = await fetchRandomCityWeather();
  const description = weatherCodeDescriptions[code] || "不明な天気";
  return `${city.name}: ${temperature}°C ${description}`;
}

async function fetchWorldWeatherEn() {
  const { city, temperature, code } = await fetchRandomCityWeather();
  const description = weatherCodeDescriptionsEn[code] || "unknown weather";
  return `Weather in ${city.nameEn}: ${temperature}°C, ${description}`;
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

// Puts a random video of this type on the overlay's queue. Returns false when
// there is no video of that type to play.
function enqueueVideo(type) {
  const video = pickRandomVideo(type);

  if (video.length === 0) {
    return false;
  }

  playId++;
  queue.push({ id: playId, type, video });
  console.log(`${type} queued`, playId, video);
  return true;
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

// When the video overlay's files last changed. The page asks every few
// seconds and reloads itself, between videos, when this changes, so OBS never
// has to be told to refresh it.
function overlayVersion() {
  return Math.max(...["overlay.html", "overlay.js", "overlay.css"].map(
    (name) => fs.statSync(path.join(__dirname, "public", name)).mtimeMs
  ));
}

// Built before kinerium, because kinerium's commands ask it whether they may
// run. It stands on its own: the profile switch works whether or not the
// Twitch connection ever comes up.
const profiles = require("./profiles").createProfiles({
  log: (text) => console.log(text)
});

const kinerium = createKineriumRoute({
  video: enqueueVideo,
  weather: fetchWorldWeatherEn,
  profiles
});

// The Twitch connection, when there is one.
//
// Off unless TWITCH_CLIENT_ID is set, and off is exactly what the server did
// before: Streamer.bot forwards chat over HTTP and the routes above answer it.
// Turning this on puts the socket in this process instead - and both at once
// would answer every message twice, so the Streamer.bot actions come off when
// this goes on, not before.
// Never allowed to stop the server coming up.
//
// The overlay sources in OBS are served from here, so a failure on the way in
// is a black box on a live stream. A lapsed authorisation - thirty days
// unused and Twitch drops a public client's refresh token - must cost the
// Twitch features and nothing else.
const twitch = tryStartTwitch();

function tryStartTwitch() {
  try {
    return startTwitch();
  } catch (err) {
    console.error(`twitch: not started - ${err.message}`);
    console.error("twitch: the rest of the server is running as usual");
    return null;
  }
}

function startTwitch() {
  // Through the config, not straight from the environment: an environment
  // variable lives in one terminal window, and reading it here meant Twitch
  // quietly failing to start whenever the server was launched from anywhere
  // else - including after a reboot.
  if (!CONFIG.twitchClientId) {
    console.log(
      "twitch: off (no client id - see config.local.json or TWITCH_CLIENT_ID)"
    );
    return null;
  }

  const { connectTwitch } = require("./twitch/connect");
  const { createRouter } = require("./events/router");
  const { createSchedule } = require("./events/schedule");
  const { createOperator } = require("./events/operator");
  const { createActions, startSchedule, rewardSync } = require("./actions");
  const { send: brokerSend } = require("./kinerium/broker");
  const { formatKinerium } = require("./kinerium/kinerium");

  // `profiles` is the one built above, which kinerium's commands already ask.
  // A second instance would read the same file at startup and then drift the
  // moment one of them was changed: !profile would move the switch the
  // redemptions obey and leave the one the commands obey where it was.
  const log = (text) => console.log(text);
  const schedule = createSchedule({ log });

  let connection = null;

  // The broadcaster's own surface: sr, cm, mode, send. Everything it is
  // allowed to do is named here too, for the same reason.
  const operator = createOperator({
    profiles,
    applyRewards: rewardSync({
      profiles,
      setRewardsPaused: (titles, paused) => connection.setPaused(titles, paused),
      log
    }),
    running: whatIsRunning,
    people: kinerium.people,
    gift: kinerium.gift,
    format: formatKinerium,
    log
  });

  // Everything an action is allowed to do. Named here rather than reached for,
  // so what the channel can do to itself is a list on one screen.
  const actions = createActions({
    say: (message) => connection.say(message),
    broker: brokerSend,
    video: enqueueVideo,
    quiz: fetchQuizPrompt,
    news: fetchWorldWeather,
    chat: kinerium.chat,
    notifier: kinerium.notifier,
    profiles,
    wait: schedule.wait,
    setRewardsPaused: (titles, paused) => connection.setPaused(titles, paused),
    operator,
    streamOnline: kinerium.streamOnline,
    streamOffline: kinerium.streamOffline,
    log
  });

  // Observing: connect, subscribe, report every event and do nothing about
  // any of it. The way to find out whether this system is receiving correctly
  // while Streamer.bot is still the one acting - which matters because
  // Streamer.bot cannot be stopped to find out, and running both for real
  // would pay every kinerium bonus twice.
  const observeOnly = process.env.TWITCH_OBSERVE === "1";

  const router = createRouter({ actions, log, observeOnly });

  connection = connectTwitch({
    onEvent: (event) => {
      router.dispatch(event).catch((err) => log(`dispatch failed: ${err.message}`));
    },
    log
  });

  startSchedule({
    schedule,
    say: (message) => connection.say(message),
    notifier: kinerium.notifier,
    observeOnly,
    log
  });

  connection.start();

  const who = connection.who();
  console.log(
    `twitch: on as ${who.broadcaster}` +
      (who.bot ? `, answering as ${who.bot}` : ", answering as the broadcaster")
  );
  console.log(`twitch: profile ${profiles.status().name}`);

  if (observeOnly) {
    console.log(
      "twitch: OBSERVING - nothing is said, nothing is sent to the game, and " +
        "no points move. Safe to run beside Streamer.bot."
    );
  }

  return { connection, profiles, router, schedule, observeOnly };
}

// What is going on, for the `mode` command: the same state the bar overlay is
// sent every second, said in words, plus the video queue - which is this file's
// and not kinerium's.
function whatIsRunning() {
  const state = kinerium.status();
  const lines = [];

  if (state.janken) {
    lines.push(`janken: ${state.janken.players} playing`);
  }
  if (state.keiba) {
    lines.push(`keiba: ${state.keiba.bets} bets`);
  }
  if (state.prediction) {
    lines.push(`prediction: ${state.prediction.phase || "open"}`);
  }
  if (state.line.length > 0) {
    lines.push(`waiting: ${state.line.join(" ")}`);
  }
  if (queue.length > 0) {
    lines.push(`${queue.length} videos queued`);
  }

  return lines;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${HOST}:${PORT}`);

  if (await kinerium.handle(req, res, url)) {
    return;
  }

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
        const weather = await fetchWorldWeather();
        send(res, 200, "text/plain; charset=utf-8", weather);
      } catch (error) {
        console.error("news redeem failed", error);
        send(res, 502, "text/plain", "weather fetch failed");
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

    if (!enqueueVideo(type)) {
      send(res, 404, "text/plain", `no mp4 files for ${type}`);
      return;
    }

    send(res, 200, "text/plain", "ok");
    return;
  }

  // The bulk switch. One request turns a whole stream's worth of policy over:
  //
  //   GET /profile              what is on
  //   GET /profile?set=speedrun turn that one on
  //
  // A profile is named in profiles.js, not here, so changing what "speedrun"
  // means is editing one list in one file - which is the point. The thing it
  // replaces was turning rewards off one at a time in the Twitch dashboard
  // between runs, which is to say not doing it.
  if (url.pathname === "/mode" || url.pathname === "/profile") {
    // Works whether or not Twitch came up. The mode decides what the commands
    // may do and how the overlay lays itself out, and both of those still
    // matter on a machine where the Twitch connection is down.
    const wanted = url.searchParams.get("set");
    if (wanted && !profiles.set(wanted)) {
      send(
        res,
        400,
        "text/plain",
        `unknown mode - try one of: ${profiles.names().join(", ")}`
      );
      return;
    }

    send(
      res,
      200,
      "application/json; charset=utf-8",
      JSON.stringify({
        ...profiles.status(),
        available: profiles.names(),
        twitch:
          twitch === null
            ? null
            : {
                connected: twitch.connection.isConnected(),
                jobs: twitch.schedule.status(),
                actions: twitch.router.describe()
              }
      })
    );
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

  if (url.pathname === "/overlay-version") {
    send(res, 200, "application/json", JSON.stringify(overlayVersion()));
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
