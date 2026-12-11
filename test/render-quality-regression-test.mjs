import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { normalizeRenderScale, limitRenderRatio, effectiveRenderRatio } from '../src/renderer-size.js';
import { normalizeGfxMode } from '../src/gpuclass.js';
import { PostFX } from '../src/post.js';
import { GlassWater } from '../src/glasswater.js';
import { startupWeather } from '../src/flight-weather.js';
import { VolumetricClouds } from '../src/vclouds.js';
import { PerfMonitor } from '../src/perf.js';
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
  const settings = JSON.parse(JSON.stringify({rscale:value, dynres:false, gfx:'eco', volume:.3}));
  let saved;
  const context = vm.createContext({settings, DEFAULT_GFX:'vibrant', normalizeGfxMode, normalizeRenderScale, LS:{set(key, value){saved=JSON.parse(JSON.stringify(value));}}});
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
    FT:3.28084,KT:1.94384,DEFAULT_VOICE_STYLE:'test',DEFAULT_GFX:'vibrant',MACHINE:{isWinIGPU:false,isMac:false,isLean:false},startupWeather,normalizeGfxMode,normalizeRenderScale,devicePixelRatio:1,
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
for (const [choice, want] of [[{gfx:'low',dynres:false},'eco'],[{gfx:'normal',dynres:true},'vibrant'],[{gfx:'ultra',dynres:false},'max'],[{gfx:'eco',dynres:false},'eco'],[{gfx:'vibrant',dynres:false},'vibrant'],[{gfx:'max',dynres:false},'max']]) {
  let stored = JSON.stringify({...choice, rscale:1});
  const c = vm.createContext({localStorage:{getItem(){return stored;},setItem(_key,value){stored=value;}},
    FT:3.28084,KT:1.94384,DEFAULT_VOICE_STYLE:'test',DEFAULT_GFX:'vibrant',startupWeather,normalizeGfxMode,normalizeRenderScale});
  vm.runInContext(section('const LS =','const logbook =')+section('const settings = Object.assign','const weatherPreferences ='), c);
  assert.equal(JSON.parse(stored).gfx, want);
  assert.equal(JSON.parse(stored).dynres, choice.dynres);
}
console.log('PASS upgrade migrates legacy Low/Normal/High/Ultra to Eco/Vibrant/Max cleanly');

assert.match(main, /const DEFAULT_GFX = firstRunGfx/);
assert.doesNotMatch(fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8'), /opt-dynres/);
const quality = vm.runInNewContext(section('const GFX = {', 'const LOW_REV_POST') + 'GFX');
assert.deepEqual(Object.keys(quality), ['eco', 'vibrant', 'max']);
assert.equal(quality.eco.renderRadius, 22000);
assert.equal(quality.vibrant.renderRadius, 42000);
assert.equal(quality.max.renderRadius, 75000); // owner request: slightly shorter than unlimited for Max FPS
assert.equal(quality.max.seg, 40);
assert.equal(quality.max.hiZ, 13);
assert.equal(quality.max.vclouds.scale, 0.75);
assert.equal(quality.max.post.smaa, true);
const config = {DEFAULT_GFX:'max', MACHINE:{isWinIGPU:false,isMac:false,isLean:false}, IS_F27:false, wreck:{active:false}, devicePixelRatio:1, innerWidth:640, innerHeight:420, navigator:{deviceMemory:4}, limitRenderRatio, effectiveRenderRatio, settings:{rscale:1, gfx:'max', dynres:true}};
const c = vm.createContext(config);
vm.runInContext(section('const GFX = {', 'function setRenderScale()'), c);
assert.equal(vm.runInContext('viewRenderRatio()',c), 1.25);
for (const choice of ['eco', 'vibrant', 'max']) {
  vm.runInContext(`renderPreset = '${choice}'`,c);
  const r = vm.runInContext('viewRenderRatio()', c);
  c.settings.rscale = 1.65;
  assert.equal(vm.runInContext('viewRenderRatio()',c), r * 1.65);
  c.settings.rscale = 1;
}
vm.runInContext("renderPreset = 'max'", c);
c.innerWidth = 1536; c.innerHeight = 735; c.devicePixelRatio = 1.25;
c.settings.rscale = 2.5;
const ratio = vm.runInContext('viewRenderRatio()', c);
assert(ratio > 1.25 && Math.floor(1536 * ratio) * Math.floor(735 * ratio) <= 3_200_000);
assert.equal(c.settings.rscale, 2.5, 'the cap does not erase manual settings');
c.settings.renderLimit = false;
assert.equal(vm.runInContext('viewRenderRatio()', c), 3, 'cap is an explicit opt-out');
assert.equal(limitRenderRatio(2, 3840, 2160, 1.25, 4), 1.25, 'preserve native as floor for the budget');
console.log('PASS fixed presets, bounded 4 GB supersampling, and manual override');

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

{
  const target = () => ({ setSize(width,height) { Object.assign(this,{width,height}); } });
  const clouds = new VolumetricClouds(null);
  const p = Object.assign(Object.create(PostFX.prototype), { clouds });
  for (const name of ['sceneRT','fxRT','aoRT','aoMaskRT','compRT','outRT','bloom','smaaPass']) p[name] = target();
  p.setSize(2585,1237,1920,918.75);
  assert.equal(p.aoRT.width,960); assert.equal(p.clouds.outRT.width,1920);
  p.setSize(2585,1237,1920,918.75,0.8);
  assert.equal(p.sceneRT.width,2585); assert.equal(p.compRT.height,1237); assert.equal(p.ss,2585/1920);
  assert.equal(p.aoRT.width,768); assert.equal(p.aoRT.height,367);
  assert.equal(p.clouds.outRT.width,1536); assert.equal(p.clouds.outRT.height,735);
  p.setSize(900,480,1920,918.75,0.8);
  assert.equal(p.aoRT.width,450); assert.equal(p.clouds.outRT.height,480);
  clouds.dispose();
}
{
  const p = Object.assign(Object.create(PerfMonitor.prototype), { last:0, n:0, dt:new Float32Array(360), N:360, pos:0,
    cur:{}, avg:{}, drawn:{}, hitches:[], renderer:{info:{render:{},reset(){}}} });
  assert.deepEqual([p.begin(100), p.begin(116), p.begin(132,false), p.begin(18000), p.begin(18016)], [0,16,0,0,16]);
  p.breakFrameSequence(); assert.equal(p.begin(62000),0); assert.equal(p.begin(62017),17);
  assert.equal(p.n,3); assert.deepEqual([...p.dt.slice(0,3)],[16,16,17]); assert.deepEqual(p.hitches,[]);
  Object.assign(p,{ext:{}, gpuBy:{}, queries:[{q:0,label:'scene'}], el:{}, counters:()=>'', workLine:()=>'',
    gl:{QUERY_RESULT_AVAILABLE:1,QUERY_RESULT:2,getParameter:()=>false,getQueryParameter:(q,key)=>key===1 || q,deleteQuery(){} }});
  p.renderer.info.memory={geometries:0,textures:0}; p.begin(62033); p.begin(62049);
  p.show(); assert.match(p.el.textContent,/GPU time: no valid samples yet/);
  p.queries.push({q:2_000_000,label:'scene'}); p.show(); assert.match(p.el.textContent,/GPU 2\.0 ms:  scene 2\.0/);
}
console.log('PASS soft targets, contiguous displayed-frame samples and explicit status when GPU timing is missing');
