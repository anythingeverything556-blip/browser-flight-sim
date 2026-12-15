import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import path from 'node:path';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { Triangle, Vector3 } from 'three';
import { NOTCHES } from '../src/b738-flight.js';
import { B738AnimationController } from '../src/b738-animation.js';
import { B738PoseDriver } from '../src/b738-pose.js';
import { makeB738NoseSteering } from '../src/b738visual.js';
import { correctB738ExteriorWinding, prepareB738ExteriorMaterials, rebaseB738Skins, registerB738FlapCarriages } from '../src/b738-msfs-skin.js';

const filename = process.env.B738_SOURCE_GLTF;
if (!filename) {
  console.log('SKIP B738 surface geometry: B738_SOURCE_GLTF not set');
} else {
  globalThis.ProgressEvent ??= class ProgressEvent {};
  const source = JSON.parse(await readFile(filename, 'utf8'));
  // Check the owner BW variant on the same default, packed path a preview uses.
  // The pack may coalesce byte-identical images, so compare content, not URIs.
  const packedFile = filename.replace(/\.gltf$/i, '.fast.gltf.pack');
  const packedBytes = await readFile(packedFile).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (packedBytes) {
    const packed = JSON.parse(gunzipSync(packedBytes));
    prepareB738ExteriorMaterials(packed);
    const assignments = (gltf, nodeName) => {
      const node = gltf.nodes.find(n => n.name === nodeName);
      assert.ok(node, nodeName);
      return gltf.meshes[node.mesh].primitives.map(p => gltf.materials[p.material].name);
    };
    for (const name of ['wing', 'left_aileron001', 'right_aileron', 'rudder', 'vertical_tail', 'left_winglet', 'right_winglet']) {
      assert.deepEqual(assignments(packed, name), assignments(source, name), `${name} keeps its BW paint assignments`);
    }
    const digests = new Map();
    async function paint(gltf, name) {
      const m = gltf.materials.find(m => m.name === name);
      const refs = [m.pbrMetallicRoughness.baseColorTexture, m.normalTexture, m.occlusionTexture, m.pbrMetallicRoughness.metallicRoughnessTexture];
      return Promise.all(refs.map(async ref => {
        const texture = gltf.textures[ref.index];
        const uri = gltf.images[texture.extensions?.EXT_texture_webp?.source ?? texture.source].uri;
        assert.match(uri, /^(?:optimized-)?textures\/[A-Za-z0-9_.-]+\.webp$/);
        if (!digests.has(uri)) digests.set(uri, readFile(path.join(path.dirname(filename), uri))
          .then(bytes => createHash('sha256').update(bytes).digest('hex')));
        return {digest:await digests.get(uri), uv:ref.texCoord ?? 0};
      }));
    }
    const [left, right] = await Promise.all(['NG3 Left Wing', 'NG3 Right Wing', 'NG3 Tail'].map(async name => {
      const [actual, authored] = await Promise.all([paint(packed, name), paint(source, name)]);
      assert.deepEqual(actual, authored, `${name} keeps the authored maps and UV channels in the packed renderer`);
      return actual;
    }));
    assert.deepEqual(left, right, 'both BW wings share the authored paint and finish data, not mismatched sheets');
    console.log('PASS BW texture assignments and packed/authoring parity on wings, winglets, fin and rudder');
  } else {
    console.log('SKIP BW packed texture parity: no companion fast pack');
  }
  source.materials = []; source.textures = []; source.images = [];
  source.extensionsRequired = []; source.extensionsUsed = [];
  for (const mesh of source.meshes) for (const primitive of mesh.primitives) delete primitive.material;
  const urls = [];
  try {
    for (const buffer of source.buffers) {
      assert.equal(path.basename(buffer.uri), buffer.uri);
      buffer.uri = URL.createObjectURL(new Blob([await readFile(path.join(path.dirname(filename), buffer.uri))]));
      urls.push(buffer.uri);
    }
    const {scene, animations} = await new GLTFLoader().parseAsync(JSON.stringify(source), '');
    rebaseB738Skins(scene);
    correctB738ExteriorWinding(scene);
    registerB738FlapCarriages(scene, animations);
    for (const side of ['left', 'right']) for (const [mode, id] of [['inbd',8], ['outbd',15]]) {
      const clip = animations.find(c => c.name === `ngx_${side}_${mode}_trail_flaps`);
      const pivot = scene.getObjectByName(`flap_bone${id}_${side}`);
      const t = clip.tracks.find(t => t.name === `${pivot.name}.position`);
      assert.ok(t, 'the whole linked flap carriage has a translated pivot, not a hidden mesh');
      const start = new Vector3().fromArray(t.values).sub(pivot.position);
      const end = new Vector3().fromArray(t.values, t.values.length - 3).sub(pivot.position);
      assert.ok(start.length() > .12 && end.length() < start.length());
      assert.ok(start.clone().multiplyScalar(.90).distanceTo(end) < 1e-6);
    }
    const controller = new B738AnimationController({scene, animations});
    const pose = new B738PoseDriver(controller);
    function at(node) {
      const o = scene.getObjectByName(node);
      assert.ok(o, node);
      return o;
    }
    function edge(name, axis, direction) {
      // Pick an actual indexed vertex, not an authored pivot. Sample the same
      // vertex through all poses, including the skin transform of the aileron.
      const candidates = [];
      at(name).traverse(m => {
        if (!m.isMesh) return;
        const v = new Vector3();
        const ids = new Set(m.geometry.index.array);
        for (const id of ids) {
          m.getVertexPosition(id, v).applyMatrix4(m.matrixWorld);
          candidates.push({m, id, value: v[axis]});
        }
      });
      candidates.sort((a, b) => direction * (a.value - b.value));
      const {m, id} = candidates.at(-1);
      return () => m.getVertexPosition(id, new Vector3()).applyMatrix4(m.matrixWorld);
    }
    const apply = (input = {}, dt = 0) => {
      pose.update({gearPos:1, ...input}, dt);
      scene.updateMatrixWorld(true);
    };
    apply();
    const spanEdges = (name, side) => {
      const samples = [];
      at(name).traverse(mesh => {
        if (mesh.isMesh && mesh.geometry.index) samples.push([mesh, [...new Set(mesh.geometry.index.array)]]);
      });
      assert.ok(samples.length, `${name} has actual indexed skin or flap geometry`);
      const v = new Vector3();
      return () => {
        let min = Infinity, max = -Infinity;
        for (const [mesh, ids] of samples) for (const id of ids) {
          const x = mesh.getVertexPosition(id, v).applyMatrix4(mesh.matrixWorld).x * side;
          min = Math.min(min, x); max = Math.max(max, x);
        }
        return {min, max};
      };
    };
    const wingPairs = [
      [1, 'left_aileron001', 'left_aileron_tab', 'left_flap_outboard', 'left_outboard_flap_mini'],
      [-1, 'right_aileron', 'right_aileron_tab', 'right_outboard_flap', 'right_outboard_flap_mini'],
    ].map(([side, a, tab, ...flaps]) => ({a, aileron: spanEdges(a, side), tab: spanEdges(tab, side), flaps: flaps.map(n => spanEdges(n, side))}));
    let minClearance = Infinity;
    for (const load of [0, 1]) {
      for (let i = 0; i < 55; i++) apply({out:{nzAero:load}}, .1);
      // Flaps traverse intermediate positions, not just commanded detents.
      for (let flap = 0; flap <= 40; flap += .5) for (const ail of [-1, -.5, 0, .5, 1]) {
        apply({out:{nzAero:load}, flaps:flap, slats:flap >= 10 ? 25 : flap > 0 ? 14 : 0, surfN:{ail}});
        for (const pair of wingPairs) {
          const surface = pair.aileron(), tab = pair.tab();
          const gap = surface.min - Math.max(...pair.flaps.map(get => get().max));
          assert.ok(gap >= .02 && gap <= .25, `${pair.a}: ${gap.toFixed(3)} m span clearance at flap ${flap}, roll ${ail}, load ${load}`);
          assert.ok(tab.min > surface.min && tab.max < surface.max, `${pair.a}: balance tab stays within the aileron span`);
          minClearance = Math.min(minClearance, gap);
        }
      }
    }
    for (let i = 0; i < 70; i++) apply({}, .1);
    console.log(`PASS both ailerons clear the outboard flaps; minimum sampled span gap ${minClearance.toFixed(3)} m at two wing-flex loads`);
    // Measure the actual moving wheel mesh and strut, not only the physics flag.
    const wheel = at('nose_wheel_still');
    const az = () => wheel.getWorldQuaternion(wheel.quaternion.clone()).normalize();
    const steer = makeB738NoseSteering(scene), wheelNeutral = az();
    steer(30); scene.updateMatrixWorld(true); const wheelRight = az();
    steer(-30); scene.updateMatrixWorld(true); const wheelLeft = az();
    assert.ok(wheelRight.angleTo(wheelLeft) > 1.03, 'steering turns the actual tire left and right');
    steer(0); scene.updateMatrixWorld(true);
    assert.ok(az().angleTo(wheelNeutral) < 1e-4, 'nose tire recenters when steering is removed');
    const rud = edge('rudder', 'z', -1);
    const left = edge('left_aileron001', 'z', -1), right = edge('right_aileron', 'z', -1);
    const flaps = ['left_flap_outboard', 'right_outboard_flap', 'left_inboard_flap', 'right_inboard_flap'].map(n => edge(n, 'z', -1));
    const slats = ['left_ob_slat', 'right_ob_slat'].map(n => edge(n, 'z', 1));
    const doors = ['door_L1_main', 'door_R1_main', 'door_L2_main', 'door_R2_main', 'cargo_door_fwd', 'cargo_door_aft'].map(n => edge(n, n.startsWith('cargo') ? 'y' : 'z', -1));
    const flapRest = flaps.map(sample => sample()), slatRest = slats.map(sample => sample()), doorRest = doors.map(sample => sample());
    const elevatorEdges = ['left_elevator', 'left_elevator001'].map(name => edge(name, 'z', -1));
    const elevatorRest = elevatorEdges.map(sample => sample());
    function vertices(name) {
      const meshes = [];
      at(name).traverse(mesh => {
        if (!mesh.isMesh) return;
        const ids = mesh.geometry.index.array;
        const positions = Array.from({length:mesh.geometry.attributes.position.count}, (_, i) =>
          mesh.getVertexPosition(i, new Vector3()).applyMatrix4(mesh.matrixWorld));
        meshes.push({ ids, positions });
      });
      return meshes;
    }
    for (const [i, notch] of NOTCHES.entries()) {
      const next = NOTCHES[i + 1] || notch;
      for (const f of [0, .5]) {
        apply({flaps: notch.flap + f * (next.flap - notch.flap), slats: notch.slat + f * (next.slat - notch.slat)});
        flaps.forEach((sample, j) => assert.ok(sample().distanceTo(flapRest[j]) < 2.6, 'flap stays near its track'));
        elevatorEdges.forEach((sample, j) => assert.ok(sample().distanceTo(elevatorRest[j]) < .001, 'main-wing flaps do not drive the tail'));
      }
    }
    for (const el of [-1, -.5, 0, .5, 1, 0]) {
      apply({surfN:{el}});
      elevatorEdges.forEach((sample, i) => {
        const dy = sample().y - elevatorRest[i].y;
        assert.ok(el ? dy * Math.sign(el) > .05 * Math.abs(el) : Math.abs(dy) < .001, `elevator ${i} input=${el} vertical travel=${dy} m`);
      });
      for (const suffix of ['', '001']) {
        const triangles = vertices(`left_elevator${suffix}`).flatMap(({ids, positions}) =>
          Array.from({length:ids.length / 3}, (_, i) => new Triangle(...Array.from(ids.slice(3*i, 3*i+3), j => positions[j]))));
        const closest = new Vector3();
        const gaps = vertices(`left_elevator_trimtab${suffix}`).flatMap(({ids, positions}) =>
          [...new Set(ids)].map(i => Math.sqrt(Math.min(...triangles.map(face =>
            face.closestPointToPoint(positions[i], closest).distanceToSquared(positions[i])))))).sort((a,b) => a-b);
        assert.ok(gaps.length > 0 && gaps[Math.floor(.9 * gaps.length)] < .08,
          `elevator and its retained rigid tab must stay registered at ${el} on side ${suffix || 'left'}`);
      }
    }
    const reverser = ['NO1_reverser_cowl_helper', 'NO2_reverser_cowl_helper'].map(at), reverserRest = reverser.map(n => n.position.clone());
    const sealNames=['ngx_left_krueger_seal_door_helper','ngx_right_krueger_seal_door_helper'];
    const sealsStowed=sealNames.map(n=>at(n).quaternion.clone());
    apply({flaps:5,slats:14});
    const sealsExtended=sealNames.map(n=>at(n).quaternion.clone());
    sealsExtended.forEach((q,i)=>assert.ok(q.angleTo(sealsStowed[i]) > .15,'seal rotates out of the leading-edge flap path'));
    const kruegerAtFive = at('left_kruger_flap_helper').quaternion.clone();
    flaps.forEach((sample,i) => assert.ok(sample().distanceTo(flapRest[i]) > .05, `flap ${i} moves at the first visible notch`));
    apply({flaps:40,slats:25});
    sealsExtended.forEach((q,i)=>assert.ok(q.angleTo(at(sealNames[i]).quaternion)<1e-3,'seal stays open through full flap'));
    assert.ok(at('left_kruger_flap_helper').quaternion.angleTo(kruegerAtFive) < .0001, 'inboard leading-edge flap is fully extended at Flaps 5');
    const full = flaps.map((sample,i) => sample().sub(flapRest[i]));
    full.forEach((d,i) => assert.ok(d.y < -.25 && d.z < -.18, `full flap ${i} extends down and aft: ${d.toArray()}`));
    assert.ok(Math.abs(full[0].y-full[1].y) < .20 && Math.abs(full[2].y-full[3].y) < .20, 'both sides extend together');
    slats.forEach((sample,i) => assert.ok(sample().distanceTo(slatRest[i]) > .10, `slat ${i} deploys`));
    for (let i=0; i<35; i++) apply({onGround:true, b738Doors:{passenger:true, cargo:true}, engines:[{rev:.8},{rev:0}]},.1);
    doors.forEach((sample,i) => { const moved = sample().distanceTo(doorRest[i]); assert.ok(moved > .30, `door ${i} opens (${moved.toFixed(3)} m)`); });
    assert.ok(reverser[0].position.distanceTo(reverserRest[0]) > .30, 'left reverser sleeve translates');
    assert.ok(reverser[1].position.distanceTo(reverserRest[1]) < .001, 'untouched right reverser remains stowed');
    for (let i=0; i<35; i++) apply({onGround:false, b738Doors:{passenger:true,cargo:true}},.1);
    doors.forEach((sample,i) => assert.ok(sample().distanceTo(doorRest[i]) < .0005, `door ${i} re-seats`));
    flaps.forEach((sample,i) => assert.ok(sample().distanceTo(flapRest[i]) < .0005, `flap ${i} fully retracts`));
    const tipL = edge('left_winglet', 'x', 1), tipR = edge('right_winglet', 'x', -1);
    const wingRoot = at('wing_bone1_left').getWorldPosition(new Vector3());
    const rootMatrix = scene.matrixWorld.clone();
    const r0 = rud(), l0 = left(), a0 = right(), w0 = tipL(), w1 = tipR();
    // Culling and two-sided lighting use winding, not the glTF vertex normals.
    // Check the actual paint and decal primitives, not just the node pivots.
    for (const name of ['wing', 'rudder', 'left_aileron001', 'right_aileron', 'left_winglet', 'right_winglet']) {
      let tested = 0;
      at(name).traverse(mesh => {
        if (!mesh.isMesh) return;
        const {index, attributes:{ position, normal, uv }} = mesh.geometry;
        assert.equal(uv.count, position.count, `${mesh.name} keeps its authored texture coordinates`);
        const a = new Vector3(), b = a.clone(), face = a.clone(), avg = a.clone(), temp = a.clone();
        let count = 0, forward = 0;
        for (let k = 0; k < index.count; k += 3) {
          const i = index.getX(k), j = index.getX(k+1), l = index.getX(k+2);
          a.fromBufferAttribute(position, i); b.fromBufferAttribute(position, j); face.fromBufferAttribute(position, l);
          face.crossVectors(b.sub(a), face.sub(a));
          if (face.lengthSq() < 1e-12) continue;
          avg.fromBufferAttribute(normal, i).add(temp.fromBufferAttribute(normal, j)).add(temp.fromBufferAttribute(normal, l));
          forward += Number(face.normalize().dot(avg.normalize()) > 0.3); count++;
        }
        assert.ok(count && forward / count > 0.95, `${mesh.name}: only ${forward}/${count} painted faces are front facing`);
        tested++;
      });
      assert.ok(tested > 0);
    }
    const leftPanel = at('spoiler_2_panel_helper'), rightPanel = at('spoiler_11_panel_helper');
    const noRollPanel = at('spoiler_1_panel_helper');
    const leftRest = leftPanel.quaternion.clone(), rightRest = rightPanel.quaternion.clone(), noRollRest = noRollPanel.quaternion.clone();
    const wingInboard = at('wing_bone1_right');
    const inboardRest = wingInboard.matrixWorld.clone();
    const spoilerShift = (q, q0) => q.angleTo(q0);
    for (const sign of [-1, 1]) {
      apply({surfN:{ail:sign, rud:sign}, rollSpoil:{l:sign<0?1:0, r:sign>0?1:0}});
      assert.ok((rud().x-r0.x)*sign < -.19, `rudder trailing edge reaches the commanded ${sign} side`);
      assert.ok((left().y-l0.y)*sign < -.04 && (right().y-a0.y)*sign > .04,
        'aileron trailing edges must go opposite ways, with the commanded bank side rising');
      assert.ok(spoilerShift(leftPanel.quaternion,leftRest) * -sign > .1 || (sign>0 && spoilerShift(leftPanel.quaternion,leftRest)<.001));
      assert.ok(spoilerShift(rightPanel.quaternion,rightRest) * sign > .1 || (sign<0 && spoilerShift(rightPanel.quaternion,rightRest)<.001));
      assert.ok(spoilerShift(noRollPanel.quaternion,noRollRest)<.001, 'outboard ground spoiler does not deploy for roll');
    }
    for (const input of [-.98,-.8,-.5,-.1,-.02,0,.02,.1,.5,.8,.98,0]) {
      apply({surfN:{rud:input}});
      if (input) assert.ok((rud().x-r0.x)*input < 0 && Math.abs(rud().x-r0.x) < Math.abs(input)*.29+.003,
        `signed rudder sweep is continuous near neutral (${input}: ${rud().x-r0.x})`);
      else assert.ok(rud().distanceTo(r0)<.001, 'rudder re-centres');
    }
    assert.ok(left().distanceTo(l0)<.001 && right().distanceTo(a0)<.001, 'ailerons re-centre');
    apply({out:{nzAero:1}}, .1);
    assert.ok(tipL().y-w0.y < .5, 'wing flex must ease in, not snap');
    for (let i=0;i<30;i++) apply({out:{nzAero:1}}, .1);
    const leftFlex=tipL().y-w0.y, rightFlex=tipR().y-w1.y;
    assert.ok(leftFlex>.4 && rightFlex>.4, `authored wingtips should rise under load: ${leftFlex}, ${rightFlex}`);
    assert.ok(Math.abs(leftFlex-rightFlex)<.05, 'equal load flexes both wings symmetrically');
    assert.ok(at('wing_bone1_left').getWorldPosition(new Vector3()).distanceTo(wingRoot)<.0001 && wingInboard.matrixWorld.equals(inboardRest));
    assert.ok(scene.matrixWorld.equals(rootMatrix), 'load never moves the fuselage root');
    for (let i=0;i<60;i++) apply({}, .1);
    assert.ok(tipL().distanceTo(w0)<.001 && tipR().distanceTo(w1)<.001, 'wings settle back to the same unloaded pose');
    controller.dispose();
    console.log('PASS authored geometry: flaps/slats at notch and full travel, doors/reversers, signed rudder/ailerons, roll-spoiler isolation and symmetric wing flex');
  } finally { for (const url of urls) URL.revokeObjectURL(url); }
}
