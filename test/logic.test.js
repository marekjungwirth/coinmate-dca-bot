const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dca-logic-'));
process.env.DATA_DIR = dir;
process.env.LOG_DIR = dir;
const helpers = require('../helpers');
const logic = require('../logic');
const pricing = require('../pricing');

const STRAT_A = { id: 'aaaa', pair: 'BTC_CZK', amount: 1000, fiat: 'CZK', coinGeckoId: 'bitcoin', minOrder: 50 };

// Falešná burza: zaznamenává volání a vrací připravené odpovědi.
function mockExchange(handlers) {
  const calls = [];
  helpers.coinmateApiCall = async (endpoint, params = {}) => {
    calls.push({ endpoint, params });
    const h = handlers[endpoint];
    return typeof h === 'function' ? h(params) : (h ?? null);
  };
  return calls;
}

function resetHistory(entries) {
  helpers.writeJsonAtomic(helpers.HISTORY_FILE, entries);
}

test('VWAP váží ceny objemem', () => {
  const avg = pricing.volumeWeightedAverage([{ price: 100, amount: 1 }, { price: 200, amount: 3 }]);
  assert.strictEqual(avg, 175);
});

test('runCheck: ruší jen vlastní limitku a dokupuje jen nevyplněný zbytek', async () => {
  resetHistory([
    { pair: 'BTC_CZK', strategyId: 'aaaa', type: 'limit', orderId: 11, price: 2000000, amountFiat: 1000, amountCrypto: 0.0005, savings: 20, status: 'open' },
    { pair: 'BTC_CZK', strategyId: 'bbbb', type: 'limit', orderId: 22, price: 2000000, amountFiat: 500, amountCrypto: 0.00025, savings: 10, status: 'open' }
  ]);
  const calls = mockExchange({
    openOrders: [{ id: 11 }, { id: 22 }, { id: 33, clientOrderId: 4628110125 }],
    cancelOrderWithInfo: { success: true, remainingAmount: 0.0002 },
    orderById: ({ orderId }) => orderId === 11
      ? { status: 'CANCELLED', originalAmount: 0.0005, remainingAmount: 0.0002, avgPrice: 2000000 }
      : null,
    buyInstant: 999,
    tradeHistory: [{ orderId: 999, amount: 0.0003, price: 2000000, fee: 1.2 }]
  });

  await logic.runCheck(STRAT_A);

  const cancelled = calls.filter(c => c.endpoint === 'cancelOrderWithInfo').map(c => c.params.orderId);
  assert.deepStrictEqual(cancelled, [11], 'ruší jen objednávku strategie A');

  const buys = calls.filter(c => c.endpoint === 'buyInstant');
  assert.strictEqual(buys.length, 1);
  assert.strictEqual(buys[0].params.total, 400, 'dokoupí 40 % z 1000 (60 % se vyplnilo)');

  const h = helpers.getHistory();
  const a = h.find(t => t.orderId === 11);
  assert.strictEqual(a.status, 'partial');
  assert.strictEqual(a.amountFiat, 600);
  assert.strictEqual(a.savings, 12);
  assert.strictEqual(h.find(t => t.orderId === 22).status, 'open', 'cizí strategie nedotčena');
  const fallout = h.find(t => t.orderId === 999);
  assert.strictEqual(fallout.type, 'market_autofallout');
  assert.strictEqual(fallout.amountCrypto, 0.0003);
  assert.strictEqual(fallout.priceSource, 'coinmate_trades');
});

test('runCheck: když se zrušení nepovede, nic nedokupuje', async () => {
  resetHistory([
    { pair: 'BTC_CZK', strategyId: 'aaaa', type: 'limit', orderId: 11, price: 2000000, amountFiat: 1000, amountCrypto: 0.0005, status: 'open' }
  ]);
  const calls = mockExchange({
    openOrders: [{ id: 11 }],
    cancelOrderWithInfo: null,
    orderById: { status: 'OPEN', originalAmount: 0.0005, remainingAmount: 0.0005 }
  });

  await logic.runCheck(STRAT_A);

  assert.strictEqual(calls.filter(c => c.endpoint === 'buyInstant').length, 0);
  assert.strictEqual(helpers.getHistory()[0].status, 'open');
});

test('runCheck: vyplněná limitka se jen označí, nic se nekupuje', async () => {
  resetHistory([
    { pair: 'BTC_CZK', strategyId: 'aaaa', type: 'limit', orderId: 11, price: 2000000, amountFiat: 1000, amountCrypto: 0.0005, savings: 20, status: 'open' }
  ]);
  const calls = mockExchange({
    openOrders: [],
    orderById: { status: 'FILLED', originalAmount: 0.0005, remainingAmount: 0, avgPrice: 2000000 }
  });

  await logic.runCheck(STRAT_A);

  assert.strictEqual(calls.filter(c => c.endpoint === 'cancelOrderWithInfo' || c.endpoint === 'buyInstant').length, 0);
  const e = helpers.getHistory()[0];
  assert.strictEqual(e.status, 'filled');
  assert.strictEqual(e.amountFiat, 1000);
  assert.strictEqual(e.savings, 20);
});

test('runCheck: starý záznam bez statusu, pořád otevřený → zruší a dokoupí celé', async () => {
  resetHistory([
    { pair: 'BTC_CZK', type: 'limit', orderId: 44, price: 2000000, amountFiat: 1000, amountCrypto: 0.0005, savings: 20 }
  ]);
  const calls = mockExchange({
    openOrders: [{ id: 44 }],
    cancelOrderWithInfo: { success: true, remainingAmount: 0.0005 },
    // Skutečné chování Coinmate: zrušená nevyplněná objednávka "neexistuje".
    orderById: ({ orderId }) => orderId === 44
      ? { status: 'NOT_FOUND' }
      : { status: 'FILLED', orderTradeType: 'INSTANT', originalAmount: null, avgPrice: 2000000 },
    buyInstant: 1000,
    tradeHistory: []
  });

  await logic.runCheck(STRAT_A);

  const buys = calls.filter(c => c.endpoint === 'buyInstant');
  assert.strictEqual(buys.length, 1);
  assert.strictEqual(buys[0].params.total, 1000);
  const h = helpers.getHistory();
  assert.strictEqual(h.find(t => t.orderId === 44).status, 'cancelled');
  assert.strictEqual(h.find(t => t.orderId === 44).amountFiat, 0);
  assert.strictEqual(h.find(t => t.orderId === 1000).priceSource, 'coinmate_avg_price');
});

test('reconcileHistory: doplní status starým záznamům', async () => {
  resetHistory([
    { pair: 'BTC_CZK', type: 'limit', orderId: 1, price: 2000000, amountFiat: 1000, amountCrypto: 0.0005 },
    { pair: 'BTC_CZK', type: 'limit', orderId: 2, price: 2000000, amountFiat: 1000, amountCrypto: 0.0005 },
    { pair: 'BTC_CZK', type: 'market_autofallout', orderId: 3, price: 1900000, amountFiat: 1000, amountCrypto: 0.0005 },
    { pair: 'BTC_CZK', type: 'limit', orderId: 4, price: 2000000, amountFiat: 1000, amountCrypto: 0.0005 }
  ]);
  mockExchange({
    orderById: ({ orderId }) => ({
      1: { status: 'FILLED', originalAmount: 0.0005, remainingAmount: 0, avgPrice: 2000000 },
      2: { status: 'NOT_FOUND' },
      3: { status: 'FILLED', orderTradeType: 'INSTANT', originalAmount: null, remainingAmount: null, avgPrice: 2000000 }
    })[orderId] ?? null
  });

  await logic.reconcileHistory({ delayMs: 0 });

  const byId = Object.fromEntries(helpers.getHistory().map(t => [t.orderId, t]));
  assert.strictEqual(byId[1].status, 'filled');
  assert.strictEqual(byId[2].status, 'cancelled');
  assert.strictEqual(byId[3].status, 'filled');
  assert.strictEqual(byId[3].amountCrypto, 0.0005);
  assert.strictEqual(byId[4].status, undefined);
  assert.strictEqual(byId[4].reconcileAttempts, 1);
});

test('placeLimitOrder: poplatek se vejde do nastavené částky', async () => {
  resetHistory([]);
  const calls = mockExchange({
    balances: { CZK: { available: 5000 } },
    traderFees: { maker: 0.4, taker: 0.6 },
    buyLimit: 123
  });
  await logic.placeLimitOrder(STRAT_A, 1000000, 'limit', 1010000);
  const buy = calls.find(c => c.endpoint === 'buyLimit');
  assert.strictEqual(buy.params.amount, '0.00099601');
  const total = Number(buy.params.amount) * 1000000 * 1.004;
  assert.ok(total <= 1000, `celkem ${total} vč. poplatku`);
  assert.strictEqual(helpers.getHistory()[0].amountFiat, 1000);
});

test('placeLimitOrder: při nedostatku peněz koupí za to, co je volné', async () => {
  resetHistory([]);
  const calls = mockExchange({
    balances: { CZK: { available: 968.5 } },
    traderFees: { maker: 0.4, taker: 0.6 },
    buyLimit: 124
  });
  await logic.placeLimitOrder(STRAT_A, 1000000, 'limit', 1010000);
  const buy = calls.find(c => c.endpoint === 'buyLimit');
  assert.ok(Number(buy.params.amount) * 1000000 * 1.004 <= 968.5);
  assert.strictEqual(helpers.getHistory()[0].amountFiat, 968.5);
});

test('placeLimitOrder: pod minimem burzy nic nezadává', async () => {
  resetHistory([]);
  const calls = mockExchange({ balances: { CZK: { available: 30 } }, traderFees: { maker: 0.4 }, buyLimit: 125 });
  await logic.placeLimitOrder(STRAT_A, 1000000, 'limit', 1010000);
  assert.strictEqual(calls.filter(c => c.endpoint === 'buyLimit').length, 0);
});

test('placeMarketBuy: autofallout nepřekročí volné prostředky', async () => {
  resetHistory([]);
  const calls = mockExchange({
    balances: { CZK: { available: 700 } },
    buyInstant: 126,
    tradeHistory: [{ orderId: 126, amount: 0.0007, price: 1000000, fee: 4.2 }]
  });
  await logic.placeMarketBuy(STRAT_A, 1000, 11);
  assert.strictEqual(calls.find(c => c.endpoint === 'buyInstant').params.total, 700);
});
