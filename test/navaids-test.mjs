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
