import assert from 'node:assert/strict';
import * as THREE from 'three';
import { VolumetricClouds } from '../src/vclouds.js';
import { CloudShadow } from '../src/cloudshadow.js';

const r = {
  rt: null,
  autoClear: true,
  getRenderTarget() { return this.rt; },
  setRenderTarget(t) { this.rt = t; },
  render() {},
  state: { buffers: { depth: { getReversed: () => false } } },
};

const vc = new VolumetricClouds(r);
vc.tex = { shape: new THREE.Texture(), detail: new THREE.Texture() };
vc.setQuality({ scale: 0.5, steps: 24, lightSteps: 4 });
vc.setSize(320, 180);
vc.setAnchor(new THREE.Vector2(123456.7, 234567.8), 17.42);

const cam = new THREE.PerspectiveCamera(55, 16 / 9, 0.05, 1.2e7);
cam.updateMatrixWorld();
cam.updateProjectionMatrix();

const renderAt = (x, z, time) => {
  vc.render(r, {
    camera: cam,
    depthTexture: new THREE.Texture(),
    camAlt: 1500,
    camXZ: new THREE.Vector2(x, z),
    coverage: 0.45,
    base: 1800,
    time,
    wind: new THREE.Vector2(10, 0),
    drift: new THREE.Vector2(100, -50),
  });
  const u = vc.march.uniforms;
  return {
    ox: u.uOff.value.x,
    oz: u.uOff.value.y,
    t0: u.uT0.value.toArray(),
    t1: u.uT1.value.toArray(),
    t2: u.uT2.value.toArray(),
    evo: u.uEvo.value,
  };
};

// 1. Floating-origin rebase continuity: shifting camera by (-shiftX, -shiftZ) and anchor by (+shiftX, +shiftZ)
// must keep world cloud coordinates and texture offsets exact, with TAA preserved.
const shiftX = 12450.5, shiftZ = -28900.25;
const before = renderAt(shiftX, shiftZ, 50);
vc.shiftAnchor(shiftX, shiftZ);
const after = renderAt(0, 0, 50);
assert.ok(Math.abs(after.ox - before.ox) < 1e-6, `ox jumped by ${after.ox - before.ox}m`);
assert.ok(Math.abs(after.oz - before.oz) < 1e-6, `oz jumped by ${after.oz - before.oz}m`);
for (let i = 0; i < 4; i++) {
  assert.ok(Math.abs(after.t0[i] - before.t0[i]) < 1e-6, `uT0[${i}] jumped`);
  assert.ok(Math.abs(after.t1[i] - before.t1[i]) < 1e-6, `uT1[${i}] jumped`);
  assert.ok(Math.abs(after.t2[i] - before.t2[i]) < 1e-6, `uT2[${i}] jumped`);
}
assert.ok(vc.up.uniforms.uTaaBlend.value > 0.5, 'TAA should remain valid across floating-origin rebase');

// 2. CloudShadow rebase continuity
const cs = new CloudShadow();
cs.setAnchor(new THREE.Vector2(123456.7, 234567.8), 17.42);
cs.hasMap = true;
cs.center.set(shiftX, shiftZ);
cs.old.valid = true;
cs.old.center.set(shiftX - 500, shiftZ + 300);
cs.shiftAnchor(shiftX, shiftZ);
assert.ok(Math.abs(cs.center.x) < 1e-6 && Math.abs(cs.center.y) < 1e-6, 'CloudShadow center did not follow rebase');
assert.ok(Math.abs(cs.old.center.x - -500) < 1e-6 && Math.abs(cs.old.center.y - 300) < 1e-6, 'CloudShadow old center did not follow rebase');

// 3. Evolution continuity across both 300s (EVO_SECONDS) and 30000s (100 * EVO_SECONDS) boundaries
const fracDist = (a, b) => {
  const d = Math.abs(((a - b) % 1 + 1.5) % 1 - 0.5);
  return d;
};
const mults = [0.6, 0.35, 1.15, 1.65, 0.12];
for (const boundary of [300 * (1 - 0.42), 300 * (100 - 17.42)]) {
  const eBefore = renderAt(0, 0, boundary - 0.01).evo;
  const eAfter = renderAt(0, 0, boundary + 0.01).evo;
  for (const m of mults) {
    const d = fracDist(eAfter * m, eBefore * m);
    assert.ok(d < 1e-3, `uEvo * ${m} jumped by ${d.toFixed(4)} across t=${boundary.toFixed(2)}s`);
  }
}

console.log('cloud-continuity-test ok');
