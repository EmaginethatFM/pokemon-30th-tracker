#!/usr/bin/env node
// Builds data/cards.json for the complete 30th Celebration sets (English + Japanese + Classic Collection)
// from TCGplayer's product catalogue (via TCGCSV). Existing cards keep their IDs so saved collections are unaffected.
import { readFile, writeFile, readdir } from 'node:fs/promises';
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
// Japanese edition of Prismatic Evolutions, explicitly requested for the family tracker.
const BUILTIN_EXTRA_SETS = [{ id: 'sv8a', name: 'Terastal Fest ex', group: 23909, category: 85, language: 'JP', color: '#c77dff' }];
const NOT_A_CARD = /\b(booster(?! energy capsule)|packs?|box|bundle|collection|blister|tins?|deck|sleeves?|code card|jumbo(?! ice cream)|oversized|prerelease|pre-release|staff|stamped|stamp)\b/i;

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
export const cleanName = (n) => String(n).replace(/\s*-\s*[A-Z]*\d+(?:\/\d+)?(?=\s*\(|\s*$)/, '').replace(/\s*-\s*[A-Z]+\/[A-Z]+.*$/i, '').replace(/\s+/g, ' ').trim();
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

const PALETTE = ['#ff9f43', '#54a0ff', '#ff6b9d', '#1dd1a1', '#feca57', '#a29bfe', '#48dbfb', '#ff7675'];
const stripPrefix = (n) => String(n).replace(/^[A-Z0-9.]+:\s*/i, '').trim();
const slug = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');

// Categories for an extra (non-30th) set: main set and secret rares, split at the printed set size.
export function extraCategory(sid, number, total) {
  if (!total) return `${sid}-main`; // promo sets have plain numbers (e.g. 097) and no secret rares
  const n = first(number);
  return Number.isFinite(n) && n <= total ? `${sid}-main` : `${sid}-secret`;
}
export function printedTotal(numbers) {
  const counts = {};
  for (const x of numbers) { const d = Number(String(x).split('/')[1]); if (Number.isFinite(d)) counts[d] = (counts[d] || 0) + 1; }
  return Number(Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0);
}

async function readConfig() {
  try {
    const t = await readFile(path.join(ROOT, 'config.js'), 'utf8');
    return { url: t.match(/https:\/\/[a-z0-9]+\.supabase\.co/)?.[0], key: t.match(/sb_publishable_[A-Za-z0-9_-]+/)?.[0] };
  } catch { return {}; }
}
async function requestedSets() {
  const { url, key } = await readConfig();
  if (!url || !key) return [];
  const r = await fetch(`${url}/rest/v1/rpc/tracker_requested_sets`, { method: 'POST', headers: { apikey: key, 'Content-Type': 'application/json' }, body: '{}' });
  if (!r.ok) throw new Error(`Could not read set requests: HTTP ${r.status}`);
  return r.json();
}

export function selectCardProducts(g, prods, skipped = []) {
  const byNum = new Map();
  for (const p of prods) {
    const number = ext(p, 'Number');
    if (!number) { skipped.push(`${g.group}:${p.name} (no card number)`); continue; }
    // Iron Bundle 047/187 is an actual SV8a Pokémon, not a sealed product.
    const isIronBundle = g.group === 23909 && normNum(number) === '47/187' && /^Iron Bundle$/i.test(p.name);
    if (NOT_A_CARD.test(p.name) && !isIronBundle) { skipped.push(`${g.group}:${p.name}`); continue; }
    const key = normNum(number), prev = byNum.get(key);
    if (!prev || p.name.length < prev.name.length) byNum.set(key, p); // keep the base listing if duplicated
  }
  return byNum;
}

async function cardProducts(g, skipped) {
  const prods = (await getJSON(`https://tcgcsv.com/tcgplayer/${g.category}/${g.group}/products`)).results || [];
  return selectCardProducts(g, prods, skipped);
}

async function main() {
  if (process.argv.includes('--if-new-requests')) {
    let extra = []; try { extra = JSON.parse(await readFile(path.join(ROOT, 'data', 'sets.json'), 'utf8')); } catch {}
    const fresh = (await requestedSets()).filter((r) => !GROUPS.some((g) => g.group === r.group_id) && !extra.some((x) => x.group === r.group_id));
    const missingBuiltIns = BUILTIN_EXTRA_SETS.some((s) => !extra.some((x) => x.group === s.group));
    if (!fresh.length && !missingBuiltIns) { console.log('No new set requests.'); return; }
    console.log('New set requests:', fresh.map((r) => r.name).join(', '));
  }
  const current = JSON.parse(await readFile(FILE, 'utf8'));
  current.cards = current.cards.filter((c) => !c.generated).map((c) => ({ set: '30th', ...c }));
  const have = new Map(current.cards.map((c) => [`${c.tcgGroupId}|${normNum(c.number)}`, c]));
  const added = [], skipped = [], extraCats = [];

  // 1. Complete 30th Celebration (English, Classic Collection, Japanese)
  for (const g of GROUPS) {
    for (const [key, p] of await cardProducts(g, skipped)) {
      if (have.has(`${g.group}|${key}`)) continue;
      const number = ext(p, 'Number'), rarity = ext(p, 'Rarity') || 'Unknown', name = cleanName(p.name);
      const category = categorise(g, name, number, rarity);
      added.push({ id: `${category}-${number.replace(/\//g, '-')}`.replace(/[^A-Za-z0-9-]/g, ''), set: '30th', category, language: g.language,
        number, name, rarity, tcgGroupId: g.group, tcgCategoryId: g.category, productId: p.productId, generated: true });
    }
  }

  // 1b. Korean 30th Celebration: same M6a list and numbering as Japanese. No price source sells Korean cards,
  //     so these have no TCGplayer product; pictures borrow the Japanese card's image (labelled in the app).
  const jpCards = [...current.cards, ...added].filter((c) => c.set === '30th' && c.language === 'JP');
  for (const j of jpCards) {
    added.push({ id: j.id.replace(/^jp-/, 'kr-'), set: 'kr30', category: j.category.replace(/^jp-/, 'kr-'), language: 'KR',
      number: j.number, name: j.name, rarity: j.rarity, tcgGroupId: null, productId: null, imageFrom: j.id, generated: true });
  }
  const krCats = CATEGORIES.filter((k) => k.id.startsWith('jp-')).map((k) => ({ ...k, id: k.id.replace(/^jp-/, 'kr-'), set: 'kr30',
    label: k.label.replace(/^Japanese/, 'Korean'), short: k.short.replace(/^JP/, 'KR') }));

  // 2. Extra sets requested in the app (stored in Supabase) — plus any already tracked
  const setsFile = path.join(ROOT, 'data', 'sets.json');
  let extra = []; try { extra = JSON.parse(await readFile(setsFile, 'utf8')); } catch {}
  for (const s of BUILTIN_EXTRA_SETS) if (!extra.some((x) => x.group === s.group)) extra.push({ ...s });
  let requests = [], requestError = null;
  try { requests = await requestedSets(); } catch (e) { requestError = String(e.message || e); }
  const groupInfo = {}, available = [];
  for (const cat of [3, 85]) {
    for (const gr of (await getJSON(`https://tcgcsv.com/tcgplayer/${cat}/groups`)).results || []) {
      groupInfo[gr.groupId] = { ...gr, categoryId: cat };
      available.push({ g: gr.groupId, c: cat, n: gr.name, a: gr.abbreviation || '', d: (gr.publishedOn || '').slice(0, 10) });
    }
  }
  for (const r of requests) {
    if (GROUPS.some((g) => g.group === r.group_id) || extra.some((x) => x.group === r.group_id)) continue;
    const info = groupInfo[r.group_id]; if (!info) { skipped.push(`requested group ${r.group_id} not found`); continue; }
    let id = slug(info.abbreviation) || `g${info.groupId}`;
    if (id === '30th' || extra.some((x) => x.id === id)) id = `${id}${info.groupId}`;
    extra.push({ id, name: stripPrefix(info.name), group: info.groupId, category: info.categoryId, language: info.categoryId === 85 ? 'JP' : 'EN' });
  }
  extra.forEach((x, i) => {
    x.color = x.color || PALETTE[i % PALETTE.length];
  });
  for (const x of extra) {
    const prods = await cardProducts({ group: x.group, category: x.category }, skipped);
    const total = printedTotal([...prods.values()].map((p) => ext(p, 'Number')));
    if (x.group === 23909 && (total !== 187 || prods.size !== 237 || Array.from({ length: 237 }, (_, i) => `${i + 1}/187`).some((n) => !prods.has(n)))) {
      throw new Error('Terastal Fest ex catalogue is incomplete: expected 001–237/187.');
    }
    x.printedTotal = total; x.cardCount = prods.size;
    const L = x.language === 'JP' ? ' (Japanese)' : '';
    extraCats.push({ id: `${x.id}-main`, set: x.id, label: total ? `${x.name}${L} — main set` : `${x.name}${L}`, short: total ? `${x.name} main` : x.name, color: x.color },
                   { id: `${x.id}-secret`, set: x.id, label: `${x.name}${L} — secret rares`, short: `${x.name} secret`, color: '#e8c15a' });
    for (const [, p] of prods) {
      const number = ext(p, 'Number'), category = extraCategory(x.id, number, total);
      added.push({ id: `${x.id}-${number.replace(/\//g, '-')}`.replace(/[^A-Za-z0-9-]/g, ''), set: x.id, category, language: x.language,
        number, name: cleanName(p.name), rarity: ext(p, 'Rarity') || 'Unknown', tcgGroupId: x.group, tcgCategoryId: x.category,
        productId: p.productId, generated: true });
    }
  }

  // 2b. Simplified Chinese sets (data/cn/*.json). No shop we use sells them, so each card is linked to the
  //     matching Japanese card (same name and rarity tier) whose real TCGplayer price is shown as a labelled guide.
  //     Cards with no Japanese counterpart get no price at all — never a made-up one.
  const cnSets = [];
  for (const f of (await readdir(path.join(ROOT, 'data', 'cn')).catch(() => [])).filter((x) => x.endsWith('.json'))) {
    const cn = JSON.parse(await readFile(path.join(ROOT, 'data', 'cn', f), 'utf8'));
    const jp = await cardProducts({ group: cn.guide.group, category: cn.guide.category }, skipped);
    const tier = (r) => { r = String(r).toLowerCase(); return /special art/.test(r) ? 'sar' : /super rare/.test(r) ? 'sr' : /ultra/.test(r) ? 'ur' : /double/.test(r) ? 'rr' : /ace/.test(r) ? 'ace' : 'base'; };
    const key = (n, r) => `${String(n).toLowerCase().replace(/[^a-z0-9]/g, '')}|${tier(r)}`;
    const pool = {};
    for (const p of [...jp.values()].sort((a, b) => first(ext(a, 'Number')) - first(ext(b, 'Number')))) (pool[key(cleanName(p.name), ext(p, 'Rarity'))] ||= []).push(p);
    cnSets.push({ id: cn.id, name: cn.name, language: 'ZH' });
    extraCats.push({ id: `${cn.id}-main`, set: cn.id, label: `${cn.name} (Chinese) — main set`, short: `${cn.name} main`, color: '#e05252' },
                   { id: `${cn.id}-secret`, set: cn.id, label: `${cn.name} (Chinese) — secret rares`, short: `${cn.name} secret`, color: '#e8c15a' });
    for (const c of cn.cards) {
      const m = c.exclusive ? null : (pool[key(cn.aliases?.[c.name] || c.name, c.rarity)] || []).shift() || null;
      added.push({ id: `${cn.id}-${c.number.replace(/\//g, '-')}`, set: cn.id, category: first(c.number) > cn.printedTotal ? `${cn.id}-secret` : `${cn.id}-main`,
        language: 'ZH', code: cn.code, number: c.number, name: c.name, rarity: c.rarity, guide: true,
        tcgGroupId: m ? cn.guide.group : null, tcgCategoryId: m ? cn.guide.category : null, productId: m ? m.productId : null,
        guideFrom: m ? `${cn.guide.name.replace(/^[^:]*:\s*/, '')} ${ext(m, 'Number')}` : null, ...(c.exclusive ? { exclusive: true } : {}), generated: true });
    }
  }

  // 2c. One-off promos pinned to an exact TCGplayer product (data/singles.json)
  let singles = null; try { singles = JSON.parse(await readFile(path.join(ROOT, 'data', 'singles.json'), 'utf8')); } catch {}
  if (singles?.cards?.length) {
    cnSets.push({ id: singles.id, name: singles.name, language: 'EN' });
    extraCats.push({ id: `${singles.id}-main`, set: singles.id, label: singles.name, short: singles.name, color: '#f2a93b' });
    for (const s of singles.cards) added.push({ id: `${singles.id}-${s.productId}`, set: singles.id, category: `${singles.id}-main`, language: 'EN',
      number: s.number, name: s.name, rarity: s.rarity, tcgGroupId: s.group, tcgCategoryId: s.category, productId: s.productId,
      ...(s.originalSet ? { originalSet: s.originalSet } : {}), generated: true });
  }

  const ids = new Set(current.cards.map((c) => c.id));
  for (const c of added) { let id = c.id, i = 2; while (ids.has(id)) id = `${c.id}-${i++}`; c.id = id; ids.add(id); }
  const cards = [...current.cards, ...added];
  const base = CATEGORIES.filter((k) => cards.some((c) => c.category === k.id)).map((k) => ({ set: '30th', ...k }));
  const out = { ...current, set: 'Pokémon TCG collection tracker',
    sets: [{ id: '30th', name: '30th Celebration' }, { id: 'kr30', name: '30th Celebration', language: 'KR' }, ...cnSets, ...extra.map((x) => ({ id: x.id, name: x.name, language: x.language }))],
    verifiedAgainst: [...new Set([...(current.verifiedAgainst || []), 'TCGplayer product catalogue (via TCGCSV), complete set listings'])],
    categories: [...base, ...krCats.filter((k) => cards.some((c) => c.category === k.id)), ...extraCats.filter((k) => cards.some((c) => c.category === k.id))], cards };
  await writeFile(FILE, JSON.stringify(out, null, 1) + '\n');
  await writeFile(setsFile, JSON.stringify(extra, null, 1) + '\n');
  available.sort((a, b) => (b.d || '').localeCompare(a.d || ''));
  await writeFile(path.join(ROOT, 'data', 'available-sets.json'), JSON.stringify(available) + '\n');
  const count = (pred) => cards.filter(pred).length;
  const report = { total: cards.length, added: added.length, requestError,
    bySet: Object.fromEntries(out.sets.map((x) => [x.id, count((c) => c.set === x.id)])),
    byCategory: Object.fromEntries(out.categories.map((k) => [k.id, count((c) => c.category === k.id)])),
    extraSets: extra, skipped: skipped.filter((x) => !x.includes('no card number')) };
  await writeFile(path.join(ROOT, 'data', 'catalogue-report.json'), JSON.stringify(report, null, 1) + '\n');
  console.log(JSON.stringify(report, null, 1));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main().catch((e) => { console.error(e); process.exit(1); });

