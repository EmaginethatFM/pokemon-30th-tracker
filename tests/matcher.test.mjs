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
