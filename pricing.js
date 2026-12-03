// Referenční (průměrná) cena za zvolené období.
//
// Coinmate `transactions` vrací max. 1000 posledních obchodů. U BTC to pokrývá jen pár hodin.
//  1) Pokud obchody z Coinmate pokrývají celé okno → přesný VWAP přímo z Coinmate.
//  2) Jinak průměr z CoinGecka (market_chart/range) za celé okno, přepočtený na úroveň Coinmate:
//     cena_okna = průměr_CG(okno) × (VWAP_Coinmate(poslední hodiny) / průměr_CG(stejné hodiny))
//     Tím se odstraní rozdíl mezi globální cenou CoinGecka a cenou na Coinmate.
//  3) Když CoinGecko selže → VWAP z toho, co Coinmate vrátil (s varováním v logu).
//
// Poznámky k formátu CoinGecka:
//  - `prices` je pole [timestamp_ms, cena]; hustotu volí CG podle délky okna sám:
//    < 1 den → 5 min, 1–90 dní → 1 h, > 90 dní → 1 den. Body jsou rovnoměrné, takže
//    prostý průměr bodů = časově vážený průměr.
//  - Nepoužívat `interval=daily` (to dělala v1): u 3 dní vrátí jen 3–4 body.

const helpers = require('./helpers');
const { logMessage } = helpers;

const COINGECKO_BASE = 'https://api.coingecko.com/api/v3';
const COVERAGE_TOLERANCE = 0.05;   // 5 % okna smí chybět a pořád to bereme jako pokryté
const MAX_PREMIUM_DEVIATION = 0.05; // rozdíl Coinmate vs. CoinGecko nad 5 % považujeme za chybu dat

function volumeWeightedAverage(transactions) {
  let pv = 0, vol = 0, sum = 0;
  for (const t of transactions) {
    const price = Number(t.price), amount = Number(t.amount);
    sum += price;
    if (amount > 0) { pv += price * amount; vol += amount; }
  }
  return vol > 0 ? pv / vol : sum / transactions.length;
}

async function fetchCoinGeckoJson(url) {
  const headers = { accept: 'application/json' };
  if (process.env.COINGECKO_API_KEY) headers['x-cg-demo-api-key'] = process.env.COINGECKO_API_KEY;

  for (let attempt = 1; attempt <= 3; attempt++) {
    const res = await fetch(url, { headers });
    if (res.status === 429 && attempt < 3) { // rate limit free API → chvíli počkat
      await new Promise(r => setTimeout(r, 15000 * attempt));
      continue;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }
}

// Průměrná cena z CoinGecka v intervalu [fromMs, toMs]. Vrací { avg, points } nebo null.
async function coinGeckoRangeAverage(coinId, fiat, fromMs, toMs) {
  const url = `${COINGECKO_BASE}/coins/${coinId}/market_chart/range` +
    `?vs_currency=${String(fiat).toLowerCase()}&from=${Math.floor(fromMs / 1000)}&to=${Math.ceil(toMs / 1000)}`;
  const json = await fetchCoinGeckoJson(url);
  const prices = Array.isArray(json?.prices) ? json.prices : [];
  const inRange = prices
    .filter(p => Array.isArray(p) && p[0] >= fromMs && p[0] <= toMs && Number(p[1]) > 0)
    .map(p => Number(p[1]));
  if (inRange.length === 0) return null;
  return { avg: inRange.reduce((s, p) => s + p, 0) / inRange.length, points: inRange.length };
}

async function getReferencePrice(pair, minutes, { coinGeckoId, fiat } = {}, now = Date.now()) {
  const windowStart = now - minutes * 60 * 1000;
  const txs = await helpers.coinmateApiCall('transactions', { currencyPair: pair, minutesIntoHistory: minutes });

  if (!Array.isArray(txs) || txs.length === 0) return null;

  const coinmateVwap = volumeWeightedAverage(txs);
  const oldest = Math.min(...txs.map(t => Number(t.timestamp)));
  const coveredMinutes = (now - oldest) / 60000;

  if (oldest <= windowStart + minutes * 60000 * COVERAGE_TOLERANCE) {
    return { price: coinmateVwap, source: 'coinmate', coveredMinutes };
  }

  const coveredText = `${(coveredMinutes / 60).toFixed(1)} h z ${(minutes / 60).toFixed(1)} h`;
  if (!coinGeckoId || !fiat) {
    logMessage(`⚠️ [${pair}] Coinmate pokrývá jen ${coveredText} a chybí CoinGecko ID, beru průměr z dostupných dat.`, 'WARN');
    return { price: coinmateVwap, source: 'coinmate_partial', coveredMinutes };
  }

  try {
    const windowAvg = await coinGeckoRangeAverage(coinGeckoId, fiat, windowStart, now);
    if (!windowAvg) throw new Error('prázdná data za okno');

    // Korekce na cenovou hladinu Coinmate za období, které Coinmate sám pokrývá.
    let premium = 1;
    const overlap = await coinGeckoRangeAverage(coinGeckoId, fiat, oldest, now).catch(() => null);
    if (overlap) {
      const ratio = coinmateVwap / overlap.avg;
      if (Math.abs(ratio - 1) <= MAX_PREMIUM_DEVIATION) premium = ratio;
      else logMessage(`⚠️ [${pair}] Rozdíl Coinmate/CoinGecko ${((ratio - 1) * 100).toFixed(2)} % je podezřelý, nekoriguji.`, 'WARN');
    }

    const price = windowAvg.avg * premium;
    logMessage(`[${pair}] 📐 Průměr z CoinGecka (${windowAvg.points} bodů, korekce na Coinmate ${((premium - 1) * 100).toFixed(2)} %): ${Math.round(price)}`, 'MATH');
    return { price, source: 'coingecko', premium, points: windowAvg.points, coveredMinutes };
  } catch (e) {
    logMessage(`⚠️ [${pair}] CoinGecko selhal (${e.message}), beru průměr z Coinmate jen za ${coveredText}.`, 'WARN');
    return { price: coinmateVwap, source: 'coinmate_partial', coveredMinutes };
  }
}

module.exports = { getReferencePrice, volumeWeightedAverage, coinGeckoRangeAverage };
