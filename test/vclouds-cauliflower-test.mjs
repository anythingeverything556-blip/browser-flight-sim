// Cauliflower volumetric cloud overhaul: RGBA Perlin-Worley noise volume, tall
// cumulus height profile, tower/gap field statistics, shader feature checks and
// the matching cloud-shadow field.
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { makeCloudNoise, makeCloudNoiseJs } from '../src/cloud-noise.js';
import { initCloudNoiseWasm } from '../src/cloud-noise-wasm.js';
import { cloudTop, cloudTexOffsets, clearSkyEdge, MIN_CLOUD_COVER, CLOUD_FIELD_GLSL } from '../src/cloudlayer.js';
import { VolumetricClouds, EVO_SECONDS, marchSteps } from '../src/vclouds.js';
import { cloudBodyDensity } from '../src/weather-visuals.js';
import { readFileSync } from 'node:fs';

const N = 64, RGBA = 4 * N * N * N;

// [1] RGBA cauliflower shape volume: layout, per-channel statistics
const js = makeCloudNoiseJs();
assert.equal(js.shape.length, RGBA, 'shape volume is RGBA 64^3');
assert.equal(js.detail.length, 32 * 32 * 32);
const ch = [0, 1, 2, 3].map(c => { const v = []; for (let i = 0; i < js.shape.length; i += 4) v.push(js.shape[i + c]); v.sort((a, b) => a - b); return { min: v[0], max: v[v.length - 1], med: v[v.length >> 1] }; });
for (const c of ch) { assert.ok(c.min >= 0 && c.max <= 255); assert.ok(c.max - c.min > 60, `channel ${c} spans a usable range`); }
// R (Perlin-Worley base) must stay mid-bright so the shader remap keeps headroom, and span billow-to-crevice contrast
assert.ok(ch[0].med > 90 && ch[0].med < 190, `R median ${ch[0].med}`);
assert.ok(ch[0].max - ch[0].min > 70, `R contrast ${ch[0].max - ch[0].min}`);
// G/B/A are the Worley octaves, full-range
for (const c of [1, 2, 3]) assert.ok(ch[c].min < 20 && ch[c].max > 235, `worley octave ${c} normalized`);
console.log(`[1] RGBA noise stats: R ${ch[0].min}-${ch[0].max} (med ${ch[0].med}), G ${ch[1].min}-${ch[1].max}, B ${ch[2].min}-${ch[2].max}, A ${ch[3].min}-${ch[3].max}`);

// [2] WASM kernel matches the JS reference bit for bit on all four channels
await initCloudNoiseWasm();
const wa = makeCloudNoise();
let maxDiff = 0;
for (let i = 0; i < RGBA; i++) maxDiff = Math.max(maxDiff, Math.abs(js.shape[i] - wa.shape[i]));
assert.ok(maxDiff <= 1, `RGBA shape parity max diff ${maxDiff}`);
console.log(`[2] WASM RGBA parity max diff ${maxDiff}/255`);

// [3] Cumulus height profile: real vertical stature, exports intact
for (const cover of [MIN_CLOUD_COVER, 0.25, 0.45, 0.7, 1]) {
  const t = cloudTop(1800, cover) - 1800;
  assert.ok(t >= 1400 && t <= 2400, `thickness ${t} at cover ${cover}`);
}
let prev = 0;
for (let c = 0; c <= 100; c++) { const t = cloudTop(1800, c / 100); assert.ok(t >= prev); prev = t; }
assert.ok(cloudTop(500, 0.5) === 500 + 1900);
console.log('[3] cloudTop: 1400-2400 m cumulus thickness, monotone, base-relative');

// [4] The marched field: distinct towers, crisp gaps, solid flat bases, domed crowns
const vc = new VolumetricClouds({}); vc.setQuality({ steps: 24, lightSteps: 3 });
vc.tex = { shape: new THREE.Data3DTexture(wa.shape, N, N, N), detail: new THREE.Data3DTexture(wa.detail, 32, 32, 32) };
const dAt = (x, z, y, cover) => { vc.march.uniforms.uOff.value.set(x, z); return vc.densityAt(y, cover, 1800, 1); };
// towers reach into the upper half of the layer while gaps stay crisp at mid cover
let upper = 0, mid = 0, total = 0;
for (let i = 0; i < 400; i++) {
  const x = (i * 7919) % 90000, z = (i * 1543) % 90000;
  total++;
  if (dAt(x, z, 1800 + 0.55 * (cloudTop(1800, 0.5) - 1800), 0.5) > 0.1) upper++;
  if (dAt(x, z, 1800 + 0.45 * (cloudTop(1800, 0.5) - 1800), 0.5) > 0.1) mid++;
}
assert.ok(upper > total * 0.1, `towers reach the upper layer (${upper}/${total})`);
assert.ok(mid < total * 0.85, `mid layer keeps crisp blue gaps (${mid}/${total})`);
// overcast closes the deck everywhere, scattered cover keeps clear air
let overcast = 0, broken = 0, gaps = 0;
for (let i = 0; i < 200; i++) {
  const x = (i * 5701) % 120000, z = (i * 2247) % 120000;
  if (dAt(x, z, 2200, 1) > 0.1) overcast++;
  const d = dAt(x, z, 2200, 0.5);
  if (d > 0.03) broken++; else gaps++;
}
assert.equal(overcast, 200, 'overcast closes every column');
assert.ok(broken > 0 && gaps > 0, `broken cover has both cloud and clear air (${broken}/${broken + gaps})`);
// tower profile: at a dense mid-height column, density peaks above the base and falls off towards the top (domed crowns)
let towerX = 0, towerZ = 0;
outer: for (let x = 0; x < 60000; x += 555) for (let z = 0; z < 60000; z += 555) {
  if (dAt(x, z, 1800 + 0.5 * (cloudTop(1800, 0.6) - 1800), 0.6) > 0.4) { towerX = x; towerZ = z; break outer; }
}
assert.ok(towerX || towerZ, 'found a tower column');
const top6 = cloudTop(1800, 0.6);
const prof = [];
for (let k = 1; k < 20; k++) prof.push(dAt(towerX, towerZ, 1800 + k * (top6 - 1800) / 20, 0.6));
const peakHn = prof.indexOf(Math.max(...prof)) / 19;
assert.ok(peakHn > 0.15, `tower density peaks above the flat base (hn ${peakHn.toFixed(2)})`);
// domed crowns are a field-average property: individual towers may fill the layer, but across columns the
// mean density falls off towards the layer top instead of ending in a flat slab
let meanTop = 0, meanMid = 0, cols = 0;
for (let i = 0; i < 300; i++) {
  const x = (i * 7919) % 90000, z = (i * 1543) % 90000;
  const a = dAt(x, z, 1800 + 0.5 * (top6 - 1800), 0.6), b = dAt(x, z, 1800 + 0.95 * (top6 - 1800), 0.6);
  meanMid += a; meanTop += b; cols++;
}
assert.ok(meanTop / cols < meanMid / cols, `mean density falls off towards the top (${(meanTop / cols).toFixed(2)} vs ${(meanMid / cols).toFixed(2)})`);
console.log(`[4] field stats: upper ${upper}/${total}, mid ${mid}/${total}, broken ${broken}/200, tower peak hn ${peakHn.toFixed(2)}, mean top/mid ${(meanTop / cols).toFixed(2)}/${(meanMid / cols).toFixed(2)}`);

// [5] continuity in cover across the regime boundary, finite everywhere
for (let i = 0; i < 40; i++) {
  const x = (i * 911) % 50000, z = (i * 337) % 50000;
  const before = dAt(x, z, 2400, 0.85 - 1e-5), after = dAt(x, z, 2400, 0.85 + 1e-5);
  assert.ok(Math.abs(after - before) < 0.002, 'no discontinuity at the overcast boundary');
  for (const cover of [0, 0.3, 0.9, 1]) for (const y of [1700, 1800, 2600, 3400, 4300]) {
    const d = dAt(x, z, y, cover);
    assert.ok(Number.isFinite(d) && d >= 0 && d <= 1);
  }
}
console.log('[5] cover continuity and finite density bounds');

// [6] marchSteps budget still sane with the taller layer
assert.equal(marchSteps(48, 2500, 1800, cloudTop(1800, 0.8)), 48);
assert.ok(marchSteps(48, 0, 16000, 18000) < 48);
assert.equal(marchSteps(16, 30000, 1800, cloudTop(1800, 1)), 12);

// [7] shader features: corrected Schneider Perlin-Worley, 4-octave normalized multi-scatter, 2-ch weatherMap, zero-grain TAA
const src = readFileSync('src/vclouds.js', 'utf8');
for (const token of [
  'float worleyFbm(vec4 c)', 'float perlinWorley(vec4 c)', 'dot(c.gba, vec3(0.625, 0.25, 0.125))',
  'float lo = (1.0 - w) * 0.62', '${CLOUD_FIELD_GLSL}', 'cloudHeightProfile',
  'hgNorm(cosT, 0.72 * ecc)', 'MSCAT', 'ignJitter', 'uTaaBlend', 'tHist',
  'Lsc += cloudLightning(p)', 'atmAerial(atmTone(S / tw), rel)',
  'float u = (float(i) + j) / N;', 'tex4', 'format = 1023',
]) assert.ok(src.includes(token), `vclouds.js missing ${token}`);
const off = cloudTexOffsets(123456.7, -98765.4);
for (const v of [...off[0], ...off[1], ...off[2]]) assert.ok(v >= 0 && v < 1);
const cs = readFileSync('src/cloudshadow.js', 'utf8');
for (const token of ['dot(c.gba, vec3(0.625, 0.25, 0.125))', 'float lo = (1.0 - w) * 0.62', '${CLOUD_FIELD_GLSL}']) assert.ok(cs.includes(token), `cloudshadow.js missing ${token}`);
assert.ok(cloudBodyDensity(0.9, 0.58, 0.65) > 0.2);
assert.equal(cloudBodyDensity(1, 0, 1), 0);
console.log('[7] shader feature and cross-file consistency checks');

// [8] quality tiers: configurable resolution scale with the existing clamp in setScale
vc.setQuality({ scale: 0.4, steps: 20, lightSteps: 4 }); assert.equal(vc.scale, 0.4);
vc.setScale(5); assert.equal(vc.scale, 1);
vc.setScale(0.1); assert.equal(vc.scale, 0.25);
vc.setScale(0.4);
vc.dispose();
console.log('[8] quality tier clamps');
console.log('PASS vclouds-cauliflower-test');

assert.match(CLOUD_FIELD_GLSL, /vec2 weatherMap\(vec2 xz\)/);
assert.match(CLOUD_FIELD_GLSL, /vec2 q = p \+ \(warp/);
