import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { BuildingCollider, buildingBoxes } from '../src/buildcollide.js';
import { BuildingDestruction } from '../src/building-destruction.js';
import { loadAircraftVisual } from '../src/aircraft-visual.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

// 1. Pillar 1: Boot chunk retry, cloud-populated PMREM, unified aerial perspective, AgX + FidelityFX RCAS
const boot = read('src/boot.js');
assert.match(boot, /vite:preloadError/, 'boot registers vite:preloadError recovery');
assert.match(boot, /retryDynamic/, 'boot retries dynamic imports with exponential backoff');
assert.match(boot, /sessionStorage\.getItem\(CHUNK_RELOAD_KEY\)/, 'boot guards clean reload via sessionStorage');

// The cloud-dome PMREM, AgX tone curve, Mie aerial mist and their AgX renderer were reverted on
// 2026-12-10 after the owner rejected the look (cyan wash, striped clouds); ACES stays.
const sky = read('src/sky.js');
assert.match(sky, /#ifndef ATM_HDR/, 'sky keeps ATM_HDR conditional for celestial tests');
assert.match(sky, /function captureMaterial\(/, 'sky folds the captured terrain into the reflection map');
assert.match(sky, /agxInverse\(c\.rgb\)/, 'captured terrain is converted from display colour back to scene radiance');

const atmos = read('src/atmos.js');
assert.match(atmos, /vec3 atmTone\(vec3 c\) { return agxLook\(/, 'atmos keeps one shared AgX atmTone curve that agxInverse mirrors');

const post = read('src/post.js');
assert.match(post, /RCAS_FS/, 'post includes AMD FidelityFX RCAS shader');
assert.match(post, /this\.rcasMat/, 'post exposes rcasMat for warmup scanMats');
assert.match(post, /uTime/, 'post composites jet exhaust heat-haze distortion');

const mainSrc = read('src/main.js');
assert.match(mainSrc, /installAgxToneMapping\(\);\s*renderer\.toneMapping = THREE\.CustomToneMapping;/, 'renderer uses the same AgX curve as atmTone');
assert.match(mainSrc, /rcas:\s*rcasVal/, 'applyGfx passes preset-tuned RCAS strength');
assert.match(mainSrc, /reflectionProbe\.step\(/, 'main captures terrain around the aircraft for its reflections');
assert.match(read('src/terrain.js'), /attachOutOfView\(\)/, 'reflection capture includes streamed tiles outside the main view');

// 2. Pillar 2: Photorealistic non-cartoon buildings (no 0.16 wash, 3D interior mapping, rooftop clutter)
const bldg = read('src/buildings.js');
assert.doesNotMatch(bldg, /diffuseColor\.rgb \* 0\.16 \* \(1\.0 - uNight\)/, 'cartoon daytime emissive wash removed');
assert.match(bldg, /bGlassFresnel/, 'buildings compute Schlick Fresnel glass reflection');
assert.match(bldg, /blindDrop/, 'buildings include single-pass analytic 3D interior mapping with blinds');
assert.match(bldg, /bPanePillow/, 'buildings include per-pane glass pillowing');

const bldgW = read('src/buildings-worker.js');
assert.match(bldgW, /emitRoofBox/, 'buildings-worker merges 3D parapets and rooftop mechanical clutter');

// 3. Pillar 3: Real-time destructible buildings + live collider sync + zero-leak reset
{
  const scene = new THREE.Scene();
  const destr = new BuildingDestruction(scene);
  assert.equal(destr.debrisMesh.visible, false, 'debris pool hidden when idle (0 idle draw calls)');
  assert.equal(destr.getWarmMaterials().length, 2, 'destruction exposes warmable materials');

  // Build a synthetic 2-building tile mesh (20m tall box + 55m tower)
  const b1 = new THREE.BoxGeometry(12, 20, 12);
  b1.translate(0, 10, 0);
  const b2 = new THREE.BoxGeometry(16, 55, 16);
  b2.translate(40, 27.5, 0);
  const n1 = b1.attributes.position.count, n2 = b2.attributes.position.count;
  const pos = new Float32Array((n1 + n2) * 3);
  pos.set(b1.attributes.position.array, 0);
  pos.set(b2.attributes.position.array, n1 * 3);
  const col = new Uint8Array((n1 + n2) * 3).fill(191);
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geom.setAttribute('color', new THREE.BufferAttribute(col, 3, true));
  const mesh = new THREE.Mesh(geom, new THREE.MeshBasicMaterial());
  const origSnap = new Float32Array(pos);

  const tile = {
    key: '14/8500/5700',
    state: 'ready',
    mesh,
    wx: 0,
    wz: 0,
    count: 2,
    bStart: new Uint32Array([0, n1]),
    bCount: new Uint32Array([n1, n2]),
  };
  const collider = new BuildingCollider();
  const cb = buildingBoxes(tile);
  assert.equal(cb[4], 20, 'runtime collision cache starts with intact height');
  assert.ok(destr.debrisMesh.instanceColor, 'instanced colors exist before impact');
  const undoWarm = destr.warmSetup();
  assert.ok(destr.debrisMesh.visible && destr.breachLight.visible, 'real impact effects are visible for warm-up');
  undoWarm();
  assert.ok(!destr.debrisMesh.visible && !destr.breachLight.visible, 'warm-up restores idle effects');
  let shadowInvalidations = 0;
  const fakeShadows = { invalidate() { shadowInvalidations++; } };
  const fakeFdm = { pos: new THREE.Vector3(0, 12, 0), vel: new THREE.Vector3(0, -10, -140), mass: 16000 };

  const res = destr.registerImpact(
    { tile, buildingIdx: 0, hitPoint: new THREE.Vector3(0, 12, 6), hitNormal: new THREE.Vector3(0, 0, 1), impactSpeed: 140, kineticEnergy: 0.5 * 16000 * 140 * 140 },
    fakeFdm,
    { groundAt: () => 0, shadows: fakeShadows, buildingHit: collider },
  );
  assert.ok(res && res.collapsing, 'small/medium building begins progressive collapse on jet impact');
  assert.ok(destr.debrisMesh.visible && destr.dCount > 0, 'instanced debris pool activates on impact');
  assert.ok(shadowInvalidations > 0, 'shadow cascade invalidated on building deformation');
  assert.ok(col.some(v => v > 20), 'normalized byte colors do not become near-black from float clamping');
  assert.strictEqual(buildingBoxes(tile), cb, 'one damaged building updates the existing runtime box cache');

  // Advance collapse & debris settling
  const cam = new THREE.Vector3(0, 20, 60);
  for (let i = 0; i < 120; i++) destr.update(0.05, cam, () => 0, collider, fakeShadows, null);
  assert.equal(destr.stats.collapsedCount, 1, 'building completed progressive collapse');
  assert.ok(tile.cb[4] < 12, `collapsed collider maxY dropped from 20 to ${tile.cb[4].toFixed(2)}`);
  assert.equal(tile.cbVer, geom.attributes.position.version, 'box cache matches deformation version');
  assert.ok(destr.stats.sleepingDebris > 0, 'settled debris automatically sleeps');

  // Building 2 untouched while building 1 collapsed
  for (let i = n1 * 3; i < pos.length; i++) assert.equal(pos[i], origSnap[i], 'intact sibling building vertices unchanged');

  // Reset cleanly restores exact original vertices & hides pools
  destr.reset(collider, fakeShadows);
  assert.equal(destr.debrisMesh.visible, false, 'debris pool hidden after reset');
  assert.equal(destr.damaged.size, 0, 'damaged map cleared on reset');
  assert.equal(tile.cb[4], 20, 'collider box height restored on reset');
  assert.ok(col.every(v => v === 191), 'normalized color bytes restored exactly');
  for (let i = 0; i < pos.length; i++) assert.equal(pos[i], origSnap[i], 'vertex positions restored bit-for-bit on reset');
  destr.dispose();
}

// 4. Pillar 4: F/A-18C breakup & warmup enabled, plastic crumpling, swept-CCD, hydrodynamic water ditching
assert.doesNotMatch(mainSrc, /if \(IS_F18C \|\| wreck\.active/, 'F/A-18C no longer skipped in crashWarmSetup');
assert.match(mainSrc, /setCanopyCrack/, 'main wires cockpit canopy crack/shatter overlay');
assert.match(mainSrc, /buildingDestruction\.registerImpact/, 'main wires real-time building destruction');
const crashSrc = read('src/crash.js');
assert.match(crashSrc, /_crumplePiece\(/, 'crash implements event-driven plastic hull crumpling');
assert.match(crashSrc, /waterSkips/, 'crash implements hydrodynamic water ditching skip & buoyancy');
assert.match(crashSrc, /emitExternalSmoke\(/, 'crash exposes shared pooled smoke emitter for burning buildings');
assert.match(crashSrc, /ccdSub/, 'crash uses continuous swept-CCD adaptive substepping');

// 5. Clouds (the Bayer/YCoCg/god-ray rewrite was reverted with the striping) and F/A-18C glazing.
const vcSrc = read('src/vclouds.js');
assert.match(vcSrc, /mix\(mix\(0\.010, 0\.034, fine\), 0\.058/, 'near cumulus are dense; far steps stay thin so no step striping');

const f18v = read('src/f18c-visual.js');
assert.match(f18v, /new GlassWater\(/, 'F/A-18C attaches GlassWater to canopy glazing');
assert.match(f18v, /scratch/, 'F/A-18C canopyGlass adds DCS micro-scratch sun optics');

const f18r = read('src/f18c-reheat.js');
assert.match(f18r, /diamondWave/, 'F/A-18C reheat includes crisp supersonic Mach shock diamonds');

// 6. Imagery: the procedural runway/terrain overlay was removed (keep real imagery); hazy regional
// photo sources are colour-matched to Esri instead.
const { SOURCES } = await import('../src/imagery-sources.js');
for (const id of ['at', 'nl', 'berlin', 'pl']) {
  assert.ok(Array.isArray(SOURCES[id]) && SOURCES[id].length === 3, `${id} has a per-channel colour curve`);
  for (const ch of SOURCES[id]) assert.deepEqual(ch.slice(-2), [255, 255], `${id} keeps white at full white`);
}
assert.doesNotMatch(read('src/terrain-shader.js'), /rwyLightGlow/, 'no procedural runway drawn over the imagery');

console.log('PASS overhaul pillar checks (boot, reflections, RCAS, buildings, destruction, crash/water/F18C, clouds, GlassWater, imagery)');
