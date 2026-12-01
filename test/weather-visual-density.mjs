import assert from 'node:assert/strict';
import * as THREE from 'three';
import { makeCloudNoise } from '../src/cloud-noise.js';
import { VolumetricClouds } from '../src/vclouds.js';
import { cloudBodyDensity, visualWeather, rainExposure, rainDistanceFade } from '../src/weather-visuals.js';

assert.deepEqual(visualWeather(null, 0.4, 0.25), { cover: 0.4, precip: 0.25, visibility: 100000, storm: 0 });
assert.deepEqual(visualWeather({ cover: 9, precip: -5, visibility: NaN, storm: Infinity }), { cover: 1, precip: 0, visibility: 100000, storm: 0 });
assert.equal(visualWeather({ visibility: 2000 }).visibility, 2000, 'visibility stays in metres');
assert.equal(rainExposure({ shelter: 1 }), 0, 'roof eliminates precipitation');
assert.equal(rainExposure({ camAlt: 4000, cloudBase: 1800 }), 0, 'no rain above the deck');
assert.equal(rainExposure({ camAlt: 300, cloudBase: 1800 }), 1, 'rain reaches the ground');
assert.ok(rainExposure({ camAlt: 2200, cloudBase: 1800 }) > 0 && rainExposure({ camAlt: 2200, cloudBase: 1800 }) < 1);
for (const near of [1.2, 2.2]) {
  assert.equal(rainDistanceFade(near, 60, near), 0);
  assert.equal(rainDistanceFade(60 * 0.48, 60, near), 0, 'invisible before toroidal wrap');
  assert.ok(rainDistanceFade(near + 0.001, 60, near) < 0.000002, 'continuous exclusion boundary');
}
assert.ok(rainDistanceFade(16, 60, 1.2, 200) < rainDistanceFade(16, 60, 1.2, 100000));
for (let c = 0; c <= 100; c++) for (let h = -1; h <= 101; h++) {
  const d = cloudBodyDensity(0.8, h / 100, c / 100);
  assert.ok(Number.isFinite(d) && d >= 0 && d <= 1);
}
assert.equal(cloudBodyDensity(1, 0, 1), 0);
assert.equal(cloudBodyDensity(1, 1, 1), 0);
assert.ok(cloudBodyDensity(0.9, 0.58, 0.65) > 0.2, 'upper cumulus lobes survive instead of collapsing into a shallow band');
assert.ok(cloudBodyDensity(1, 0.00001, 1) < 0.000001, 'soft base boundary');

// Exercise the actual CPU immersion sampler on the same deterministic 64^3 noise as the GPU.
const vc = new VolumetricClouds({}); vc.setQuality({ steps: 24, lightSteps: 3 });
const noise = makeCloudNoise(); vc.tex = { shape: new THREE.Data3DTexture(noise.shape, 64, 64, 64), detail: new THREE.Data3DTexture(noise.detail, 32, 32, 32) };
let brokenHits = 0, overcastHits = 0, upperHits = 0;
for (let i = 0; i < 180; i++) {
  vc.march.uniforms.uOff.value.set((i * 7919) % 100000, (i * 1543) % 100000);
  if (vc.densityAt(2000, 0.55, 1800, 1) > 0.03) brokenHits++;
  if (vc.densityAt(2000, 1, 1800, 1) > 0.1) overcastHits++;
  if (vc.densityAt(2600, 0.7, 1800, 1) > 0.03) upperHits++;
  for (const cover of [0, 0.4, 0.8, 1]) for (const y of [1600, 1800, 2200, 3200, 3800]) {
    const d = vc.densityAt(y, cover, 1800, 1);
    assert.ok(Number.isFinite(d) && d >= 0 && d <= 1);
  }
  const before = vc.densityAt(2200, 0.85 - 1e-5, 1800, 1), after = vc.densityAt(2200, 0.85 + 1e-5, 1800, 1);
  assert.ok(Math.abs(after - before) < 0.002, 'no discontinuity at coverage regime boundary');
}
assert.ok(brokenHits > 0 && brokenHits < 160, `broken cover has both clouds and gaps (${brokenHits}/180)`);
assert.equal(overcastHits, 180, 'overcast closes all sampled blue-sky holes');
assert.ok(upperHits > 5, `upper lobes exist in world-space field (${upperHits}/180)`);
vc.dispose();
console.log('weather visual density / exposure / continuity OK', { brokenHits, overcastHits, upperHits });
