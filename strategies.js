// Doplnění strategie z config.json o technické údaje, které potřebuje logic.js.

const COIN_MAPPING = {
  'BTC': 'bitcoin', 'ETH': 'ethereum', 'SOL': 'solana',
  'LTC': 'litecoin', 'XRP': 'ripple', 'ADA': 'cardano'
};

function buildActiveStrat(config, strat) {
  const [crypto, fiat] = strat.pair.split('_');
  return {
    ...strat,
    coinGeckoId: COIN_MAPPING[crypto],
    fiat,
    minOrder: (fiat === 'EUR' ? 2 : 50),
    // Globální nastavení z UI (averageCalculation, fixedValue, fixedUnit) + dip strategie.
    settings: {
      ...config.settings,
      daysAverage: config.settings?.daysAverage || 3,
      dipPercentage: strat.dipPercentage
    }
  };
}

module.exports = { COIN_MAPPING, buildActiveStrat };
