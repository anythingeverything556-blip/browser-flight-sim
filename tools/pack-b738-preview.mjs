import { readFileSync, writeFileSync, mkdirSync, readdirSync, copyFileSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';
import { gzipSync, gunzipSync, brotliCompressSync, brotliDecompressSync, constants } from 'node:zlib';
import { createHash } from 'node:crypto';
import { prepareB738CockpitNodes, B738_COCKPIT_CLIPS } from '../src/b738-cockpit.js';
import { B738_POSE_CLIPS } from '../src/b738-pose.js';
import { pruneB738StowedExterior } from '../src/b738-msfs-skin.js';
import { b738BytePlanes } from '../src/b738-byte-planes.js';

// Preview transport optimization. No source files or textures are rewritten.
// Add a download-size index and coalesce byte-identical images in an existing
// geometry manifest. Optionally install smaller, pixel-verified WebP encodes
// from an offline staging folder (the build operator verifies equivalence).
if (process.argv[2] === '--texture-index') {
  const [, , , model, manifest, out, verified] = process.argv;
  if (!model || !manifest || !out) throw Error('Usage: --texture-index MODEL.gltf MANIFEST.pack OUT_DIR [VERIFIED_WEBP_DIR]');
  const json = JSON.parse(gunzipSync(readFileSync(manifest)));
  const files = verified ? readdirSync(verified) : [];
  const images = new Map();
  for (const img of json.images) {
    if (!/^textures\/[A-Za-z0-9_.-]+\.webp$/.test(img.uri)) throw Error('Expected an external WebP source');
    const source = readFileSync(join(dirname(model), img.uri));
    const hash = createHash('sha256').update(source).digest('hex');
    let record = images.get(hash);
    if (!record) {
      const stem = basename(img.uri, extname(img.uri));
      const override = files.find(f => new RegExp(`^${stem}-[a-f0-9]{16}\\.webp$`).test(f));
      record = { uri: img.uri, size: source.length };
      if (override) {
        const packed = readFileSync(join(verified, override));
        const digest = createHash('sha256').update(packed).digest('hex').slice(0, 16);
        if (override !== `${stem}-${digest}.webp` || packed.length >= source.length) throw Error(`Invalid verified WebP: ${override}`);
        record = { uri: `optimized-textures/${override}`, size: packed.length };
        mkdirSync(join(out, 'optimized-textures'), { recursive: true });
        copyFileSync(join(verified, override), join(out, record.uri));
      }
      images.set(hash, record);
    }
    img.uri = record.uri;
    img.extras = { ...img.extras, b738TransferBytes: record.size };
  }
  writeFileSync(join(out, basename(manifest)), gzipSync(Buffer.from(JSON.stringify(json)), { level: 8 }));
  process.exit(0);
}
const [, , source, out, kind] = process.argv;
if (!source || !out || !['exterior', 'cockpit'].includes(kind)) throw Error('Usage: pack-b738-preview.mjs SOURCE.gltf OUT_DIR exterior|cockpit');
const j = JSON.parse(readFileSync(source));
const original = j.buffers.map(({uri, byteLength}) => {
  if (uri !== basename(uri)) throw Error('Expected a local buffer');
  const b = readFileSync(join(dirname(source), uri));
  if (b.length !== byteLength) throw Error('Buffer size mismatch');
  return b;
});
if (kind === 'cockpit') prepareB738CockpitNodes(j);
else pruneB738StowedExterior(j);
const clips = kind === 'cockpit' ? B738_COCKPIT_CLIPS : B738_POSE_CLIPS;
j.animations = j.animations.filter(a => clips.includes(a.name));
if (j.animations.some(a => a.channels.some(c => c.target.path === 'weights' && j.nodes[c.target.node]?.mesh == null))) {
  throw Error('A retained morph track needs a pruned mesh');
}
const used = new Set();
for (const n of j.nodes) {
  if (n.mesh !== undefined) for (const p of j.meshes[n.mesh].primitives) {
    if (p.extensions?.KHR_draco_mesh_compression) throw Error('Unexpected compressed primitive');
    for (const a of Object.values(p.attributes)) used.add(a);
    for (const t of p.targets || []) for (const a of Object.values(t)) used.add(a);
    if (p.indices !== undefined) used.add(p.indices);
  }
  const s = j.skins?.[n.skin];
  if (s?.inverseBindMatrices !== undefined) used.add(s.inverseBindMatrices);
}
for (const a of j.animations) for (const s of a.samplers) { used.add(s.input); used.add(s.output); }
if (j.images.some(i => i.bufferView !== undefined)) throw Error('Expected external unchanged textures');
const groups = new Map();
const widths = {5120:1, 5121:1, 5122:2, 5123:2, 5125:4, 5126:4};
const sizes = {SCALAR:1, VEC2:2, VEC3:3, VEC4:4, MAT4:16};
for (const i of used) {
  const a = j.accessors[i], v = j.bufferViews[a.bufferView];
  if (!v || a.sparse) throw Error('Unexpected sparse or unbacked accessor');
  const width = widths[a.componentType] * sizes[a.type], lo = a.byteOffset || 0;
  const hi = lo + (a.count - 1) * (v.byteStride || width) + width;
  if (!width || hi > v.byteLength || lo < 0) throw Error('Invalid accessor bounds');
  if (!groups.has(a.bufferView)) groups.set(a.bufferView, []);
  groups.get(a.bufferView).push([lo, hi, a]);
}
const views = [], chunks = [], checks = [], buckets = new Map();
let batch = [], size = 0, transferred = 0, decoded = 0;
const codec = process.env.B738_PACK_CODEC === 'gzip' ? 'gzip' : 'brotli';
j.buffers = [];
mkdirSync(out, {recursive:true});
function flush(width) {
  if (!size) return;
  const raw = Buffer.concat(batch, size);
  const compress = data => brotliCompressSync(data, {params:{[constants.BROTLI_PARAM_QUALITY]:8, [constants.BROTLI_PARAM_SIZE_HINT]:data.length}});
  let zip = codec === 'gzip' ? gzipSync(raw, {level:7}) : compress(raw);
  let stride = 0;
  if (codec === 'brotli' && width > 1 && size % width === 0) {
    const filtered = compress(b738BytePlanes(raw, width));
    if (filtered.length < zip.length) { zip = filtered; stride = width; }
  }
  const unpacked = Buffer.from(codec === 'gzip' ? gunzipSync(zip) : stride
    ? b738BytePlanes(brotliDecompressSync(zip), stride, true) : brotliDecompressSync(zip));
  if (!raw.equals(unpacked)) throw Error('Geometry transport changed bytes');
  const hash = createHash('sha256').update(zip).digest('hex').slice(0, 16);
  // An opaque suffix avoids static servers applying HTTP Content-Encoding
  // automatically; the app decompresses exactly one transport layer.
  const uri = `fast-${kind}-${hash}.pack`;
  writeFileSync(join(out, uri), zip);
  j.buffers.push({uri, byteLength:raw.length, extras:{b738Codec:stride ? 'brotli-delta' : codec, transferBytes:zip.length, ...(stride ? {b738DeltaStride:stride} : {})}});
  chunks.push(unpacked); decoded += raw.length; transferred += zip.length;
  size = 0; batch = [];
}
for (const [index, intervals] of groups) {
  const v = j.bufferViews[index], base = v.byteOffset || 0, sourceBin = original[v.buffer];
  intervals.sort((a,b)=>a[0]-b[0]);
  for (let i = 0; i < intervals.length;) {
    const alignment = v.byteStride || 4;
    const startOf = x => Math.floor(x / alignment) * alignment;
    const endOf = x => v.byteStride ? Math.ceil(x / alignment) * alignment : x;
    let k = i + 1, lo = startOf(intervals[i][0]), hi = endOf(intervals[i][1]);
    while (k < intervals.length && startOf(intervals[k][0]) <= hi + 32) hi = Math.max(hi, endOf(intervals[k++][1]));
    if (hi > v.byteLength) throw Error('Interleaved source view lacks full strides');
    const bytes = sourceBin.subarray(base + lo, base + hi);
    if (bytes.length !== hi-lo) throw Error('Truncated source view');
    const [start, end, a] = intervals[i];
    const inferred = k === i + 1 && end - start === bytes.length ? widths[a.componentType] * sizes[a.type] : 1;
    let width = codec === 'brotli' ? v.byteStride || inferred : 1;
    if (bytes.length % width || (width % 4 && bytes.length % 4) || width > 64) width = 1;
    const label = `${v.target || 0}:${width}`;
    if (!buckets.has(label)) buckets.set(label, {width, entries:[]});
    buckets.get(label).entries.push({ v, bytes, lo, intervals:intervals.slice(i, k), sourceBin, base });
    i = k;
  }
}
for (const {width, entries} of buckets.values()) {
  for (const {v, bytes, lo, intervals, sourceBin, base} of entries) {
    if (size && size + bytes.length > 10 * 1024 * 1024) flush(width);
    const pad = (-size) & 3;
    if (pad) { batch.push(Buffer.alloc(pad)); size += pad; }
    const dest = views.length;
    views.push({...v, buffer:j.buffers.length, byteOffset:size, byteLength:bytes.length});
    batch.push(bytes); size += bytes.length;
    for (const [start, end, a] of intervals) {
      a.bufferView = dest; a.byteOffset = start - lo;
      checks.push([a, sourceBin.subarray(base+start, base+end)]);
    }
  }
  flush(width);
}
for (const [a, bytes] of checks) {
  const v = views[a.bufferView], start = v.byteOffset + a.byteOffset;
  if (!chunks[v.buffer].subarray(start,start+bytes.length).equals(bytes)) throw Error('Accessor changed');
}
// Unused mesh definitions are not visited by GLTFLoader. Clear any dangling
// references to old buffer views without shifting source accessor indices.
j.accessors = j.accessors.map((a,i)=>used.has(i) ? a : {componentType:5126, type:'SCALAR', count:1});
j.bufferViews = views;
writeFileSync(join(out, basename(source).replace(/\.gltf$/, '.fast.gltf.pack')), gzipSync(Buffer.from(JSON.stringify(j)), {level:8}));
console.log(`${kind}: ${checks.length} byte-verified accessors, ${original.reduce((n,b)=>n+b.length,0)} source binary bytes → ${transferred} transferred (${decoded} decoded, ${chunks.length} chunks)`);
