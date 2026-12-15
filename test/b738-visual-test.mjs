import assert from 'node:assert/strict';
import * as THREE from 'three';
import { B738Visual, B738_EYE, b738CameraPose, b738SeatCm, attachB738ExteriorLights, buildB738ExteriorWindshield } from '../src/b738visual.js';
{
  const exterior = new THREE.Group();
  const objects = Object.fromEntries(['LIGHT_position_left','LIGHT_upper_beacon','LIGHT_tail_strobe','LIGHT_ll_wing_left','LIGHT_nose_gear','LIGHT_wing_inspection_left','LIGHT_upper_beaconPIP','left_wingtip_lens'].map(name => {
    const node = new THREE.Mesh(); node.name = name; exterior.add(node); return [name,node];
  }));
  const lights = attachB738ExteriorLights(exterior);
  const switches = { navigation:true, beacon:true, strobe:true, landing:true, taxi:true, wing:true };
  const visibility = () => Object.values(objects).map(mesh => mesh.visible);
  lights.update(switches, 0, false);
  assert.deepEqual(visibility(), [true,true,true,true,false,true,false,true]);
  lights.update(switches, .6, true);
  assert.deepEqual(visibility(), [true,false,false,true,true,true,false,true]);
  lights.update({}, 0, true);
  assert.deepEqual(visibility(), [false,false,false,false,false,false,false,true]);
  lights.dispose();
}
import { b738CabinDaylight, b738LightLevels, b738McpVsText, batchB738FixedCockpit, flightDisplayUV, prepareB738CockpitMaterials, prepareB738CockpitNodes } from '../src/b738-cockpit.js';
assert.equal(b738McpVsText(false, 1200), '', 'V/S aperture blank in other modes');
assert.equal(b738McpVsText(true, -899.999), '-900');
assert.equal(b738McpVsText(true, 1200), '+1200');
assert.equal(b738McpVsText(true, 0), '+0');
assert.equal(b738McpVsText(true, NaN), '');
const cockpitJson = { materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 3 }, baseColorFactor: [1,1,1,1], metallicRoughnessTexture: { index: 4 } }, normalTexture: {index: 5}, occlusionTexture: {index: 6}, emissiveTexture: {index: 7}, extensions: { ASOBO_material_detail_map: {} } }] };
prepareB738CockpitMaterials(cockpitJson);
assert.deepEqual(cockpitJson.materials[0].pbrMetallicRoughness, { baseColorTexture: { index: 3 }, baseColorFactor: [1,1,1,1], metallicFactor: 0, roughnessFactor: 0.87 });
assert.deepEqual(cockpitJson.materials[0].extensions, {});
assert.ok(cockpitJson.extensionsUsed.includes('KHR_materials_unlit'));
assert.equal(cockpitJson.materials[0].normalTexture, undefined);
const layers = { materials: [
  { alphaMode: 'MASK', alphaCutoff: 0.45 },
  { alphaMode: 'BLEND', pbrMetallicRoughness: { baseColorFactor: [1,1,1,0.01] } },
  { extensions: { ASOBO_material_invisible: {} }, pbrMetallicRoughness: { baseColorTexture: {index: 8} } },
] };
prepareB738CockpitMaterials(layers);
assert.equal(layers.materials[0].alphaMode, 'MASK'); assert.equal(layers.materials[0].alphaCutoff, 0.45);
assert.equal(layers.materials[1].alphaMode, 'BLEND'); assert.equal(layers.materials[1].pbrMetallicRoughness.baseColorFactor[3], 0.01);
assert.equal(layers.materials[2].extras.b738Hidden, true);
assert.equal(layers.materials[2].pbrMetallicRoughness.baseColorTexture, undefined);
const panelMaps = {materials:[{name:'VC025x', pbrMetallicRoughness:{baseColorTexture:{index:0}}, normalTexture:{index:1}, occlusionTexture:{index:2}}, {name:'VCISFD', normalTexture:{index:3}}]};
prepareB738CockpitMaterials(panelMaps);
assert.equal(panelMaps.materials[0].normalTexture.index, 1);
assert.equal(panelMaps.materials[0].occlusionTexture.index, 2);
assert.equal(panelMaps.materials[1].normalTexture, undefined);
assert.throws(() => prepareB738CockpitMaterials({}), TypeError);
const cockpitNodes = { nodes: [{name: 'MCP_Honeywell_Group', mesh: 0, children: [1]}, {name: 'switch', mesh: 1, skin: 1}, {name: 'mcp Collins group', mesh: 2}] };
prepareB738CockpitNodes(cockpitNodes);
assert.deepEqual(cockpitNodes.nodes, [{name: 'MCP_Honeywell_Group', children: [1]}, {name: 'switch'}, {name: 'mcp Collins group', mesh: 2}]);
const glass = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([-1,0,-2, 1,0,-2, 1,0,2], 3));
assert.equal(flightDisplayUV(glass), true);
assert.deepEqual([...glass.getAttribute('uv').array], [0,1,1,1,1,0]);
const sharedDisplay = glass.clone();
sharedDisplay.setAttribute('position', new THREE.Float32BufferAttribute([-1,0,-2, 1,0,-2, 1,0,2, 90,0,90], 3));
sharedDisplay.setIndex([0,1,2]);
assert.ok(flightDisplayUV(sharedDisplay));
assert.deepEqual([...sharedDisplay.getAttribute('uv').array].slice(0,6), [0,1,1,1,1,0], 'unused surrounding button vertices cannot change projection');
const lightJson = {materials:['VC038 Emis OH', 'ANNUNS', 'windshield_int', 'MASTER CAUTION', 'VC034 Backlight Collins'].map(name => ({
  name, emissiveTexture:{index:0}, emissiveFactor:[1,1,1],
  pbrMetallicRoughness:{baseColorTexture:{index:1}},
}))};
prepareB738CockpitMaterials(lightJson);
const [legend, annunciator, windshield, caution, mode] = lightJson.materials;
assert.equal(legend.extras.b738Legend, true);
assert.equal(legend.emissiveTexture.index, 0);
assert.deepEqual(legend.emissiveFactor, [1,1,1]);
for (const m of [annunciator, windshield, caution]) {
  assert.equal(m.emissiveTexture, undefined);
  assert.equal(m.emissiveFactor, undefined, `${m.name} must not glow white without its map`);
  assert.equal(m.pbrMetallicRoughness.baseColorTexture.index, 1, `${m.name} retains its authored albedo`);
}
assert.equal(mode.emissiveTexture.index, 0, 'state-driven Collins mode lights still use their authored emissive map');
assert.equal(b738LightLevels().dome, .5, 'the dome starts half on');
assert.equal(b738LightLevels({dome:0}).dome, 0, 'off remains a valid user setting');
assert.deepEqual(b738LightLevels({day:-1, panel:5, dome:NaN, displays:.4}), {day:0,panel:1,dome:.5,displays:.4});
const batchRoot = new THREE.Group(), lever = new THREE.Group(), batchMat = new THREE.MeshStandardMaterial();
lever.name = 'testlever';
const marker = new THREE.Mesh(glass, batchMat), trim1 = new THREE.Mesh(glass, batchMat), trim2 = new THREE.Mesh(glass, batchMat);
trim2.position.x = .25; lever.add(marker); batchRoot.add(trim1, trim2, lever);
const batches = batchB738FixedCockpit(batchRoot, [{ tracks:[{name:'testlever.quaternion'}] }]);
assert.deepEqual(batches.stats, {sources:2,batches:1});
assert.ok(!trim1.visible && !trim2.visible && marker.visible, 'animated descendants stay separate');
const merged = batchRoot.getObjectByName('B738 fixed cockpit batch').geometry;
assert.deepEqual([...merged.getAttribute('uv').array], [0,1,1,1,1,0,0,1,1,1,1,0]);
assert.equal(merged.getAttribute('position').getX(3), -.75, 'batch preserves baked transform');
batches.dispose(); assert.ok(trim1.visible && trim2.visible && marker.visible);
const mirroredRoot = new THREE.Group();
const indexed = glass.clone().setIndex([0,1,2]);
const mirrored = new THREE.Mesh(indexed, batchMat), reflected = new THREE.Mesh(indexed, batchMat);
mirrored.scale.x = -1; reflected.scale.x = -1;
mirroredRoot.add(mirrored, reflected);
const mirrorBatch = batchB738FixedCockpit(mirroredRoot, []);
assert.deepEqual(mirrorBatch.stats, {sources:2,batches:1});
assert.deepEqual([...mirroredRoot.getObjectByName('B738 fixed cockpit batch').geometry.index.array], [0,2,1,3,5,4], 'baking a reflection keeps the same front face as Three’s negative-determinant draw');
mirrorBatch.dispose();
const flightDeck = new THREE.Group(); flightDeck.position.set(10, 0, 9);
const mount = new THREE.Group(); mount.position.set(1, 2, 3); flightDeck.add(mount);
const glazing = new THREE.MeshBasicMaterial({name:'windshield_int', transparent:true, opacity:0.06});
const pane = new THREE.Mesh(new THREE.PlaneGeometry(2, 1), glazing); mount.add(pane);
const {glass: outside, dispose: disposeOutside} = buildB738ExteriorWindshield(flightDeck);
assert.equal(outside.children.length, 2);
const seal = outside.getObjectByName('B738 windscreen seals and frame backing');
assert.equal(seal.geometry.attributes.position.count, 24, 'a watertight gasket follows all four edges without covering the pane');
assert.ok(seal.material.depthWrite && !seal.material.transparent);
assert.equal(outside.children[0].geometry, pane.geometry);
assert.equal(outside.children[0].material.transparent, false);
assert.equal(outside.children[0].material.depthWrite, true);
assert.equal(pane.material.opacity, 0.06, 'inside glass is unchanged');
assert.equal(pane.parent, mount);
outside.updateMatrixWorld(true);
assert.equal(new THREE.Raycaster(new THREE.Vector3(1,2,5), new THREE.Vector3(0,0,-1)).intersectObject(outside).length > 0, true, 'pane covers its original window opening');
assert.ok(new THREE.Raycaster(new THREE.Vector3(2.025,2,5), new THREE.Vector3(0,0,-1)).intersectObject(seal).length > 0,
  'seal covers the narrow slit beyond the pane edge');
const high = b738CameraPose({ height: 99, reach: -99 }, false), low = b738CameraPose({ height: -99, reach: 99 }, true);
assert.ok(Math.abs(high.eye.y - B738_EYE.y - .14) < 1e-8 && Math.abs(high.eye.x - B738_EYE.x + .18) < 1e-8);
assert.ok(Math.abs(low.eye.y - B738_EYE.y + .16) < 1e-8 && low.pitch < high.pitch);
assert.equal(b738SeatCm('not-a-number', 'height'), 0);
assert.ok(b738CabinDaylight(1, 0) > b738CabinDaylight(1, 1));
assert.equal(b738CabinDaylight(0, 1), 0);
let finishDisposed = false; outside.children[0].material.addEventListener('dispose', () => { finishDisposed = true; });
disposeOutside(); assert.equal(finishDisposed, true);
assert.throws(() => buildB738ExteriorWindshield(new THREE.Group()), /windshield geometry/);
const scene = new THREE.Scene(), source = new THREE.Group(); let state = null, disposed = 0, loadedUrl = '';
const visual = new B738Visual(scene, async (url, progress) => {
  loadedUrl = url; progress({ loaded: 8, total: 10 });
  return { root: source, pose: { update(fdm) { state = fdm; } }, animations: { dispose() { disposed++; } } };
});
let percent = 0;
await visual.load('prepared/model.gltf', p => { percent = p; });
assert.equal(loadedUrl, 'prepared/model.gltf'); assert.equal(percent, 0.8);
assert.equal(source.rotation.y, Math.PI / 2); assert.equal(visual.root.parent, scene);
let exteriorMatrixUpdates = 0;
source.updateMatrixWorld = () => { exteriorMatrixUpdates++; };
scene.updateMatrixWorld(true);
assert.equal(exteriorMatrixUpdates, 1, 'active exterior gets a world transform');
visual.model.visible = false;
scene.updateMatrixWorld(true);
assert.equal(exteriorMatrixUpdates, 1, 'hidden exterior skips the entire transform tree');
visual.setCockpitView(false);
scene.updateMatrixWorld(true);
assert.equal(exteriorMatrixUpdates, 2, 'exterior transforms resume on the first visible frame');
const fdm = { pos: new THREE.Vector3(100, 20, 40), quat: new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0,1,0), 0.3) };
visual.update(0.1, fdm, new THREE.Vector3(90, 5, 10));
assert.deepEqual(visual.root.position.toArray(), [10, 15, 30]); assert.ok(visual.root.quaternion.equals(fdm.quat)); assert.equal(state, fdm);
await assert.rejects(() => visual.load('again'), /already loaded/);
visual.dispose(); assert.equal(disposed, 1); assert.equal(visual.root.parent, null); assert.equal(visual.shadow.parent, null);
assert.throws(() => new B738Visual(null), TypeError);
console.log('PASS exterior-only B738 visual lifecycle, transform, progress and state bridge');
