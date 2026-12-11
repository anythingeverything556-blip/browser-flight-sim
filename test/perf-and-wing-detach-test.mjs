import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as THREE from 'three';
import { SR71Cockpit, SR71_COCKPIT_LIGHTS } from '../src/sr71cockpit.js';
import { SR71_COCKPIT_LIGHT_UNIFORMS } from '../src/sr71cockpitlighting.js';
import { ReflectionProbe } from '../src/reflection-probe.js';
import { DamageEngine, aircraftDamageSpec } from '../src/damage-engine.js';

// 1. SR-71 cockpit lights stay off camera layers (no NUM_SPOT_LIGHTS=18 scene-wide recompile)
//    while active cockpit lights pack cleanly into cockpit-only uniforms.
{
  const root = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({ color: 0x808080 });
  for (const def of SR71_COCKPIT_LIGHTS) {
    for (const name of def.fixtures) {
      const helper = new THREE.Group();
      helper.name = def.helper || name.replace(/_BULB$/, '') + '_HELPER';
      helper.position.set(1, 2, 3);
      root.add(helper);
      const bulb = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.02, 0.02), mat);
      bulb.name = name;
      root.add(bulb);
    }
  }
  const panel = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
  root.add(panel);
  const cockpit = new SR71Cockpit({ root, clips: new Map() });
  assert.equal(cockpit.lamps.length, 16, 'all 16 cockpit lamps must be registered');
  for (const lamp of cockpit.lamps) {
    assert.equal(lamp.light.layers.mask, 0, `cockpit lamp ${lamp.light.name} must stay off global camera layers`);
  }
  assert.equal(SR71_COCKPIT_LIGHT_UNIFORMS.uSr71SpotCount.value, 0, 'daytime/off cockpit must evaluate 0 cockpit spots');
  cockpit.setLight('sr71Flood', 1);
  assert.equal(SR71_COCKPIT_LIGHT_UNIFORMS.uSr71SpotCount.value, 2, 'flood control must activate exactly its 2 spots');
  cockpit.setLight('sr71Console', 0.5);
  assert.equal(SR71_COCKPIT_LIGHT_UNIFORMS.uSr71SpotCount.value, 9, 'flood + 7 console spots = 9 active');
  const shader = { fragmentShader: '#include <common>\n#include <lights_fragment_begin>', uniforms: {} };
  panel.material.onBeforeCompile(shader);
  assert.ok(shader.fragmentShader.includes('uSr71SpotCount'), 'cockpit shader must declare cockpit spot loop');
  assert.ok(!shader.fragmentShader.includes('#pragma unroll_loop_start\n\t\tfor ( int sr71Idx'), 'cockpit spot loop must not unroll 16x');
  assert.equal(shader.uniforms.uSr71SpotCount, SR71_COCKPIT_LIGHT_UNIFORMS.uSr71SpotCount);
  cockpit.dispose();
  assert.equal(SR71_COCKPIT_LIGHT_UNIFORMS.uSr71SpotCount.value, 0, 'dispose must clear cockpit spot uniforms');
}

// 2. ReflectionProbe motion/sun gating eliminates idle periodic 6-face + PMREM spikes
{
  const probe = new ReflectionProbe({ coordinateSystem: THREE.WebGLCoordinateSystem }, 64);
  const pos = new THREE.Vector3(100, 10, 200);
  assert.equal(probe.due(0, pos, 0.5, 10), true, 'initial capture must be due immediately');
  probe.hasCaptured = true;
  probe.startedAt = 1000;
  probe.lastPos.copy(pos);
  probe.lastSunY = 0.5;
  assert.equal(probe.due(2000, pos, 0.5, 10), false, 'within interval must not re-capture');
  assert.equal(probe.due(5000, pos, 0.5, 10), false, 'stationary aircraft with unchanged sun must not re-capture');
  assert.equal(probe.due(5000, new THREE.Vector3(200, 10, 200), 0.5, 10), true, 'moved aircraft past interval must re-capture');
  assert.equal(probe.due(5000, pos, 0.52, 10), true, 'sun elevation shift must trigger re-capture');
  probe.reset();
  assert.equal(probe.due(5000, pos, 0.5, 10), true, 'reset() must force immediate capture on spawn/teleport');
  probe.dispose();
}

// 3. PostFX direct sceneRT -> RCAS fast path & main.js cockpit compile isolation
{
  const postSrc = fs.readFileSync(new URL('../src/post.js', import.meta.url), 'utf8');
  assert.match(postSrc, /if \(identityComp && !overlay && !bloom && !aa && rcas\)/, 'post.js must bypass compRT copy for direct RCAS');
  const mainSrc = fs.readFileSync(new URL('../src/main.js', import.meta.url), 'utf8');
  assert.match(mainSrc, /prepareSR71Cockpit\(\{ background: true \}\)/, 'SR-71 must background-preload cockpit after startup shaders settle');
}

// 4. Wing detachment leaves zero floating parts (SR-71 Detail/Burners/Stab, wingtip glass, spanning fairings, F-27/SF50 wing-mounted gear)
{
  const dmgSr = new DamageEngine('sr71', null);
  const srRoot = new THREE.Group();
  const bodyDet = new THREE.Group(); bodyDet.name = 'Main_Body_details';
  const burner = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.4, 0.5), new THREE.MeshBasicMaterial());
  burner.name = 'L_Burners038'; burner.position.set(-8.6, 0.2, -3.8);
  bodyDet.add(burner);
  const engDet = new THREE.Mesh(new THREE.BoxGeometry(3.0, 1.0, 1.2), new THREE.MeshBasicMaterial());
  engDet.name = 'L_Eng_Detail013'; engDet.position.set(1.0, 0.4, -4.2);
  const lStab = new THREE.Mesh(new THREE.BoxGeometry(4.0, 2.2, 1.5), new THREE.MeshBasicMaterial());
  lStab.name = 'L_Stab'; lStab.position.set(-7.5, 2.8, -3.6);
  const spanCowling = new THREE.Mesh(new THREE.BoxGeometry(2.0, 1.2, 10.2, 2, 1, 10), new THREE.MeshBasicMaterial());
  spanCowling.name = 'Main_Body_details002'; spanCowling.position.set(-0.5, 0.4, 0);
  srRoot.add(bodyDet, engDet, lStab, spanCowling);
  dmgSr._applyDetachVisual({ root: srRoot, model: srRoot }, { part: 'leftWing', side: -1 }, null, null, false);
  assert.equal(burner.visible, false, 'SR-71 outboard L_Burners038 under Main_Body_details must detach');
  assert.equal(engDet.visible, false, 'SR-71 L_Eng_Detail013 must detach (Detail must not match tail)');
  assert.equal(lStab.visible, false, 'SR-71 nacelle-mounted L_Stab fin must detach with left wing');
  assert.equal(dmgSr._slicedMeshes.length, 1, 'SR-71 spanning Main_Body_details002 must slice at wingRootZ');

  const dmgDa = new DamageEngine('da40', null);
  const daRoot = new THREE.Group();
  const wingTipGlass = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.1, 0.2), new THREE.MeshBasicMaterial());
  wingTipGlass.name = 'wing_nav_glass'; wingTipGlass.position.set(0.2, 0.0, -5.0);
  const canopyGlass = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.6, 0.9), new THREE.MeshBasicMaterial());
  canopyGlass.name = 'canopy_glass'; canopyGlass.position.set(0.2, 0.5, 0);
  daRoot.add(wingTipGlass, canopyGlass);
  dmgDa._applyDetachVisual({ root: daRoot, model: daRoot }, { part: 'leftWing', side: -1 }, null, null, false);
  assert.equal(wingTipGlass.visible, false, 'outboard wingtip nav-light glass must detach with wing');
  assert.equal(canopyGlass.visible, true, 'fuselage canopy glass must remain intact');

  for (const id of ['f27', 'sf50']) {
    assert.equal(aircraftDamageSpec(id).wingMountedGear, true, `${id} should mark wingMountedGear`);
    const dmg = new DamageEngine(id, null);
    dmg.detachWing(-1, null, { reason: 'test' });
    assert.equal(dmg.gear[1].broken, true, `${id} left wing loss must sever wing-mounted left main gear`);
    assert.equal(dmg.gear[2].broken, false, `${id} right main gear must remain intact`);
  }
}

console.log('PASS perf-and-wing-detach-test (SR-71 lighting isolation, reflection probe gating, RCAS fast path, fleet wing detach)');
