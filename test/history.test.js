const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dca-hist-'));
process.env.DATA_DIR = dir;
process.env.LOG_DIR = dir;
const helpers = require('../helpers');

test('zápis a úprava historie', () => {
  helpers.addToHistory({ pair: 'BTC_CZK', orderId: 1, amountFiat: 100, status: 'open' });
  helpers.updateHistoryEntry(1, { status: 'filled' });
  assert.strictEqual(helpers.getHistory()[0].status, 'filled');
  assert.ok(!fs.existsSync(helpers.HISTORY_FILE + '.tmp'));
});

test('poškozená historie se nepřepíše a zazálohuje', () => {
  fs.writeFileSync(helpers.HISTORY_FILE, '[{"pair": "BTC_CZK", ');
  assert.throws(() => helpers.addToHistory({ pair: 'BTC_CZK', orderId: 2 }), /poškozený/);
  assert.strictEqual(fs.readFileSync(helpers.HISTORY_FILE, 'utf8'), '[{"pair": "BTC_CZK", ');
  assert.ok(fs.readdirSync(dir).some(f => f.startsWith('history.json.corrupt-')));
  assert.deepStrictEqual(helpers.getHistorySafe(), []);
});

test('statistiky: počítají se jen vyplněné obchody', () => {
  assert.ok(helpers.isFilledTrade({ status: 'filled' }));
  assert.ok(helpers.isFilledTrade({ status: 'partial' }));
  assert.ok(helpers.isFilledTrade({}));  // starý záznam, zatím neověřený
  assert.ok(!helpers.isFilledTrade({ status: 'open' }));
  assert.ok(!helpers.isFilledTrade({ status: 'cancelled' }));
});
