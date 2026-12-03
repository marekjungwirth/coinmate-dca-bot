// Jednorázově spustí nákup i kontrolu pro všechny aktivní strategie BEZ zadání objednávek.
// Použití: npm run dry-run   (v Dockeru: docker exec coinmate-bot npm run dry-run)
process.env.DRY_RUN = '1';

const { getConfig } = require('../helpers');
const { runBuy, runCheck } = require('../logic');
const { buildActiveStrat } = require('../strategies');

(async () => {
  const config = getConfig();
  if (!config?.strategies?.length) {
    console.log('Žádná konfigurace nebo strategie v data/config.json.');
    return;
  }
  for (const strat of config.strategies) {
    if (strat.active === false) continue;
    const active = buildActiveStrat(config, strat);
    await runBuy(active);
    await runCheck(active);
  }
})();
