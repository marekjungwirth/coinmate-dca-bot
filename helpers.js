const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = process.env.DATA_DIR || path.resolve(__dirname, 'data');
const LOG_DIR = process.env.LOG_DIR || path.resolve(__dirname, 'logs');
const CONFIG_PATH = path.join(DATA_DIR, 'config.json');
const LOG_FILE = path.join(LOG_DIR, 'bot.log');
const HISTORY_FILE = path.join(DATA_DIR, 'history.json');

const LOG_MAX_BYTES = 5 * 1024 * 1024; // při 5 MB se log přesune do bot.log.1
const USER_AGENT = 'bot/coinmate-dca-bot (v2.1.0)';

for (const dir of [DATA_DIR, LOG_DIR]) {
  if (!fs.existsSync(dir)) { try { fs.mkdirSync(dir, { recursive: true }); } catch (e) {} }
}

// =========================================================
// 💾 BEZPEČNÉ ČTENÍ / ZÁPIS JSON
// =========================================================

// Zápis přes dočasný soubor + rename: při pádu uprostřed zápisu zůstane starý soubor celý.
function writeJsonAtomic(file, data, mode) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), mode ? { mode } : undefined);
  if (mode) fs.chmodSync(tmp, mode);
  fs.renameSync(tmp, file);
}

function getConfig() {
  if (fs.existsSync(CONFIG_PATH)) return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  return null;
}

// Config obsahuje API klíče → čitelný jen pro vlastníka (0600).
function saveConfig(config) {
  writeJsonAtomic(CONFIG_PATH, config, 0o600);
}

// =========================================================
// 📜 LOGOVÁNÍ (s rotací)
// =========================================================

function rotateLogIfNeeded() {
  try {
    if (fs.existsSync(LOG_FILE) && fs.statSync(LOG_FILE).size > LOG_MAX_BYTES) {
      fs.renameSync(LOG_FILE, `${LOG_FILE}.1`);
    }
  } catch (e) {}
}

function logMessage(message, label = 'SYSTEM') {
  const line = `[${new Date().toISOString()}] [${label}] ${message}`;
  console.log(line);
  try {
    rotateLogIfNeeded();
    fs.appendFileSync(LOG_FILE, line + '\n', 'utf8');
  } catch (e) {}
}

// Vrátí posledních `lines` řádků logu, čte jen konec souboru.
function tailLog(lines = 100, maxBytes = 64 * 1024) {
  if (!fs.existsSync(LOG_FILE)) return null;
  const size = fs.statSync(LOG_FILE).size;
  const start = Math.max(0, size - maxBytes);
  const fd = fs.openSync(LOG_FILE, 'r');
  try {
    const buf = Buffer.alloc(size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    let text = buf.toString('utf8');
    if (start > 0) text = text.slice(text.indexOf('\n') + 1); // první řádek může být useknutý
    return text.trim().split('\n').slice(-lines).join('\n');
  } finally {
    fs.closeSync(fd);
  }
}

// =========================================================
// 📒 HISTORIE OBCHODŮ
// =========================================================
// Záznam: { date, pair, strategyId, type, orderId, price, amountFiat, amountCrypto,
//           savings, status: 'open' | 'filled' | 'partial' | 'cancelled' }
// Staré záznamy (před v2.1) nemají status, dokud je neověří reconcileHistory().

function getHistory() {
  if (!fs.existsSync(HISTORY_FILE)) return [];
  const raw = fs.readFileSync(HISTORY_FILE, 'utf8');
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) {
    // Poškozený soubor NIKDY nepřepisujeme. Zálohujeme ho a zápis odmítneme.
    // Název podle mtime → jedna záloha na jednu verzi poškozeného souboru, ne při každém čtení.
    const backup = `${HISTORY_FILE}.corrupt-${Math.round(fs.statSync(HISTORY_FILE).mtimeMs)}`;
    try { if (!fs.existsSync(backup)) fs.copyFileSync(HISTORY_FILE, backup); } catch (_) {}
    throw new Error(`history.json je poškozený (záloha: ${path.basename(backup)}): ${e.message}`);
  }
}

// Bezpečná varianta pro čtení (statistiky, UI): při chybě vrátí [] a zaloguje.
function getHistorySafe() {
  try { return getHistory(); } catch (e) { logMessage(e.message, 'ERROR'); return []; }
}

function addToHistory(trade) {
  const history = getHistory(); // při poškozeném souboru vyhodí chybu → nic nepřepíšeme
  if (!trade.date) trade.date = new Date().toISOString();
  history.push(trade);
  writeJsonAtomic(HISTORY_FILE, history);
}

// Upraví záznam podle orderId. Synchronní read-modify-write → v rámci jednoho procesu bez kolizí.
function updateHistoryEntry(orderId, patch) {
  const history = getHistory();
  const entry = history.find(t => String(t.orderId) === String(orderId));
  if (!entry) return null;
  Object.assign(entry, patch);
  writeJsonAtomic(HISTORY_FILE, history);
  return entry;
}

// Obchody, které se opravdu vyplnily (pro statistiky).
// Staré záznamy bez statusu se počítají jako dřív, dokud je reconcile neověří.
function isFilledTrade(t) {
  return !t.status || t.status === 'filled' || t.status === 'partial';
}

// =========================================================
// 🌐 COINGECKO (jen odhad ceny jako poslední záloha + hodnota portfolia)
// =========================================================

async function getCurrentPrices(coinIds, vsCurrency = 'czk') {
  if (!coinIds || coinIds.length === 0) return {};
  const url = `https://api.coingecko.com/api/v3/simple/price?ids=${coinIds.join(',')}&vs_currencies=${vsCurrency.toLowerCase()}`;
  try { const r = await fetch(url); return await r.json(); } catch (e) { return {}; }
}

// =========================================================
// 🚀 COINMATE API
// =========================================================

const PUBLIC_METHODS = ['orderBook', 'ticker', 'transactions'];

// Coinmate vyžaduje, aby každý nonce byl větší než předchozí → monotónní čítač.
let lastNonce = 0;
function nextNonce() {
  lastNonce = Math.max(Date.now(), lastNonce + 1);
  return lastNonce;
}

async function coinmateApiCall(endpoint, params = {}, { quiet = false } = {}) {
  const logError = (msg) => { if (!quiet) logMessage(msg, 'ERROR'); };

  if (PUBLIC_METHODS.includes(endpoint)) {
    const query = { ...params };
    if (endpoint === 'orderBook') delete query.limit; // limit vadí veřejnému orderBooku
    const url = `https://coinmate.io/api/${endpoint}?${new URLSearchParams(query)}`;
    try {
      const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT } });
      const json = JSON.parse(await res.text());
      if (json.error) { logError(`API Error (${endpoint}): ${json.errorMessage}`); return null; }
      return json.data;
    } catch (error) {
      logError(`Network Error (${endpoint}): ${error.message}`);
      return null;
    }
  }

  const config = getConfig();
  if (!config?.api?.clientId) { logError('Missing API Config'); return null; }

  const { clientId, publicKey, privateKey } = config.api;
  const nonce = nextNonce();
  const signature = crypto.createHmac('sha256', privateKey)
    .update(`${nonce}${clientId}${publicKey}`).digest('hex').toUpperCase();

  const body = new URLSearchParams({ clientId, publicKey, nonce: String(nonce), signature });
  for (const key in params) body.append(key, params[key]);

  try {
    const res = await fetch(`https://coinmate.io/api/${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': USER_AGENT },
      body: body.toString()
    });
    const json = JSON.parse(await res.text());
    if (json.error) {
      if (endpoint === 'tradeHistory' && json.errorMessage === 'No result') return [];
      // Coinmate neuchovává zrušené objednávky, ze kterých se nic nevyplnilo → vrací tuto chybu.
      if (endpoint === 'orderById' && json.errorMessage === 'No order with given ID') return { status: 'NOT_FOUND' };
      logError(`API Error (${endpoint}): ${json.errorMessage}`);
      return null;
    }
    return json.data;
  } catch (error) {
    logError(`Network Error (${endpoint}): ${error.message}`);
    return null;
  }
}

module.exports = {
  DATA_DIR, LOG_FILE, HISTORY_FILE,
  logMessage, tailLog, getCurrentPrices, coinmateApiCall,
  getConfig, saveConfig, writeJsonAtomic,
  getHistory, getHistorySafe, addToHistory, updateHistoryEntry, isFilledTrade
};
