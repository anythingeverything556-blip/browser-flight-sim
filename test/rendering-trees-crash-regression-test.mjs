import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as THREE from 'three';
import { analyzeImpact, breakupPlan, describeFailure, applyImpactPhysicsToPiece } from '../src/crash-engine.js';
import { expandSpanPoints, C172_COLLIDE_POINTS } from '../src/buildcollide.js';
import { CloudShadow } from '../src/cloudshadow.js';
import { terrariumToHeights } from '../src/terrain-dem.js';

// 1. Crash physics engine: wing-shear cartwheel, nose impact, tail break, building deflection, tree breakup
{
  const wingLow = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.75, 0, 0));
  const info = analyzeImpact({ quat: wingLow, vel: new THREE.Vector3(65, -8, 0), gearPos: 0, fuel: 200 }, 'impact', null, null, { fuelCap: 300, speedRef: 75, sinkRef: 28, size: 0.3 });
  assert.equal(info.failureMode, 'wing-shear', 'steep bank impact classifies as wing-shear');
  assert.notEqual(info.cartwheel.roll, 0, 'wing-shear produces cartwheel roll impulse');
  assert.ok(breakupPlan(info).wingSections >= 3, 'wing-shear breaks wings into sections');
  assert.match(describeFailure(info), /wing/i);

  const bldgInfo = analyzeImpact({
    quat: new THREE.Quaternion(),
    vel: new THREE.Vector3(90, 0, 0),
    crashInfo: { obstacleSpeed: 90, impactNormal: { x: -1, y: 0, z: 0 } },
    fuel: 1000,
  }, 'building-impact', new THREE.Vector3(90, 0, 0), new THREE.Vector3(0, 1, 0), { fuelCap: 3000, speedRef: 110, sinkRef: 35, size: 0.45 });
  assert.equal(bldgInfo.failureMode, 'building-impact');
  const pv = new THREE.Vector3(90, 0, 0), pw = new THREE.Vector3();
  applyImpactPhysicsToPiece(pv, pw, 'fuse-0', 2, 0, bldgInfo, new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1));
  assert.ok(pv.x < 0, 'building impact deflects piece velocity along building surface normal');

  const treeInfo = analyzeImpact({
    quat: new THREE.Quaternion(),
    vel: new THREE.Vector3(55, -2, 0),
    crashInfo: { obstacleSpeed: 55, impactSide: -1, impactPart: 'left-wing', treesBroken: 3 },
    fuel: 200,
  }, 'tree-impact', new THREE.Vector3(55, -2, 0), new THREE.Vector3(0, 1, 0), { fuelCap: 300, speedRef: 75, sinkRef: 28, size: 0.3 });
  assert.equal(treeInfo.failureMode, 'wing-shear');
  assert.equal(treeInfo.treesBroken, 3);
}

// 2. Dense wing-span collision points so trees cannot pass through mid-wing
{
  const dense = expandSpanPoints(C172_COLLIDE_POINTS);
  assert.ok(dense.length > C172_COLLIDE_POINTS.length + 4, 'expandSpanPoints fills intermediate wing & fuselage stations');
}

// 3. Tree impostor shader slices the 3x2 atlas using iCol.a
{
  const treesSrc = fs.readFileSync('src/trees.js', 'utf8');
  assert.match(treesSrc, /floor\(iCol\.a \* 255\.0/, 'impostor shader decodes species/variant tile from iCol.a');
  assert.match(treesSrc, /hitAllBetween\(/, 'Trees exposes multi-tree hitAllBetween');
}

// 4. Cloud shadow rebase preserves shadow map strength without blinking out
{
  const cs = new CloudShadow();
  let draws = 0, rt = null;
  const renderer = { autoClear: false, getRenderTarget: () => rt, setRenderTarget: t => { rt = t; }, render: () => { draws++; } };
  const baseInput = { shape: {}, cover: 0.6, base: 1500, top: 3200, wind: new THREE.Vector2(15, 0), drift: new THREE.Vector2(), cam: new THREE.Vector3(0, 500, 0), sunDir: new THREE.Vector3(0.3, 0.8, 0.2).normalize(), groundY: 100 };
  cs.setAnchor(new THREE.Vector2(1000, 1000), 1);
  for (let i = 0; i <= 35; i++) cs.update(renderer, { ...baseInput, now: i / 30 });
  assert.equal(cs.map.w, 1, 'shadow map fully faded in before rebase');
  // Simulate routine world rebase (+1500 m east)
  cs.setAnchor(new THREE.Vector2(2500, 1000), 1);
  cs.update(renderer, { ...baseInput, cam: new THREE.Vector3(-1500, 500, 0), now: 36 / 30 });
  assert.equal(cs.map.w, 1, 'routine world rebase must NOT wipe cloud shadows to 0');
  cs.rt.dispose(); cs.rtOld.dispose(); cs.mat.dispose(); cs.quad.geometry.dispose();
}

// 5. DEM 3x3 spike repair on sloped terrain
{
  const size = 32;
  const rgba = new Uint8ClampedArray(size * size * 4);
  const encode = (h, i) => {
    const v = Math.round((h + 32768) * 256);
    rgba[i * 4] = (v >> 16) & 255;
    rgba[i * 4 + 1] = (v >> 8) & 255;
    rgba[i * 4 + 2] = v & 255;
    rgba[i * 4 + 3] = 255;
  };
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    // Gentle slope + giant 400m 3x3 spike in the middle
    let h = 200 + x * 1.5 + y * 1.2;
    if (x >= 14 && x <= 16 && y >= 14 && y <= 16) h += 400;
    encode(h, y * size + x);
  }
  const out = terrariumToHeights(rgba, size, 13, 1000, 1000);
  assert.ok(out[15 * size + 15] < 300, '3x3 400m spike on sloped terrain is repaired, got ' + out[15 * size + 15]);
}

// 6. Terrain shader has distant urban night lights
{
  const ts = fs.readFileSync('src/terrain-shader.js', 'utf8');
  assert.match(ts, /urbanTone/, 'terrain shader includes distant urban night glow');
}

console.log('PASS all rendering, tree physics, DEM spike, cloud shadow, and crash-engine regressions');
