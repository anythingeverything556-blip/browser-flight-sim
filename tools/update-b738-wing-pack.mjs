import { createHash } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { brotliCompressSync, brotliDecompressSync, constants, gzipSync, gunzipSync } from 'node:zlib';
import { b738BytePlanes } from '../src/b738-byte-planes.js';
import { B738_WING_FLEX } from '../src/b738-surface-motion.js';
import { B738_SEALS, B738_SERVICED_CLIPS } from '../src/b738-pose.js';
import { B738_LEVER_CLIPS, b738LeverChannel } from '../src/b738-cockpit.js';

// Extend the v9 pack in place without a geometry/texture repack. Append only
// previously absent authored clips and their referenced float32 keyframes.
const args = process.argv.slice(2), cockpit = args[0] === '--cockpit';
if (cockpit) args.shift();
const part = cockpit ? 'cockpit' : 'exterior';
const sourcePath = resolve(args[0] || (cockpit ? 'public/models/b738/cockpit/PMDG_737-800NG_VC.gltf' : 'public/models/b738/PMDG_738NG3_BW_LOD0.gltf'));
const manifest = resolve(args[1] || sourcePath.replace(/\.gltf$/, '.fast.gltf.pack'));
if (manifest === sourcePath) throw Error('Manifest and source must be different files');
const source = JSON.parse(readFileSync(sourcePath, 'utf8'));
const packedBytes = readFileSync(manifest);
const packed = JSON.parse(gunzipSync(packedBytes));
const existing = new Set(packed.animations.map(c => c.name));
const selected = cockpit ? Object.values(B738_LEVER_CLIPS) : [...B738_WING_FLEX, ...B738_SERVICED_CLIPS, ...B738_SEALS];
const expected = new Set(selected.filter(name => !existing.has(name)));
const clips = source.animations.filter(clip => expected.has(clip.name));
if (clips.length !== expected.size || new Set(clips.map(c => c.name)).size !== expected.size) {
  throw Error(`All selected unique authored ${part} clips are required`);
}
if (!clips.length) { console.log(`No missing ${part} clips. Pack left unchanged.`); process.exit(0); }

const inputBuffers = new Map(), imported = new Map(), byteViews = new Map(), checks = [];
const chunks = [];
let byteLength = 0;
function appendAccessor(index, shape) {
  const accessor = source.accessors[index];
  const view = source.bufferViews[accessor?.bufferView];
  const buffer = source.buffers[view?.buffer];
  const width = { SCALAR:4, VEC3:12, VEC4:16 }[shape];
  if (accessor?.type !== shape || accessor.componentType !== 5126 || accessor.sparse ||
      !Number.isSafeInteger(accessor.count) || accessor.count < 2 || !buffer?.uri ||
      basename(buffer.uri) !== buffer.uri || (view.byteStride && view.byteStride !== width)) {
    throw Error('Unexpected source wing motion accessor');
  }
  if (imported.has(index)) return imported.get(index);
  if (!inputBuffers.has(view.buffer)) {
    const bytes = readFileSync(join(dirname(sourcePath), buffer.uri));
    if (bytes.length !== buffer.byteLength) throw Error('Source buffer length mismatch');
    inputBuffers.set(view.buffer, bytes);
  }
  const offset = (view.byteOffset || 0) + (accessor.byteOffset || 0);
  const length = accessor.count * width;
  if ((accessor.byteOffset || 0) + length > view.byteLength || offset + length > buffer.byteLength) throw Error('Invalid wing motion range');
  const bytes = inputBuffers.get(view.buffer).subarray(offset, offset + length);
  const digest = createHash('sha256').update(bytes).digest('hex');
  let packedView = byteViews.get(digest);
  if (packedView === undefined) {
    packedView = packed.bufferViews.length;
    packed.bufferViews.push({buffer: packed.buffers.length, byteOffset: byteLength, byteLength: length});
    chunks.push(bytes);
    checks.push({offset: byteLength, bytes});
    byteLength += length;
    byteViews.set(digest, packedView);
  }
  const result = packed.accessors.length;
  packed.accessors.push({...accessor, bufferView: packedView, byteOffset: 0});
  imported.set(index, result);
  return result;
}
for (const clip of clips) {
  const outputs = new Map();
  const channels = cockpit ? clip.channels.filter(c => b738LeverChannel(clip.name, source.nodes[c.target.node]?.name)) : clip.channels;
  for (const { sampler, target } of channels) {
    const shape = { rotation: 'VEC4', translation: 'VEC3' }[target.path];
    const node = source.nodes[target.node]?.name;
    const wing = B738_WING_FLEX.includes(clip.name);
    const allowed = cockpit ? b738LeverChannel(clip.name, node) : wing ? /^wing_bone[2-6]_(left|right)$/.test(node) : B738_SEALS.includes(clip.name) ? node === `${clip.name}_helper` && shape === 'VEC4' : /^(?:door_[LR][12]_|cabin_door_handle_[LR][12]_helper|cargo_door_(?:fwd|aft)_helper|NO[12]_reverser_)/.test(node);
    if (!shape || (wing && shape !== 'VEC4') || !allowed || node !== packed.nodes[target.node]?.name ||
        (outputs.has(sampler) && outputs.get(sampler) !== shape)) throw Error(`Unexpected binding in ${clip.name}: ${node}`);
    outputs.set(sampler, shape);
  }
  if (!outputs.size || (!cockpit && outputs.size !== clip.samplers.length)) throw Error(`Invalid sampler selection in ${clip.name}`);
  const selectedSamplers = Array.from(outputs.keys());
  packed.animations.push({...clip, channels: channels.map(c => ({...c, sampler: selectedSamplers.indexOf(c.sampler)})),
    samplers: selectedSamplers.map(i => {
      const s = clip.samplers[i];
      return {...s, input: appendAccessor(s.input, 'SCALAR'), output: appendAccessor(s.output, outputs.get(i))};
    })});
}
const raw = Buffer.concat(chunks, byteLength);
const options = {params:{[constants.BROTLI_PARAM_QUALITY]:8, [constants.BROTLI_PARAM_SIZE_HINT]:byteLength}};
const stride = 4; // every imported component is a float32
const candidates = [
  { zip: gzipSync(raw, {level:8}), codec:'gzip' },
  { zip: brotliCompressSync(raw, options), codec:'brotli' },
  { zip: brotliCompressSync(b738BytePlanes(raw, stride), options), codec:'brotli-delta' },
];
const {zip, codec} = candidates.sort((a,b) => a.zip.length - b.zip.length)[0];
const decoded = codec === 'gzip' ? gunzipSync(zip) : codec === 'brotli'
  ? brotliDecompressSync(zip) : Buffer.from(b738BytePlanes(brotliDecompressSync(zip), stride, true));
for (const {offset, bytes} of checks) if (!decoded.subarray(offset, offset + bytes.length).equals(bytes)) {
  throw Error('Wing animation transport changed decoded bytes');
}
const uri = `fast-${part}-${createHash('sha256').update(zip).digest('hex').slice(0,16)}.pack`;
packed.buffers.push({uri, byteLength, extras: {b738Codec:codec, transferBytes:zip.length, ...(codec === 'brotli-delta' ? {b738DeltaStride:stride} : {})}});
const next = gzipSync(JSON.stringify(packed), {level: 8});
const file = join(dirname(manifest), uri);
try { writeFileSync(file, zip, {flag:'wx'}); }
catch (error) { if (error.code !== 'EEXIST' || !readFileSync(file).equals(zip)) throw error; }
const temp = `${manifest}.${process.pid}.tmp`;
writeFileSync(temp, next, {flag:'wx'});
renameSync(temp, manifest);
console.log(`Appended ${clips.length} ${part} clips; verified ${checks.length} distinct byte ranges (${byteLength} decoded bytes). New ${part} transfer: ${zip.length + next.length - packedBytes.length} bytes.`);
