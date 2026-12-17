const helpers = require('./helpers');
const pricing = require('./pricing');
const { logMessage } = helpers;

// DRY_RUN=1 → bot počítá a loguje, ale nezadává ani neruší žádné objednávky a nic nezapisuje do historie.
const isDryRun = () => process.env.DRY_RUN === '1';

// ⚙️ NASTAVENÍ PŘESNOSTI PRO JEDNOTLIVÉ PÁRY
// Pokud tu pár není, použije se default (Price: 2, Amount: 4)
const PAIR_SETTINGS = {
    'BTC_CZK': { price: 0, amount: 8 },
    'ETH_CZK': { price: 0, amount: 8 },
    'SOL_CZK': { price: 2, amount: 4 },
    'LTC_CZK': { price: 2, amount: 8 },
    'XRP_CZK': { price: 4, amount: 2 },
    'ADA_CZK': { price: 4, amount: 2 }
};

const EPSILON = 1e-9;
const round2 = (n) => Math.round(n * 100) / 100;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// =========================================================
// 🛒 NÁKUP (runHour:00)
// =========================================================

async function runBuy(strat) {
    await sleep(Math.floor(Math.random() * 5000));

    const pair = strat.pair;
    logMessage(`🚀 Spouštím nákupní strategii pro ${pair}${isDryRun() ? ' (DRY RUN)' : ''}`, "STRAT");

    if (strat.minOrder && Number(strat.amount) < strat.minOrder) {
        logMessage(`⚠️ [${pair}] Částka ${strat.amount} je pod obvyklým minimem burzy (${strat.minOrder}). Objednávka může selhat.`, "WARN");
    }

    try {
        const ticker = await helpers.coinmateApiCall('ticker', { currencyPair: pair });
        if (!ticker) {
            logMessage(`❌ Chyba: Burza nevrátila Ticker (aktuální cenu) pro ${pair}. Končím.`, "ERROR");
            return;
        }

        const currentPrice = Number(ticker.last);
        const referencePrice = await getMarketAverage(strat);
        if (!referencePrice) {
            logMessage(`❌ Chyba: Nepodařilo se určit referenční cenu pro ${pair}. Končím.`, "ERROR");
            return;
        }

        const dip = strat.settings?.dipPercentage || 0.02;
        const targetPrice = referencePrice * (1 - dip);

        logMessage(`[${pair}] 📊 Ref. cena: ${Math.round(referencePrice)}, Cíl (-${dip*100}%): ${Math.round(targetPrice)}, Aktuálně: ${Math.round(currentPrice)}`, "MATH");

        if (currentPrice <= targetPrice) {
            logMessage(`🔥 [${pair}] Cena je super! Kupuji hned.`, "TRADE");
            await placeLimitOrder(strat, currentPrice, "market", currentPrice);
        } else {
            logMessage(`⏳ [${pair}] Cena je vysoko (Cíl: ${Math.round(targetPrice)}). Nastavuji Limitku.`, "TRADE");
            await placeLimitOrder(strat, targetPrice, "limit", currentPrice);
        }
    } catch (error) {
        logMessage(`💥 Kritická chyba ve funkci runBuy (${pair}): ${error.message}`, "ERROR");
        console.error(error);
    }
}

// =========================================================
// 🕵️ KONTROLA (5 minut před dalším nákupem)
// =========================================================
// Ruší POUZE objednávky, které zadal bot (podle orderId v historii) a patří této strategii.
// Cizí objednávky (ruční, Štosuj.cz, …) nechává být.
// Když se limitka mezitím částečně vyplnila, dokupuje jen zbytek.

async function runCheck(strat) {
    await sleep(Math.random() * 3000);
    logMessage(`🕵️ Kontrola nevyřízených objednávek pro ${strat.pair}...`, "SYSTEM");

    try {
        const openOrders = await helpers.coinmateApiCall('openOrders', { currencyPair: strat.pair });
        if (!Array.isArray(openOrders)) {
            logMessage(`❌ [${strat.pair}] Nepodařilo se načíst otevřené objednávky, kontrolu přeskakuji.`, "ERROR");
            return;
        }
        const openIds = new Set(openOrders.map(o => String(o.id)));

        const history = helpers.getHistory();
        const ours = history.filter(t => isOwnedPendingOrder(t, strat, openIds));
        const ourIds = new Set(history.filter(t => t.orderId != null).map(t => String(t.orderId)));

        for (const order of openOrders) {
            if (!ourIds.has(String(order.id))) {
                logMessage(`⏭️ Ignoruji cizí objednávku ID ${order.id} (${strat.pair})`, "SYSTEM");
            }
        }

        for (const entry of ours) {
            const wasOpen = openIds.has(String(entry.orderId));

            if (isDryRun()) {
                logMessage(`🧪 [DRY RUN] ${wasOpen ? 'Zrušil bych' : 'Ověřil bych'} objednávku ID ${entry.orderId} (${strat.pair}).`, "SYSTEM");
                continue;
            }

            const result = await settleOrder(entry, { cancelIfOpen: wasOpen });

            if (result.stillOpen) {
                logMessage(`❌ [${strat.pair}] Limitku ID ${entry.orderId} se nepodařilo zrušit. Nic nedokupuji, aby nevznikl dvojí nákup.`, "ERROR");
                continue;
            }
            if (result.unknown) {
                logMessage(`⚠️ [${strat.pair}] Stav objednávky ID ${entry.orderId} nelze zjistit, zkusím to příště.`, "WARN");
                continue;
            }

            if (!wasOpen) {
                if (result.status === 'cancelled') {
                    logMessage(`ℹ️ [${strat.pair}] Limitka ID ${entry.orderId} byla zrušena mimo bota, nedokupuji.`, "SYSTEM");
                } else {
                    logMessage(`✅ [${strat.pair}] Limitka ID ${entry.orderId} se vyplnila.`, "TRADE");
                }
                continue;
            }

            if (result.status === 'filled') {
                logMessage(`✅ [${strat.pair}] Limitka ID ${entry.orderId} se vyplnila těsně před zrušením.`, "TRADE");
                continue;
            }
            const what = result.status === 'partial' ? 'částečně vyplněnou' : 'nevyplněnou';
            logMessage(`❌ Ruším ${what} bot limitku ID ${entry.orderId} (${strat.pair}).`, "SYSTEM");

            if (result.remainingFiat >= 1) {
                await placeMarketBuy(strat, round2(result.remainingFiat), entry.orderId);
            }
        }
    } catch (e) {
        logMessage(`Chyba při kontrole (runCheck - ${strat.pair}): ${e.message}`, "ERROR");
    }
}

// Je záznam v historii otevřená objednávka, o kterou se má tato strategie postarat?
function isOwnedPendingOrder(t, strat, openIds) {
    if (t.pair !== strat.pair || t.orderId == null) return false;
    if (t.type === 'market_autofallout') return false;
    if (t.status === 'open') return t.strategyId === strat.id || !t.strategyId; // bez strategyId = z doby před v2.1
    if (!t.status) return openIds.has(String(t.orderId)); // starý, ještě neověřený záznam
    return false;
}

// =========================================================
// 🔄 VYPOŘÁDÁNÍ OBJEDNÁVKY
// =========================================================
// Volitelně zruší objednávku a podle skutečného stavu na burze aktualizuje záznam v historii.
// Vrací { status, remainingFiat } | { stillOpen: true } | { unknown: true }

async function settleOrder(entry, { cancelIfOpen = false, quiet = false } = {}) {
    const orderId = entry.orderId;
    let cancelRes = null;
    if (cancelIfOpen) {
        cancelRes = await helpers.coinmateApiCall('cancelOrderWithInfo', { orderId }, { quiet });
    }

    const info = await helpers.coinmateApiCall('orderById', { orderId }, { quiet });
    const plannedFiat = Number(entry.plannedFiat ?? entry.amountFiat);
    const plannedSavings = Number(entry.plannedSavings ?? entry.savings ?? 0);
    const avgPrice = Number(info?.avgPrice) || 0;

    // Market nákup: jen potvrdíme stav a doplníme skutečnou cenu.
    if (entry.type === 'market_autofallout') {
        if (!info || info.status === 'NOT_FOUND') return { unknown: true };
        const patch = { status: info.status === 'CANCELLED' ? 'cancelled' : 'filled' };
        if (avgPrice > 0) {
            patch.price = avgPrice;
            patch.amountCrypto = plannedFiat / avgPrice;
        }
        helpers.updateHistoryEntry(orderId, patch);
        return { status: patch.status, remainingFiat: 0 };
    }

    let original = Number(info?.originalAmount ?? entry.plannedCrypto ?? entry.amountCrypto);
    let remaining;

    if (info?.status === 'NOT_FOUND') {
        // Objednávku bot prokazatelně zadal a burza ji nezná → zrušená bez vyplnění.
        // Pokud jsme ji právě rušili, má přednost zbytek hlášený burzou při zrušení.
        remaining = cancelRes?.success === true ? Number(cancelRes.remainingAmount) : original;
    } else if (info) {
        if (info.status === 'FILLED') remaining = 0;
        else if (info.status === 'CANCELLED') remaining = Number(info.remainingAmount);
        else return { stillOpen: true }; // OPEN / PARTIALLY_FILLED
    } else if (cancelRes && cancelRes.success === true) {
        remaining = Number(cancelRes.remainingAmount);
    } else {
        return { unknown: true };
    }

    if (!(original > 0) || !Number.isFinite(remaining)) return { unknown: true };
    remaining = Math.min(Math.max(remaining, 0), original);

    const filled = original - remaining;
    const ratio = filled / original;
    const status = filled <= EPSILON * original ? 'cancelled'
                 : remaining <= EPSILON * original ? 'filled'
                 : 'partial';

    const fillPrice = avgPrice > 0 ? avgPrice : Number(entry.price);
    helpers.updateHistoryEntry(orderId, {
        status,
        plannedFiat,
        plannedSavings,
        plannedCrypto: original,
        amountCrypto: filled,
        amountFiat: status === 'cancelled' ? 0 : round2(filled * fillPrice),
        savings: round2(plannedSavings * ratio),
        price: fillPrice,
        settledAt: new Date().toISOString()
    });

    return { status, remainingFiat: plannedFiat * (1 - ratio) };
}

// Průběžně ověří otevřené objednávky v historii (pro statistiky): vyplněné označí, nic neruší.
async function syncOpenOrders() {
    if (isDryRun()) return;
    let history;
    try { history = helpers.getHistory(); } catch (e) { logMessage(e.message, 'ERROR'); return; }

    const pending = history.filter(t => t.status === 'open' && t.orderId != null);
    const pairs = [...new Set(pending.map(t => t.pair))];

    for (const pair of pairs) {
        const openOrders = await helpers.coinmateApiCall('openOrders', { currencyPair: pair }, { quiet: true });
        if (!Array.isArray(openOrders)) continue;
        const openIds = new Set(openOrders.map(o => String(o.id)));
        for (const entry of pending.filter(t => t.pair === pair && !openIds.has(String(t.orderId)))) {
            const r = await settleOrder(entry, { quiet: true });
            if (r.status) logMessage(`🔄 [${pair}] Objednávka ID ${entry.orderId}: ${r.status}`, "SYSTEM");
        }
    }
}

// Jednorázové dohledání stavu starých záznamů (před v2.1 neměly status).
// Běží na pozadí po startu, pomalu kvůli limitům API. Po 3 neúspěšných pokusech záznam nechá být.
async function reconcileHistory({ delayMs = 1200 } = {}) {
    if (isDryRun()) return;
    let history;
    try { history = helpers.getHistory(); } catch (e) { logMessage(e.message, 'ERROR'); return; }

    const todo = history.filter(t => !t.status && t.orderId != null && (t.reconcileAttempts || 0) < 3);
    if (todo.length === 0) return;
    logMessage(`🔎 Ověřuji stav ${todo.length} starých záznamů v historii (cca ${Math.ceil(todo.length * delayMs / 60000)} min)...`, "SYSTEM");

    const counts = {};
    for (const entry of todo) {
        await sleep(delayMs);
        const r = await settleOrder(entry, { quiet: true });
        let outcome = r.status;
        if (r.stillOpen) { helpers.updateHistoryEntry(entry.orderId, { status: 'open' }); outcome = 'open'; }
        if (r.unknown) {
            helpers.updateHistoryEntry(entry.orderId, { reconcileAttempts: (entry.reconcileAttempts || 0) + 1 });
            outcome = 'unknown';
        }
        counts[outcome] = (counts[outcome] || 0) + 1;
    }
    logMessage(`🔎 Ověření historie hotovo: ${JSON.stringify(counts)}`, "SYSTEM");
}

// =========================================================
// 🧮 POMOCNÉ FUNKCE
// =========================================================

async function getMarketAverage(strat) {
    const pair = strat.pair;
    const settings = strat.settings;
    let minutesHistory = 1440 * 3;

    if (settings && settings.averageCalculation === 'current_price') {
        const ticker = await helpers.coinmateApiCall('ticker', { currencyPair: pair });
        if (ticker && ticker.last) return Number(ticker.last);
        return null;
    }
    else if (settings && settings.averageCalculation === 'last_buy') {
        const lastTradeDate = getLastTradeDate(pair);
        if (lastTradeDate) {
            const diffMs = new Date() - new Date(lastTradeDate);
            minutesHistory = Math.floor(diffMs / 1000 / 60);
            if (minutesHistory < 60) minutesHistory = 60;
        } else {
            logMessage(`ℹ️ [${pair}] První nákup (žádná historie). Beru průměr za 24h.`, "SYSTEM");
            minutesHistory = 1440;
        }
    }
    else if (settings && settings.averageCalculation === 'fixed') {
        const val = settings.fixedValue || 3;
        const unit = settings.fixedUnit || 'days';
        if (unit === 'hours') minutesHistory = val * 60;
        if (unit === 'days') minutesHistory = val * 1440;
        if (unit === 'weeks') minutesHistory = val * 10080;
        if (unit === 'months') minutesHistory = val * 43200;
    }

    const ref = await pricing.getReferencePrice(pair, minutesHistory, strat);
    if (ref) return ref.price;

    logMessage(`⚠️ [${pair}] Historie trhu je prázdná, zkouším náhradní řešení (Ticker)...`, "WARN");
    const ticker = await helpers.coinmateApiCall('ticker', { currencyPair: pair });
    if (ticker && ticker.last) return Number(ticker.last);
    return null;
}

function getLastTradeDate(pair) {
    const trades = helpers.getHistorySafe()
        .filter(t => t.pair === pair && helpers.isFilledTrade(t))
        .sort((a, b) => new Date(b.date) - new Date(a.date));
    return trades.length > 0 ? trades[0].date : null;
}

// Coinmate vrací v `data` přímo ID objednávky (číslo).
function parseOrderId(res) {
    if (res == null || res === false) return null;
    if (typeof res === 'object') return res.data ?? res.orderId ?? null;
    return isNaN(res) ? null : res;
}

// Poplatek burzy jako podíl (0.004 = 0,4 %). Když ho burza nevrátí, počítáme opatrně s 0,6 %.
const FALLBACK_FEE_RATE = 0.006;
async function getFeeRate(pair, kind) {
    const fees = await helpers.coinmateApiCall('traderFees', { currencyPair: pair }, { quiet: true });
    const pct = Number(fees?.[kind]);
    return Number.isFinite(pct) && pct >= 0 ? pct / 100 : FALLBACK_FEE_RATE;
}

// Volné prostředky ve fiatu na burze, nebo null když se nepodaří zjistit.
async function getAvailableFiat(fiat) {
    const balances = await helpers.coinmateApiCall('balances', {}, { quiet: true });
    const available = Number(balances?.[fiat]?.available);
    return Number.isFinite(available) ? available : null;
}

const floorTo = (n, decimals) => {
    const f = 10 ** decimals;
    return Math.floor(n * f + 1e-9) / f;
};

// Kolik fiatu bot smí utratit: nastavená částka, ale nejvýš to, co je na účtu volné.
// Vrací null, když je to pod minimem burzy (objednávka by stejně selhala).
async function resolveBudget(strat, wanted, label) {
    let budget = Number(wanted);
    const available = await getAvailableFiat(strat.fiat || strat.pair.split('_')[1]);
    if (available != null && available < budget) {
        logMessage(`⚠️ [${strat.pair}] Na účtu je jen ${round2(available)} ${strat.fiat || ''}, ${label} snižuji z ${budget} na ${floorTo(available, 2)}.`, "WARN");
        budget = floorTo(available, 2);
    }
    const min = strat.minOrder || 0;
    if (!(budget > 0) || budget < min) {
        logMessage(`❌ [${strat.pair}] Nedostatek prostředků (volných ${available != null ? round2(available) : '?'}), ${label} se nezadává. Doplň účet!`, "ERROR");
        return null;
    }
    return budget;
}

// amountFiat = celková útrata VČETNĚ poplatku (stejně jako u buyInstant).
async function placeLimitOrder(strat, price, type, referenceMarketPrice) {
    const rounding = PAIR_SETTINGS[strat.pair] || { price: 2, amount: 4 };
    const cleanPrice = Number(price).toFixed(rounding.price);

    if (isDryRun()) {
        const amountCrypto = (Number(strat.amount) / price).toFixed(rounding.amount);
        logMessage(`🧪 [DRY RUN] [${strat.pair}] Zadal bych limitku: ~${amountCrypto} za ${cleanPrice} (${strat.amount} ${strat.fiat || ''} vč. poplatku).`, "TRADE");
        return;
    }

    const amountFiat = await resolveBudget(strat, strat.amount, 'limitku');
    if (amountFiat == null) return;

    // Okamžitá limitka za market cenu bere likviditu → taker poplatek, jinak maker.
    const feeRate = await getFeeRate(strat.pair, type === 'market' ? 'taker' : 'maker');
    const amountCrypto = floorTo(amountFiat / (1 + feeRate) / Number(cleanPrice), rounding.amount).toFixed(rounding.amount);
    const netFiat = Number(amountCrypto) * Number(cleanPrice);

    let savings = 0;
    if (referenceMarketPrice && price < referenceMarketPrice) {
        savings = netFiat * ((referenceMarketPrice / price) - 1);
    }

    const res = await helpers.coinmateApiCall('buyLimit', {
        amount: amountCrypto,
        price: cleanPrice,
        currencyPair: strat.pair
    });
    const orderId = parseOrderId(res);

    if (orderId == null) {
        logMessage(`❌ [${strat.pair}] Chyba při zadávání Limitky (${amountCrypto} za ${cleanPrice}), podrobnosti v předchozí chybě API.`, "ERROR");
        return;
    }

    // Do historie jako 'open'. Do statistik se počítá až po vyplnění (syncOpenOrders / runCheck).
    helpers.addToHistory({
        date: new Date().toISOString(),
        pair: strat.pair,
        strategyId: strat.id,
        type,
        orderId,
        price: Number(cleanPrice),
        amountFiat,
        amountCrypto: Number(amountCrypto),
        feeRate,
        savings: Number(savings.toFixed(2)),
        status: 'open'
    });

    if (type === "market") {
        logMessage(`✅ [${strat.pair}] Okamžitý nákup (Limitka za market cenu) ID ${orderId}.`, "TRADE");
    } else {
        logMessage(`✅ [${strat.pair}] Limitka za ${cleanPrice} zadána (ID ${orderId}, ${amountCrypto}, max. ${amountFiat} vč. poplatku). Teoretická úspora: ${Math.round(savings)} ${strat.fiat || 'CZK'}`, "TRADE");
    }
}

async function placeMarketBuy(strat, wantedFiat, replacesOrderId) {
    const amountFiat = await resolveBudget(strat, wantedFiat, 'market nákup');
    if (amountFiat == null) return;

    const res = await helpers.coinmateApiCall('buyInstant', { total: amountFiat, currencyPair: strat.pair });
    const orderId = parseOrderId(res);

    if (orderId == null) {
        logMessage(`❌ [${strat.pair}] Chyba Market nákupu: ${JSON.stringify(res)}`, "ERROR");
        return;
    }
    logMessage(`✅ [${strat.pair}] Market nákup (Autofallout) za ${amountFiat} dokončen (ID ${orderId}).`, "TRADE");

    const fill = await getMarketFill(strat, orderId, amountFiat);

    helpers.addToHistory({
        date: new Date().toISOString(),
        pair: strat.pair,
        strategyId: strat.id,
        type: 'market_autofallout',
        orderId,
        replacesOrderId,
        price: fill.price,
        amountFiat,
        amountCrypto: fill.amountCrypto,
        fee: fill.fee,
        priceSource: fill.source,
        savings: 0,
        status: 'filled'
    });
}

// Skutečná cena market nákupu: 1) obchody z tradeHistory, 2) avgPrice z orderById, 3) odhad z CoinGecka.
async function getMarketFill(strat, orderId, amountFiat) {
    await sleep(1500); // obchod se v historii burzy objeví s malým zpožděním

    const trades = await helpers.coinmateApiCall('tradeHistory', { currencyPair: strat.pair, limit: 50 }, { quiet: true });
    if (Array.isArray(trades)) {
        const own = trades.filter(t => String(t.orderId) === String(orderId));
        const amount = own.reduce((s, t) => s + Number(t.amount), 0);
        if (amount > 0) {
            const cost = own.reduce((s, t) => s + Number(t.amount) * Number(t.price), 0);
            const fee = own.reduce((s, t) => s + (Number(t.fee) || 0), 0);
            return { price: cost / amount, amountCrypto: amount, fee, source: 'coinmate_trades' };
        }
    }

    const info = await helpers.coinmateApiCall('orderById', { orderId }, { quiet: true });
    const avgPrice = Number(info?.avgPrice);
    if (avgPrice > 0) {
        return { price: avgPrice, amountCrypto: amountFiat / avgPrice, fee: null, source: 'coinmate_avg_price' };
    }

    try {
        const prices = await helpers.getCurrentPrices([strat.coinGeckoId], strat.fiat);
        const p = Number(prices?.[strat.coinGeckoId]?.[String(strat.fiat).toLowerCase()]);
        if (p > 0) return { price: p, amountCrypto: amountFiat / p, fee: null, source: 'coingecko_estimate' };
    } catch (e) {
        logMessage(`Chyba při stahování ceny z CoinGecko: ${e.message}`, "WARN");
    }
    return { price: 0, amountCrypto: 0, fee: null, source: 'unknown' };
}

module.exports = {
    runBuy, runCheck, syncOpenOrders, reconcileHistory,
    // pro testy
    settleOrder, isOwnedPendingOrder, parseOrderId, placeLimitOrder, placeMarketBuy
};
