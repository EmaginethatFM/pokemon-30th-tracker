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
const CATEGORY_FOR_GROUP = { 24722: 3, 24837: 3, 24721: 85 }; // fallback for older catalogue entries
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

// ---------- Cardmarket via TCGdex (free, no key; Cardmarket data refreshed daily, EUR) ----------
const TCGDEX = 'https://api.tcgdex.net/v2/en';
// trackedSets: [{ id: '30th', name: '30th Celebration' }, { id: 'dlr', name: 'Delta Reign' }, ...] (English only)
async function loadTcgdexCards(trackedSets) {
  const sets = await getJSON(`${TCGDEX}/sets`);
  const cards = [], used = [];
  for (const t of trackedSets) {
    const want = normName(t.name);
    const matches = sets.filter((s) => normName(s.name) === want || (t.id === '30th' && /30th\s*celebration/i.test(s.name)));
    for (const s of matches) {
      const full = await getJSON(`${TCGDEX}/sets/${encodeURIComponent(s.id)}`);
      for (const c of full.cards || []) cards.push({ ...c, setId: s.id, setName: s.name, trackSet: t.id });
      used.push(`${t.id}=${s.id}:${s.name}`);
    }
  }
  return { sets: used, cards };
}
export function matchTcgdex(card, tcgdexCards) {
  const want = normNum(card.number).split('/')[0];
  const isClassic = card.category === 'classic';
  const key = card.match || normName(card.name).split(' ')[0];
  const setId = card.set || '30th';
  const pool = tcgdexCards.filter((c) => (c.trackSet ?? '30th') === setId && (isClassic ? /classic/i.test(c.setName) : !/classic/i.test(c.setName)));
  const cands = pool.filter((c) => normNum(String(c.localId).replace(/^[A-Za-z]+/, '')) === want &&
    normName(c.name).split(' ').includes(key));
  return cands.length === 1 ? cands[0] : null;
}
// Cardmarket sale-based averages only (never the "low" listing price).
export function pickCardmarket(cm) {
  if (!cm) return null;
  for (const f of ['avg7', 'avg30', 'trend']) if (typeof cm[f] === 'number' && cm[f] > 0) return { eur: cm[f], field: f, idProduct: cm.idProduct ?? null };
  return null;
}
// Cardmarket's reverse holo ("holo") sale-based averages.
// Sellers' asking prices (current listings, not sales). TCGplayer: low + mid listing price for the standard print.
export function pickAsking(rows, reverse = false) {
  if (!rows?.length) return null;
  const order = reverse ? ['Reverse Holofoil'] : ['Holofoil', 'Normal'];
  const row = order.map((t) => rows.find((r) => r.subTypeName === t)).find((r) => r && (r.midPrice > 0 || r.lowPrice > 0))
    || (!reverse && rows.find((r) => r.subTypeName !== 'Reverse Holofoil' && (r.midPrice > 0 || r.lowPrice > 0)));
  return row ? { low: row.lowPrice > 0 ? row.lowPrice : null, mid: row.midPrice > 0 ? row.midPrice : null } : null;
}
export function pickCardmarketReverse(cm) {
  if (!cm) return null;
  for (const f of ['avg7-holo', 'avg30-holo', 'trend-holo']) if (typeof cm[f] === 'number' && cm[f] > 0) return { eur: cm[f], field: f };
  return null;
}
// Display currencies: how many units of each currency £1 buys (ECB reference rates). Optional — the app falls back to £.
export const DISPLAY_CURRENCIES = ['USD', 'EUR', 'JPY', 'CAD', 'AUD', 'NZD', 'CHF', 'KRW', 'CNY'];
async function gbpTo() {
  const sym = DISPLAY_CURRENCIES.join(',');
  for (const url of [`https://api.frankfurter.dev/v1/latest?base=GBP&symbols=${sym}`, `https://api.frankfurter.app/latest?from=GBP&to=${sym}`]) {
    try { const j = await getJSON(url, 2); if (j?.rates?.USD > 0) return { rates: j.rates, date: j.date }; } catch {}
  }
  try { const j = await getJSON('https://open.er-api.com/v6/latest/GBP', 2); if (j?.rates?.USD > 0) return { rates: Object.fromEntries(DISPLAY_CURRENCIES.map((c) => [c, j.rates[c]]).filter(([, v]) => v > 0)), date: j.time_last_update_utc }; } catch {}
  return null;
}
async function eurToGbp() {
  const sources = [
    ['https://api.frankfurter.dev/v1/latest?base=EUR&symbols=GBP', (j) => [j?.rates?.GBP, j?.date, 'ECB via frankfurter.dev']],
    ['https://api.frankfurter.app/latest?from=EUR&to=GBP', (j) => [j?.rates?.GBP, j?.date, 'ECB via frankfurter.app']],
    ['https://open.er-api.com/v6/latest/EUR', (j) => [j?.rates?.GBP, j?.time_last_update_utc, 'open.er-api.com']],
  ];
  for (const [url, pick] of sources) {
    try { const [rate, date, source] = pick(await getJSON(url, 2)); if (typeof rate === 'number' && rate > 0.6 && rate < 1.1) return { rate, date, source }; } catch {}
  }
  throw new Error('No EUR→GBP exchange rate available — aborting so no price is guessed.');
}

const bigImage = (url) => (url ? url.replace(/_\d+w\.jpg$/, '_in_1000x1000.jpg') : null);

async function main() {
  const now = new Date();
  const { date: today, hour } = londonParts(now);
  const prices = await readJSON('prices.json', { cards: {} });
  // The saved file leaves out "updated" when it equals the file's date; put it back before comparing days.
  for (const e of Object.values(prices.cards || {})) {
    if (e.updated == null) e.updated = prices.londonDate;
    if (e.reverse && e.reverse.updated == null) e.reverse.updated = prices.londonDate;
  }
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
    const fxEur = await eurToGbp();
    const display = await gbpTo();
    let tcgdex = { sets: [], cards: [] }, tcgdexError = null;
    const trackedEn = (catalogue.sets || [{ id: '30th', name: '30th Celebration' }]).filter((x) => !x.language || x.language === 'EN');
    try { tcgdex = await loadTcgdexCards(trackedEn); } catch (e) { tcgdexError = String(e.message || e); }
    const catOf = {};
    for (const c of catalogue.cards) if (c.tcgGroupId) catOf[c.tcgGroupId] = c.tcgCategoryId ?? CATEGORY_FOR_GROUP[c.tcgGroupId] ?? 3;
    const groups = Object.keys(catOf).map(Number);
    const products = {}, priceRows = {};
    for (const g of groups) {
      const cat = catOf[g];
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
    const report = { matched: 0, priced: 0, unavailable: [], unmatched: [], ambiguous: [], cardmarketUnmatched: [], cardmarketNoPrice: [], tcgplayerFallback: [], reversePriced: 0, reverseUnavailable: 0 };
    for (const card of catalogue.cards) {
      const prev = prices.cards?.[card.id] || {};
      if (!card.tcgGroupId) { // e.g. Korean cards: no price source; never estimated
        out[card.id] = { status: 'unavailable', current: null, updated: today, noSource: true,
          reason: card.language === 'KR' ? 'No reliable price source sells Korean cards' : card.language === 'ZH' ? 'No price source sells Chinese cards, and this one has no matching Japanese card to use as a guide' : 'No price source for this card' };
        report.noSource = (report.noSource || 0) + 1;
        continue;
      }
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
      let p = null, cmRaw = null;
      if (card.language === 'EN') {
        const td = matchTcgdex(card, tcgdex.cards);
        if (!td) report.cardmarketUnmatched.push(card.id);
        else {
          entry.tcgdexId = td.id;
          try {
            const detail = await getJSON(`${TCGDEX}/cards/${encodeURIComponent(td.id)}`);
            cmRaw = detail?.pricing?.cardmarket || null;
            const cm = pickCardmarket(cmRaw);
            if (cm) p = { source: 'cardmarket', native: cm.eur, currency: 'EUR', field: cm.field, gbp: cm.eur * fxEur.rate, cmId: cm.idProduct };
            else report.cardmarketNoPrice.push(card.id);
          } catch { report.cardmarketNoPrice.push(card.id); }
        }
      }
      if (!p && prod) {
        const t = pickPrice(priceRows[card.tcgGroupId][prod.productId]);
        if (t) p = { source: 'tcgplayer', native: t.usd, currency: 'USD', field: t.subType, gbp: t.usd * fx.rate };
        if (t && card.language === 'EN') report.tcgplayerFallback.push(card.id);
      }

      // Reverse holo version (main-set cards). Only offered when TCGplayer lists it alongside a standard print.
      const rows = prod ? (priceRows[card.tcgGroupId][prod.productId] || []) : [];
      const toGbp = (usd) => (usd > 0 ? Math.round(usd * fx.rate * 100) / 100 : null);
      const ask = pickAsking(rows), cmLow = cmRaw && cmRaw.low > 0 ? Math.round(cmRaw.low * fxEur.rate * 100) / 100 : null;
      if (ask || cmLow) entry.ask = { low: ask ? toGbp(ask.low) : null, mid: ask ? toGbp(ask.mid) : null, cmLow, updated: today };
      const hasReverse = rows.some((r) => r.subTypeName === 'Reverse Holofoil') && rows.some((r) => r.subTypeName !== 'Reverse Holofoil');
      if (hasReverse) {
        entry.hasReverse = true;
        let rp = null;
        const cmr = pickCardmarketReverse(cmRaw);
        if (cmr) rp = { source: 'cardmarket', native: cmr.eur, currency: 'EUR', basis: cmr.field, gbp: cmr.eur * fxEur.rate };
        else {
          const row = rows.find((r) => r.subTypeName === 'Reverse Holofoil' && typeof r.marketPrice === 'number' && r.marketPrice > 0);
          if (row) rp = { source: 'tcgplayer', native: row.marketPrice, currency: 'USD', basis: 'Reverse Holofoil', gbp: row.marketPrice * fx.rate };
        }
        const pr = prev.reverse || {};
        const rBase = pr.updated && pr.updated !== today
          ? { previous: pr.current ?? pr.previous ?? null, previousDate: pr.current != null ? pr.updated : pr.previousDate ?? null }
          : { previous: pr.previous ?? null, previousDate: pr.previousDate ?? null };
        if (rp) {
          const g = Math.round(rp.gbp * 100) / 100;
          const rAsk = pickAsking(rows, true);
          entry.reverse = { ...rBase, askMid: rAsk ? toGbp(rAsk.mid) : null, status: 'ok', current: g, source: rp.source, native: rp.native, currency: rp.currency, basis: rp.basis, updated: today };
          const h = (history[card.id + '#rh'] ||= []), last = h[h.length - 1];
          if (last && last[0] === today) last[1] = g; else h.push([today, g]);
          report.reversePriced++;
        } else {
          entry.reverse = { ...rBase, status: 'unavailable', current: null, updated: today, reason: 'No recent reverse holo sales price',
            lastKnown: pr.current ?? pr.lastKnown ?? null, lastKnownDate: pr.current != null ? pr.updated : pr.lastKnownDate ?? null };
          report.reverseUnavailable++;
        }
      }

      // Carry forward "previous" correctly: previous = last successful value from an earlier day.
      const prevIsEarlierDay = prev.updated && prev.updated !== today;
      const base = prevIsEarlierDay
        ? { previous: prev.current ?? prev.previous ?? null, previousDate: prev.current != null ? prev.updated : prev.previousDate ?? null }
        : { previous: prev.previous ?? null, previousDate: prev.previousDate ?? null };

      if (p) {
        const gbp = Math.round(p.gbp * 100) / 100;
        Object.assign(entry, base, { status: 'ok', current: gbp, source: p.source, native: p.native, currency: p.currency, basis: p.field, updated: today,
          cardmarketUrl: p.source === 'cardmarket' ? `https://www.cardmarket.com/en/Pokemon/Products/Search?searchString=${encodeURIComponent(card.name)}` : undefined });
        report.priced++;
        const h = (history[card.id] ||= []);
        const last = h[h.length - 1];
        if (last && last[0] === today) last[1] = gbp; else h.push([today, gbp]);
      } else {
        Object.assign(entry, base, {
          status: 'unavailable', current: null, updated: today,
          reason: card.language === 'EN' ? 'No recent Cardmarket or TCGplayer sales price' : prod ? 'No TCGplayer market price (no recent completed sales)' : 'Card not yet listed on TCGplayer',
          lastKnown: prev.current ?? prev.lastKnown ?? null,
          lastKnownDate: prev.current != null ? prev.updated : prev.lastKnownDate ?? null,
        });
        report.unavailable.push(card.id);
      }
      out[card.id] = entry;
    }

    // Keep the file the app downloads small: drop details the app can work out itself.
    for (const e of Object.values(out)) {
      delete e.image; delete e.imageSmall; delete e.tcgName; delete e.tcgdexId; delete e.cardmarketUrl;
      if (e.productId && e.url === `https://www.tcgplayer.com/product/${e.productId}`) delete e.url;
      if (e.updated === today) delete e.updated;
      if (e.ask) delete e.ask.updated;
      if (e.reverse && e.reverse.updated === today) delete e.reverse.updated;
      for (const k of Object.keys(e)) if (e[k] === null || e[k] === undefined) delete e[k];
    }
    const newPrices = {
      lastSuccessfulUpdate: now.toISOString(), londonDate: today,
      source: 'English cards: Cardmarket 7-day average sale price (via TCGdex). Japanese cards: TCGplayer Market Price (recent completed sales, Near Mint, ungraded, via TCGCSV)',
      tcgcsvUpdated, tcgdexSets: tcgdex.sets, tcgdexError,
      fx: { USD_GBP: fx.rate, EUR_GBP: fxEur.rate, date: fx.date, eurDate: fxEur.date, source: fx.source, GBP_TO: display?.rates || null, displayDate: display?.date || null }, cards: out,
    };
    if (!DRY) await writeFile(DATA('prices.json'), JSON.stringify(newPrices) + '\n');
    await writeJSON('history.json', history);
    report.tcgdexCardCount = tcgdex.cards.length;
    report.tcgdexOtherCards = tcgdex.cards.filter((c) => !/^\d+$/.test(String(c.localId)) || Number(c.localId) > 158).map((c) => `${c.setId}/${c.localId}:${c.name}`).slice(0, 80);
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
