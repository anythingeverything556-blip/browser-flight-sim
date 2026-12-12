import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as THREE from 'three';
import { celestialState, moonIllumination, moonFaceLight, SUN_RADIUS, solarDiscRadiance, makeStarCatalog, smoothWeather, nightAdaptation } from '../src/celestial-math.js';
import { skyRadiance, sunColor, skyAmbient, twilightRadiance, horizonAngle, aces, ATMOS_UNIFORMS, ATM_FRAG, MIE_BOOST } from '../src/atmos.js';
import { CELESTIAL_COMMON, CELESTIAL_FRAG, STAR_FRAGMENT } from '../src/celestial-shaders.js';
import { Environment } from '../src/sky.js';
const DEG = 180 / Math.PI;
const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} vs ${b}`);
const finite = a => assert.ok(a.every(Number.isFinite), `${a}`);
let checks = 0;
function test(name, fn) { fn(); checks++; console.log(`PASS ${name}`); }
test('seasonal solar noon, local midnight and equatorial equinox', () => {
  near(celestialState(40, 172, 12).elevation * DEG, 73.44, 0.3);
  near(celestialState(40, 355, 12).elevation * DEG, 26.56, 0.3);
  assert.ok(celestialState(40, 172, 0).elevation * DEG < -26);
  assert.ok(celestialState(0, 80, 12).elevation * DEG > 89);
  assert.ok(celestialState(80, 172, 0).elevation > 0, 'polar summer sun stays up');
  assert.ok(celestialState(80, 355, 12).elevation < 0, 'polar winter sun stays down');
});
test('lunar phase follows reference dates, not an always-antipodal construction', () => {
  assert.ok(celestialState(40, 3, 0).phase > 0.99, '2026 Jan 3 full moon');
  assert.ok(celestialState(40, 18, 12).phase < 0.02, '2026 Jan 18 new moon');
  assert.ok(celestialState(40, 10, 0).phase > 0.45 && celestialState(40, 10, 0).phase < 0.65);
  assert.ok(celestialState(40, 172, 0).moon[1] < 0, 'moon need not be above horizon at midnight');
  const a = celestialState(40, 3, 12).moon, b = celestialState(40, 4, 12).moon;
  const delta = Math.acos(a.reduce((s, c, i) => s + c * b[i], 0)) * DEG;
  assert.ok(delta > 8 && delta < 18, `daily lunar motion ${delta}`);
});
test('phase sign: opposite Sun illuminates visible face, conjunction does not', () => {
  near(moonIllumination([0, 0, -1], [0, 0, 1]), 1);
  near(moonFaceLight([0, 0, -1], [0, 0, 1]), 1);
  near(moonFaceLight([0, 0, 1], [0, 0, 1]), 0);
  near(moonIllumination([1, 0, 0], [0, 0, 1]), 0.5);
  assert.match(CELESTIAL_FRAG, /if \(mc > 0\.97/);
  assert.match(CELESTIAL_FRAG, /- md \* mz/);
  assert.match(CELESTIAL_FRAG, /skyHorizon/);
});
test('FableFlight sun and moon disc shaders use upstream phase and maria', () => {
  assert.match(CELESTIAL_FRAG, /smoothstep\(0\.999978, 0\.999990, c\)/);
  assert.match(CELESTIAL_FRAG, /600\.0 \* solarDisc/);
  assert.match(CELESTIAL_FRAG, /const float MR = 0\.0058/);
  assert.match(CELESTIAL_FRAG, /smoothstep\(-0\.02, 0\.1, dot\(nw, uAtmSun\)\)/);
  assert.match(CELESTIAL_FRAG, /ffMoonNoise/);
  assert.match(CELESTIAL_COMMON, /ffWfbm/);
});
test('finite orthonormal sky frames including poles, all seasons and heights', () => {
  for (const lat of [-90, -40, 0, 40, 90]) for (const day of [1, 80, 172, 266, 355, 366, 730]) for (const h of [0, 6, 12, 18, 23.999]) {
    const s = celestialState(lat, day, h, 20000);
    finite([...s.sun, ...s.moon, ...s.rotation, s.phase, s.moonRadius]);
    near(Math.hypot(...s.sun), 1); near(Math.hypot(...s.moon), 1);
    const m = new THREE.Matrix3().fromArray(s.rotation); near(m.determinant(), 1);
    assert.ok(s.phase >= 0 && s.phase <= 1);
    assert.ok(s.moonRadius * DEG > 0.23 && s.moonRadius * DEG < 0.30);
  }
});
test('real solar angular diameter, graded limb and bounded edge', () => {
  near(SUN_RADIUS * DEG * 2, 0.5332);
  assert.ok(solarDiscRadiance(0) > solarDiscRadiance(SUN_RADIUS * 0.8));
  assert.ok(solarDiscRadiance(SUN_RADIUS * 0.8) > solarDiscRadiance(SUN_RADIUS));
  near(solarDiscRadiance(SUN_RADIUS * 1.02), 0);
  for (let x = 0; x < 0.02; x += 0.00001) assert.ok(Number.isFinite(solarDiscRadiance(x)) && solarDiscRadiance(x) >= 0);
});
test('deterministic varied spherical stars with horizon/twilight/haze rejection', () => {
  const a = makeStarCatalog(), b = makeStarCatalog();
  assert.deepEqual(a, b); assert.notDeepEqual(a, makeStarCatalog(3200, 8));
  assert.ok(Math.min(...a.positions) < -0.99 && Math.max(...a.positions) > 0.99);
  assert.ok(Math.max(...a.brightness) > 0.95 && Math.min(...a.brightness) < 0.13);
  assert.ok(new Set(a.colors).size > 200);
  for (let i = 0; i < a.positions.length; i += 3) near(Math.hypot(...a.positions.subarray(i, i + 3)), 1);
  assert.match(STAR_FRAGMENT, /skyLum/); assert.match(STAR_FRAGMENT, /uAtm\.y/); assert.match(STAR_FRAGMENT, /haze/);
});
test('weather low-pass is bounded and frame-rate independent', () => {
  const clear = { cover: 0, precip: 0, visibility: 1, storm: 0 }, target = { cover: 1, precip: 0.8, visibility: 0.2, storm: 1 };
  const once = smoothWeather(clear, target, 1), half = smoothWeather(smoothWeather(clear, target, 0.5), target, 0.5);
  for (const k of Object.keys(clear)) near(once[k], half[k]);
  assert.ok(once.cover > 0.6 && once.cover < 0.8);
  assert.deepEqual(smoothWeather(clear, target, 0), clear);
  const extreme = smoothWeather(null, { cover: 9, precip: -2, visibility: 0, storm: 8 }, 1);
  assert.deepEqual(extreme, { cover: 1, precip: 0, visibility: 0.08, storm: 1 });
});
test('atmospheric finite nonnegative CPU colors from daylight through deep night', () => {
  for (const alt of [2, 3000, 15000, 60000, 90000]) for (const sun of [-50, -18, -12, -6, -1, 0, 4, 25, 80]) for (const mie of [MIE_BOOST, MIE_BOOST / 0.08]) {
    const sc = sunColor(alt, sun / DEG, mie), ac = skyAmbient(alt, sun / DEG, mie);
    finite(sc); finite(ac);
    for (const el of [horizonAngle(alt) + 0.01, 0.5, 1.5]) {
      const radiance = skyRadiance(alt, el, 0.2, sun / DEG, mie), color = aces(radiance, 12);
      finite(radiance); finite(color);
      assert.ok(radiance.every(c => c >= 0) && color.every(c => c >= 0 && c <= 1));
    }
  }
});
test('twilight tail is directional, decays by astronomical night, and night stays dark', () => {
  const warm = twilightRadiance(2, 0.03, 0, -6 / DEG), away = twilightRadiance(2, 0.03, Math.PI, -6 / DEG);
  assert.ok(warm[0] > away[0] * 3);
  assert.deepEqual(twilightRadiance(2, 0.03, 0, -18 / DEG), [0, 0, 0]);
  const night = aces(nightAdaptation(1, 0, 0).sky, 9.3);
  assert.ok(night[2] > night[0] && night[2] / night[0] < 1.6 && night.every(c => c > 0.003 && c < 0.01));
  assert.ok(sunColor(2, -18 / DEG, MIE_BOOST).every(c => c === 0));
});
test('twilight separates warm solar horizon, cool zenith and raised anti-solar belt', () => {
  const rad = -6 / DEG, alt = 2, hd = horizonAngle(alt);
  const sunward = twilightRadiance(alt, hd + 0.03, 0, rad);
  const anti = twilightRadiance(alt, hd + 0.03, Math.PI, rad);
  const belt = twilightRadiance(alt, hd + 0.105, Math.PI, rad);
  const zenith = twilightRadiance(alt, 1.4, 0, rad);
  assert.ok(sunward[0] / sunward[2] > 1, 'solar horizon is locally warm');
  assert.ok(zenith[2] / zenith[0] > 3, 'zenith remains blue');
  assert.ok(belt[0] > anti[0], 'anti-solar rose belt sits above the blue shadow');
  assert.ok(sunward[0] > anti[0] * 3, 'no uniform orange ring');
});
test('backwards compatible atmospheric API and four-argument update contract', () => {
  for (const k of ['uAtmLut', 'uAtm', 'uAtmSun', 'uAtmSunCol', 'uAtmAmb', 'uAtmRef', 'uAtmNight', 'uMoon']) assert.ok(k in ATMOS_UNIFORMS);
  for (const fn of ['atmSky', 'atmTone', 'atmAerial', 'atmLutUV']) assert.ok(ATM_FRAG.includes(fn));
  assert.equal(Environment.prototype.update.length, 5);
  const source = fs.readFileSync(new URL('../src/sky.js', import.meta.url), 'utf8');
  assert.ok(!source.includes('Math.random'));
  assert.match(source, /weather \|\| \{ cover: this\.overcast/);
});
test('real Environment update: clock rollover, darkness, legacy weather and reflection boundary', () => {
  const renderer = { compile() {}, getPixelRatio: () => 1, getRenderTarget: () => null, setRenderTarget() {}, render() {} };
  const env = new Environment(new THREE.Scene(), renderer);
  let reflected = 0;
  env.refreshEnv = () => { reflected++; }; // GPU work belongs to the matching-Chrome visual run
  env.day = 172; env.hour = 12; env.update(40, 500, 0, false);
  const dayHemi = env.hemi.color.r + env.hemi.color.g + env.hemi.color.b;
  assert.ok(env.sun.intensity > 3 && env.daylight > 0.99);
  assert.ok(renderer.toneMappingExposure <= 0.75, 'daylight keeps specular headroom');
  env.hour = 0; env.update(40, 500, 0, false);
  assert.equal(env.sun.intensity, 0); assert.ok(env.daylight < 0.03);
  assert.ok(env.hemi.color.r + env.hemi.color.g + env.hemi.color.b < dayHemi * 0.20);
  assert.ok(env.fogDay.toArray().every(c => c > 0.002 && c < 0.012));
  assert.ok(env.starMat.uniforms.uVisibility.value > 0.99);
  assert.ok(ATMOS_UNIFORMS.uAtmAmb.value.toArray().every(c => c > 0.002), 'night sky must also illuminate the opaque cloud path');
  assert.equal(env.starMat.transparent, false, 'stars render before ground, including reversed depth');
  assert.equal(env.envSky.material.defines.ATM_HDR, 1);
  assert.match(env.envSky.material.fragmentShader, /#ifndef ATM_HDR/);
  const cloud = new THREE.Texture(), cam = new THREE.Vector3(20, 500, 30), anchor = new THREE.Vector2(100, 200), drift = new THREE.Vector2(3, 4);
  env.setReflectionClouds({ shape: cloud, camera: cam, anchor, drift, cover: 0.8, base: 1800, top: 3600, time: 300 });
  const cloudU = env.envSky.material.uniforms;
  assert.equal(cloudU.uEnvCloudEnabled.value, 1);
  assert.equal(cloudU.tEnvCloud.value, cloud);
  assert.deepEqual(cloudU.uEnvCloudOff.value.toArray(), [117, 226]);
  assert.deepEqual(cloudU.uEnvCloud.value.toArray(), [0.8, 1800, 3600, 500]);
  assert.match(env.envSky.material.fragmentShader, /reflectionCloud\(d, L\)/);
  env.setReflectionClouds({});
  assert.equal(cloudU.uEnvCloudEnabled.value, 0); assert.equal(cloudU.tEnvCloud.value, null);
  env.hour = 23.999; env.update(40, 500, 8, true);
  assert.equal(env.day, 173); assert.ok(env.hour < 0.01);
  env._weather = null; env.visibility = 0.3; env.overcast = 1;
  env.update(40, 500, 0, false);
  near(ATMOS_UNIFORMS.uAtmWeather.value.x, 1); near(env._weather.visibility, 0.3);
  assert.ok(env.starMat.uniforms.uVisibility.value < 0.04);
  env._weather = null; env.update(40, 500, 0, false, { cover: 0.6, precip: 0.4, visibility: 0.8, storm: 0.5 });
  near(env._weather.cover, 0.6); near(env._weather.storm, 0.5);
  assert.ok(reflected > 0);
  finite(env.sun.color.toArray()); finite(env.hemi.color.toArray()); finite(env.fogDay.toArray());
  env.sky.geometry.dispose(); env.sky.material.dispose(); env.stars.geometry.dispose(); env.starMat.dispose();
  env.envSky.geometry.dispose(); env.envSky.material.dispose(); env.groundDome.geometry.dispose(); env.groundDome.material.dispose();
  env.lutRT.dispose(); env.lutMat.dispose();
});

test('mesopic scene calibration retains moon/cover contrast without global exposure', () => {
  const noMoon = nightAdaptation(1, 0, 0, 850), full = nightAdaptation(1, 0.26, 0, 850);
  const cloud = nightAdaptation(1, 0.26 * Math.exp(-2.8), 1, 850), day = nightAdaptation(0, 0, 0, 850);
  assert.ok(noMoon.hemi.every(c => c > 0.02 && c < 0.04));
  assert.ok(full.hemi.every((c, k) => c > noMoon.hemi[k] * 2));
  assert.ok(cloud.hemi.every((c, k) => c < noMoon.hemi[k]));
  assert.deepEqual(day.sky, [0, 0, 0]); assert.deepEqual(day.hemi, [0, 0, 0]);
  const high = nightAdaptation(1, 0, 0, 60000);
  assert.ok(high.sky[0] < noMoon.sky[0] * 0.2);
  assert.ok(noMoon.sky[2] / noMoon.sky[0] < 1.15, 'night is neutral, not blue daylight');
  assert.match(ATM_FRAG, /vec3 atmNightSurface/);
});

console.log(`${checks} celestial checks passed`);
