import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildingRegion, regionalWall, regionalRoof, regionalPitchedRoof, regionalInsetRoof, insetRing, roofMaterial, BUILDING_REGIONS } from '../src/building-regions.js';

// Buildings without source colours take a regional palette, so cities no longer share one set.
const at = { Athens: [37.98, 23.73, 'med'], Barcelona: [41.39, 2.17, 'med'], Zurich: [47.37, 8.54, 'alpine'], Stockholm: [59.33, 18.07, 'nordic'],
  Amsterdam: [52.37, 4.9, 'nweu'], London: [51.51, -0.13, 'nweu'], Dallas: [32.78, -96.8, 'na'], Toronto: [43.65, -79.38, 'na'],
  Dubai: [25.2, 55.27, 'desert'], Cairo: [30.04, 31.24, 'desert'], Tokyo: [35.68, 139.69, 'eastasia'], Singapore: [1.35, 103.82, 'tropic'],
  Mexico: [19.43, -99.13, 'tropic'], 'Buenos Aires': [-34.6, -58.38, 'latam'], Sydney: [-33.87, 151.21, 'south'] };
for (const [city, [lat, lon, want]] of Object.entries(at)) assert.equal(buildingRegion(lat, lon), want, city);
assert.equal(buildingRegion(NaN, 0), null);
assert.equal(regionalWall(null, 0.3, 0.5), null, 'no region keeps the global palette');

for (const r of BUILDING_REGIONS) {
  const walls = new Set(), roofs = new Set();
  for (let i = 0; i < 64; i++) {
    const h = (i * 0.618034) % 1, w = regionalWall(r, h, (i * 0.381966) % 1), f = regionalRoof(r, h);
    assert.ok(w.every((c) => c > 0.1 && c < 1.2) && f.every((c) => c > 0.1 && c <= 1), `${r} colours in range`);
    walls.add(w.map((c) => c.toFixed(2)).join()); roofs.add(f.join());
  }
  assert.ok(walls.size >= 20 && roofs.size >= 4, `${r} gives varied walls (${walls.size}) and roofs (${roofs.size})`);
}
assert.notDeepEqual(regionalWall('med', 0.1, 0.5), regionalWall('nordic', 0.1, 0.5));

// Pitched roofs where they are the norm: an Alpine 5-storey house gets a steep roof that the
// walls stop under; offices, towers, huge or unknown-region buildings keep their default.
const alp = regionalPitchedRoof('alpine', 18, 220, 11, '', 0.2);
assert.equal(alp.shape, 'hipped'); assert.ok(alp.h > 3.5 && alp.h <= 7, `alpine pitch ${alp.h}`);
assert.equal(regionalPitchedRoof('alpine', 18, 220, 11, '', 0.9).shape, 'gabled');
assert.ok(regionalPitchedRoof('med', 12, 220, 11, '', 0.5).h < alp.h, 'Mediterranean roofs are lower');
assert.equal(regionalPitchedRoof('alpine', 40, 220, 11, '', 0.2), null, 'towers stay flat');
assert.equal(regionalPitchedRoof('alpine', 12, 5000, 40, '', 0.2), null, 'huge footprints stay flat');
assert.equal(regionalPitchedRoof('nweu', 12, 400, 14, 'office', 0.2), null);
assert.equal(regionalPitchedRoof('desert', 8, 200, 10, '', 0.2), null, 'flat-roof regions unchanged');
assert.equal(regionalPitchedRoof(null, 8, 200, 10, '', 0.2), null);
assert.ok(regionalPitchedRoof('na', 8, 200, 10, '', 0.2).h <= 8 * 0.4);
const roofSrc = fs.readFileSync(new URL('../src/buildings-worker.js', import.meta.url), 'utf8');
assert.match(roofSrc, /regionalPitchedRoof\(region, B, x\.area, S,/, 'worker asks for a regional roof only with roof data absent');
assert.match(roofSrc, /roofOnTop \? B :/, 'estimated (wall-only) heights keep their walls');
assert.match(roofSrc, /x\.est \? B :/, 'Roof forms also sit on top of estimated heights');

// Inset roofs for irregular footprints: every inner corner moves inward by the same distance,
// and shapes that would fold over themselves keep a flat roof.
{
  const sq = insetRing([0, 0, 10, 0, 10, 10, 0, 10], 2);
  assert.deepEqual(sq.map((v) => +v.toFixed(6)), [2, 2, 8, 2, 8, 8, 2, 8]);
  const L = [0, 0, 20, 0, 20, 8, 8, 8, 8, 20, 0, 20]; // L-shaped block, CCW
  const li = insetRing(L, 2);
  assert.ok(li, 'L block insets');
  assert.deepEqual(li.slice(6, 8).map((v) => +v.toFixed(6)), [6, 6], 'the inner (reflex) corner follows both walls inward');
  assert.equal(insetRing(L, 5), null, 'too deep for the 8 m wings: flat roof');
  assert.equal(insetRing([0, 0, 10, 0, 0, 0.5], 1), null, 'spike rejected');
  assert.equal(insetRing([0, 0, 0, 10, 10, 10, 10, 0], 1), null, 'clockwise rings are not inset outward');
  const ir = regionalInsetRoof('alpine', 18, L, 304, 96, '', 0.3);
  assert.ok(ir && ir.h >= 1 && ir.inner.length === L.length, 'Alpine L block gets an inset roof');
  assert.equal(regionalInsetRoof('desert', 18, L, 304, 96, '', 0.3), null);
  assert.equal(regionalInsetRoof('alpine', 60, L, 304, 96, '', 0.3), null, 'towers keep flat roofs');
  assert.match(roofSrc, /v === 'mansard'/);
}

// Wired through: the tile request carries its centre and the worker picks the palette.
const main = fs.readFileSync(new URL('../src/buildings.js', import.meta.url), 'utf8');
const worker = fs.readFileSync(new URL('../src/buildings-worker.js', import.meta.url), 'utf8');
assert.match(main, /maxTris: VS, lat: e\.clat, lon: e\.clon/);
assert.match(worker, /const region = buildingRegion\(tileLat, tileLon\)/);
assert.match(worker, /regionalWall\(region, et, G\)/);
assert.match(worker, /regionalRoof\(region,/);
// Per-building glazing tint is ALU only: no extra texture lookups in the facade shader.
assert.match(main, /vec3 gTint = gSeed < 0\.4/);
console.log('building-regions-test ok');

// Roof coverings: tagged materials win, regions get their usual one, grey never gets barrel tile.
assert.equal(roofMaterial('na', 'slate', null, 0.1), 3);
assert.equal(roofMaterial('na', 'metal', null, 0.1), 2);
assert.equal(roofMaterial('na', '', null, 0.1), 5, 'North American houses get shingle');
assert.equal(roofMaterial('med', '', [0.66, 0.36, 0.25], 0.1), 1, 'Mediterranean clay tile');
assert.equal(roofMaterial('med', '', [0.5, 0.5, 0.5], 0.1), 6, 'grey roofs never take barrel tile');
assert.equal(roofMaterial('tropic', '', null, 0.1), 4, 'tropical corrugated sheet');
for (const r of [null, ...BUILDING_REGIONS]) for (let i = 0; i < 40; i++) {
  const m = roofMaterial(r, '', [0.6, 0.35, 0.25], i / 40);
  assert.ok(Number.isInteger(m) && m >= 1 && m <= 6, `${r} roof material ${m}`);
}
