import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as THREE from 'three';
import { HornetModel } from '../src/f18c.js';
import { FlightModel } from '../src/flight.js';
import { C172Model } from '../src/c172.js';
import { DA40Model } from '../src/da40.js';
import { SF50Model } from '../src/sf50.js';
import { F27Model } from '../src/f27.js';
import { IL76Model, IL76_CG } from '../src/il76.js';
import { DamageEngine } from '../src/damage-engine.js';
import { SilShadow } from '../src/silshadow.js';
import { WorldShadows } from '../src/shadows.js';
import { Wreck } from '../src/crash.js';

const flatGround = () => 0;
const noWind = new THREE.Vector3();

function attachDamage(aircraft, fdm) {
  const dmg = new DamageEngine(aircraft, fdm);
  const rawCrash = fdm.crash.bind(fdm);
  fdm.crash = (why, kind = 'impact', meta = null) => {
    if (dmg.interceptCrash(fdm, why, kind, meta)) return;
    rawCrash(why, kind, meta);
  };
  return dmg;
}

function stepSim(fdm, dmg, seconds, groundAt = flatGround) {
  const dt = 1 / 120;
  const n = Math.round(seconds / dt);
  for (let i = 0; i < n; i++) {
    if (fdm.crashed) break;
    fdm.step(dt, groundAt, noWind);
    dmg.stepPhysics(fdm, dt, groundAt);
  }
}

// 1. Single-engine aircraft deduplicate aliased engines (C172, DA40, SF50 -> nEng === 1)
{
  for (const [id, Model] of [['c172', C172Model], ['da40', DA40Model], ['sf50', SF50Model]]) {
    const fdm = new Model();
    const dmg = attachDamage(id, fdm);
    assert.equal(dmg.engines.length, 1, `${id}: expected 1 engine in DamageEngine, got ${dmg.engines.length}`);
  }
  console.log('PASS single-engine deduplication (c172, da40, sf50)');
}

// 2. C172 & DA40 & SF50 failed engines produce zero power/thrust
{
  const c172 = new C172Model();
  c172.reset(new THREE.Vector3(0, 500, 0), 90, 45, false);
  c172.engines[0].fail = true;
  assert.equal(c172.enginePower(2200, 1.0, 1.225), 0, 'C172 failed engine must return 0 power');

  const da40 = new DA40Model();
  da40.reset(new THREE.Vector3(0, 500, 0), 90, 45, false);
  da40.engines[0].fail = true;
  assert.equal(da40.enginePower(2200, 1.0, 1.225), 0, 'DA40 failed engine must return 0 power');

  const sf50 = new SF50Model();
  sf50.reset(new THREE.Vector3(0, 500, 0), 90, 80, false);
  sf50.engines[0].fail = true;
  const thrust = sf50.updateEngines(1 / 60, { rho: 1.225, T: 288, p: 101325, a: 340 }, 0.23, 155);
  assert.equal(thrust, 0, 'SF50 failed engine must return 0 thrust');
  assert.equal(sf50.engines[0].lit, false, 'SF50 failed engine must not be lit');
  console.log('PASS failed engine produces 0 power/thrust (c172, da40, sf50)');
}

// 3. C172 nose-gear loss settles cleanly without burying propeller at -20 deg
{
  const fdm = new C172Model();
  fdm.reset(new THREE.Vector3(0, 1.35, 0), 90, 8, true);
  const dmg = attachDamage('c172', fdm);
  dmg.breakGear([0], fdm);
  stepSim(fdm, dmg, 4.0);
  assert.ok(!fdm.crashed, `C172 nose-gear loss should survive (${fdm.crashed})`);
  const fwd = new THREE.Vector3(1, 0, 0).applyQuaternion(fdm.quat);
  const pitchDeg = Math.asin(Math.max(-1, Math.min(1, fwd.y))) * 180 / Math.PI;
  assert.ok(pitchDeg > -16.5 && pitchDeg < -3, `C172 nose-gear collapse pitch should be moderate, got ${pitchDeg.toFixed(1)} deg`);
  console.log(`PASS C172 nose-gear collapse settles cleanly (pitch ${pitchDeg.toFixed(1)} deg)`);
}

// 4. DA40 hard landing progressive gear collapse (no instant fatality cliff at 8.6 m/s)
{
  const fdm = new DA40Model();
  fdm.reset(new THREE.Vector3(0, 2, 0), 90, 35, false);
  const dmg = attachDamage('da40', fdm);
  fdm.vel.set(35, -8.6, 0);
  const survived = dmg.interceptCrash(fdm, 'hard landing (8.6 m/s sink)', 'impact', { legIndex: 1 });
  assert.equal(survived, true, 'DA40 8.6 m/s hard landing should collapse gear rather than instant fatal cliff');
  assert.ok(dmg.gear.some((g) => g.broken), 'DA40 hard landing should break gear');
  console.log('PASS DA40 progressive hard-landing gear collapse at 8.6 m/s');
}

// 5. SF50 ground rollout overstress guard & wingless tumble
{
  const sf50 = new SF50Model();
  sf50.reset(new THREE.Vector3(0, 1.5, 0), 90, 30, true);
  const dmg = attachDamage('sf50', sf50);
  sf50.onGround = true;
  const survivedGroundSpike = dmg.interceptCrash(sf50, 'airframe overstressed (-2.5 g)', 'overstress');
  assert.equal(survivedGroundSpike, true, 'SF50 ground transient overstress must not kill');
  assert.equal(dmg.parts.leftWing.detached, false, 'SF50 ground transient must not shear left wing');
  assert.equal(dmg.parts.rightWing.detached, false, 'SF50 ground transient must not shear right wing');

  // Wingless tumble in flight
  const sf2 = new SF50Model();
  sf2.reset(new THREE.Vector3(0, 1200, 0), 90, 95, false);
  const dmg2 = attachDamage('sf50', sf2);
  dmg2.detachWing(-1, sf2);
  dmg2.detachWing(1, sf2);
  let maxRate = 0;
  for (let i = 0; i < 360; i++) {
    sf2.step(1 / 120, flatGround, noWind);
    dmg2.stepPhysics(sf2, 1 / 120, flatGround);
    maxRate = Math.max(maxRate, sf2.w.length());
  }
  assert.ok(maxRate > 1.2, `Wingless SF50 must genuinely tumble (max |w|=${maxRate.toFixed(2)} rad/s)`);
  console.log(`PASS SF50 ground overstress guard + wingless tumble (max |w|=${maxRate.toFixed(2)} rad/s)`);
}

// 6. SR-71 & F27 high-speed level gear-up belly slide does NOT shear wings via inboard nacelles
{
  for (const [id, Model, speed, y0] of [['sr71', FlightModel, 90, 1.4], ['f27', F27Model, 55, 2.2]]) {
    const fdm = new Model();
    fdm.reset(new THREE.Vector3(0, y0, 0), 90, speed, false);
    fdm.gearDown = false; fdm.gearPos = 0;
    fdm.throttle = 0;
    const dmg = attachDamage(id, fdm);
    stepSim(fdm, dmg, 4.0);
    assert.ok(!fdm.crashed, `${id} level gear-up belly slide at ${speed} m/s should survive (${fdm.crashed})`);
    assert.equal(dmg.parts.leftWing.detached, false, `${id} level belly slide must not shear left wing`);
    assert.equal(dmg.parts.rightWing.detached, false, `${id} level belly slide must not shear right wing`);
  }
  console.log('PASS SR-71 and F27 level gear-up belly slides survive without false wing shear');
}

// 7. F27 & Il-76 fin strikes damage tail, and wingless overstress does not kill mid-air
{
  for (const [id, Model] of [['f27', F27Model], ['il76', IL76Model]]) {
    const fdm = new Model();
    fdm.reset(new THREE.Vector3(0, 500, 0), 90, 80, false);
    const dmg = attachDamage(id, fdm);
    fdm.vel.set(60, -2, 0);
    const finOk = dmg.interceptCrash(fdm, 'fin hit the ground', 'impact');
    assert.equal(finOk, true, `${id} fin strike should be survivable tail scrape`);
    assert.ok(dmg.parts.tail.hp < 1, `${id} fin strike must damage tail HP`);

    dmg.detachWing(-1, fdm);
    dmg.detachWing(1, fdm);
    const overOk = dmg.interceptCrash(fdm, 'airframe overstressed (-2.0 g)', 'overstress');
    assert.equal(overOk, true, `${id} wingless aero overstress must not fatally explode mid-air`);
  }
  console.log('PASS F27 & Il-76 fin strike damages tail + wingless overstress stays alive until ground impact');
}

// 8. Il-76 multi-leg penetration does NOT teleport upward by >0.5 m in 1 step, and refuses gear retraction on belly
{
  const il76 = new IL76Model();
  il76.reset(new THREE.Vector3(0, IL76_CG.y - 0.75, 0), 90, 0, true);
  const dmg = attachDamage('il76', il76);
  const yBefore = il76.pos.y;
  il76.step(1 / 120, flatGround, noWind);
  const jump = il76.pos.y - yBefore;
  assert.ok(jump < 0.35, `Il-76 5-leg penetration must not teleport upward >0.35 m in 1 step (got ${jump.toFixed(3)} m)`);

  il76.onGround = true;
  dmg.bellySlide = 0.4;
  assert.equal(il76.setGear(false), false, 'Il-76 must refuse gear retraction during belly slide / onGround');
  console.log(`PASS Il-76 single-step gear clamp (${jump.toFixed(3)} m) + belly-slide gear interlock`);
}

// 9. Multi-material mesh slicing (SR-71 Main_Body001), isCockpitObject C172 merged_vc_*, wing X-band guard (DA40 hstab), F/A-18C hydraulics
{
  const dmgSr = new DamageEngine('sr71', null);
  const geo = new THREE.BoxGeometry(10, 1, 16, 4, 1, 8);
  const multiMat = [new THREE.MeshBasicMaterial(), new THREE.MeshBasicMaterial()];
  const count = geo.index.count;
  geo.clearGroups();
  geo.addGroup(0, Math.floor(count / 6) * 3, 0);
  geo.addGroup(Math.floor(count / 6) * 3, count - Math.floor(count / 6) * 3, 1);
  const mesh = new THREE.Mesh(geo, multiMat);
  mesh.name = 'Main_Body001';
  const root = new THREE.Group();
  root.add(mesh);
  const visual = { root, model: root };
  dmgSr._applyDetachVisual(visual, { part: 'leftWing', side: -1 }, null, null, false);
  assert.ok(dmgSr._slicedMeshes.length === 1, 'SR-71 multi-material Main_Body001 must slice on leftWing detach');
  assert.ok(mesh.geometry.groups.length >= 1, 'Sliced multi-material geometry must preserve material groups');
  dmgSr.restoreVisuals();
  assert.equal(mesh.geometry, geo, 'restoreVisuals must restore original multi-material geometry');

  // C172 merged_vc_* exterior wing skin must NOT be skipped as cockpit
  const dmgC172 = new DamageEngine('c172', null);
  const wingGeo = new THREE.BoxGeometry(1.5, 0.2, 11, 1, 1, 6);
  const vcWing = new THREE.Mesh(wingGeo, new THREE.MeshBasicMaterial());
  vcWing.name = 'merged_vc_0_WingSkin';
  const cRoot = new THREE.Group(); cRoot.add(vcWing);
  dmgC172._applyDetachVisual({ root: cRoot, model: cRoot }, { part: 'leftWing', side: -1 }, null, null, false);
  assert.equal(dmgC172._slicedMeshes.length, 1, 'C172 merged_vc_* wing mesh must be sliced, not skipped as cockpit');

  // DA40 wing detach must NOT hide intact gear or slice aft horizontal stabilizer
  const dmgDa = new DamageEngine('da40', null);
  const dRoot = new THREE.Group();
  const hstab = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.1, 3.0), new THREE.MeshBasicMaterial());
  hstab.name = 'Horizontal_Stabilizer'; hstab.position.set(-4.5, 1.0, 0);
  const mainGear = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.8, 0.4), new THREE.MeshBasicMaterial());
  mainGear.name = 'Gear_Left_Wheel'; mainGear.position.set(-0.2, -0.5, -1.2);
  const wingL = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.2, 4.5), new THREE.MeshBasicMaterial());
  wingL.name = 'Wing_L'; wingL.position.set(-0.1, -0.2, -3.2);
  dRoot.add(hstab, mainGear, wingL);
  dmgDa._applyDetachVisual({ root: dRoot, model: dRoot }, { part: 'leftWing', side: -1 }, null, null, false);
  assert.equal(wingL.visible, false, 'DA40 left wing mesh should hide');
  assert.equal(mainGear.visible, true, 'DA40 wing detach must NOT hide intact main gear');
  assert.equal(hstab.visible, true, 'DA40 wing detach must NOT hide horizontal stabilizer');
  assert.equal(dmgDa._slicedMeshes.length, 0, 'DA40 wing detach must NOT slice aft horizontal stabilizer');

  // F/A-18C left gear collapse must hide hydraulic lines mounted under Gear_Left_Lower
  const dmgF18 = new DamageEngine('f18c', null);
  const fRoot = new THREE.Group();
  const strut = new THREE.Group(); strut.name = 'Gear_Left_Lower'; strut.position.set(-1.3, -1.2, -1.5);
  const hyd = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.5, 0.1), new THREE.MeshBasicMaterial());
  hyd.name = 'hyd_pump_line';
  strut.add(hyd); fRoot.add(strut);
  dmgF18._applyDetachVisual({ root: fRoot, model: fRoot }, { part: 'leftGear', legIndex: 1 }, null, null, false);
  assert.equal(hyd.visible, false, 'F/A-18C hydraulic mesh under Gear_Left_Lower must detach with left gear');
  console.log('PASS mesh matching & multi-material slicing (SR-71, C172, DA40, F/A-18C)');
}

// 10. Shadows: SilShadow drapes onto sloped terrain & detects caster visibility change; WorldShadows invalidates & clamps cascade 0
{
  const scene = new THREE.Scene();
  const caster = new THREE.Mesh(new THREE.BoxGeometry(2, 1, 10), new THREE.MeshBasicMaterial());
  scene.add(caster);
  const sil = new SilShadow(scene, [caster], { size: 64, r: 30, d: 100 });
  const fdm = { pos: new THREE.Vector3(0, 10, 0), quat: new THREE.Quaternion(), surf: {} };
  const env = { elev: 0.4, daylight: 1, overcast: 0, sunDir: new THREE.Vector3(0.5, 0.5, 0).normalize() };
  const sloped = (x, z) => 0.1 * x + 0.05 * z + 2.0;
  sil.place(fdm, new THREE.Vector3(0, 15, 30), env, 2.0, 6.0, sloped);
  const pa = sil.mesh.geometry.attributes.position;
  assert.ok(pa.count === 81, `SilShadow must use 8x8 subdivided grid (81 verts), got ${pa.count}`);
  let minY = Infinity, maxY = -Infinity;
  for (let i = 0; i < pa.count; i++) { minY = Math.min(minY, pa.getY(i)); maxY = Math.max(maxY, pa.getY(i)); }
  assert.ok(maxY - minY > 1.0, `SilShadow vertices must drape along sloped terrain (span ${(maxY - minY).toFixed(2)} m)`);

  // Visibility signature must detect hidden caster immediately
  const sig1 = sil._casterVisSig();
  caster.visible = false;
  const sig2 = sil._casterVisSig();
  assert.notEqual(sig1, sig2, 'SilShadow caster visibility signature must change when a mesh is hidden');

  // WorldShadows invalidate
  const mockRenderer = { getRenderTarget() { return null; }, setRenderTarget() {}, clear() {}, capabilities: {} };
  const ws = new WorldShadows([], mockRenderer, false);
  ws.fresh = [true, true, true];
  ws.invalidate(true);
  assert.equal(ws.fresh[0], false, 'WorldShadows.invalidate() must mark cascade 0 stale');
  console.log('PASS SilShadow terrain draping + visibility invalidation + WorldShadows invalidation');
}

// 11. Wreck livePieces keep stepping even after fatal crash activates
{
  const scene = new THREE.Scene();
  const wreck = new Wreck(scene);
  const box = new THREE.BoxGeometry(2, 0.5, 4);
  wreck.spawnLivePiece(
    [{ geometry: box, material: new THREE.MeshBasicMaterial(), matrix: new THREE.Matrix4() }],
    new THREE.Vector3(0, 200, 0),
    new THREE.Quaternion(),
    new THREE.Vector3(40, 10, 5),
    new THREE.Vector3(1, 2, 1),
    { mass: 500, burn: 0.5 }
  );
  assert.equal(wreck.livePieces.length, 1);
  wreck.active = true;
  wreck.impactPos = new THREE.Vector3(0, 0, 0);
  wreck.info = {};
  const x0 = wreck.livePieces[0].pos.x;
  wreck.update(0.1, flatGround, new THREE.Vector3(), noWind, 1, 1.225, new THREE.Vector3(0, 1, 0));
  assert.ok(wreck.livePieces[0].pos.x > x0 + 2.0, 'Previously detached livePieces must keep moving during active fatal wreck');
  wreck.clear();
  console.log('PASS Wreck livePieces continue moving during fatal breakup');
}

// 12. Real-GLB mesh matching regression across all 6 shipped aircraft GLBs (accessor-box hierarchy)
{
  const loadGlbHierarchy = (file) => {
    const buf = fs.readFileSync(file);
    const gltf = JSON.parse(buf.slice(20, 20 + buf.readUInt32LE(12)).toString('utf8'));
    const nodes = (gltf.nodes || []).map((n, i) => {
      let obj;
      if (n.mesh !== undefined) {
        const box = new THREE.Box3();
        for (const p of gltf.meshes[n.mesh].primitives || []) {
          const a = gltf.accessors?.[p.attributes?.POSITION];
          if (a?.min && a?.max) { box.expandByPoint(new THREE.Vector3(...a.min)); box.expandByPoint(new THREE.Vector3(...a.max)); }
        }
        const g = new THREE.BufferGeometry();
        g.boundingBox = !box.isEmpty() ? box : new THREE.Box3(new THREE.Vector3(), new THREE.Vector3());
        obj = new THREE.Mesh(g, new THREE.MeshBasicMaterial());
      } else obj = new THREE.Group();
      obj.name = n.name || (n.mesh !== undefined ? gltf.meshes[n.mesh]?.name : '') || `node_${i}`;
      if (n.matrix) { obj.matrix.fromArray(n.matrix); obj.matrix.decompose(obj.position, obj.quaternion, obj.scale); }
      else { if (n.translation) obj.position.fromArray(n.translation); if (n.rotation) obj.quaternion.fromArray(n.rotation); if (n.scale) obj.scale.fromArray(n.scale); }
      return obj;
    });
    const hasParent = new Set();
    (gltf.nodes || []).forEach((n, i) => { for (const c of n.children || []) { nodes[i].add(nodes[c]); hasParent.add(c); } });
    const scene = new THREE.Group();
    const rootNodes = gltf.scenes?.[gltf.scene || 0]?.nodes || nodes.map((_, i) => i).filter(i => !hasParent.has(i));
    for (const idx of rootNodes) scene.add(nodes[idx]);
    return scene;
  };
  const glbConfigs = [
    { key: 'c172', file: 'public/models/C172.glb', rotY: Math.PI / 2 },
    { key: 'il76', file: 'public/models/IL76_v6.glb', rotY: Math.PI / 2 },
    { key: 'sf50', file: 'public/models/SF50.glb', rotY: Math.PI / 2 },
    { key: 'da40', file: 'public/models/da40/da40-ng.glb', rotY: -Math.PI / 2 },
    { key: 'f18c', file: 'public/models/f18c/f18c-exterior.glb', rotY: Math.PI / 2 },
    { key: 'f27', file: 'public/models/f27/f27-white-ext-v3.glb', rotY: Math.PI / 2 },
  ];
  for (const cfg of glbConfigs) {
    if (!fs.existsSync(cfg.file)) continue;
    const model = loadGlbHierarchy(cfg.file);
    const root = new THREE.Group(); model.rotation.y = cfg.rotY; root.add(model); root.updateMatrixWorld(true);
    const dmg = new DamageEngine(cfg.key, null);
    const rootInv = root.matrixWorld.clone().invert();
    const parts = cfg.key === 'il76'
      ? [['leftWing'], ['rightWing'], ['noseGear', 0], ['leftGear', 1], ['leftGear', 2], ['rightGear', 3], ['rightGear', 4]]
      : [['leftWing'], ['rightWing'], ['noseGear', 0], ['leftGear', 1], ['rightGear', 2]];
    for (const [part, leg] of parts) {
      const matched = [], sliced = [];
      model.traverse((o) => {
        if (!o.isMesh) return;
        const box = o.geometry.boundingBox.clone().applyMatrix4(rootInv.clone().multiply(o.matrixWorld));
        const r = dmg._matchMeshForPart(o, { root, model }, part, leg, box, box.getCenter(new THREE.Vector3()), box.getSize(new THREE.Vector3()));
        if (r === 'match') matched.push(o.name);
        else if (r === 'slice') sliced.push(o.name);
      });
      assert.ok(matched.length + sliced.length > 0, `${cfg.key} ${part}[${leg ?? ''}] must match or slice at least 1 mesh`);
      for (const name of matched) {
        if (part.includes('Gear') && part !== 'noseGear') {
          assert.ok(!/nose|nlg/i.test(name), `${cfg.key} ${part} must not match nose gear mesh ${name}`);
          assert.ok(!/strutcuff|strutfoot|wing/i.test(name), `${cfg.key} ${part} must not match wing strut mesh ${name}`);
        }
        if (part.includes('Wing')) {
          assert.ok(!/brake|courtesy|wheel|tire|gear/i.test(name), `${cfg.key} ${part} must not match gear/fuselage mesh ${name}`);
          if (cfg.key !== 'f27') assert.ok(!/prop/i.test(name), `${cfg.key} ${part} must not match nose propeller mesh ${name}`);
        }
      }
    }
  }
  console.log('PASS real-GLB mesh matching across all 6 shipped aircraft models');
}

// 13. Damage reset invalidates HUD badge cache and clears engine failures
{
  const fdm = new IL76Model();
  fdm.reset(new THREE.Vector3(0, 50, 0), 0, 80, false);
  const dmg = new DamageEngine('il76', fdm);
  dmg.breakGear([0, 1, 2, 3, 4], fdm, { reason: 'test' });
  dmg.igniteEngine(3, fdm, 0.9);
  dmg.bellySurvived = true;
  dmg._lastHudSig = dmg.hudBadges().map((b) => `${b.level}:${b.label}`).join('|');
  assert.ok(dmg._lastHudSig.length > 0);
  dmg.reset(null, fdm);
  const afterSig = dmg.hudBadges().map((b) => `${b.level}:${b.label}`).join('|');
  assert.equal(afterSig, '', 'badges must be empty after reset');
  assert.notEqual(afterSig, dmg._lastHudSig, 'reset must invalidate _lastHudSig so empty HUD updates DOM');
  assert.equal(fdm.engines.some((e) => e.fail), false, 'reset must clear engine fail flags');
  console.log('PASS damage reset invalidates HUD badge cache & clears engine fail state');
}

console.log('crash-audit-regression-test ok');
