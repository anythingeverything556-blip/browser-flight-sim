import assert from 'node:assert/strict';
import * as THREE from 'three';
import { advectClouds, CLOUD_FADE_GLSL, MIN_CLOUD_COVER } from '../src/cloudlayer.js';
import { VolumetricClouds } from '../src/vclouds.js';
import { Weather, WEATHER } from '../src/weather.js';
const oldWind = new THREE.Vector2(31, -16), newWind = [7, 4];
const ox = new THREE.Vector2(47000, -1200), coarse = ox.clone(), fine = ox.clone(), cv = oldWind.clone(), fv = oldWind.clone();
advectClouds(cv, coarse, ...newWind, 1);
for (let i = 0; i < 100; ++i) advectClouds(fv, fine, ...newWind, .01);
assert.ok(fine.distanceTo(coarse) < 1e-8 && fv.distanceTo(cv) < 1e-8, 'wind integration is frame-rate independent');
assert.ok(fine.distanceTo(ox) < oldWind.length(), 'preset changes gradually alter drift speed, never jump to a new field');
const vc = new VolumetricClouds(null);
vc.setQuality({ scale: 0.4, steps: 20, lightSteps: 3 });
assert.ok(vc.densityAt(1600, MIN_CLOUD_COVER * 1.1, 1400, 1001) >= 0, 'Low tier runs volumetric clouds cleanly');
assert.equal(vc.densityAt(1600, 0, 1400, 1001), 0, 'Zero coverage produces zero cloud density');
assert.ok(CLOUD_FADE_GLSL.includes('smoothstep'), 'cloud fade shader helper preserved');
const el = () => ({style: {}}), w = new Weather({getContext: () => ({})}, el(), el(), el());
w.set(WEATHER.storm, true);
w.set(WEATHER.clear);
assert.equal(w.rain, 1, 'applying Clear changes the target, not particles or opacity in the same frame');
assert.equal(w.stormV, 1);
let oldRain = w.rain;
for (let i = 0; i < 100; ++i) {
  w.update(0, 0, false, {transitionDt: .04});
  assert(w.rain < oldRain && w.stormV === w.rain, 'paused flight still renders the weather fade'); oldRain = w.rain;
}
assert.ok(w.rain < .002);
console.log('PASS world-space drift continuity, low-tier clear fade and paused weather transition');
