// Verifies Eco / Vibrant / Max performance modes, dynamic terrain/cloud render bubble around the aircraft,
// macOS Safari / Windows iGPU hardware profiling, half-res bloom, emptyTiles wiring, and zero-recompile cloud mode switches.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as THREE from 'three';
import { detectMachineProfile, firstRunGfx, normalizeGfxMode } from '../src/gpuclass.js';
import { limitRenderRatio } from '../src/renderer-size.js';
import { VolumetricClouds } from '../src/vclouds.js';
import { PostFX } from '../src/post.js';
import { Geo } from '../src/geo.js';
globalThis.Image = class {};
globalThis.OffscreenCanvas = class { constructor(w,h){this.width=w;this.height=h;} getContext(){return {drawImage(){},getImageData(){return {data:new Uint8ClampedArray(64*64*4)};}};} };
const { Terrain } = await import('../src/terrain.js');

// 1. Machine profiling: macOS Safari (undefined deviceMemory), Windows Intel UHD iGPU, Discrete RTX
const fakeGl = (renderer) => ({
  RENDERER: 1,
  getExtension: (n) => (n === 'WEBGL_debug_renderer_info' ? { UNMASKED_RENDERER_WEBGL: 2 } : null),
  getParameter: (p) => (p === 2 ? renderer : renderer),
});
const macSafari = detectMachineProfile(fakeGl('Apple GPU'), { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15' });
assert.equal(macSafari.isMac, true);
assert.equal(macSafari.isSafari, true);
assert.equal(macSafari.unknownMemory, true);
assert.equal(macSafari.isLean, true);
assert.equal(firstRunGfx(macSafari.gpuName, macSafari), 'vibrant');

const winUhd = detectMachineProfile(fakeGl('ANGLE (Intel, Intel(R) UHD Graphics 620 Direct3D11)'), { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0', deviceMemory: 8 });
assert.equal(winUhd.isWinIGPU, true);
assert.equal(winUhd.isLean, true);
assert.equal(firstRunGfx(winUhd.gpuName, winUhd), 'eco');

const winXe = detectMachineProfile(fakeGl('ANGLE (Intel, Intel(R) Iris(R) Xe Graphics Direct3D11)'), { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0', deviceMemory: 16 });
assert.equal(winXe.isWinIGPU, true);
assert.equal(firstRunGfx(winXe.gpuName, winXe), 'vibrant');

const winRtx = detectMachineProfile(fakeGl('ANGLE (NVIDIA, NVIDIA GeForce RTX 4070 Direct3D11)'), { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0', deviceMemory: 8 });
assert.equal(winRtx.isWinIGPU, false);
assert.equal(winRtx.isLean, false);
assert.equal(firstRunGfx(winRtx.gpuName, winRtx), 'max');

assert.equal(normalizeGfxMode('low'), 'eco');
assert.equal(normalizeGfxMode('high'), 'vibrant');
assert.equal(normalizeGfxMode('ultra'), 'max');
console.log('PASS machine profiling & Eco/Vibrant/Max auto-selection');

// 2. Windows iGPU 4K pixel cap (allowSubNative) prevents 8.3 MP stalls
const ratio4k = limitRenderRatio(2, 3840, 2160, 2, 8, { maxPixels: 2_400_000, allowSubNative: true });
assert.ok(ratio4k < 1, '4K iGPU/Eco caps below native 2x');
assert.ok(3840 * ratio4k * 2160 * ratio4k <= 2_450_000, 'bounded within 2.4 MP cap');
console.log('PASS sub-native pixel cap protects 4K iGPU displays');

// 3. Cloud march compiles once and never recompiles across Eco / Vibrant / Max switches
const stubR = { rt: null, getRenderTarget() { return this.rt; }, setRenderTarget(t) { this.rt = t; }, render() {}, state: { buffers: { depth: { getReversed: () => true } } } };
const vc = new VolumetricClouds(stubR);
vc.setQuality({ scale: 0.4, steps: 24, lightSteps: 3, mscat: 2, maxDist: 38000 });
const mat0 = vc.march;
vc.setQuality({ scale: 0.55, steps: 36, lightSteps: 4, mscat: 3, maxDist: 55000 });
assert.equal(vc.march, mat0, 'Vibrant switch reuses compiled cloud material');
vc.setQuality({ scale: 0.75, steps: 56, lightSteps: 6, mscat: 4, maxDist: 75000 });
assert.equal(vc.march, mat0, 'Max switch reuses compiled cloud material');
assert.equal(vc.maxDist, 75000);
assert.match(vc.march.fragmentShader, /lastOd/);
assert.match(vc.march.fragmentShader, /uMaxDist/);
vc.dispose();
console.log('PASS zero-recompile cloud mode switching, lastOd reuse, and dynamic uMaxDist');

// 4. PostFX half-res bloom, 1x1 outRT, RGBA8 bandwidth mode, and emptyTiles parameter fix
const post = new PostFX({ capabilities: { maxSamples: 4 } });
post.configure({ enabled: true, msaa: 0, ao: 0.75, aoSamples: 8, bloom: 0.2, smaa: true });
post.setSize(1920, 1080, 1920, 1080, 1);
assert.equal(post.outRT.width, 1, 'dead outRT kept at 1x1');
assert.equal(post.bloom.renderTargetBright.width, 480, 'bloom bright target runs at half resolution (960/2=480)');
assert.equal(post.bloom.renderTargetBright.height, 270);
post.setBandwidthMode(true);
assert.equal(post.compRT.texture.type, 1009, 'Eco/iGPU uses RGBA8 compRT');
const postSrc = fs.readFileSync(new URL('../src/post.js', import.meta.url), 'utf8');
assert.doesNotMatch(postSrc, /skipEmptyTiles/, 'skipEmptyTiles typo removed');
assert.match(postSrc, /emptyTiles:s*cockpit || this.emptyCloudTiles/);
console.log('PASS PostFX half-res bloom, 1x1 outRT, RGBA8 mode, and emptyTiles wiring');

// 5. Terrain dynamic render bubble culls distant tiles beyond renderRadius * 2.2
const terrain = new Terrain(new THREE.Scene(), new Geo(47.46, 8.55));
terrain.renderRadius = 22000;
terrain.cam.agl = 500;
const cam = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 1e6);
cam.position.set(0, 500, 0);
cam.lookAt(0, 500, -10000);
cam.updateMatrixWorld(true);
const mkMesh = (zDist) => {
  const g = new THREE.BufferGeometry();
  g.boundingBox = new THREE.Box3(new THREE.Vector3(-500, -10, -500), new THREE.Vector3(500, 10, 500));
  const m = new THREE.Mesh(g, terrain.material);
  m.position.set(0, 0, -zDist);
  m.visible = true;
  terrain.group.add(m);
  return m;
};
const nearM = mkMesh(5000);
const farM = mkMesh(90000);
terrain.cullRenderMeshes(cam);
assert.equal(nearM.visible, true, 'tile inside bubble stays visible');
assert.equal(farM.visible, false, 'tile outside 2.2x bubble is dynamically culled');
terrain.restoreRenderMeshes();
assert.equal(farM.visible, true, 'restoreRenderMeshes restores visibility cleanly');
console.log('PASS dynamic terrain render bubble culls far meshes and keeps local area visible');
console.log('perf-modes-bubble-test OK');
