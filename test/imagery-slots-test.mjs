import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { IMAGERY_SOURCES } from '../src/imagery-sources.js';
import { terrainMaterial } from '../src/terrain-shader.js';

// Imagery request caps follow how each host serves tiles (checked with curl --http2, 2026-12):
// HTTP/2 CDN tile caches multiplex, so a deeper pipeline loads proportionally faster
// (swisstopo: 240 tiles in 2.3 s at 24 in flight vs 5.4 s at 10). HTTP/1.1 hosts get
// 6 connections in Chrome; requests beyond that only queue unseen and uncancellable.
const byId = Object.fromEntries(IMAGERY_SOURCES.map((s) => [s.id, s]));
const host = (s) => new URL(s.url(16, 34300, 22900)).host;

const cdn = { ch: 24, jp: 20, act3857: 16 };
for (const [id, slots] of Object.entries(cdn)) assert.equal(byId[id]?.slots, slots, `${id} keeps its HTTP/2 CDN request depth`);

const http11 = ['service.pdok.nl', 'maps2.dcgis.dc.gov', 'raster.sitg.ge.ch', 'services.thelist.tas.gov.au', 'servicesmatriciels.mern.gouv.qc.ca', 'sitmappe.comune.bologna.it',
  'ags.cuzk.cz', 'geo4.service24.rlp.de', 'geoservices.bayern.de', 'maps.six.nsw.gov.au', 'tiles.maaamet.ee'];
const perHost = new Map();
for (const s of IMAGERY_SOURCES) { const h = host(s); perHost.set(h, (perHost.get(h) || 0) + s.slots); }
for (const h of http11) assert.ok((perHost.get(h) ?? 0) <= 6, `${h} (HTTP/1.1) requests at most 6 at a time, has ${perHost.get(h)}`);

// A 512 px upgrade composite needs four slots from one pool.
for (const s of IMAGERY_SOURCES) assert.ok(s.slots >= 4, `${s.id} can still start a four-tile upgrade`);
// Ground photographs and flat roof photos should not acquire procedural stains.
// Retain the fallback material and pitched-roof path when no usable imagery exists.
const material = terrainMaterial();
assert.match(material.fragmentShader, /uDetail \* \(1\.0 - photo\)/);
assert.match(material.fragmentShader, /uSurface \* \(1\.0 - wm\) \* \(1\.0 - photo\)/);
material.dispose();
const buildings = readFileSync(new URL('../src/buildings.js', import.meta.url), 'utf8');
assert.match(buildings, /roofPhoto = uImg \* \(1\.0 - veg\)/);
assert.match(buildings, /if \(!pitchedRoof\) bDetailFade \*= 1\.0 - roofPhoto/);
const main = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
const presets = main.slice(main.indexOf('const GFX = {'), main.indexOf('const LOW_REV_POST'));
assert.equal([...presets.matchAll(/post: \{[^}]*\bao:\s*0\b/g)].length, 3, 'all standard presets avoid camera-space AO artifacts');
assert.equal([...presets.matchAll(/world: \[[123],/g)].length, 3, 'sun shadows remain enabled');
console.log('imagery-slots-test ok');
