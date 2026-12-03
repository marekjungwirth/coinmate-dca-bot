# 🤖 Coinmate Smart DCA Bot

**[Česky](#česky) | [English](#english)**

---

# Česky

Moderní, plně automatizovaný bot pro pravidelný nákup kryptoměn (DCA) na české burze **Coinmate.io**.
Bot má vlastní **webový dashboard**, kde si vše jednoduše naklikáte. Žádné úpravy kódu v terminálu!

## ✨ Klíčové funkce

* **📈 Portfolio tracker:** Dashboard s grafy růstu množství vašich assetů v čase.
* **🧠 Smart DCA s individuálním dipem:** Každá mince má vlastní nastavení slevy (Dip %). Bot vypočítá průměr a nastaví limitku na míru každé kryptoměně.
* **⏱️ 3 režimy strategie:** Referenční cenu lze počítat dynamicky (od posledního nákupu), fixně (průměr za X dní) nebo od aktuální ceny.
* **🛡️ Auto-fallout:** Pokud se cena nepropadne pod vaši slevu, bot 5 minut před dalším nákupem svou limitku zruší a koupí za market, abyste o nákup nepřišli. Když se limitka vyplnila jen částečně, dokoupí jen zbytek.
* **🤝 Nesahá na cizí objednávky:** Bot si pamatuje ID svých limitek a ruší jen ty. Ruční objednávky ani jiné služby (např. Štosuj.cz) neovlivní.
* **🖥️ Portfolio v kapse:** Automatické stahování zůstatků z burzy a výpočet celkové hodnoty v CZK/EUR.

## 🚀 Instalace (Docker, doporučeno pro NAS)

Potřebujete pouze **Docker**. Bot uvnitř běží na portu 3000, ven ho mapujeme na **8085**, aby se nekřížil s jinými službami.

```bash
git clone https://github.com/marekjungwirth/coinmate-dca-bot.git
cd coinmate-dca-bot
cp .env.example .env        # nastavte DASHBOARD_PASSWORD
docker compose up -d
```

Otevřete dashboard v prohlížeči: **`http://IP-VAŠEHO-ZAŘÍZENÍ:8085`** a přihlaste se jménem a heslem z `.env`.

*Pokud vám port 8085 nevyhovuje, změňte ho v `docker-compose.yml` v sekci `ports`, např. na `"3000:3000"`.*

## ⚙️ Nastavení

1. V sekci **🔐 API Klíče** zadejte své údaje z Coinmate (stačí oprávnění pro čtení a obchodování, **nikdy nepovolujte výběry**).
2. V sekci **🚀 Strategie** klikněte na **+ Přidat Strategii**.
3. U každé karty nastavte:
   * **částku** a **frekvenci** (denně / týdně / měsíčně),
   * **individuální Dip %**: vaši cílenou slevu (např. 1,5 % pro BTC).
4. V sekci **⚙️ Nastavení výpočtu Dipu** zvolte jednu ze tří strategií (viz níže).
5. Klikněte na **💾 Uložit Vše & Spustit**. Bot okamžitě naplánuje nákupy.

## 🧠 Strategie výpočtu dipu (referenční ceny)

Bot nabízí tři režimy výpočtu „férové ceny“, od které se odečítá nastavená sleva (dip):

> **Odkud se bere průměr:** Coinmate vrací jen posledních 1000 obchodů (u BTC to jsou zhruba 3 hodiny).
> Když to na zvolené období stačí, bot počítá průměr vážený objemem přímo z obchodů na Coinmate.
> Pro delší období bere průměr z CoinGecka a přepočte ho na cenovou hladinu Coinmate
> (porovná obě burzy za společné poslední hodiny). Když CoinGecko nefunguje, použije data z Coinmate a zapíše varování do logu.
> Volitelně lze nastavit vlastní CoinGecko Demo API klíč v proměnné `COINGECKO_API_KEY`.

### 1. Od posledního nákupu (`last_buy`)
- **Jak to funguje:** Bot zjistí datum vaší poslední transakce pro daný pár a vypočítá průměrnou cenu trhu od tohoto data do současnosti.
- **Vhodné pro:** DCA akumulaci. Nakupujete pod průměrem trhu od doby, kdy jste naposledy nakoupili.
- *Pokud není historie:* použije průměr za posledních 24 h.

### 2. Vlastní interval (`fixed`)
- **Jak to funguje:** Bot počítá klouzavý průměr za vámi definované období (např. posledních 6 hodin, 3 dny, 1 týden).
- **Vhodné pro:** Sledování krátkodobých nebo střednědobých trendů bez ohledu na to, kdy jste naposledy obchodovali.

### 3. Od aktuální ceny (`current_price`)
- **Jak to funguje:** Bot ignoruje historii, vezme aktuální cenu v momentě nákupu a odečte od ní nastavené % dipu.
- **Výsledek:** Limitní objednávka („maker“) těsně pod aktuální tržní cenou.
- **Vhodné pro:** Nákupy, kdy chcete jen „chytit“ malý pokles a nečekat na velký propad oproti průměru.

## 🛠️ Manuální instalace bez Dockeru

S nainstalovaným Node.js (v20+, doporučeno v24):

```bash
npm install
DASHBOARD_PASSWORD='vase-heslo' node server.js
```

Dashboard poběží na **`http://localhost:3000`**.

### 🧪 Zkušební běh (dry run)
Spustí jednou nákup i kontrolu pro všechny strategie, ale **nezadá ani nezruší žádnou objednávku**, jen vypíše, co by udělal:
```bash
npm run dry-run                              # bez Dockeru
docker exec coinmate-bot npm run dry-run     # v Dockeru
```

### ✅ Testy
```bash
npm test
```

### 📁 Kde jsou data
* `data/config.json`: nastavení a API klíče (práva 0600)
* `data/history.json`: historie obchodů (zapisuje se atomicky; poškozený soubor se nepřepíše, ale zazálohuje)
* `logs/bot.log`: logy (v Dockeru složka `bot_logs/`), při 5 MB se přesunou do `bot.log.1`

Každý obchod v historii má stav `open` (čeká), `filled`, `partial` nebo `cancelled`. Statistiky na dashboardu počítají jen skutečně vyplněné obchody.

## 🔒 Bezpečnost

* API klíče jsou uloženy **pouze u vás** v souboru `data/config.json` (složka `data/` je v `.gitignore`).
* Aplikace komunikuje napřímo s Coinmate API, žádný prostředník.
* Soukromý klíč se po uložení **už nikdy neposílá zpět do prohlížeče**. Pole zůstane prázdné; když ho necháte prázdné, zůstane uložený klíč beze změny.
* Dashboard chrání heslo (HTTP Basic auth) z proměnné `DASHBOARD_PASSWORD`. Bez ní je dashboard přístupný bez hesla a bot při startu varuje.
* Basic auth posílá heslo bez šifrování, pokud nepoužíváte HTTPS. Port 8085 proto nevystavujte do internetu, používejte ho jen v domácí síti nebo přes VPN.

## Licence a upozornění

Tento software je poskytován „tak jak je“. Použití je na vlastní riziko. Autor nenese odpovědnost za finanční ztráty.

---

# English

A modern, fully automated bot for dollar-cost averaging (DCA) into crypto on the Czech exchange **Coinmate.io**.
The bot comes with its own **web dashboard**, so everything is configured by clicking, no code editing in the terminal.

## ✨ Key features

* **📈 Portfolio tracker:** Dashboard with charts of how your holdings grow over time.
* **🧠 Smart DCA with per-coin dip:** Every coin has its own discount setting (Dip %). The bot computes an average price and places a limit order tailored to each coin.
* **⏱️ 3 strategy modes:** The reference price can be dynamic (since the last buy), fixed (average over X days) or based on the current price.
* **🛡️ Auto-fallout:** If the price never drops below your discount, the bot cancels its limit order 5 minutes before the next buy and buys at market, so you never miss a purchase. If the limit order was only partly filled, it buys just the rest.
* **🤝 Leaves other orders alone:** The bot remembers the IDs of its own limit orders and cancels only those. Manual orders and other services (e.g. Štosuj.cz) are not touched.
* **🖥️ Portfolio at a glance:** Balances are fetched from the exchange automatically and totalled in CZK/EUR.

## 🚀 Installation (Docker, recommended for a NAS)

All you need is **Docker**. Inside the container the bot listens on port 3000, which is mapped to **8085** on the host to avoid clashing with other services.

```bash
git clone https://github.com/marekjungwirth/coinmate-dca-bot.git
cd coinmate-dca-bot
cp .env.example .env        # set DASHBOARD_PASSWORD
docker compose up -d
```

Open the dashboard in your browser: **`http://YOUR-DEVICE-IP:8085`** and log in with the user name and password from `.env`.

*To use a different port, change the `ports` section in `docker-compose.yml`, e.g. to `"3000:3000"`.*

## ⚙️ Setup

1. In **🔐 API Klíče** (API keys), enter your Coinmate credentials (read and trade permissions are enough, **never enable withdrawals**).
2. In **🚀 Strategie** (Strategies), click **+ Přidat Strategii** (Add strategy).
3. For each card, set:
   * the **amount** and **frequency** (daily / weekly / monthly),
   * the **per-coin Dip %**: your target discount (e.g. 1.5 % for BTC).
4. In **⚙️ Nastavení výpočtu Dipu** (Dip calculation), choose one of the three strategies below.
5. Click **💾 Uložit Vše & Spustit** (Save & start). The bot schedules the purchases right away.

The dashboard itself is in Czech; the labels above are translated in brackets.

## 🧠 Dip calculation strategies (reference price)

The bot offers three ways to compute a "fair price", from which your discount (dip) is subtracted:

> **Where the average comes from:** Coinmate returns only the last 1000 trades (for BTC roughly 3 hours).
> When that covers the chosen period, the bot uses a volume-weighted average of Coinmate trades.
> For longer periods it takes the CoinGecko average and scales it to Coinmate's price level
> (comparing both over the most recent shared hours). If CoinGecko is down, it falls back to Coinmate data and logs a warning.
> Optionally set your own CoinGecko Demo API key in `COINGECKO_API_KEY`.

### 1. Since last buy (`last_buy`)
- **How it works:** The bot finds the date of your last trade on the pair and computes the average market price from that date until now.
- **Good for:** DCA accumulation. You buy below the market average since you last bought.
- *No history yet:* falls back to the average of the last 24 h.

### 2. Custom interval (`fixed`)
- **How it works:** The bot computes a moving average over a period you define (e.g. the last 6 hours, 3 days, 1 week).
- **Good for:** Following short- or mid-term trends regardless of when you last traded.

### 3. From current price (`current_price`)
- **How it works:** The bot ignores history, takes the current price at the moment of purchase and subtracts the dip %.
- **Result:** A limit ("maker") order just below the current market price.
- **Good for:** Buys where you only want to catch a small dip instead of waiting for a large drop below the average.

## 🛠️ Manual installation without Docker

With Node.js (v20+, v24 recommended) installed:

```bash
npm install
DASHBOARD_PASSWORD='your-password' node server.js
```

The dashboard runs at **`http://localhost:3000`**.

### 🧪 Dry run
Runs the buy and the check once for every strategy, but **places and cancels no orders**; it only logs what it would do:
```bash
npm run dry-run                              # without Docker
docker exec coinmate-bot npm run dry-run     # in Docker
```

### ✅ Tests
```bash
npm test
```

### 📁 Where the data lives
* `data/config.json`: settings and API keys (mode 0600)
* `data/history.json`: trade history (written atomically; a corrupt file is backed up, never overwritten)
* `logs/bot.log`: logs (the `bot_logs/` folder in Docker), moved to `bot.log.1` at 5 MB

Every trade in the history has a status of `open` (waiting), `filled`, `partial` or `cancelled`. Dashboard stats count only trades that actually filled.

## 🔒 Security

* API keys are stored **only on your machine**, in `data/config.json` (the `data/` folder is in `.gitignore`).
* The app talks to the Coinmate API directly, with no middleman.
* Once saved, the private key is **never sent back to the browser**. The field stays empty; leaving it empty keeps the stored key unchanged.
* The dashboard is protected by a password (HTTP Basic auth) from the `DASHBOARD_PASSWORD` variable. Without it the dashboard is open and the bot prints a warning at startup.
* Basic auth sends the password unencrypted unless you use HTTPS. So do not expose port 8085 to the internet; use it only on your home network or over a VPN.

## License and disclaimer

This software is provided "as is". Use it at your own risk. The author is not liable for any financial losses.
