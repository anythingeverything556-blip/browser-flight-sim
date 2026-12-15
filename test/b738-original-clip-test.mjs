// Optional local integration test: point B738_SOURCE_GLTF at a privately held model.
// This removes material references only for Node parsing; it does not modify the source.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { B738AnimationController } from '../src/b738-animation.js';
import { B738PoseDriver } from '../src/b738-pose.js';
import { hideB738NonflightEquipment, rebaseB738Skins } from '../src/b738-msfs-skin.js';
import { Vector3 } from 'three';

const filename = process.env.B738_SOURCE_GLTF;
if (!filename) {
  console.log('SKIP original clip test: B738_SOURCE_GLTF not set');
} else {
  globalThis.ProgressEvent ??= class ProgressEvent { constructor(type, init = {}) { this.type = type; Object.assign(this, init); } };
  const json = JSON.parse(await fs.readFile(filename, 'utf8'));
  json.materials = []; json.textures = []; json.images = [];
  json.extensionsRequired = []; json.extensionsUsed = [];
  for (const mesh of json.meshes) for (const primitive of mesh.primitives) delete primitive.material;
  const urls = [];
  try {
    for (const buffer of json.buffers) {
      assert.equal(path.basename(buffer.uri), buffer.uri, 'buffer must be local');
      const data = await fs.readFile(path.join(path.dirname(filename), buffer.uri));
      buffer.uri = URL.createObjectURL(new Blob([data])); urls.push(buffer.uri);
    }
    const gltf = await new GLTFLoader().parseAsync(JSON.stringify(json), '');
    hideB738NonflightEquipment(gltf.scene);
    for (const name of ['DRONE_COLLISION_OUT', 'DRONE_COLLISION_IN', 'Occluder']) {
      const object = gltf.scene.getObjectByName(name);
      if (/LOD0/i.test(filename)) assert.ok(object, `LOD0 contains expected nonvisual proxy ${name}`);
      if (object) assert.equal(object.visible, false, `${name} must not obscure the aircraft`);
    }
    for (const engine of [1, 2]) {
      for (const mode of ['slow', 'medium', 'blurred']) {
        const object = gltf.scene.getObjectByName(`7X7X_engine${engine}_${mode}_helper`);
        assert.ok(object, `source contains ${mode} fan for engine ${engine}`);
        assert.equal(object.visible, false, `alternate ${mode} fan must not overlap the still fan`);
      }
    }
    rebaseB738Skins(gltf.scene);
    const controller = new B738AnimationController(gltf);
    assert.ok(controller.names().includes('l_aileron_percent_key'));
    assert.ok(controller.names().includes('c_gear'));
    const track = gltf.animations.find(a => a.name === 'l_aileron_percent_key').tracks[0];
    const node = gltf.scene.getObjectByName(track.name.slice(0, track.name.lastIndexOf('.')));
    assert.ok(node, `actual animated node ${track.name} found`);
    controller.setClipFraction('l_aileron_percent_key', 0).evaluate();
    const start = node.quaternion.clone();
    controller.setClipFraction('l_aileron_percent_key', 1).evaluate();
    const end = node.quaternion.clone();
    assert.ok(start.angleTo(end) > 0.00001, 'the original aileron clip changes the original node pose');
    controller.dispose();
    for (const name of ['c_gear', 'l_gear', 'r_gear', 'rudder_percent_key', 'ngx_left_outbd_trail_flaps']) {
      const clip = gltf.animations.find(a => a.name === name);
      assert.ok(clip, `original clip ${name} exists`);
      const targetTrack = clip.tracks.find(t => /\.(quaternion|position|scale)$/.test(t.name));
      assert.ok(targetTrack, `${name} has a transform track`);
      const dot = targetTrack.name.lastIndexOf('.');
      const object = gltf.scene.getObjectByName(targetTrack.name.slice(0, dot));
      const property = targetTrack.name.slice(dot + 1);
      assert.ok(object, `${name} target exists`);
      const action = new B738AnimationController(gltf);
      action.setClipFraction(name, 0).evaluate();
      const before = object[property].clone();
      action.setClipFraction(name, 1).evaluate();
      const delta = property === 'quaternion' ? before.angleTo(object[property]) : before.distanceTo(object[property]);
      assert.ok(delta > 0.000001, `${name} changes its first transform target`);
      action.dispose();
    }
    const simultaneous = new B738AnimationController(gltf);
    const pose = new B738PoseDriver(simultaneous);
    pose.update({ gearPos: 1, flaps: 5, slats: 14, spoilers: 0, engines: [{n1:50}, {n1:50}], surfN: { ail: 0.2, el: -0.1, rud: 0.1 } }, 0.01);
    gltf.scene.updateMatrixWorld(true);
    const wheelNames = ['left_tyre_still_helper', 'right_tyre_still_helper', 'nose_wheel_still_b_helper'];
    const down = wheelNames.map(name => { const node = gltf.scene.getObjectByName(name); assert.ok(node, `${name} exists`); return node.getWorldPosition(new Vector3()); });
    const fan = gltf.scene.getObjectByName('7X7X_engine1_still_helper'); assert.ok(fan);
    const fanBefore = fan.quaternion.clone();
    pose.update({ gearPos: 0, flaps: 20, slats: 25, spoilers: 0.5, engines: [{n1:50}, {n1:50}], surfN: { ail: -0.2, el: 0.1, rud: -0.1 } }, 0.01);
    gltf.scene.updateMatrixWorld(true);
    for (let i = 0; i < wheelNames.length; i++) {
      const up = gltf.scene.getObjectByName(wheelNames[i]).getWorldPosition(new Vector3());
      assert.ok(up.y > down[i].y + 0.3, `${wheelNames[i]} retracts upward`);
    }
    assert.ok(fanBefore.angleTo(fan.quaternion) > 0.0001, 'engine fan moves while N1 is positive');
    for (const name of ['LMLG_wheel_chocks', 'RMLG_wheel_chocks', 'NLG_wheel_chocks']) {
      const object = gltf.scene.getObjectByName(name);
      if (object) assert.equal(object.visible, false, `${name} hidden in flight`);
    }
    // A clip changing a bone does not prove the resulting geometry is usable.
    // Check indexed (rendered) vertices after a normal clean-flight pose so
    // detached slats and elevators cannot pass as working animation.
    const vertex = new Vector3();
    const samples = new Map();
    for (const [flaps, slats] of [[0, 0], [5, 14], [20, 25]]) {
      pose.update({ gearPos: 0, flaps, slats, spoilers: 0, surfN: { ail: 0, el: 0, rud: 0 } });
      gltf.scene.updateMatrixWorld(true);
      const rootInverse = gltf.scene.matrixWorld.clone().invert();
      const lodPrefix = gltf.scene.getObjectByName('X0_left_ob_slat') ? 'X0' : 'X1';
      const elevator = gltf.scene.getObjectByName('left_elevator001') ? 'left_elevator001' : 'LEFT_ELEVATOR_1';
      for (const name of [`${lodPrefix}_left_ob_slat`, `${lodPrefix}_right_ob_slat`, elevator]) {
        const mesh = gltf.scene.getObjectByName(name);
        assert.ok(mesh?.isSkinnedMesh, `expected skinned mesh ${name}`);
        let lowest = Infinity, minX = Infinity, maxX = -Infinity;
        let first;
        const index = mesh.geometry.index;
        assert.ok(index, `${name} has indexed geometry`);
        for (let i = 0; i < index.count; i++) {
          mesh.getVertexPosition(index.getX(i), vertex);
          vertex.applyMatrix4(mesh.matrixWorld).applyMatrix4(rootInverse);
          lowest = Math.min(lowest, vertex.y);
          minX = Math.min(minX, vertex.x); maxX = Math.max(maxX, vertex.x);
          if (i === 0) first = vertex.clone();
        }
        assert.ok(lowest >= -3, `${name} is detached at flaps ${flaps}: y=${lowest.toFixed(2)} m`);
        if (name.endsWith('_left_ob_slat')) assert.ok(minX > 2 && maxX < 18, `${name} must remain by the left wing`);
        if (name.endsWith('_right_ob_slat')) assert.ok(minX > -18 && maxX < -2, `${name} must remain by the right wing`);
        if (flaps === 0) samples.set(name, first);
        if (flaps === 20 && name.includes('slat')) {
          assert.ok(first.distanceTo(samples.get(name)) > 0.01, `${name} vertices must move during slat extension`);
        }
      }
    }
    simultaneous.dispose();
    console.log(`PASS loaded ${gltf.animations.length} original exterior clips; scrubbed aileron, rudder, gear and flap tracks and checked skinned geometry`);
  } finally { for (const url of urls) URL.revokeObjectURL(url); }
}
