const test = require('node:test');
const assert = require('node:assert');
const { isBuyDay, isCheckTime, checkHour } = require('../scheduling');

test('weekly: nakupuje jen v nastavený den', () => {
  const s = { frequency: 'weekly', runDay: 1, runHour: 10 };
  assert.ok(isBuyDay(s, new Date(2026, 11, 7)));   // pondělí
  assert.ok(!isBuyDay(s, new Date(2026, 11, 8)));  // úterý
});

test('monthly 31: v únoru nakoupí poslední den měsíce', () => {
  const s = { frequency: 'monthly', runDay: 31, runHour: 10 };
  assert.ok(isBuyDay(s, new Date(2027, 1, 28)));
  assert.ok(!isBuyDay(s, new Date(2027, 1, 27)));
  assert.ok(isBuyDay(s, new Date(2027, 0, 31)));
  assert.ok(!isBuyDay(s, new Date(2027, 0, 30)));
});

test('kontrola běží 5 minut před nákupem, i přes půlnoc', () => {
  const s = { frequency: 'weekly', runDay: 1, runHour: 0 };
  assert.strictEqual(checkHour(0), 23);
  assert.ok(isCheckTime(s, new Date(2026, 11, 6, 23, 55)));  // neděle 23:55 → pondělní nákup
  assert.ok(!isCheckTime(s, new Date(2026, 11, 7, 23, 55))); // pondělí 23:55 → úterý, ne

  const w = { frequency: 'weekly', runDay: 1, runHour: 10 };
  assert.strictEqual(checkHour(10), 9);
  assert.ok(isCheckTime(w, new Date(2026, 11, 7, 9, 55)));
  assert.ok(!isCheckTime(w, new Date(2026, 11, 8, 9, 55)));
});
