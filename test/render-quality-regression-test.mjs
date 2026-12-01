import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { normalizeRenderScale } from '../src/renderer-size.js';
import { PostFX } from '../src/post.js';
import { GlassWater } from '../src/glasswater.js';
import { startupWeather } from '../src/flight-weather.js';
const main = fs.readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
const section = (start, end) => main.slice(main.indexOf(start), main.indexOf(end, main.indexOf(start)));

for (const bad of ['auto', '', ' ', null, undefined, true, false, {}, [], NaN, Infinity, -Infinity]) {
  assert.equal(normalizeRenderScale(bad), 1, `malformed ${String(bad)}`);
}
for (let tick = 15; tick <= 50; tick++) {
  const valid = tick / 20;
  assert.equal(normalizeRenderScale(valid), valid);
  assert.equal(normalizeRenderScale(String(valid)), valid);
}
for (const [value, expected] of [[0,.75], [-1,.75], [.5,.75], [3,2.5], [1e20,2.5], [.83,.85]]) {
  assert.equal(normalizeRenderScale(value), expected);
}
const range = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8').match(/<input[^>]+id="rscale"[^>]+>/)[0];
assert.match(range, /min="0.75"/); assert.match(range, /max="2.5"/); assert.match(range, /step="0.05"/);
console.log('PASS E22: malformed values default, out-of-range values clamp, every valid manual scale survives');

// Exercise the real load-time wiring with a JSON-serialized bad save, not just the normalizer.
for (const [value, expected] of [['auto',1], ['1.25',1.25], [.75,.75], [1.65,1.65], [2.5,2.5]]) {
  const settings = JSON.parse(JSON.stringify({rscale:value, dynres:false, gfx:'low', volume:.3}));
  let saved;
  const context = vm.createContext({settings, normalizeRenderScale, LS:{set(key, value){saved=JSON.parse(JSON.stringify(value));}}});
  vm.runInContext(section('// Normalize before any migration', '// The selected quality'), context);
  assert.equal(settings.rscale, expected); assert.equal(settings.dynres,false); assert.equal(settings.volume,.3);
  if (typeof value !== 'number') assert.equal(saved.rscale, expected);
  else assert.equal(saved,undefined, 'valid choices are not rewritten');
}
console.log('PASS E22: saved-state normalization runs before graphics migrations and preserves other preferences');
{
  // The exact E22 persisted JSON runs through the production LS reader, settings
  // defaults/weather policy, normalization, base ratio and range/label bindings.
  let stored = '{"gfx":"low","rscale":"auto","dynres":false,"volume":0.3}';
  const nodes = {'rscale':{addEventListener(){}}, 'rscale-l':{}};
  const c = vm.createContext({localStorage:{getItem(){return stored;},setItem(key,value){assert.equal(key,'sr71sim.settings');stored=value;}},
    FT:3.28084,KT:1.94384,DEFAULT_VOICE_STYLE:'test',DEFAULT_GFX:'ultra',startupWeather,normalizeRenderScale,devicePixelRatio:1,
    $:id=>nodes[id],saveSettings(){},setRenderScale(){}});
  vm.runInContext(section('const LS =', 'const logbook =')+
    section('const settings = Object.assign', '// The selected quality')+
    section('const MAX_RATIO =','function viewRenderRatio()')+
    section("$('rscale').value =", '// browser zoom'),c);
  assert.equal(JSON.parse(stored).rscale,1);
  assert.equal(vm.runInContext('baseRatio({dpr:[1,1.5]})',c),1);
  assert.equal(nodes.rscale.value,1);assert.equal(nodes['rscale-l'].textContent,'100%');
  assert.equal(vm.runInContext('settings.dynres',c),false);
}
console.log('PASS E22: exact localStorage rscale:auto is repaired by production load/baseRatio/slider/label wiring');
for (const choice of [{gfx:'low',dynres:false},{gfx:'normal',dynres:true},{gfx:'ultra',dynres:false}]) {
  let stored = JSON.stringify({...choice, rscale:1});
  const c = vm.createContext({localStorage:{getItem(){return stored;},setItem(_key,value){stored=value;}},
    FT:3.28084,KT:1.94384,DEFAULT_VOICE_STYLE:'test',DEFAULT_GFX:'ultra',startupWeather,normalizeRenderScale});
  vm.runInContext(section('const LS =','const logbook =')+section('const settings = Object.assign','const weatherPreferences ='), c);
  for (const key of ['gfx','dynres']) assert.equal(JSON.parse(stored)[key], choice[key]);
}
console.log('PASS upgrade preserves saved Low/Normal/Ultra and does not rewrite unrelated settings');

// Old saves can contain auto graphics fields. They must not drive any live decisions.
assert.match(main, /const DEFAULT_GFX = 'ultra'/);
assert.doesNotMatch(main, /adaptResolution|adaptClouds|gfxActive|autoGfx|pressure\.level|skipAA|firstRunGfx/);
assert.doesNotMatch(fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8'), /opt-dynres/);
const quality = vm.runInNewContext(section('const GFX = {', 'const LOW_REV_POST') + 'GFX');
assert.equal(quality.ultra.seg, 40);
assert.equal(quality.ultra.hiZ, 13);
assert.equal(quality.ultra.vclouds.scale, 0.75);
assert.equal(quality.ultra.post.smaa, true);
const config = {DEFAULT_GFX:'ultra', devicePixelRatio:1, settings:{rscale:1, gfx:'ultra', dynres:true}};
const c = vm.createContext(config);
vm.runInContext(section('const GFX = {', 'function setRenderScale()'), c);
assert.equal(vm.runInContext('viewRenderRatio()',c), 1.25);
for (const choice of ['low', 'normal', 'high', 'ultra']) {
  vm.runInContext(`renderPreset = '${choice}'`,c);
  const r = vm.runInContext('viewRenderRatio()', c);
  c.settings.dynres = !c.settings.dynres;
  c.settings.rscale = 1.65;
  assert.equal(vm.runInContext('viewRenderRatio()',c), r * 1.65);
  c.settings.rscale = 1;
}
console.log('PASS fixed Ultra defaults, legacy flags inert, manual resolution only');

// Measure the production render's resolve setting while the scene is drawn
// without starting a GL context in the scripted suite.
function resolvesDepth({ ao = 0, cover = 0, wet = false, fx = false, overlay = false, dbg = {}, sort = null } = {}) {
  const monitor = Symbol('stop after scene'), rt = { resolveDepthBuffer: true, samples: 2 }, resolves = [];
  let currentSort = null;
  const renderer = { setOpaqueSort(fn) { currentSort = fn; }, setRenderTarget(target) { assert.equal(target, rt); }, render() {
    assert.equal(currentSort, sort);
    resolves.push(rt.resolveDepthBuffer); assert.equal(rt.samples, 2); throw monitor;
  } };
  const g = Object.assign(Object.create(GlassWater.prototype), { mode: 0, active: wet });
  const post = Object.assign(Object.create(PostFX.prototype), {
    renderer, dbg, enabled: true, sceneRT: rt, glassWater: g, aoStrength: ao, ss: 3,
    fxOn: fx, fxRT: {}, clouds: {}, cloudParams: { coverage: cover }, overlay: { children: [{ visible: overlay }] },
  });
  assert.throws(() => post.render({}, { near: .1, far: 1e6, layers: { disable() {} } }, sort), e => e === monitor);
  assert.equal(rt.resolveDepthBuffer, true, 'restore target after render');
  assert.equal(currentSort, null, 'main-scene opaque sort must not leak to effects or shadow passes');
  return resolves[0];
}
assert.equal(resolvesDepth(), false);
for (const needsDepth of [{ ao: 1 }, { cover: .6 }, { wet: true }, { fx: true }, { overlay: true }]) {
  assert.equal(resolvesDepth(needsDepth), true, JSON.stringify(needsDepth));
}
assert.equal(resolvesDepth({ ao: 1, cover: .6, dbg: { ao: true, clouds: true } }), false);
assert.equal(resolvesDepth({ cover: .6, sort: () => 0 }), true);
console.log('PASS full MSAA when dry, depth resolved for AO, clouds, glass, plume or an overlay');
