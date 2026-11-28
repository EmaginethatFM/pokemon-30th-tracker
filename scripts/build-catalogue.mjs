#!/usr/bin/env node
// Builds data/cards.json for the complete 30th Celebration sets (English + Japanese + Classic Collection)
// from TCGplayer's product catalogue (via TCGCSV). Existing cards keep their IDs so saved collections are unaffected.
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FILE = path.join(ROOT, 'data', 'cards.json');
const UA = { 'User-Agent': 'Poke30CollectionTracker/1.0.0 (+https://github.com/EmaginethatFM/pokemon-30th-tracker)' };
const GROUPS = [
  { group: 24722, category: 3, language: 'EN' },  // ME: 30th Celebration
  { group: 24837, category: 3, language: 'EN', classic: true }, // ME: 30th Celebration Classic Collection
  { group: 24721, category: 85, language: 'JP' }, // M6a: MEGA Expansion 30th Celebration
];
const NOT_A_CARD = /\b(booster|packs?|box|bundle|collection|blister|tins?|deck|sleeves?|code card|jumbo|oversized|prerelease|pre-release|staff|stamped|stamp)\b/i;

export const CATEGORIES = [
  { id: 'en-main', label: 'English main set', short: 'EN main', color: '#7dd87d' },
  { id: 'en-pikachu', label: 'English Pikachu subset', short: 'EN Pikachu', color: '#ffe14d' },
  { id: 'en-ex', label: 'English Pokémon ex', short: 'EN ex', color: '#ff5a5f' },
  { id: 'en-ir', label: 'English Illustration Rares', short: 'EN IR', color: '#3fd0ff' },
  { id: 'en-sir', label: 'English Special Illustration Rares', short: 'EN SIR', color: '#c77dff' },
  { id: 'en-special', label: 'English Mew RGB Rares', short: 'EN RGB', color: '#9ef0ff' },
  { id: 'classic', label: 'Classic Collection', short: 'Classic', color: '#e8c15a' },
  { id: 'jp-main', label: 'Japanese main set', short: 'JP main', color: '#5fc9a0' },
  { id: 'jp-pikachu', label: 'Japanese Pikachu subset', short: 'JP Pikachu', color: '#ffcf33' },
  { id: 'jp-ex', label: 'Japanese Pokémon ex', short: 'JP ex', color: '#ff8a5c' },
  { id: 'jp-ir', label: 'Japanese Illustration Rares', short: 'JP IR', color: '#ffd23f' },
  { id: 'jp-sir', label: 'Japanese Special Illustration Rares', short: 'JP SIR', color: '#ff7ac6' },
  { id: 'jp-special', label: 'Japanese Mew RGB Rares', short: 'JP RGB', color: '#b4a7ff' },
  { id: 'jp-classic', label: 'Japanese Classic Collection', short: 'JP Classic', color: '#d4a84a' },
  { id: 'jp-energy', label: 'Japanese Basic Energy', short: 'JP Energy', color: '#8fb3c9' },
];

const ext = (p, k) => (p.extendedData || []).find((e) => e.name === k)?.value ?? null;
const cleanName = (n) => String(n).replace(/\s*-\s*[A-Z]?\d+\/\d+.*$/, '').replace(/\s*-\s*[A-Z]+\/[A-Z]+.*$/i, '').trim();
const normNum = (s) => String(s || '').split('/').map((x) => x.trim().replace(/^0+(?=\d)/, '')).join('/').toUpperCase();
const first = (s) => Number(String(s).split('/')[0]);

// Decide the category for a product. Exported for tests.
export function categorise({ language, classic }, name, number, rarity) {
  const n = first(number), r = String(rarity || '').toLowerCase(), isEx = /\bex\b/i.test(name);
  const L = language === 'EN' ? 'en' : 'jp';
  if (classic) return 'classic';
  if (/^basic .*energy$/i.test(name)) return `${L}-energy`;
  if (!Number.isFinite(n)) return `${L}-special`; // Mew R/G/B rares have letter "numbers"
  if (r.includes('classic') || (language === 'JP' && n >= 136)) return `${L}-classic`;
  if (r.includes('special illustration') || r.includes('special art') || r === 'sar') return `${L}-sir`;
  if (r.includes('illustration') || r.includes('art rare') || r === 'ar') return `${L}-ir`;
  if (isEx || r.includes('futuristic')) return `${L}-ex`;
  if (/^pikachu$/i.test(name)) return `${L}-pikachu`;
  return `${L}-main`;
}

async function getJSON(url) {
  const r = await fetch(url, { headers: UA });
  if (!r.ok) throw new Error(`HTTP ${r.status} for ${url}`);
  return r.json();
}

async function main() {
  const current = JSON.parse(await readFile(FILE, 'utf8'));
  current.cards = current.cards.filter((c) => !c.generated);
  const have = new Map(current.cards.map((c) => [`${c.tcgGroupId}|${normNum(c.number)}`, c]));
  const added = [], skipped = [];
  for (const g of GROUPS) {
    const prods = (await getJSON(`https://tcgcsv.com/tcgplayer/${g.category}/${g.group}/products`)).results || [];
    const byNum = new Map();
    for (const p of prods) {
      const number = ext(p, 'Number');
      if (!number) { skipped.push(`${g.group}:${p.name} (no card number)`); continue; }
      if (NOT_A_CARD.test(p.name)) { skipped.push(`${g.group}:${p.name}`); continue; }
      const key = normNum(number);
      const prev = byNum.get(key);
      if (!prev || p.name.length < prev.name.length) byNum.set(key, p); // keep the base listing if duplicated
    }
    for (const [key, p] of byNum) {
      if (have.has(`${g.group}|${key}`)) continue;
      const number = ext(p, 'Number'), rarity = ext(p, 'Rarity') || 'Unknown', name = cleanName(p.name);
      const category = categorise(g, name, number, rarity);
      added.push({ id: `${category}-${number.replace(/\//g, '-')}`.replace(/[^A-Za-z0-9-]/g, ''), category, language: g.language,
        number, name, rarity, tcgGroupId: g.group, productId: p.productId, generated: true });
    }
  }
  const ids = new Set(current.cards.map((c) => c.id));
  for (const c of added) { let id = c.id, i = 2; while (ids.has(id)) id = `${c.id}-${i++}`; c.id = id; ids.add(id); }
  const cards = [...current.cards, ...added];
  const out = { ...current, set: 'Pokémon TCG: 30th Celebration — complete English and Japanese sets with Classic Collection',
    verifiedAgainst: [...new Set([...(current.verifiedAgainst || []), 'TCGplayer product catalogue (via TCGCSV), complete set listings'])],
    categories: CATEGORIES.filter((k) => cards.some((c) => c.category === k.id)), cards };
  await writeFile(FILE, JSON.stringify(out, null, 1) + '\n');
  const count = (pred) => cards.filter(pred).length;
  const report = { total: cards.length, added: added.length,
    english: count((c) => c.language === 'EN' && c.category !== 'classic'), classic: count((c) => c.category === 'classic'),
    japanese: count((c) => c.language === 'JP'),
    byCategory: Object.fromEntries(CATEGORIES.map((k) => [k.id, count((c) => c.category === k.id)])),
    addedCards: added.map((c) => `${c.category} ${c.number} ${c.name} [${c.rarity}]`), skipped };
  await writeFile(path.join(ROOT, 'data', 'catalogue-report.json'), JSON.stringify(report, null, 1) + '\n');
  console.log(JSON.stringify(report, null, 1));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main().catch((e) => { console.error(e); process.exit(1); });
