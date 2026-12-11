// Building forms (src/buildings-ff.js): kind rules, roof heights, and finite, bounded geometry.
import assert from 'node:assert/strict';
import earcut from 'earcut';
import { ffStyle, ffEmit, obb, inset, roofH, roofMax, roofCreases, R_FLAT, R_GABLE, K_HOUSE, K_TOWER, K_ROW, K_SHED, K_PART } from '../src/buildings-ff.js';

const rnd = (seed) => (k) => { const x = Math.sin(seed * 91.7 + k * 12.9) * 43758.5; return x - Math.floor(x); };
const base = { minH: 0, hl: 6, hw: 4, rect: 0.95, nverts: 4, cover: 0.1, cls: '', reg: 'neur', wealth0: 0.5 };

assert.equal(ffStyle({ ...base, B: 4, area: 20, r: rnd(1) }).kind, K_SHED);
assert.equal(ffStyle({ ...base, B: 60, area: 600, r: rnd(1) }).kind, K_TOWER);
assert.equal(ffStyle({ ...base, B: 8, area: 200, minH: 3, r: rnd(1) }).kind, K_PART);
assert.equal(ffStyle({ ...base, B: 8, area: 200, cover: 0.5, hw: 4, r: rnd(1) }).kind, K_ROW);
let pitched = 0;
for (let s = 0; s < 100; s++) { const st = ffStyle({ ...base, B: 9, area: 190, r: rnd(s) }); assert.equal(st.kind, K_HOUSE); if (st.roof.t !== R_FLAT) pitched++; }
assert.ok(pitched > 85, `northern-European houses are nearly all pitched (${pitched}/100)`);
let flatDesert = 0;
for (let s = 0; s < 100; s++) if (ffStyle({ ...base, reg: 'mena', B: 9, area: 190, r: rnd(s) }).roof.t === R_FLAT) flatDesert++;
assert.ok(flatDesert > 80, 'desert houses are flat');

const g = { t: R_GABLE, a: 4, b: 0 };
assert.equal(roofH(g, 0, 0, 6, 4), 4);
assert.equal(roofH(g, 0, 4, 6, 4), 0);
assert.equal(roofMax(g, 6, 4), 4);
assert.deepEqual(roofCreases(g, 6, 4), [[0, 1, 0]]);
const o = obb([0, 0, 12, 0, 12, 8, 0, 8]);
assert.ok(Math.abs(o.hl - 6) < 1e-6 && Math.abs(o.hw - 4) < 1e-6);
assert.equal(inset([0, 0, 10, 0, 10, 10, 0, 10], 6), null, 'collapsing ring is refused');

let nan = 0, tris = 0;
const c = { n: 0, roof: false, rmat: 0, tri(...a) { for (let i = 0; i < 12; i++) if (!Number.isFinite(a[i])) nan++; tris++; } };
const rings = [[0, 0, 12, 0, 12, 8, 0, 8], [0, 0, 20, 0, 20, 6, 8, 6, 8, 14, 0, 14], [0, 0, 40, 0, 40, 30, 0, 30]];
for (const ring of rings) for (const B of [4, 9, 25, 70]) for (let s = 0; s < 20; s++) {
  const ob = obb(ring), r = rnd(s), area = ob.hl * ob.hw * 4 * 0.9;
  const st = ffStyle({ B, minH: 0, area, hl: ob.hl, hw: ob.hw, rect: 0.9, nverts: ring.length / 2, cover: 0.4, cls: '', reg: 'neur', wealth0: 0.6, r });
  const w = B - Math.min(roofMax(st.roof, ob.hl, ob.hw) * 0.6, B * 0.45), t0 = tris;
  ffEmit({ c, uvf: (e, n) => [e / 1e3, n / 1e3], pk: () => 0, st, o: ob, rings: [ring], w, W: 0, Y: -3, lt: 3.3, ae: (f) => (f >= 3 ? Math.max(1, Math.round(f / 4)) : f / 4), bcol: 0, rcol: 0, rect: 0.9, est: false, det: true, r, hash: r, wallRGB: [0.6, 0.6, 0.6], height: B, minH: 0, reg: 'neur', lat: 47, triangulate: (p, h) => earcut(p, h, 2) });
  assert.ok(tris - t0 > 8 && tris - t0 < 4000, `triangle count sane (${tris - t0})`);
}
assert.equal(nan, 0, 'no NaN vertices');
console.log('buildings-ff-test ok');
