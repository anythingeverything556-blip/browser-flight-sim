// Navaid data (OurAirports, public domain) and the moving map's navaid index.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { NavaidDb, navaidFreq, NAVAID_KIND } from '../src/navaids.js';
const rows = JSON.parse(fs.readFileSync(new URL('../public/data/navaids.json', import.meta.url), 'utf8'));
assert.ok(rows.length > 10000, `${rows.length} navaids`);
for (const r of rows) { assert.ok(NAVAID_KIND[r[2]], r[0]); assert.ok(Math.abs(r[4]) <= 90 && Math.abs(r[5]) <= 180, r[0]); }
const db = new NavaidDb().set(rows);
// Zurich (ZUE VOR-DME 110.05) and Kloten (KLO) are within 15 NM of LSZH
const near = db.near(47.4647, 8.5492, 15).map((x) => x.n.ident);
assert.ok(near.includes('ZUE') && near.includes('KLO'), near.join(' '));
const zue = db.near(47.4647, 8.5492, 15).find((x) => x.n.ident === 'ZUE');
assert.equal(zue.n.freq, '110.05');
const d = db.near(47.4647, 8.5492, 60); assert.ok(d.every((x, i) => i === 0 || x.dNm >= d[i - 1].dNm), 'nearest first');
// across the antimeridian
const fiji = new NavaidDb().set([['AAA', 'East', 'V', 113000, -17, 179.9, 0], ['BBB', 'West', 'N', 300, -17, -179.9, 0]]);
assert.equal(fiji.near(-17, 179.95, 20).length, 2);
assert.equal(navaidFreq('N', 385), '385'); assert.equal(navaidFreq('D', 113900), '113.90'); assert.equal(navaidFreq('C', 0), '');
console.log('PASS navaids-test');
// US named GPS fixes from the FAA CIFP
const { FixDb, inUsFixArea } = await import('../src/navaids.js');
const fixRows = JSON.parse(fs.readFileSync(new URL('../public/data/fixes-us.json', import.meta.url), 'utf8'));
assert.ok(fixRows.length > 60000 && fixRows.every((r) => /^[A-Z0-9]{2,5}$/.test(r[0]) && (r[3] === 'E' || r[3] === 'T')), `${fixRows.length} fixes`);
const aaarg = fixRows.find((r) => r[0] === 'AAARG'); // ARINC N32413827 W078030466
assert.deepEqual(aaarg, ['AAARG', 32.694, -78.0513, 'E']);
const fx = new FixDb().set(fixRows), sfo = fx.near(37.619, -122.375, 20);
assert.ok(sfo.length > 50 && sfo.some((x) => x.n.type === 'T') && sfo.some((x) => x.n.type === 'E'), `${sfo.length} fixes near KSFO`);
assert.ok(inUsFixArea(37.6, -122.4) && inUsFixArea(21.3, -157.9) && inUsFixArea(61.2, -150) && inUsFixArea(18.4, -66) && inUsFixArea(13.5, 144.8));
assert.ok(!inUsFixArea(47.5, 8.5) && !inUsFixArea(51.5, -0.5) && !inUsFixArea(-33.9, 151.2));
console.log('PASS navaids-test (US fixes)');
