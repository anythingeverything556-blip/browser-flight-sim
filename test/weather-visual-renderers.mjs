import assert from 'node:assert/strict';
import * as THREE from 'three';
import fs from 'node:fs';
import { RainField, RAIN_WRAP } from '../src/rain3d.js';
import { VolumetricClouds } from '../src/vclouds.js';
import { CloudShadow } from '../src/cloudshadow.js';
import { CLOUD_BODY_GLSL, installAircraftFlash } from '../src/weather-visuals.js';
import { ATMOS_UNIFORMS } from '../src/atmos.js';
import { calibrateF27Paint } from '../src/f27materials.js';
import { calibrateSR71Paint } from '../src/sr71visual.js';

// Only named airframe paint gets the satin/gloss adjustment; maps and other
// surfaces retain their authored treatment and repeated installation is safe.
{
  const wing = new THREE.MeshStandardMaterial({ name: 'ext_T3_WingLeft', roughness: 1, metalness: 1 });
  const map = wing.roughnessMap = new THREE.Texture();
  assert.equal(calibrateF27Paint(wing), true); assert.equal(wing.roughness, 0.72);
  assert.equal(wing.roughnessMap, map); assert.equal(wing.metalness, 1);
  calibrateF27Paint(wing); assert.equal(wing.roughness, 0.72);
  const panel = new THREE.MeshStandardMaterial({ name: 'int_panel', roughness: 1 });
  assert.equal(calibrateF27Paint(panel), false); assert.equal(panel.roughness, 1);
  const skin = new THREE.MeshStandardMaterial({ name: 'SR-71_ext_01', roughness: 0.78, metalness: 0.12 });
  assert.equal(calibrateSR71Paint(skin), true); assert.equal(skin.roughness, 0.55); assert.equal(skin.metalness, 0.12);
  const tire = new THREE.MeshStandardMaterial({ name: 'SR-71_ext_01', roughness: 0.78 });
  tire.userData.sr71RearRubber = true; assert.equal(calibrateSR71Paint(tire), false); assert.equal(tire.roughness, 0.78);
  const decal = new THREE.MeshStandardMaterial({ name: 'SR-71_ext_decals', roughness: 0.8 });
  assert.equal(calibrateSR71Paint(decal), false); assert.equal(decal.roughness, 0.8);
}
// All airframe loaders share this hook, including multi-material and late parts.
{
  const root = new THREE.Group(), shared = new THREE.MeshStandardMaterial(), physical = new THREE.MeshPhysicalMaterial();
  const untouched = new THREE.MeshBasicMaterial();
  let called = 0;
  shared.onBeforeCompile = shader => { called++; shader.fragmentShader += '\n// previous customization'; };
  shared.customProgramCacheKey = () => 'existing-key';
  root.add(new THREE.Mesh(new THREE.BoxGeometry(), [shared, physical, untouched]));
  root.add(new THREE.Mesh(new THREE.BoxGeometry(), shared));
  assert.equal(installAircraftFlash(root, ATMOS_UNIFORMS), 2);
  assert.equal(installAircraftFlash(root, ATMOS_UNIFORMS), 0, 'shared or late materials are not wrapped twice');
  const shader = { uniforms: {}, fragmentShader: '#include <common>\n#include <lights_fragment_end>' };
  shared.onBeforeCompile(shader, null);
  assert.equal(called, 1);
  assert.equal(shader.uniforms.uFlashA, ATMOS_UNIFORMS.uFlashA);
  assert.match(shader.fragmentShader, /previous customization/);
  assert.match(shader.fragmentShader, /flashIllumination\(transpose\(mat3\(viewMatrix\)\)/);
  assert.match(shared.customProgramCacheKey(), /existing-key\|aircraft-flash-v1/);
  assert.ok(!untouched.customProgramCacheKey().includes('aircraft-flash'));
}
const camWorld = new THREE.Vector3(0, 300, 0), wind = new THREE.Vector2(10, 2);
{
  const srcDir = new URL('../src/', import.meta.url);
  for (const f of fs.readdirSync(srcDir).filter((n) => /\.(js|ts)$/.test(n) && n !== 'clouds.js')) {
    const body = fs.readFileSync(new URL(f, srcDir), 'utf8');
    assert.doesNotMatch(body, /['"]\.\/clouds\.js['"]/, `no active source imports legacy clouds.js (${f})`);
  }
}

const rain = new RainField(128), rain2 = new RainField(128);
assert.deepEqual(rain.mesh.geometry.getAttribute('iSeed').array, rain2.mesh.geometry.getAttribute('iSeed').array, 'reproducible world-space precipitation seeds');
const cv = { x: 40, y: 2, z: -10 }, rw = { x: 3, y: 0, z: 1 };
rain.update(0.016, cv, rw, 0.8, true, 1);
assert.equal(rain.mesh.visible, true); assert.equal(rain.uniforms.uNearCut.value, 2.2);
assert.ok(rain.off.toArray().every(x => x >= 0 && x < RAIN_WRAP));
const daylightTint = rain.uniforms.uTint.value.r;
rain.update(0.016, cv, rw, 0.8, false, 0);
assert.ok(rain.uniforms.uTint.value.r < daylightTint * 0.1, 'night rain does not glow at daytime brightness');
assert.equal(rain.uniforms.uNearCut.value, 1.2);
for (let i = 0; i < 80; i++) rain.update(0.1, cv, rw, 0.8, true, 0, { shelter: 1 });
assert.equal(rain.mesh.visible, false, 'fully sheltered field settles to zero');
rain.update(0, cv, rw, 0.8, false, 1, { visibility: 500 });
assert.equal(rain.mesh.visible, false, 'pause does not advance a fade');
for (let i = 0; i < 20; i++) rain.update(0.1, cv, rw, 0.8, false, 1, { visibility: 500 });
assert.equal(rain.uniforms.uFar.value, 12.5);
const overlay = new THREE.Scene(); rain.attach(overlay, true);
assert.equal(rain.uniforms.uSoft.value, 1, 'existing scene-depth shelter/occlusion remains enabled in post');

let draws = 0;
const renderer = { rt: null, getRenderTarget() { return this.rt; }, setRenderTarget(rt) { this.rt = rt; }, render() { draws++; }, state: { buffers: { depth: { getReversed: () => false } } } };
const vc = new VolumetricClouds(renderer); vc.setQuality({ scale: 0.25, steps: 24, lightSteps: 3 }); vc.setSize(100, 80);
vc.tex = { shape: new THREE.Texture(), detail: new THREE.Texture() }; vc.halfRate = true;
const cam = new THREE.PerspectiveCamera(55, 1.25, 0.05, 1e6); cam.updateMatrixWorld();
const options = { camera: cam, depthTexture: new THREE.Texture(), camAlt: 300, camXZ: new THREE.Vector2(), coverage: 0.4, base: 1800, time: 1, wind: new THREE.Vector2() };
vc.render(renderer, options); vc.render(renderer, options);
let count = vc.marches;
vc.render(renderer, options, { cover: 0.95, precip: 0.6, visibility: 2000, storm: 0.4 });
assert.equal(vc.marches, count + 1, 'weather change invalidates half-rate history');
assert.equal(vc.march.uniforms.uCover.value, 0.95);
assert.deepEqual(vc.march.uniforms.uWeather.value.toArray(), [0.6, 2000, 0.4, 1800]);
const storm = { cover: 0.95, precip: 0.6, visibility: 2000, storm: 0.4 };
for (const flash of [1, 0]) {
  const oldMarches = vc.marches;
  ATMOS_UNIFORMS.uWxFlash.value = flash;
  vc.render(renderer, options, storm);
  assert.equal(vc.marches, oldMarches + 1, 'new lightning state must reach the volumentric buffer immediately');
}
// A moving light span must refresh even when its brightness rounds to the same signature.
ATMOS_UNIFORMS.uFlashCount.value = 1;
vc.render(renderer, options, storm); count = vc.marches;
vc.render(renderer, options, storm); assert.equal(vc.marches, count + 1, 'active lightning disables half-rate reuse');
assert.equal(vc.up.uniforms.uTaaBlend.value, 0, 'strokes must not be diluted by temporal history');
assert.ok(vc.march.fragmentShader.includes('uFlashA[4]'));
assert.match(vc.march.fragmentShader, /Lsc \+= cloudLightning\(p\)/, 'light is evaluated at each volume-march sample');
assert.doesNotMatch(vc.march.fragmentShader, /S \/ tw \+ cloudLightning/, 'do not light only the mean depth');
assert.equal(vc.march.uniforms.uFlashA, ATMOS_UNIFORMS.uFlashA);
ATMOS_UNIFORMS.uFlashCount.value = 0;
count = vc.marches; vc.render(renderer, options, storm);
assert.equal(vc.marches, count + 1, 'the first unlit frame rerenders instead of reusing the flash');
assert.equal(vc.up.uniforms.uTaaBlend.value, 0, 'the first unlit frame cannot inherit the flash');
const shadow = new CloudShadow();
assert.ok(shadow.mat.fragmentShader.includes(CLOUD_BODY_GLSL));
assert.ok(vc.march.fragmentShader.includes(CLOUD_BODY_GLSL), 'volume and shadow share the exact density profile');
assert.equal(vc.steps, 24); assert.equal(vc.lightSteps, 3); assert.equal(vc.lowRT.width, 25);
assert.ok(vc.march.fragmentShader.includes('q += lightDir * ls'), 'moon uses the existing light march, not an added pass');
vc.dispose();
for (const r of [rain, rain2]) { r.mesh.geometry.dispose(); r.mesh.material.dispose(); }
for (const rt of [shadow.rt, shadow.rtOld]) rt.dispose(); shadow.mat.dispose(); shadow.quad.geometry.dispose();
console.log('weather visual renderer interfaces / fallback gates / rain / half-rate invalidation OK');
