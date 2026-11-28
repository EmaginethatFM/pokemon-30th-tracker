# Pokémon TCG 30th Celebration — Collection Tracker

A collection tracker for **Pokémon TCG: 30th Celebration** (English, 16 Sep 2026) and **30th CELEBRATION M6a** (Japanese). It shows daily market values in pounds sterling.

## What's tracked (102 cards)

| Category | Cards | Numbers |
|---|---|---|
| English Pokémon ex | 14 | 12 Double Rare ex (015, 021, 053, 054, 064, 066, 070, 071, 090, 092, 102, 109 /128) and 2 Futuristic Rare ex (157, 158 /128) |
| English Illustration Rares | 18 | 129–146/128 |
| English Special Illustration Rares | 10 | 147–156/128 |
| Japanese Illustration Rares (AR) | 20 | 104–123/103 (includes Nidorina and Ditto, which have no English IR) |
| Japanese Special Illustration Rares (SAR) | 10 | 124–133/103 |
| Classic Collection (English) | 30 | original numbering, e.g. Charizard 4/102 |

The list was checked against Bulbapedia, TCGplayer's catalogue (via TCGCSV), Pikawiz and Samurai Sword Tokyo's M6a list. Espeon ex (070) and Umbreon ex (092) come from the *Premium Deck Set Espeon & Umbreon* but have official numbers in the English set. To change the list, edit `data/cards.json`.

## How it works

```
GitHub Actions (07:00 UK daily)  ──►  scripts/update-prices.mjs
        │  fetches TCGplayer Market Prices via TCGCSV + USD→GBP rate (ECB)
        ▼
data/prices.json · data/history.json · data/status.json   (committed to the repo = permanent price database with full history)
        ▼
GitHub Pages serves index.html + app.js  ──►  your browser (collection saved on the device)
```

* **Price source:** TCGplayer *Market Price*, which is calculated from recent completed sales of ungraded Near Mint cards. It covers English and Japanese cards. TCGCSV publishes it once a day for free, with no account needed.
* **Currency:** USD is converted to GBP with the day's European Central Bank rate (frankfurter.dev, with fallbacks). If no rate can be fetched, the update stops and keeps the previous prices.
* **No invented prices:** if a card has no market price, it's stored as `unavailable` and the app shows "Price unavailable". Asking prices from listings are never used as a substitute.
* **Schedule:** GitHub's clock runs on UTC, so the workflow fires at 06:02 and 07:02 UTC. The script only runs once per UK day, at or after 07:00 Europe/London, so it works in both GMT and BST. GitHub can sometimes start scheduled jobs a few minutes late.
* **Prices by language:** English cards use **Cardmarket's** 7-day average sale price (from TCGdex, in EUR). Japanese cards use **TCGplayer's** market price (in USD). Both are converted to GBP with the day's ECB rate. If an English card has no Cardmarket sales price, its TCGplayer price is used instead and labelled as such.
* **Accounts:** each collector signs in with a username and password. No email or personal details are needed. Collections are stored in a Supabase database (project `pokemon-tracker`, London region) and follow you to any device. New accounts need the family code. You can also use the tracker without signing in, in which case the collection is saved on that device only.

## Setup (one-off, about 5 minutes, free)

1. Push this folder to a **public** GitHub repository. Public repos get free Actions minutes and free Pages hosting.
2. **Settings → Pages** → Source: *Deploy from a branch* → Branch `main` / `(root)` → Save. The app appears at `https://<username>.github.io/<repo>/`.
3. (Only if the first run fails with a permission error) **Settings → Actions → General → Workflow permissions** → *Read and write permissions* → Save.
4. **Actions → Daily price update → Run workflow** to fetch the first prices immediately. Every push to `data/cards.json` or the script also triggers a run.
5. On iPhone or iPad, open the site in Safari → Share → **Add to Home Screen**. Opening it from the home-screen icon keeps your saved collection safe from Safari's automatic storage clean-up.

## Accounts (Supabase)

* `config.js` holds the project URL and the *publishable* key. Both are public by design.
* The tables can't be read directly. The app can only call six functions (`tracker_sign_up`, `tracker_sign_in`, `tracker_get_collection`, `tracker_save_collection`, `tracker_sign_out`, `tracker_change_password`), and each one checks a password or a session token. Passwords are stored as bcrypt hashes. After 8 wrong passwords, the account is locked for 15 minutes.
* To change the family code, run this in the Supabase SQL editor:
  `update app_settings set value = extensions.crypt('new-code', extensions.gen_salt('bf', 10)) where key = 'family_code_hash';`

## Fixing a mismatched card

If a card shows the wrong image or price, open it in the app, check the "View on TCGplayer" link, and pin the correct TCGplayer product ID in `data/overrides.json`:

```json
{ "en-ir-131-128": 712345 }
```

`data/status.json` lists any cards that were unmatched, ambiguous or unpriced after each run.

## Tests

`node tests/matcher.test.mjs`

Fan-made and not affiliated with The Pokémon Company, Nintendo, Creatures or GAME FREAK. Card images are served from TCGplayer.
