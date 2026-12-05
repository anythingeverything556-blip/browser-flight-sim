import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { AIRCRAFT_TYPES, aircraftChoice } from '../src/aircrafts.js';
import { KEY_ACTIONS } from '../src/controls.js';
import { landingLimits } from '../src/difficulty.js';
import { cleanSetup } from '../src/logbook.js';
import { slewExitSpeed } from '../src/slew.js';
import { limitRenderRatio, effectiveRenderRatio } from '../src/renderer-size.js';

assert.equal(aircraftChoice({}, '?aircraft=da40'), 'da40');
assert.equal(aircraftChoice({ aircraft: 'da40' }), 'da40');
assert.equal(AIRCRAFT_TYPES.da40.model, 'da40/da40-ng.glb');
for (const name of ['sr71', 'c172', 'sf50', 'il76']) assert.equal(aircraftChoice({}, `?aircraft=${name}`), name);
assert.ok(KEY_ACTIONS.find((action) => action.id === 'engineStart').keys.includes('Shift+KeyI'));
assert.ok(KEY_ACTIONS.find((action) => action.id === 'doors').keys.includes('Shift+KeyN'));
assert.deepEqual(landingLimits('da40', 'realistic'), landingLimits('c172', 'realistic'));
assert.ok(cleanSetup({ aircraft: 'da40', airport: 'KBAB', rwy: 0, end: 1, mode: 'runway', mission: 'free', weather: 'clear', hour: 15 }));
assert.ok(slewExitSpeed(0, 0, 'da40') < 100);
const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const main = readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
assert.match(html, /class="ac-card" data-v="da40"/);
assert.match(main, /IS_DA40 \? new DA40Model\(\)/);
assert.match(main, /IS_DA40 \? new DA40Visual\(scene\)/);
assert.match(main, /IS_DA40 \? \(rig\.view === 'cockpit' \? \(\) => da40State\(att, warn\)/);
console.log('DA40 selection, controls, flight model, visual, display feed, logbook and difficulty wiring pass');

// A view change no longer alters the configured pixel scale, in either direction.
const {runInNewContext} = await import('node:vm');
const ratioPolicy = main.slice(main.indexOf('function viewRenderRatio()'), main.indexOf('function setRenderScale()'));
const graphics = {renderPreset:'max', GFX:{max:{dpr:[1.25,1.75], dynRes:false, maxPixels:5_500_000}}, MACHINE:{isWinIGPU:false, isLean:false}, lowMemoryRender:()=>true, dynScale:1, IS_F27:false, wreck:{active:false}, baseRatio: q=>q.dpr[0], rig:{view:'chase'}, settings:{dynres:true}, limitRenderRatio, effectiveRenderRatio, innerWidth:1536, innerHeight:735, devicePixelRatio:1.25, navigator:{deviceMemory:4}};
const ratio = () => runInNewContext(ratioPolicy+'\nviewRenderRatio()', graphics);
assert.equal(ratio(),1.25);
graphics.rig.view='cockpit'; assert.equal(ratio(),1.25);
assert.doesNotMatch(main, /state\.cabRes|IS_DA40 && Math\.abs\(renderer\.getPixelRatio/);
console.log('DA40 cockpit and exterior use the same explicitly configured render scale');
