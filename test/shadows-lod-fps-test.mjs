import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import * as THREE from 'three';
import { SilShadow } from '../src/silshadow.js';
import { SHADOW_UNIFORMS, sd } from '../src/shadows.js';
import { SR71Visual } from '../src/sr71visual.js';
import { DA40Visual } from '../src/da40visual.js';
import { F27_CG, F27_GEAR, F27_FLAP_DEG } from '../src/f27.js';
globalThis.Image = class {};
globalThis.OffscreenCanvas = class { constructor(w,h){this.width=w;this.height=h;} getContext(){return {drawImage(){},getImageData(){return {data:new Uint8ClampedArray(64*64*4)};}};} };
const { Terrain } = await import('../src/terrain.js');
import { Geo } from '../src/geo.js';
import { createFpsLimiter, normalizeFpsLimit } from '../src/fps-limit.js';

const mainSrc = fs.readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
const htmlSrc = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const gfxStart = mainSrc.indexOf('const GFX = {');
const gfxEnd = mainSrc.indexOf('const LOW_REV_POST', gfxStart);
const GFX = vm.runInNewContext(mainSrc.slice(gfxStart, gfxEnd) + 'GFX');

// FableFlight shadow_world: 3x3 PCF and texel-scaled sun/normal bias.
assert.match(sd, /for \(int j = -1; j <= 1; j\+\+\)/);
assert.match(sd, /uShSun \* texel \* 0\.8/);
assert.ok(SHADOW_UNIFORMS.uShSun.value.isVector3);

// 1. Shadows on SR-71, DA40, F27 and all 3 performance modes
{
  const scene = new THREE.Scene();
  const a = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
  const b = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
  const sil = new SilShadow(scene, [a], { size: 256, r: 10, d: 30 });
  assert.equal((a.layers.mask & (1 << 4)) !== 0, true, 'initial caster on silhouette layer');
  sil.have = true;
  sil.setCasters([b]);
  assert.equal((a.layers.mask & (1 << 4)) !== 0, false, 'replaced caster removed from silhouette layer');
  assert.equal((b.layers.mask & (1 << 4)) !== 0, true, 'new caster added to silhouette layer');
  assert.equal(sil.have, false, 'setCasters invalidates cached shadow');

  const f27Src = fs.readFileSync(new URL('../src/f27visual.js', import.meta.url), 'utf8')
    .replace(/^import\s+.*$/gm, '').replace(/export\s+(?=const|function|class)/g, '').replaceAll('import.meta.env.BASE_URL', '"/"');
  const F27Visual = new Function('THREE', 'F27_CG', 'F27_GEAR', 'F27_FLAP_DEG', 'SilShadow',
    'GLTFLoader', 'DRACOLoader', 'GlassWater', 'createFokkerAdapter', 'lighting', 'batchF27Cockpit', 'prepareF27ViewCasters',
    f27Src + '; return F27Visual;')(THREE, F27_CG, F27_GEAR, F27_FLAP_DEG, SilShadow, class {}, class {}, class {}, () => ({}), {}, () => ({ sources: [], batches: [] }), () => {});
  for (const [name, Ctor] of [['SR71Visual', SR71Visual], ['DA40Visual', DA40Visual], ['F27Visual', F27Visual]]) {
    const s = new THREE.Scene();
    const v = new Ctor(s);
    assert.ok(v.sil instanceof SilShadow, `${name} creates SilShadow`);
    assert.equal(v.shadow, v.sil.mesh, `${name} wires shadow mesh`);
    assert.equal(typeof v.renderShadowMap, 'function', `${name} exposes renderShadowMap`);
  }

  assert.ok(GFX.eco.world[0] >= 1, 'Eco mode enables world shadows');
  assert.equal(GFX.vibrant.world[0], 2, 'Vibrant mode keeps 2 shadow cascades');
  assert.equal(GFX.max.world[0], 3, 'Max mode keeps 3 shadow cascades');
  console.log('PASS aircraft SilShadow wiring and shadows across Eco, Vibrant, and Max');
}

// 2. Max mode rendering unchanged; Eco & Vibrant keep near/downward detail sharp while coarsening far & peripheral terrain
{
  assert.deepEqual({ ...GFX.max.lod }, { farStart: 8000, aglScale: 3.5, farExp: 0.2, farMin: 0.55, periph: 0, offView: 0.6, hiZMaxDist: 0 });
  assert.equal(GFX.max.leaves, 460);
  assert.equal(GFX.max.detail, 3.0);
  assert.equal(GFX.max.scenery, 1.25);
  assert.equal(GFX.max.bldgScale, 1.35, 'Max building range remains separately controlled');
  assert.equal(GFX.max.treeScale, 1.5, 'Max extends distant trees with bounded tile geometry');
  assert.ok(GFX.eco.bldgScale < GFX.vibrant.bldgScale && GFX.vibrant.bldgScale < GFX.max.bldgScale);
  assert.ok(GFX.eco.treeScale < GFX.vibrant.treeScale && GFX.vibrant.treeScale < GFX.max.treeScale);

  const runSelection = (preset) => {
    const q = GFX[preset];
    const t = new Terrain(new THREE.Scene(), new Geo(47.4647, 8.5492), null);
    t.detail = q.detail; t.leafCap = q.leaves; t.renderRadius = q.renderRadius;
    t.lodFarStart = q.lod.farStart; t.lodAglScale = q.lod.aglScale; t.lodFarExp = q.lod.farExp;
    t.lodFarMin = q.lod.farMin; t.lodPeriph = q.lod.periph; t.lodOffView = q.lod.offView; t.hiZMaxDist = q.lod.hiZMaxDist;
    const cam = new THREE.PerspectiveCamera(58, 16 / 9, 0.5, 500000);
    // High zoomed-out look-down view (like user screenshot 1)
    cam.position.set(0, 650, 0);
    cam.lookAt(0, 0, -400);
    cam.updateMatrixWorld(true);
    t.update(new THREE.Vector3(0, 650, 0), 47.4647, 8.5492, cam);
    let nearMaxZ = 0, farCount = 0;
    for (const tile of t.tiles.values()) {
      if (tile.sel !== t.selStamp) continue;
      if (tile.d < 1200) nearMaxZ = Math.max(nearMaxZ, tile.z);
      if (tile.d > 3000) farCount++;
    }
    return { splits: t.stats.splits, want: t.stats.want, nearMaxZ, farCount };
  };

  const eco = runSelection('eco');
  const vib = runSelection('vibrant');
  const max = runSelection('max');
  assert.ok(eco.nearMaxZ >= 14, `Eco stays sharp directly below camera (nearMaxZ=${eco.nearMaxZ})`);
  assert.ok(vib.nearMaxZ >= 15, `Vibrant stays sharp directly below camera (nearMaxZ=${vib.nearMaxZ})`);
  assert.ok(eco.farCount < max.farCount, `Eco splits fewer distant tiles than Max (${eco.farCount} < ${max.farCount})`);
  assert.ok(vib.farCount < max.farCount, `Vibrant splits fewer distant tiles than Max (${vib.farCount} < ${max.farCount})`);
  assert.ok(eco.want < vib.want && vib.want < max.want, `leaf demand scales eco < vibrant < max (${eco.want} < ${vib.want} < ${max.want})`);
  console.log(`PASS focused LOD: eco=${eco.want} (far ${eco.farCount}), vibrant=${vib.want} (far ${vib.farCount}), max=${max.want} (far ${max.farCount})`);
}

// 3. FPS limiter defaults to Off and paces cleanly when enabled
{
  assert.equal(normalizeFpsLimit(undefined), 0);
  assert.equal(normalizeFpsLimit(0), 0);
  assert.equal(normalizeFpsLimit('off'), 0);
  assert.equal(normalizeFpsLimit(-10), 0);
  assert.equal(normalizeFpsLimit(60), 60);
  assert.equal(normalizeFpsLimit(5), 15);
  assert.equal(normalizeFpsLimit(999), 240);

  const lim = createFpsLimiter();
  // Default Off: every tick draws
  let offDraws = 0;
  for (let i = 0; i < 120; i++) if (lim.shouldDraw(i * (1000 / 120), 0)) offDraws++;
  assert.equal(offDraws, 120, 'FPS limit Off draws every frame');

  // 30 FPS on 60 Hz display -> ~30 frames in 1 second
  lim.reset();
  let c30 = 0;
  for (let i = 0; i < 60; i++) if (lim.shouldDraw(i * (1000 / 60), 30)) c30++;
  assert.ok(c30 >= 29 && c30 <= 31, `30 FPS cap on 60 Hz drew ${c30}`);

  // 60 FPS on 120 Hz display -> ~60 frames in 1 second
  lim.reset();
  let c60 = 0;
  for (let i = 0; i < 120; i++) if (lim.shouldDraw(i * (1000 / 120), 60)) c60++;
  assert.ok(c60 >= 59 && c60 <= 61, `60 FPS cap on 120 Hz drew ${c60}`);

  // Settings default and HTML control
  assert.match(mainSrc, /fpsLimit:\s*0/, 'settings.fpsLimit defaults to 0 (Off)');
  assert.match(htmlSrc, /id="fps-limit"[^>]*>.*data-v="0" class="on">Off</, 'Settings UI has FPS limit defaulting to Off');
  console.log('PASS FPS limiter defaults Off and paces target frame rates cleanly');
}
console.log('shadows-lod-fps-test OK');
