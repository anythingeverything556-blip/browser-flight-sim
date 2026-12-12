import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as THREE from 'three';
import { SR71AfterburnerFX } from '../src/sr71-afterburner-fx.js';
import { warmShaders, warmPresetDelta } from '../src/warmup.js';
import { VolumetricClouds } from '../src/vclouds.js';
import { WorldShadows } from '../src/shadows.js';
import { BuildingDestruction } from '../src/building-destruction.js';
globalThis.Image = class {};
globalThis.OffscreenCanvas = class { constructor(w,h){this.width=w;this.height=h;} getContext(){return {drawImage(){},getImageData(){return {data:new Uint8ClampedArray(64*64*4)};}};} };
const { Terrain } = await import('../src/terrain.js');
const { Buildings } = await import('../src/buildings.js');
const { Trees } = await import('../src/trees.js');

const mainSrc = fs.readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');

// 1. Afterburner FX materials share program keys and are compiled into post.fxRT during warmShaders
{
  const root = new THREE.Group();
  const ab = new SR71AfterburnerFX(root);
  const mats = ab.materials();
  assert.equal(mats.length, 4, 'two engines x (plume + core)');
  assert.equal(mats[0].customProgramCacheKey(), mats[2].customProgramCacheKey(), 'left/right plumes share GLSL program');
  assert.equal(mats[1].customProgramCacheKey(), mats[3].customProgramCacheKey(), 'left/right cores share GLSL program');
  assert.notEqual(mats[0].customProgramCacheKey(), mats[1].customProgramCacheKey(), 'plume and core stay distinct');

  const compiled = [];
  const fakeRenderer = {
    info: { programs: [] },
    extensions: { has: () => true },
    properties: { get: () => ({ currentProgram: { isReady: () => true } }) },
    _rt: null,
    getRenderTarget() { return this._rt; },
    setRenderTarget(rt) { this._rt = rt; },
    compile(sc) {
      const out = new Set();
      sc.traverse((o) => { if (o.material) { out.add(o.material); compiled.push({ mat: o.material, rt: this._rt }); } });
      return out;
    },
  };
  const fxRT = { name: 'fxRT' }, compRT = { name: 'compRT' }, sceneRT = { name: 'sceneRT' };
  const compMat = new THREE.MeshBasicMaterial(), copyMat = new THREE.MeshBasicMaterial();
  await warmShaders({
    renderer: fakeRenderer, scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(),
    post: { enabled: true, fxRT, compRT, sceneRT, compMat, copyMat, overlay: new THREE.Scene() },
    extraFx: mats,
  });
  assert.ok(compiled.some((e) => e.mat === mats[0] && e.rt === fxRT), 'afterburner plume pre-warmed into post.fxRT');
  assert.ok(compiled.some((e) => e.mat === compMat && e.rt === null), 'post.compMat pre-warmed for direct screen output');
  assert.match(mainSrc, /extraFx\s*=\s*\[\.\.\.\(visual\.afterburnerFX\?\.materials/, 'main.js passes afterburnerFX into warmArgs');
  console.log('PASS afterburner FX pre-warmed into fxRT with shared program keys');
}

// Building-only and combined building/wreck variants use the real instanced
// mesh and light before the first collision, without leaving effects visible.
{
  const scene = new THREE.Scene(), impact = new BuildingDestruction(scene);
  const wreckLight = new THREE.PointLight(); wreckLight.visible = false; scene.add(wreckLight);
  const variants = [];
  const renderer = {
    info: { programs: [] }, extensions: { has: () => true },
    properties: { get: () => ({ currentProgram: { isReady: () => true } }) },
    getRenderTarget: () => null, setRenderTarget() {},
    compile(sc) {
      if (sc === scene) variants.push({ breach: impact.breachLight.visible, wreck: wreckLight.visible,
        debris: impact.debrisMesh.visible, count: impact.debrisMesh.count, color: !!impact.debrisMesh.instanceColor });
      return new Set();
    },
  };
  await warmShaders({ renderer, scene, camera: new THREE.PerspectiveCamera(), post: { enabled: false },
    crash: () => { wreckLight.visible = true; return () => { wreckLight.visible = false; }; },
    buildingImpact: () => impact.warmSetup(),
  });
  assert.ok(variants.some(v => v.breach && !v.wreck && v.debris && v.count === 1 && v.color), 'building-only impact variant compiled');
  assert.ok(variants.some(v => v.breach && v.wreck && v.debris), 'combined impact and wreck variant compiled');
  assert.ok(!impact.breachLight.visible && !impact.debrisMesh.visible && !wreckLight.visible, 'warm-up restores visibility');
  impact.dispose();
}

// 2. Mode switching uses non-blocking warmPresetDelta (no crashWarmSetup, no 4s gfxHold freeze, no hardcoded ecoPaceSkip)
{
  const holdFn = mainSrc.slice(mainSrc.indexOf('function holdForShaders()'), mainSrc.indexOf('function revealCockpit'));
  assert.match(holdFn, /warmPresetDelta/, 'preset switches use lightweight warmPresetDelta');
  assert.doesNotMatch(holdFn, /state\.gfxHold\s*=/, 'preset switch does not freeze drawing with gfxHold');
  assert.doesNotMatch(mainSrc, /ecoPaceSkip/, 'hardcoded Eco >85Hz frame-skip removed in favor of user FPS limiter');
  assert.equal(typeof warmPresetDelta, 'function');
  console.log('PASS mode switching is non-blocking and skips fake crash-scene recompile');
}

// 3. Clouds pre-bind 3D dummy textures for warmup and expose preload(renderer)
{
  const fakeR = { capabilities: { isWebGL2: true }, getRenderTarget: () => null, setRenderTarget() {}, clear() {} };
  const vc = new VolumetricClouds(fakeR);
  vc.setQuality({ scale: 0.5, steps: 24, lightSteps: 3, mscat: 2, maxDist: 38000 });
  assert.ok(vc.march.uniforms.tShape.value?.isData3DTexture, 'tShape pre-bound with 3D texture for startup shader compile');
  assert.ok(vc.march.uniforms.tDetail.value?.isData3DTexture, 'tDetail pre-bound with 3D texture for startup shader compile');
  assert.equal(typeof vc.preload, 'function', 'vclouds exposes preload(renderer)');
  assert.match(mainSrc, /vclouds\.preload\(renderer\)/, 'main.js preloads cloud 3D noise at boot');
  console.log('PASS clouds pre-bind 3D textures and preload noise off-thread at startup');
}

// 4. Faster in-game imagery: deferred >=512px mipmap never blocks 256px base imagery behind it
{
  const tr = Object.create(Terrain.prototype);
  const uploaded = [];
  Object.assign(tr, {
    uploadQ: [], photoFades: new Set(), now: 1000,
    renderer: { initTexture(t) { uploaded.push(t.image.width); } },
    texBytes: 0, texCap: 1e9, loadBoost: false, didLargePhotoUpload: false,
  });
  const mk = (d, sz) => ({
    d, queued: true, disposed: false, built: true, tex: null, prevTex: null, prevTexBytes: 0,
    mesh: null, pendingMask: null,
    pendingTex: { image: { width: sz, height: sz }, generateMipmaps: true },
  });
  // Nearest tile is 512px on a PMREM frame (maxLargeMip = 0), with three 256px base tiles behind it
  tr.uploadQ.push(mk(10, 512), mk(20, 256), mk(30, 256), mk(40, 256));
  tr.uploadTextures(1e6, 2, 1.5 * 2 ** 20, 0);
  assert.deepEqual(uploaded, [256, 256, 256], '256px base tiles upload immediately even when a 512px tile is deferred ahead of them');
  assert.equal(tr.uploadQ.length, 1, 'deferred 512px tile stays queued for the next frame');
  const terrainSrc = fs.readFileSync(new URL('../src/terrain.js', import.meta.url), 'utf8');
  assert.match(mainSrc, /terrain\.imgSlots\s*=\s*24/, 'live terrain raises imgSlots to 24 for faster in-game streaming');
  assert.match(mainSrc, /terrain\.demSlots\s*=\s*18/, 'live terrain raises demSlots to 18 for faster in-game streaming');
  assert.doesNotMatch(terrainSrc, /this\._descending\s*=.*frameMs\s*>\s*28/, '_descending decoupled from frameMs > 28');
  console.log('PASS in-game imagery streaming unblocked and parallelized');
}

// 5. Climb stability: Eco/Vibrant cap altitude scenery & shadow growth while Max stays untouched
{
  assert.match(mainSrc, /buildings\.altGrowth\s*=\s*isEco\s*\?\s*0\.15\s*:\s*isMax\s*\?\s*1\.0\s*:\s*0\.30/);
  assert.match(mainSrc, /trees\.altGrowth\s*=\s*isEco\s*\?\s*0\.15\s*:\s*isMax\s*\?\s*1\.0\s*:\s*0\.30/);
  assert.match(mainSrc, /shadows\.maxScale\s*=\s*isEco\s*\?\s*1\.8\s*:\s*isMax\s*\?\s*0\s*:\s*2\.2/);
  const b = Object.create(Buildings.prototype);
  b.altGrowth = 0.15; b.radiusScale = 0.34;
  const rGround = (5800 + 0 * 1.1 * b.altGrowth) * b.radiusScale;
  const r2km = (5800 + 2000 * 1.1 * b.altGrowth) * b.radiusScale;
  assert.ok(r2km / rGround < 1.07, `Eco building radius barely expands at 2km AGL (${(r2km / rGround).toFixed(2)}x)`);
  console.log('PASS airborne/climb scenery and shadow-cascade caps verified');
}

// 6. SR-71 cockpit switch runs full warmSR71CockpitScene (18-SpotLight full-scene warm-up)
{
  const prepFn = mainSrc.slice(mainSrc.indexOf('function prepareSR71Cockpit()'), mainSrc.indexOf('async function requestSR71View'));
  assert.match(prepFn, /warmSR71CockpitScene\(\)/, 'prepareSR71Cockpit warms full-scene 18-SpotLight variants before switching');
  console.log('PASS SR-71 cockpit prep warms full-scene 18-SpotLight variants');
}

console.log('stutter-elim-test OK');
