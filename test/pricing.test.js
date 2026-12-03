const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dca-pricing-'));
process.env.DATA_DIR = dir;
process.env.LOG_DIR = dir;
const helpers = require('../helpers');
const pricing = require('../pricing');

const NOW = 1_800_000_000_000;
const H = 3600_000;
const STRAT = { coinGeckoId: 'bitcoin', fiat: 'CZK' };

// Coinmate obchody pokrývající posledních `hours` hodin za cenu `price`.
function coinmateTrades(hours, price) {
  return Array.from({ length: 10 }, (_, i) => ({ timestamp: NOW - (hours * H * i) / 9, price, amount: 0.01 }));
}

// Falešný CoinGecko: cena podle času (funkce), hodinové body.
function mockCoinGecko(priceAt) {
  const calls = [];
  global.fetch = async (url) => {
    calls.push(url);
    const u = new URL(url);
    const from = Number(u.searchParams.get('from')) * 1000, to = Number(u.searchParams.get('to')) * 1000;
    const prices = [];
    for (let t = Math.ceil(from / H) * H; t <= to; t += H) prices.push([t, priceAt(t)]);
    return { ok: true, status: 200, json: async () => ({ prices }) };
  };
  return calls;
}

test('okno pokryté Coinmate obchody → VWAP z Coinmate, CoinGecko se nevolá', async () => {
  helpers.coinmateApiCall = async () => coinmateTrades(2, 1000);
  const calls = mockCoinGecko(() => { throw new Error('nemá se volat'); });
  const ref = await pricing.getReferencePrice('BTC_CZK', 120, STRAT, NOW);
  assert.strictEqual(ref.source, 'coinmate');
  assert.ok(Math.abs(ref.price - 1000) < 1e-6);
  assert.strictEqual(calls.length, 0);
});

test('3 dny, Coinmate pokrývá jen 3 h → průměr z CoinGecka s korekcí na Coinmate', async () => {
  // CoinGecko: první 2 dny cena 900, poslední den 1200. Coinmate je o 1 % dráž (1212 vs 1200).
  helpers.coinmateApiCall = async () => coinmateTrades(3, 1212);
  mockCoinGecko(t => (t < NOW - 24 * H ? 900 : 1200));

  const ref = await pricing.getReferencePrice('BTC_CZK', 3 * 1440, STRAT, NOW);
  assert.strictEqual(ref.source, 'coingecko');
  assert.ok(Math.abs(ref.premium - 1.01) < 1e-9);
  // Průměr CG ≈ (48×900 + 25×1200) / 73 ≈ 1002.7, × 1.01 ≈ 1012.7 – zhruba 3denní průměr, ne cena posledních 3 h.
  assert.ok(ref.price > 1000 && ref.price < 1030, `price=${ref.price}`);
});

test('podezřelý rozdíl Coinmate vs CoinGecko (>5 %) se nekoriguje', async () => {
  helpers.coinmateApiCall = async () => coinmateTrades(3, 2000);
  mockCoinGecko(() => 1000);
  const ref = await pricing.getReferencePrice('BTC_CZK', 3 * 1440, STRAT, NOW);
  assert.strictEqual(ref.premium, 1);
  assert.strictEqual(ref.price, 1000);
});

test('CoinGecko nedostupný → záloha na Coinmate VWAP', async () => {
  helpers.coinmateApiCall = async () => coinmateTrades(3, 1100);
  global.fetch = async () => ({ ok: false, status: 500, json: async () => ({}) });
  const ref = await pricing.getReferencePrice('BTC_CZK', 3 * 1440, STRAT, NOW);
  assert.strictEqual(ref.source, 'coinmate_partial');
  assert.ok(Math.abs(ref.price - 1100) < 1e-6);
});
