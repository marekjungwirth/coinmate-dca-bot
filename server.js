const express = require('express');
const crypto = require('crypto');
const path = require('path');
const schedule = require('node-schedule');
const { runBuy, runCheck, syncOpenOrders, reconcileHistory } = require('./logic');
const { isBuyDay, isCheckTime, checkHour } = require('./scheduling');
const { COIN_MAPPING, buildActiveStrat } = require('./strategies');
const {
  logMessage, tailLog, getHistorySafe, isFilledTrade, getCurrentPrices, coinmateApiCall,
  getConfig, saveConfig
} = require('./helpers');

const app = express();
const PORT = Number(process.env.PORT) || 3000;

// --- Ochrana dashboardu heslem (HTTP Basic auth) ---
// Heslo se nastavuje proměnnou prostředí DASHBOARD_PASSWORD (v Dockeru přes soubor .env).
// Uživatelské jméno je DASHBOARD_USER, výchozí "admin".
const DASHBOARD_USER = process.env.DASHBOARD_USER || 'admin';
const DASHBOARD_PASSWORD = process.env.DASHBOARD_PASSWORD || '';

function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function basicAuth(req, res, next) {
  if (!DASHBOARD_PASSWORD) return next();
  const [scheme, encoded] = (req.headers.authorization || '').split(' ');
  if (scheme === 'Basic' && encoded) {
    const decoded = Buffer.from(encoded, 'base64').toString('utf8');
    const sep = decoded.indexOf(':');
    const user = decoded.slice(0, sep);
    const pass = decoded.slice(sep + 1);
    if (sep >= 0 && safeEqual(user, DASHBOARD_USER) && safeEqual(pass, DASHBOARD_PASSWORD)) return next();
  }
  res.set('WWW-Authenticate', 'Basic realm="Coinmate DCA Bot", charset="UTF-8"');
  res.status(401).send('Přihlášení vyžadováno / Authentication required');
}

app.use(basicAuth);
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const COIN_COLORS = { 
  'BTC': '#f7931a', 'ETH': '#627eea', 'SOL': '#9945FF', 
  'LTC': '#345d9d', 'XRP': '#00aae4', 'ADA': '#0033ad' 
};

let scheduledJobs = [];

// Každá strategie má stabilní ID, aby kontrola rušila jen své vlastní limitky.
function ensureStrategyIds(config) {
  let changed = false;
  for (const strat of config.strategies || []) {
    if (!strat.id) { strat.id = crypto.randomUUID().slice(0, 8); changed = true; }
  }
  return changed;
}

function startBot() {
  stopBot();

  const config = getConfig();
  if (!config) {
    logMessage("Waiting for configuration...", "SYSTEM");
    return false;
  }

  if (ensureStrategyIds(config)) saveConfig(config);

  if (!config.strategies || config.strategies.length === 0) {
    logMessage("No active strategies found.", "SYSTEM");
    return false;
  }

  logMessage("🤖 Starting scheduler (Long-wait mode)...", "SYSTEM");

  config.strategies.forEach(strat => {
    if (strat.active === false) return;

    const activeStrat = buildActiveStrat(config, strat);
    const fiat = activeStrat.fiat;

    if (Number(strat.amount) < activeStrat.minOrder) {
      logMessage(`⚠️ ${strat.pair}: částka ${strat.amount} ${fiat} je pod obvyklým minimem burzy (${activeStrat.minOrder} ${fiat}).`, "WARN");
    }

    // Oba joby běží denně a samy si ověří, jestli je jejich den (viz scheduling.js).
    // Díky tomu funguje i měsíční nákup 29.–31. a kontrola u nákupu o půlnoci.
    const buyRule = new schedule.RecurrenceRule();
    buyRule.hour = Number(strat.runHour);
    buyRule.minute = 0;

    const checkRule = new schedule.RecurrenceRule();
    checkRule.hour = checkHour(strat.runHour);
    checkRule.minute = 55;

    scheduledJobs.push(schedule.scheduleJob(buyRule, () => {
      if (isBuyDay(activeStrat, new Date())) runBuy(activeStrat);
    }));
    scheduledJobs.push(schedule.scheduleJob(checkRule, () => {
      if (isCheckTime(activeStrat, new Date())) runCheck(activeStrat);
    }));

    logMessage(`✅ Scheduled: ${strat.pair} [${strat.id}] (Buy at ${strat.runHour}:00, Check at ${checkRule.hour}:55 before next buy)`, "SYSTEM");
  });

  // Průběžné ověřování vyplněných limitek pro statistiky (nic neruší ani nekupuje).
  scheduledJobs.push(schedule.scheduleJob('10,40 * * * *', () => syncOpenOrders()));
  return true;
}

function stopBot() {
  scheduledJobs.forEach(job => job.cancel());
  scheduledJobs = [];
}

// --- API ---

app.get('/api/config', (req, res) => {
  const config = getConfig();
  if (!config) return res.json({ error: "Config not found" });
  // Privátní klíč nikdy neposíláme do prohlížeče, jen informaci, že je uložený.
  const { privateKey, ...api } = config.api || {};
  res.json({ ...config, api: { ...api, hasPrivateKey: Boolean(privateKey) } });
});

app.post('/api/config', (req, res) => {
  try {
    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return res.status(400).json({ success: false, message: 'Invalid configuration' });
    }
    const api = { ...(body.api || {}) };
    delete api.hasPrivateKey;
    // Prázdné pole pro soukromý klíč = ponechat dosavadní uložený klíč
    if (!api.privateKey) api.privateKey = getConfig()?.api?.privateKey || '';
    const config = { ...body, api };
    ensureStrategyIds(config);
    saveConfig(config);
    logMessage('Configuration updated via Web UI', "WEB");
    startBot();
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ success: false, message: error.message });
  }
});

app.post('/api/restart', (req, res) => {
  startBot();
  res.json({ success: true });
});

app.get('/api/logs', (req, res) => {
  res.send(tailLog(100) ?? "No logs available.");
});

async function getEurRate() {
    let eurRate = 25.3; // Fallback
    try {
        const [tickerCzk, tickerEur] = await Promise.all([
            coinmateApiCall('ticker', { currencyPair: 'BTC_CZK' }),
            coinmateApiCall('ticker', { currencyPair: 'BTC_EUR' })
        ]);

        if (tickerCzk && tickerCzk.last && tickerEur && tickerEur.last) {
            eurRate = Number(tickerCzk.last) / Number(tickerEur.last);
        }
    } catch (e) {
        console.error("Nepodařilo se získat křížový kurz, používám fallback 25.3");
    }
    return eurRate;
}

app.get('/api/stats', async (req, res) => {
    const range = req.query.range || 'all';
    const targetCurrency = (req.query.currency || 'czk').toUpperCase();

    // Jen opravdu vyplněné obchody (nevyplněné / zrušené limitky se nepočítají).
    const history = getHistorySafe().filter(isFilledTrade);
    if (history.length === 0) return res.json({ labels: [], datasets: [] });

    // Zjistit kurz EUR/CZK přes BTC křížový kurz
    const eurRate = await getEurRate();

    const sortedHistory = [...history].sort((a, b) => new Date(a.date) - new Date(b.date));

    const now = new Date();
    let cutoff = new Date(0);
    if (range === '7d') cutoff = new Date(now.setDate(now.getDate() - 7));
    else if (range === '30d') cutoff = new Date(now.setDate(now.getDate() - 30));
    else if (range === '1y') cutoff = new Date(now.setFullYear(now.getFullYear() - 1));

    const labels = [...new Set(sortedHistory
        .filter(t => new Date(t.date) >= cutoff)
        .map(t => t.date.split('T')[0]))];

    const coins = [...new Set(history.map(t => t.pair.split('_')[0]))];
    
    const datasets = coins.map(coin => {
        let runningTotal = 0;
        
        const getTradeValue = (t) => {
            const isEurTrade = t.pair.endsWith('_EUR');
            const amount = Number(t.amountFiat);

            if (targetCurrency === 'CZK') {
                return isEurTrade ? amount * eurRate : amount;
            } else {
                return isEurTrade ? amount : amount / eurRate;
            }
        };

        sortedHistory
            .filter(t => t.pair.startsWith(coin) && new Date(t.date) < cutoff)
            .forEach(t => runningTotal += getTradeValue(t));

        const data = labels.map(date => {
            sortedHistory
                .filter(t => t.date.startsWith(date) && t.pair.startsWith(coin))
                .forEach(t => runningTotal += getTradeValue(t));
            return runningTotal;
        });

        return { 
            label: coin, 
            data: data, 
            backgroundColor: COIN_COLORS[coin] || '#888', 
            borderColor: COIN_COLORS[coin], 
            fill: true, 
            tension: 0.2 
        };
    });
    res.json({ labels, datasets });
});

app.get('/api/portfolio', async (req, res) => {
    const target = (req.query.currency || 'czk').toLowerCase(); 
    const allHistory = getHistorySafe();
    const history = allHistory.filter(isFilledTrade);
    const eurRate = await getEurRate();
    const toTarget = (t, value) => {
        const isEurTrade = t.pair.endsWith('_EUR');
        if (target === 'czk') return isEurTrade ? value * eurRate : value;
        return isEurTrade ? value : value / eurRate;
    };

    let botStats = { invested: 0, saved: 0, tradeCount: history.length, pending: 0, pendingCount: 0 };

    // Limitky, které ještě čekají na vyplnění
    allHistory.filter(t => t.status === 'open').forEach(t => {
        botStats.pending += toTarget(t, Number(t.amountFiat));
        botStats.pendingCount++;
    });

    history.forEach(t => {
        botStats.invested += toTarget(t, Number(t.amountFiat));
        botStats.saved += toTarget(t, Number(t.savings || 0));
    });

    const balances = await coinmateApiCall('balances');
    let totalValue = 0;
    
    if (balances) {
        let ids = []; let symToId = {};
        for (const [sym, d] of Object.entries(balances)) {
            const amt = Number(d.balance);
            if (amt > 0) {
                if (COIN_MAPPING[sym]) { 
                    ids.push(COIN_MAPPING[sym]); 
                    symToId[COIN_MAPPING[sym]] = sym; 
                }
                else if (sym === 'CZK') {
                    totalValue += target === 'czk' ? amt : amt / eurRate;
                }
                else if (sym === 'EUR') {
                    totalValue += target === 'eur' ? amt : amt * eurRate;
                }
            }
        }
        if (ids.length > 0) {
            const prices = await getCurrentPrices(ids, target);
            for (const [id, p] of Object.entries(prices)) {
                 // Ujistíme se, že máme cenu pro cílovou měnu
                 const priceInTarget = p[target] || 0;
                 totalValue += (Number(balances[symToId[id]].balance) * priceInTarget);
            }
        }
    }
    res.json({ botStats, totalValue, currency: target.toUpperCase() });
});

app.listen(PORT, () => {
  console.log(`🚀 DASHBOARD: http://localhost:${PORT}`);
  if (!DASHBOARD_PASSWORD) {
    console.warn('⚠️  DASHBOARD_PASSWORD není nastavené: dashboard je přístupný komukoli v síti bez hesla.');
  }
  startBot();
  // Na pozadí: dohledat stav starých záznamů v historii, pak ověřit otevřené limitky.
  reconcileHistory()
    .then(() => syncOpenOrders())
    .catch(e => logMessage(`Reconcile error: ${e.message}`, 'ERROR'));
});
