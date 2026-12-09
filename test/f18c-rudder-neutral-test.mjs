import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as T from 'three';
import { HORNET_RUDDER_NEUTRAL_DEG } from '../src/f18c-visual.js';

const glbPath = path.resolve('public/models/f18c/f18c-exterior.glb');
const buf = fs.readFileSync(glbPath);
const jsonLen = buf.readUInt32LE(12);
const gltf = JSON.parse(buf.toString('utf8', 20, 20 + jsonLen));
const binStart = 20 + jsonLen + 8;

function readVec3(accIdx) {
  const acc = gltf.accessors[accIdx];
  const bv = gltf.bufferViews[acc.bufferView];
  const off = binStart + (bv.byteOffset || 0) + (acc.byteOffset || 0);
  const stride = bv.byteStride || 12;
  const out = [];
  for (let i = 0; i < acc.count; i++) {
    out.push(new T.Vector3(buf.readFloatLE(off + i * stride), buf.readFloatLE(off + i * stride + 4), buf.readFloatLE(off + i * stride + 8)));
  }
  return out;
}

const yAxis = new T.Vector3(0, 1, 0);
const rad = Math.PI / 180;

function trailingEdgeOffsetX(nodeName, parentName, deg) {
  const node = gltf.nodes.find((n) => n.name === nodeName);
  const parent = gltf.nodes.find((n) => n.name === parentName);
  assert.ok(node && parent, `missing ${nodeName}/${parentName}`);
  const pq = new T.Quaternion(...parent.rotation);
  const pt = new T.Vector3(...parent.translation);
  const rq = pq.clone().multiply(new T.Quaternion().setFromAxisAngle(yAxis, deg * rad));
  const pts = gltf.meshes[node.mesh].primitives.flatMap((pr) => readVec3(pr.attributes.POSITION))
    .map((v) => v.clone().applyQuaternion(rq).add(pt));
  const bot = pts.filter((p) => p.y < 1.2);
  const le = bot.filter((p) => p.z > -5.3);
  const te = bot.filter((p) => p.z < -5.7);
  const leX = le.reduce((s, p) => s + p.x, 0) / le.length;
  const teX = te.reduce((s, p) => s + p.x, 0) / te.length;
  return teX - leX;
}

const leftNeutral = trailingEdgeOffsetX('Rudder_Left', 'Rudder_Left_Parent', HORNET_RUDDER_NEUTRAL_DEG.left);
const rightNeutral = trailingEdgeOffsetX('Rudder_Right', 'Rudder_Right_Parent', HORNET_RUDDER_NEUTRAL_DEG.right);
assert.ok(Math.abs(leftNeutral) < 0.005, `Rudder_Left neutral TE offset too large: ${leftNeutral.toFixed(4)}m`);
assert.ok(Math.abs(rightNeutral) < 0.005, `Rudder_Right neutral TE offset too large: ${rightNeutral.toFixed(4)}m`);

const leftRight = trailingEdgeOffsetX('Rudder_Left', 'Rudder_Left_Parent', HORNET_RUDDER_NEUTRAL_DEG.left + 26);
const leftLeft = trailingEdgeOffsetX('Rudder_Left', 'Rudder_Left_Parent', HORNET_RUDDER_NEUTRAL_DEG.left - 26);
assert.ok(leftRight < -0.15 && leftLeft > 0.15, `Rudder_Left should deflect symmetrically right/left (${leftRight.toFixed(3)}, ${leftLeft.toFixed(3)})`);
console.log('f18c-rudder-neutral-test passed', { leftNeutral: +leftNeutral.toFixed(4), rightNeutral: +rightNeutral.toFixed(4) });
