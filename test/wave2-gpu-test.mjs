// Wave-2 GPU / shader performance optimizations:
//   [1] baked tileable 256x256 RG8 weather LUT (one texture fetch per raymarch step, not six vn2 hashes)
//   [2] 2x2 Bayer checkerboard half-rate cloud marching with clean full-march fallback
//   [3] inline 5-pass Dual-Kawase bloom (UnrealBloomPass dropped from the bundle) + unconditional AO tile mask + mediump colour temps
//   [4] half-res cockpit occlusion mask with conservative two-texel (5x5) erosion
//   [5] cascade-0 shadow cadence relaxed above ~130 m AGL
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as THREE from 'three';
import { VolumetricClouds, EVO_SECONDS, marchSteps, setTexOffsets } from '../src/vclouds.js';
import { PostFX } from '../src/post.js';
import { CockpitOcclusion, OCC_UNIFORMS } from '../src/occlusion.js';
import { WorldShadows } from '../src/shadows.js';

globalThis.Image = class {}; // SMAAPass construction under Node (no DOM)

let fails = 0;
const check = (name, fn) => { try { fn(); console.log('PASS ', name); } catch (e) { fails++; console.log('FAIL ', name, '-', e.message); } };
const stubRenderer = { rt: null, getRenderTarget() { return this.rt; }, setRenderTarget(t) { this.rt = t; }, render() {}, state: { buffers: { depth: { getReversed: () => false } } } };

// [1]-[2] vclouds shader kept at authored procedural weather + half-rate TAA (no LUT/Bayer regression)

// [3] PostFX: Dual-Kawase bloom, unconditional AO mask, mediump ------------
{
  const post = new PostFX({ capabilities: { maxSamples: 4 } });
  post.configure({ enabled: true, msaa: 0, ao: 0.75, aoSamples: 8, bloom: 0.2, smaa: true });
  post.setSize(1920, 1080, 1920, 1080, 1);
  assert.equal(post.bloom.strength, 0.2, 'bloom.strength survives configure');
  assert.equal(post.bloom.renderTargetBright.width, 480, 'prefilter bloom target runs at 1/4 of the screen (960/2=480)');
  assert.equal(post.bloom.renderTargetBright.height, 270);
  assert.equal(post.bloom.renderTargetBright.texture.type, 1016, 'bloom chain is HDR half-float');
  const postSrc = fs.readFileSync(new URL('../src/post.js', import.meta.url), 'utf8');
  assert.doesNotMatch(postSrc, /UnrealBloomPass/, 'UnrealBloomPass dropped from post.js (bundle)');
  assert.match(postSrc, /Dual-Kawase/);
  assert.match(postSrc, /uKnee/, 'prefilter keeps the soft knee');
  assert.match(postSrc, /BLOOM_DOWN_FS/, 'dual-kawase downsample pass');
  assert.match(postSrc, /BLOOM_UP_FS/, 'dual-kawase upsample pass');
  assert.match(postSrc, /const aoMask = a;/, 'AO tile mask runs whenever AO is enabled');
  assert.doesNotMatch(postSrc, /aoMask = a && /, 'no supersampling gate left on the AO mask');
  assert.match(postSrc, /mediump vec3 col/, 'mediump colour temporary in the composite');
  assert.match(postSrc, /uniform highp sampler2D tDepth/, 'depth stays highp');
  // the bloom chain sizes itself from the half-res budget and disposes cleanly
  post.bloom.setSize(640, 360);
  assert.equal(post.bloom.renderTargetBright.width, 320);
  post.bloom.setSize(960, 540);
  assert.equal(post.bloom.renderTargetBright.width, 480);
  console.log('[3] bloom chain 480x270 prefilter / 240x135 / 120x68 with strength 0.2');
}

// [4] half-res cockpit occlusion with two-texel erosion ---------------------
{
  const occ = new CockpitOcclusion();
  assert.equal(occ.scale, 0.5, 'constructor default scale is 0.5');
  const occExplicit = new CockpitOcclusion(1);
  assert.equal(occExplicit.scale, 1, 'explicit scale parameter is preserved');
  const run = (inst) => {
    const root = new THREE.Group(), panel = new THREE.Mesh(), scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera();
    scene.add(root); root.add(panel);
    inst.count = 1; inst.supported = () => true;
    let rt = null;
    const erodeRenders = [];
    const renderer = {
      info: { render: { calls: 0, triangles: 0 } }, shadowMap: { needsUpdate: false }, autoClear: true,
      getDrawingBufferSize: (size) => size.set(16, 12), getRenderTarget: () => rt, setRenderTarget: (t) => { rt = t; },
      getClearAlpha: () => 1, getClearColor: (c) => c.setHex(0), setClearColor() {}, clear() {},
      render(source) { if (source && source.isMesh) erodeRenders.push(rt); },
    };
    assert.equal(inst.render(renderer, scene, camera), true);
    return { erodeRenders, w: inst.stats.w, h: inst.stats.h };
  };
  const a = run(occ);
  assert.equal(a.w, 8, 'mask is half the 16-wide drawing buffer');
  assert.equal(a.h, 6, 'mask is half the 12-high drawing buffer');
  assert.equal(a.erodeRenders.length, 2, 'erosion is a two-pass 5x5 (two chained 3x3 maximums)');
  assert.equal(OCC_UNIFORMS.tOcc.value, occ.rt.texture, 'the published mask is the twice-eroded result');
  const b = run(occExplicit);
  assert.equal(b.w, 8);
  assert.equal(b.h, 6);
  assert.equal(b.erodeRenders.length, 2, 'explicit scale 1 is clamped to the same half-res ceiling');
  console.log('[4] occlusion mask 8x6 for a 16x12 buffer, two erosion passes published');
}

// [5] cascade-0 shadow cadence above ~130 m AGL ----------------------------
{
  const shadowRenderer = { getRenderTarget() { return null; }, setRenderTarget() {}, clear() {} };
  const sh = new WorldShadows([], shadowRenderer);
  sh.configure(1, 1024, [600]);
  sh.every = 1;
  sh.fresh[0] = true; sh.R[0] = 1200; sh.size = 1024;
  const cam = new THREE.Vector3(), sun = new THREE.Vector3(0, 1, 0), fwd = new THREE.Vector3(0, 0, -1);
  sh.sunAt[0].copy(sun); sh.fwdAt[0].copy(fwd); sh.fovAt[0] = 55; sh.lastFrame[0] = 10;
  const at = (agl, frame) => { sh.frame = frame; return sh.needsRefresh(0, cam, sun, 0, agl, fwd, 55); };
  check('cruise AGL: cascade 0 no longer redraws every 2 frames', () => {
    assert.equal(at(200, 12), false, 'age 2 at 200 m AGL is served from cache');
    assert.equal(at(5000, 12), false, 'age 2 at 5 km AGL is served from cache');
  });
  check('cruise AGL: the relaxed 24-frame age still redraws', () => {
    assert.equal(at(200, 34), true, 'age 24 at 200 m AGL redraws');
  });
  check('near the ground the cadence is unchanged', () => {
    assert.equal(at(100, 12), true, 'age 2 at 100 m AGL redraws (contact-shadow band)');
    assert.equal(at(30, 11), true, 'age 1 below 45 m redraws every frame');
    assert.equal(at(14, 11), true, 'runway shadow stays current');
  });
  check('edge proximity, sun and view changes still refresh immediately at cruise', () => {
    sh.frame = 12;
    assert.equal(sh.needsRefresh(0, new THREE.Vector3(200, 0, 0), sun, 0, 200, fwd, 55), true, 'camera near the cascade edge');
    assert.equal(sh.needsRefresh(0, cam, sun, 7, 200, fwd, 55), false, 'unchanged casters inside the rate-limit stay cached');
    sh.frame = 18;
    assert.equal(sh.needsRefresh(0, cam, sun, 7, 200, fwd, 55), true, 'changed casters refresh after the rate limit');
    assert.equal(sh.needsRefresh(0, cam, sun, 7, 200, new THREE.Vector3(1, 0, 0), 55), true, 'a head turn refreshes');
  });
  check('budgeted cadence (every > 1) is untouched', () => {
    sh.every = 3; sh.lastFrame[0] = 0; sh.frame = 2;
    assert.equal(sh.needsRefresh(0, cam, sun, 0, 200, fwd, 55), false);
    sh.frame = 3;
    assert.equal(sh.needsRefresh(0, cam, sun, 0, 200, fwd, 55), true, 'age >= k redraws under a shadow budget');
  });
}

if (fails) { console.log(`${fails} failed`); process.exit(1); }
console.log('wave2-gpu-test OK');
