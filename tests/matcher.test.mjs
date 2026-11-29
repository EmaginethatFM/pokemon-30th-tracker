import assert from 'node:assert/strict';
import { matchProduct, pickPrice, normNum, londonParts } from '../scripts/update-prices.mjs';
const P = (id, name, num) => ({ productId: id, name, extendedData: [{ name: 'Number', value: num }] });
const prods = [P(1,'Fuecoco ex - 147/128','147/128'), P(2,'Fuecoco ex - 147/128 (Jumbo)','147/128'),
  P(3,'Galarian Meowth - 141/128','141/128'), P(4,'Meowth - 144/128','144/128'), P(5,'Raikou','050/185'), P(6,'Mew ex - 066/128','066/128'), P(7,'Mewtwo ex - 064/128','064/128')];
assert.equal(normNum('050/185'), '50/185');
assert.equal(matchProduct({ id:'a', number:'147/128', match:'fuecoco' }, prods).productId, 1);
assert.equal(matchProduct({ id:'b', number:'141/128', match:'meowth' }, prods).productId, 3);
assert.equal(matchProduct({ id:'c', number:'144/128', match:'meowth' }, prods).productId, 4);
assert.equal(matchProduct({ id:'d', number:'066/128', match:'mew' }, prods).productId, 6);
assert.equal(matchProduct({ id:'e', number:'064/128', match:'mew' }, prods), null); // Mewtwo is not Mew
assert.equal(matchProduct({ id:'f', number:'50/185', productId: 5 }, prods).productId, 5);
assert.equal(matchProduct({ id:'g', number:'999/128', match:'x' }, prods), null);
assert.equal(matchProduct({ id:'h', number:'147/128', match:'fuecoco' }, prods, { h: 2 }).productId, 2);
assert.deepEqual(pickPrice([{ subTypeName:'Normal', marketPrice: 3 }, { subTypeName:'Holofoil', marketPrice: 10 }]), { usd: 10, subType: 'Holofoil' });
assert.equal(pickPrice([{ subTypeName:'Holofoil', marketPrice: null, lowPrice: 5 }]), null); // listing price never substituted
assert.deepEqual(londonParts(new Date('2026-07-01T06:30:00Z')), { date: '2026-07-01', hour: 7 }); // BST
assert.deepEqual(londonParts(new Date('2026-12-01T06:30:00Z')), { date: '2026-12-01', hour: 6 }); // GMT
console.log('all matcher tests passed');
import { matchTcgdex, pickCardmarket } from '../scripts/update-prices.mjs';
const td = [{ id:'x-147', localId:'147', name:'Fuecoco ex', setName:'30th Celebration' },
  { id:'x-4', localId:'4', name:'Charizard', setName:'30th Celebration Classic Collection' },
  { id:'x-064', localId:'064', name:'Mewtwo ex', setName:'30th Celebration' }];
assert.equal(matchTcgdex({ number:'147/128', match:'fuecoco', category:'en-sir' }, td).id, 'x-147');
assert.equal(matchTcgdex({ number:'4/102', name:'Charizard', category:'classic' }, td).id, 'x-4');
assert.equal(matchTcgdex({ number:'064/128', match:'mew', category:'en-ex' }, td), null);
assert.deepEqual(pickCardmarket({ low: 1, avg7: 12.5, trend: 14, idProduct: 9 }), { eur: 12.5, field: 'avg7', idProduct: 9 });
assert.deepEqual(pickCardmarket({ low: 1, avg7: null, avg30: 0, trend: 14 }), { eur: 14, field: 'trend', idProduct: null });
assert.equal(pickCardmarket({ low: 3 }), null); // listing price never used
console.log('cardmarket tests passed');
import { categorise } from '../scripts/build-catalogue.mjs';
const EN = { language: 'EN' }, JP = { language: 'JP' };
assert.equal(categorise(EN, 'Exeggcute', '001/128', 'Common'), 'en-main');
assert.equal(categorise(EN, 'Pikachu', '023/128', 'Pikachu Rare'), 'en-pikachu');
assert.equal(categorise(EN, 'Pikachu ex', '053/128', 'Double Rare'), 'en-ex');
assert.equal(categorise(EN, 'Mew', 'R/RGB', 'RGB Rare'), 'en-special');
assert.equal(categorise(EN, 'Professor\'s Research', '120/128', 'Uncommon'), 'en-main');
assert.equal(categorise(JP, 'Mew ex', '135/103', 'Futuristic Rare'), 'jp-ex');
assert.equal(categorise(JP, 'Ditto', '121/103', 'Art Rare'), 'jp-ir');
assert.equal(categorise(JP, 'Greninja ex', '125/103', 'Special Art Rare'), 'jp-sir');
assert.equal(categorise(JP, 'Charizard', '137/103', 'Classic Collection'), 'jp-classic');
assert.equal(categorise(JP, 'Lugia', '142/103', 'Holo Rare'), 'jp-classic');
assert.equal(categorise({ language: 'EN', classic: true }, 'Charizard', '4/102', 'Classic Collection'), 'classic');
console.log('catalogue tests passed');
assert.equal(categorise(JP, 'Pikachu', '136/103', null), 'jp-classic');
assert.equal(categorise(JP, 'Basic Fighting Energy', 'FIG', 'Futuristic Rare'), 'jp-energy');
assert.equal(categorise(JP, 'Mew', 'B/RGB', 'RGB Rare'), 'jp-special');
const NAC = /\b(booster|packs?|box|bundle|collection|blister|tins?|deck|sleeves?|code card|jumbo|oversized|prerelease|pre-release|staff|stamped|stamp)\b/i;
for (const n of ['Victini', 'Basic Fighting Energy', 'Tinkaton']) assert.ok(!NAC.test(n), n);
for (const n of ['30th Celebration Mini Tin [Mew]', '30th Celebration Booster Pack']) assert.ok(NAC.test(n), n);
console.log('catalogue fixes passed');
import { extraCategory, printedTotal } from '../scripts/build-catalogue.mjs';
assert.equal(printedTotal(['019/103', '104/103', '001/103', 'X/Y']), 103);
assert.equal(extraCategory('dlr', '019/103', 103), 'dlr-main');
assert.equal(extraCategory('dlr', '135/103', 103), 'dlr-secret');
const td2 = [{ id: 'me06-019', localId: '019', name: 'Arcanine', setName: 'Delta Reign', trackSet: 'dlr' },
  { id: '30th-019', localId: '019', name: 'Arcanine', setName: '30th Celebration', trackSet: '30th' }];
assert.equal(matchTcgdex({ set: 'dlr', number: '019/103', name: 'Arcanine', category: 'dlr-main' }, td2).id, 'me06-019');
console.log('multi-set tests passed');
import { pickCardmarketReverse } from '../scripts/update-prices.mjs';
assert.deepEqual(pickCardmarketReverse({ avg7: 0.06, 'avg7-holo': 0.25, 'low-holo': 0.02 }), { eur: 0.25, field: 'avg7-holo' });
assert.equal(pickCardmarketReverse({ avg7: 0.06, 'low-holo': 0.02 }), null);
console.log('reverse holo tests passed');
assert.equal(printedTotal(['097', '001', '120']), 0);
assert.equal(extraCategory('mep', '097', 0), 'mep-main');
console.log('promo tests passed');
import { cleanName } from '../scripts/build-catalogue.mjs';
assert.equal(cleanName('Articuno - 097 (30th Celebration)'), 'Articuno (30th Celebration)');
assert.equal(cleanName('Pikachu - 023/128'), 'Pikachu');
assert.equal(cleanName('Fuecoco ex - 147/128'), 'Fuecoco ex');
assert.equal(cleanName('Mew - R/RGB'), 'Mew');
assert.equal(cleanName('Ho-Oh - 012/128'), 'Ho-Oh');
assert.equal(cleanName('Kommo-o'), 'Kommo-o');
console.log('name tests passed');
import { pickAsking } from '../scripts/update-prices.mjs';
const rowsA = [{ subTypeName: 'Normal', lowPrice: 0.05, midPrice: 0.2, marketPrice: 0.1 }, { subTypeName: 'Reverse Holofoil', lowPrice: 0.1, midPrice: 0.4 }];
assert.deepEqual(pickAsking(rowsA), { low: 0.05, mid: 0.2 });
assert.deepEqual(pickAsking(rowsA, true), { low: 0.1, mid: 0.4 });
assert.equal(pickAsking([{ subTypeName: 'Holofoil', lowPrice: null, midPrice: null }]), null);
console.log('asking price tests passed');
