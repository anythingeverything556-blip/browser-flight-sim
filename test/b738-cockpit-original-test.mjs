// Optional regression using the privately prepared source cockpit.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { gunzipSync, brotliDecompressSync } from 'node:zlib';
import { b738BytePlanes } from '../src/b738-byte-planes.js';
import { B738_LEVER_CLIPS, b738LeverChannel, b738LeverPhases } from '../src/b738-cockpit.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { B738AnimationController } from '../src/b738-animation.js';
const filename = process.env.B738_COCKPIT_GLTF;
if (!filename) { console.log('SKIP original cockpit clip test: B738_COCKPIT_GLTF not set'); }
else {
  globalThis.ProgressEvent ??= class ProgressEvent { constructor(type, init = {}) { this.type = type; Object.assign(this, init); } };
  const json = JSON.parse(await fs.readFile(filename, 'utf8'));
  json.materials = []; json.textures = []; json.images = []; json.extensionsRequired = []; json.extensionsUsed = [];
  for (const mesh of json.meshes) for (const primitive of mesh.primitives) delete primitive.material;
  const urls = [];
  try {
    for (const buffer of json.buffers) {
      assert.equal(path.basename(buffer.uri), buffer.uri);
      buffer.uri = URL.createObjectURL(new Blob([await fs.readFile(path.join(path.dirname(filename), buffer.uri))])); urls.push(buffer.uri);
    }
    const gltf = await new GLTFLoader().parseAsync(JSON.stringify(json), '');
    const c = new B738AnimationController(gltf);
    const names = ['yokes_l_r_ca','yokes_l_r_fo','yokes_fore_aft_ca','yokes_fore_aft_fo','ngx_rudder_pedals_l_r'];
    for (const name of names) { assert.ok(c.clips.has(name), `${name} exists`); c.setClipFraction(name, 0); }
    c.evaluate();
    const track = c.clips.get('yokes_l_r_ca').tracks[0], dot = track.name.lastIndexOf('.');
    const node = gltf.scene.getObjectByName(track.name.slice(0, dot)), prop = track.name.slice(dot + 1);
    assert.ok(node); const before = node[prop].clone();
    for (const name of names) c.setClipFraction(name, 1);
    c.evaluate();
    const diff = prop === 'quaternion' ? before.angleTo(node[prop]) : before.distanceTo(node[prop]);
    assert.ok(diff > 1e-6, 'captain yoke moves with roll input');
    c.dispose();
    const levers = Object.values(B738_LEVER_CLIPS);
    const original = gltf.animations.filter(a => levers.includes(a.name)).map(a => {
      const copy = a.clone(); copy.tracks = copy.tracks.filter(t => b738LeverChannel(copy.name, t.name.split('.')[0]));
      assert.ok(copy.tracks.length); return copy;
    });
    assert.equal(original.length, levers.length);
    const scrub = new B738AnimationController({ scene:gltf.scene, animations:original });
    const reference = new Map(), current = new Map();
    for (const a of original) { scrub.setClipFraction(a.name, 0); const n = gltf.scene.getObjectByName(`${a.name}_helper`); current.set(a.name, n); }
    scrub.evaluate(); for (const [name, n] of current) reference.set(name, {q:n.quaternion.clone(), p:n.position.clone()});
    const phases = b738LeverPhases({flapCmd:8, gearDown:true, spoilers:.8, throttle:.6, leverTrim:[-.1,.1], engines:[{rev:1},{rev:1}], brakes:.9});
    for (const [key, phase] of Object.entries(phases)) scrub.setClipFraction(B738_LEVER_CLIPS[key], phase);
    scrub.evaluate();
    for (const [name,n] of current) assert.ok(reference.get(name).q.angleTo(n.quaternion) > .03 || reference.get(name).p.distanceTo(n.position) > .01, `${name} moves`);
    const forward = current.get(B738_LEVER_CLIPS.thrust1);
    const leverZ = throttle => {
      scrub.setClipFraction(B738_LEVER_CLIPS.thrust1, b738LeverPhases({throttle}).thrust1);
      scrub.evaluate();
      return forward.localToWorld(forward.position.clone().set(0, .25, 0)).z;
    };
    assert.ok(leverZ(1) - leverZ(0) > .20, 'higher thrust moves the modeled lever toward the nose');
    scrub.dispose();
    const pack = JSON.parse(gunzipSync(await fs.readFile(filename.replace(/\.gltf$/, '.fast.gltf.pack'))));
    const cache = new Map();
    const bytes = async (model, ai) => {
      const a = model.accessors[ai], v = model.bufferViews[a.bufferView], b = model.buffers[v.buffer];
      if (!cache.has(b.uri)) {
        let raw = await fs.readFile(path.join(path.dirname(filename), b.uri));
        const codec = b.extras?.b738Codec;
        if (codec === 'gzip') raw = gunzipSync(raw);
        if (codec === 'brotli' || codec === 'brotli-delta') raw = brotliDecompressSync(raw);
        if (codec === 'brotli-delta') raw = Buffer.from(b738BytePlanes(raw, b.extras.b738DeltaStride, true));
        cache.set(b.uri, raw);
      }
      const offset = (v.byteOffset || 0) + (a.byteOffset || 0);
      return cache.get(b.uri).subarray(offset, offset + a.count * ({SCALAR:4,VEC3:12,VEC4:16}[a.type]));
    };
    const source = JSON.parse(await fs.readFile(filename,'utf8'));
    for (const a of pack.animations.filter(a => levers.includes(a.name))) {
      const b = source.animations.find(s => s.name === a.name);
      for (const c of a.channels) {
        const d = b.channels.find(t => t.target.node === c.target.node && t.target.path === c.target.path);
        for (const k of ['input','output']) assert.deepEqual(await bytes(pack,a.samplers[c.sampler][k]), await bytes(source,b.samplers[d.sampler][k]));
      }
    }
    assert.equal(pack.animations.filter(a => levers.includes(a.name)).length, levers.length);
    console.log(`PASS ${gltf.animations.length} cockpit source clips inventoried; yokes, pedal axes and nine independent source-matched lever clips move`);
  } finally { for (const url of urls) URL.revokeObjectURL(url); }
}
