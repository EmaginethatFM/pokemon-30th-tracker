#!/usr/bin/env node
// Daily price updater for the 30th Celebration tracker.
// Source: TCGplayer "Market Price" (derived from recent completed sales, Near Mint, ungraded),
// mirrored daily by TCGCSV (https://tcgcsv.com). Converted USD -> GBP with the latest ECB rate.
// Rules: never invent a price. If a card has no market price, it is stored as unavailable.
// If the exchange rate or the price source fails, the run aborts and the previous data is kept.

import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = (f) => path.join(ROOT, 'data', f);
const TCGCSV = 'https://tcgcsv.com/tcgplayer';
const CATEGORY_FOR_GROUP = { 24722: 3, 24837: 3, 24721: 85 };
const VARIANT_WORDS = /(jumbo|oversized|prerelease|staff|stamp|stamped|pre-release|code card|booster|pack|box|bundle|collection box|blister|sealed)/i;

const args = new Set(process.argv.slice(2));
const FORCE = args.has('--force');          // run even outside the 07:00 UK window
const DRY = args.has('--dry-run');          // don't write files

const readJSON = async (f, fallback) => {
  try { return JSON.parse(await readFile(DATA(f), 'utf8')); } catch { return fallback; }
};
const writeJSON = async (f, obj) => { if (!DRY) await writeFile(DATA(f), JSON.stringify(obj, null, 1) + '\n'); };

export function londonParts(d = new Date()) {
  const fmt = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hour12: false });
  const p = Object.fromEntries(fmt.formatToParts(d).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) % 24 };
}

async function getJSON(url, tries = 3) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': 'Poke30CollectionTracker/1.0.0 (+https://github.com/EmaginethatFM/pokemon-30th-tracker)' } });
      if (!r.ok) throw new Error(`HTTP ${r.status} for ${url}`);
      return await r.json();
    } catch (e) { lastErr = e; await new Promise((res) => setTimeout(res, 2000 * (i + 1))); }
  }
  throw lastErr;
}

async function usdToGbp() {
  const sources = [
    ['https://api.frankfurter.dev/v1/latest?base=USD&symbols=GBP', (j) => [j?.rates?.GBP, j?.date, 'ECB via frankfurter.dev']],
    ['https://api.frankfurter.app/latest?from=USD&to=GBP', (j) => [j?.rates?.GBP, j?.date, 'ECB via frankfurter.app']],
    ['https://open.er-api.com/v6/latest/USD', (j) => [j?.rates?.GBP, j?.time_last_update_utc, 'open.er-api.com']],
  ];
  for (const [url, pick] of sources) {
    try {
      const [rate, date, source] = pick(await getJSON(url, 2));
      if (typeof rate === 'number' && rate > 0.4 && rate < 1.2) return { rate, date, source };
    } catch { /* try next */ }
  }
  throw new Error('No USD→GBP exchange rate available — aborting so no price is guessed.');
}

export const normNum = (s) => String(s || '').split('/').map((x) => x.trim().replace(/^0+(?=\d)/, '')).join('/');
export const normName = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const ext = (p, key) => (p.extendedData || []).find((e) => e.name === key)?.value;

// Pick the TCGplayer product for a catalogue card. Exported for tests.
export function matchProduct(card, products, overrides = {}) {
  const pinned = overrides[card.id] ?? card.productId;
  if (pinned) return products.find((p) => p.productId === Number(pinned)) || null;
  const want = normNum(card.number);
  let cands = products.filter((p) => normNum(ext(p, 'Number')) === want);
  if (card.match) cands = cands.filter((p) => normName(p.name).split(' ').includes(card.match));
  const clean = cands.filter((p) => !VARIANT_WORDS.test(p.name));
  if (clean.length) cands = clean;
  if (cands.length === 1) return cands[0];
  if (cands.length > 1) { // ambiguous: prefer shortest (base) name, but flag it
    cands.sort((a, b) => a.name.length - b.name.length);
    return Object.assign({ ambiguous: cands.map((c) => `${c.productId}:${c.name}`) }, cands[0]);
  }
  return null;
}

// Choose the market price row. All 30th Celebration cards are foil, so prefer "Holofoil".
export function pickPrice(rows) {
  if (!rows?.length) return null;
  const order = ['Holofoil', 'Normal', 'Reverse Holofoil'];
  const rank = (r) => { const i = order.indexOf(r.subTypeName); return i === -1 ? 99 : i; };
  const sorted = [...rows].sort((a, b) => rank(a) - rank(b));
  const row = sorted.find((r) => typeof r.marketPrice === 'number' && r.marketPrice > 0);
  return row ? { usd: row.marketPrice, subType: row.subTypeName } : null; // listings (low/mid) are never used as a substitute
}

const bigImage = (url) => (url ? url.replace(/_\d+w\.jpg$/, '_in_1000x1000.jpg') : null);

async function main() {
  const now = new Date();
  const { date: today, hour } = londonParts(now);
  const prices = await readJSON('prices.json', { cards: {} });
  const status = await readJSON('status.json', {});

  if (!FORCE) {
    if (hour < 7) { console.log(`London time is ${hour}:xx — before 07:00, skipping.`); return; }
    if (prices.londonDate === today) { console.log(`Already updated for ${today}, skipping.`); return; }
  }

  const catalogue = await readJSON('cards.json', null);
  if (!catalogue) throw new Error('data/cards.json missing');
  const overrides = await readJSON('overrides.json', {});
  const history = await readJSON('history.json', {});

  try {
    const fx = await usdToGbp();
    const groups = [...new Set(catalogue.cards.map((c) => c.tcgGroupId))];
    const products = {}, priceRows = {};
    for (const g of groups) {
      const cat = CATEGORY_FOR_GROUP[g];
      products[g] = (await getJSON(`${TCGCSV}/${cat}/${g}/products`)).results || [];
      const pr = (await getJSON(`${TCGCSV}/${cat}/${g}/prices`)).results || [];
      priceRows[g] = pr.reduce((m, r) => ((m[r.productId] ||= []).push(r), m), {});
      if (!products[g].length) throw new Error(`TCGCSV returned no products for group ${g}`);
    }
    let tcgcsvUpdated = null;
    try {
      const t = (await (await fetch('https://tcgcsv.com/last-updated.txt', { headers: { 'User-Agent': 'Poke30CollectionTracker/1.0.0' } })).text()).trim();
      if (/^\d{4}-\d{2}-\d{2}/.test(t)) tcgcsvUpdated = t;
    } catch {}

    const out = {};
    const report = { matched: 0, priced: 0, unavailable: [], unmatched: [], ambiguous: [] };
    for (const card of catalogue.cards) {
      const prev = prices.cards?.[card.id] || {};
      const prod = matchProduct(card, products[card.tcgGroupId], overrides);
      const entry = {
        productId: prod?.productId ?? null,
        tcgName: prod?.name ?? null,
        url: prod?.url ?? null,
        image: bigImage(prod?.imageUrl) ?? prev.image ?? null,
        imageSmall: prod?.imageUrl ?? prev.imageSmall ?? null,
      };
      if (!prod) report.unmatched.push(card.id); else report.matched++;
      if (prod?.ambiguous) report.ambiguous.push({ id: card.id, options: prod.ambiguous });
      const p = prod ? pickPrice(priceRows[card.tcgGroupId][prod.productId]) : null;

      // Carry forward "previous" correctly: previous = last successful value from an earlier day.
      const prevIsEarlierDay = prev.updated && prev.updated !== today;
      const base = prevIsEarlierDay
        ? { previous: prev.current ?? prev.previous ?? null, previousDate: prev.current != null ? prev.updated : prev.previousDate ?? null }
        : { previous: prev.previous ?? null, previousDate: prev.previousDate ?? null };

      if (p) {
        const gbp = Math.round(p.usd * fx.rate * 100) / 100;
        Object.assign(entry, base, { status: 'ok', current: gbp, usd: p.usd, subType: p.subType, updated: today });
        report.priced++;
        const h = (history[card.id] ||= []);
        const last = h[h.length - 1];
        if (last && last[0] === today) last[1] = gbp; else h.push([today, gbp]);
      } else {
        Object.assign(entry, base, {
          status: 'unavailable', current: null, updated: today,
          reason: prod ? 'No TCGplayer market price (no recent completed sales)' : 'Card not yet listed on TCGplayer',
          lastKnown: prev.current ?? prev.lastKnown ?? null,
          lastKnownDate: prev.current != null ? prev.updated : prev.lastKnownDate ?? null,
        });
        report.unavailable.push(card.id);
      }
      out[card.id] = entry;
    }

    const newPrices = {
      lastSuccessfulUpdate: now.toISOString(), londonDate: today,
      source: 'TCGplayer Market Price (recent completed sales, Near Mint, ungraded) via TCGCSV',
      tcgcsvUpdated, fx: { USD_GBP: fx.rate, date: fx.date, source: fx.source }, cards: out,
    };
    await writeJSON('prices.json', newPrices);
    await writeJSON('history.json', history);
    await writeJSON('status.json', { lastRun: now.toISOString(), ok: true, message: `Priced ${report.priced}/${catalogue.cards.length} cards`, ...report });
    console.log(JSON.stringify({ today, fx, ...report }, null, 1));
  } catch (err) {
    // Keep existing prices untouched; record the failure so the app can show it.
    await writeJSON('status.json', { ...status, lastRun: now.toISOString(), ok: false, message: String(err.message || err) });
    console.error('Price update failed:', err);
    process.exitCode = 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
