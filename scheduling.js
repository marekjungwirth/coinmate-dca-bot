// Výpočet, kdy má strategie nakupovat a kdy kontrolovat.
//
// Nákup:    každý den v runHour:00, ale provede se jen v "nákupní den".
// Kontrola: každý den v (runHour-1):55, provede se jen když za 5 minut nastává nákup.
//           Limitka tak má na vyplnění celý cyklus (den / týden / měsíc).

const CHECK_LEAD_MINUTES = 5;

function daysInMonth(date) {
  return new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
}

// Je `date` nákupní den strategie?
// Měsíční nákup s runDay 29–31 se v kratších měsících provede poslední den měsíce.
function isBuyDay(strat, date) {
  if (strat.frequency === 'weekly') return date.getDay() === Number(strat.runDay);
  if (strat.frequency === 'monthly') {
    return date.getDate() === Math.min(Number(strat.runDay), daysInMonth(date));
  }
  return true; // daily
}

function checkHour(runHour) {
  return (Number(runHour) + 23) % 24;
}

// Má kontrola spuštěná v čase `now` proběhnout? (= nastává za 5 minut nákup?)
function isCheckTime(strat, now) {
  const upcomingBuy = new Date(now.getTime() + CHECK_LEAD_MINUTES * 60 * 1000);
  return isBuyDay(strat, upcomingBuy);
}

module.exports = { isBuyDay, isCheckTime, checkHour, daysInMonth };
