import assert from 'node:assert/strict';
import fs from 'node:fs';
import { AIRCRAFT_TYPES, aircraftChoice, isAircraftId } from '../src/aircrafts.js';
import { activateFlight } from '../src/flight-lifecycle.js';
import { Navigation } from '../src/nav.js';

// Aircraft registry contract via the .js re-export shim.
assert.deepEqual(Object.keys(AIRCRAFT_TYPES), ['b738', 'f18c', 'sr71', 'c172', 'da40', 'sf50', 'f27', 'il76']);
for (const [id, spec] of Object.entries(AIRCRAFT_TYPES)) {
  assert.equal(spec.id, id);
  assert.ok(spec.name && spec.short && spec.model && spec.blurb, `${id} spec complete`);
  assert.ok(Array.isArray(spec.stats) && spec.stats.length >= 3, `${id} stats present`);
}
assert.equal(aircraftChoice({}, '?aircraft=UNKNOWN'), 'da40', 'unknown aircraft falls back to da40');
assert.equal(aircraftChoice({}, '?aircraft=f18c'), 'f18c');
assert.equal(aircraftChoice({}, '?aircraft=sr71'), 'sr71');
assert.equal(aircraftChoice({}, '?aircraft=b738'), 'b738');
assert.equal(aircraftChoice({}, '?aircraft=SR71'), 'sr71');
assert.equal(aircraftChoice({ aircraft: 'f27' }), 'f27');
assert.equal(aircraftChoice({}, '?aircraft=nope'), 'da40');
assert.equal(aircraftChoice(null), 'da40');
assert.equal(aircraftChoice({}), 'da40');
assert.equal(isAircraftId('da40'), true);
assert.equal(isAircraftId('b747'), false);
assert.equal(isAircraftId(42), false);

// Navigation contract: leg guidance, sequencing, direct-to and removal.
const nav = new Navigation();
let changes = 0;
nav.onChange(() => changes++);
const a = { lat: 47.0, lon: 8.0, name: 'A' };
const b = { lat: 47.5, lon: 8.5, name: 'B' };
nav.add(a); nav.add(b);
assert.equal(nav.wps.length, 2);
let u = nav.update({ lat: 46.6, lon: 7.6 }, 2000, 60);
assert.equal(u.valid, true);
assert.equal(u.routeComplete, false);
assert.equal(u.ident, 'A');
assert.ok(u.distNm > 20 && u.distNm < 45, `sane leg distance ${u.distNm}`);
assert.ok(u.course >= 0 && u.course < 360);
assert.equal(typeof u.lnavHdg, 'number');
nav.update({ lat: 47.0, lon: 8.0 }, 2000, 60);
assert.equal(nav.active, 1, 'close capture sequences to the next leg');
assert.equal(nav.sequenced, 'A');
u = nav.update({ lat: 47.5, lon: 8.5 }, 2000, 60);
assert.equal(u.routeComplete, true);
assert.equal(u.valid, false);
assert.equal(u.distNm, 0);
assert.equal(nav.sequenced, 'B (end of route)');
nav.directTo({ ...a, name: 'DIRECT' }, { lat: 47.4, lon: 8.2 });
assert.equal(nav.wps.length, 1);
assert.equal(nav.done, false);
nav.remove(0);
assert.equal(nav.wps.length, 0);
assert.ok(changes >= 5, "listeners notified on every mutation");

// activateFlight ordering contract (mirrors controllers-test).
const classes = (initial = []) => { const set = new Set(initial); return { contains: x => set.has(x), add: x => set.add(x), remove: x => set.delete(x), toggle(x, on) { if (on) set.add(x); else set.delete(x); } }; };
const body = { classList: classes(['intro']) };
const calls = [];
const state = { setup: { aircraft: 'c172' }, started: false };
const controls = { enabled: false };
activateFlight({ document: { body }, state, controls, cmap: { visible: false, toggle: v => calls.push(['map', v]) }, settings: {}, logbook: { begin: v => calls.push(['log', v]) }, renderLogbook: () => calls.push('logUI'), openSheet: id => calls.push(['close', id]), placeAircraftPicker: () => calls.push('picker'), syncStripH: () => calls.push('strip'), toast: () => calls.push('toast') });
assert.ok(state.started && controls.enabled);
assert.ok(!body.classList.contains('intro'));
assert.deepEqual(calls.map(x => Array.isArray(x) ? x[0] : x), ['log', 'logUI', 'map', 'close', 'picker', 'strip', 'toast']);

// The .js shims stay thin re-exports and the .ts files use only erasable syntax
// (Node 24 strips types natively; enum/namespace/parameter properties are not erasable).
for (const name of ['aircrafts', 'flight-lifecycle', 'nav']) {
  const shim = fs.readFileSync(new URL(`../src/${name}.js`, import.meta.url), 'utf8');
  assert.match(shim, new RegExp(`export \\* from '\\./${name}\\.ts';`));
  const codeLines = shim.trim().split('\n').filter(l => l && !l.startsWith('//'));
  assert.equal(codeLines.length, 1, `src/${name}.js stays a one-line re-export`);
  const ts = fs.readFileSync(new URL(`../src/${name}.ts`, import.meta.url), 'utf8');
  assert.doesNotMatch(ts, /\benum\s+\w/);
  assert.doesNotMatch(ts, /\bnamespace\s+\w/);
  assert.doesNotMatch(ts, /constructor\s*\([^)]*\b(public|private|protected|readonly)\b/);
}
console.log('PASS strict TypeScript contracts: aircraft registry, nav guidance/sequencing, flight activation order, erasable-syntax re-export shims');
