// Create the bandwidth-budgeted public 737 pack from the owner's staged repaint.
// Requires python3 with Pillow (`PYTHON` may point to that interpreter).
import { readFileSync, writeFileSync, mkdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { b738HighDetailLegend, b738ImageUris, prepareB738CockpitNodes, prepareB738CockpitMaterials } from '../src/b738-cockpit.js';
import { prepareB738ExteriorMaterials } from '../src/b738-msfs-skin.js';

const base = resolve('public/models/b738');
const paint = resolve('asset-build/b738-ok-mvc');
const output = resolve('asset-build/b738-ok-mvc-web');
const names = ['PMDG_738NG3_BW_LOD0.fast.gltf.pack', 'cockpit/PMDG_737-800NG_VC.fast.gltf.pack'];
const images = [];
const manifests = [];
const assets = new Set();
for (const [i, name] of names.entries()) {
  const dir = dirname(name);
  const model = JSON.parse(gunzipSync(readFileSync(join(i === 0 ? paint : base, name))));
  const preview = structuredClone(model);
  if (i) prepareB738CockpitNodes(prepareB738CockpitMaterials(preview));
  else prepareB738ExteriorMaterials(preview);
  const used = b738ImageUris(preview);
  const dataMaps = new Set(), legends = new Set();
  const imageUri = ref => {
    const tex = preview.textures[ref?.index];
    return preview.images[tex?.extensions?.EXT_texture_webp?.source ?? tex?.source]?.uri;
  };
  for (const m of preview.materials) {
    for (const t of [m.normalTexture, m.occlusionTexture, m.pbrMetallicRoughness?.metallicRoughnessTexture]) {
      const uri = imageUri(t);
      if (uri) dataMaps.add(uri);
    }
    if (i && b738HighDetailLegend(m.name)) for (const t of [m.pbrMetallicRoughness?.baseColorTexture, m.emissiveTexture]) {
      const uri = imageUri(t);
      if (uri) legends.add(uri);
    }
  }
  const known = new Map();
  for (const image of model.images) {
    const source = image.uri;
    if (!used.has(source)) { image.uri = 'lite/unused.webp'; continue; }
    if (!known.has(source)) {
      const uri = `lite/${String(known.size).padStart(3, '0')}.webp`;
      known.set(source, uri);
      const inputDir = source.startsWith('paint-ok-mvc/') ? paint : join(base, dir);
      const isData = dataMaps.has(source);
      const dimension = i ? (isData ? 384 : legends.has(source) ? 1024 : 768) : (isData ? 512 : source.includes('paint-ok-mvc/') ? 2048 : 1024);
      images.push([join(inputDir, source), join(output, dir, uri), dimension, isData]);
    }
    image.uri = known.get(source);
  }
  images.push([null, join(output, dir, 'lite/unused.webp'), 1, false]);
  for (const b of model.buffers) assets.add(join(base, dir, b.uri));
  manifests.push([name, dir, model]);
}
const python = String.raw`
from concurrent.futures import ThreadPoolExecutor
from PIL import Image
from pathlib import Path
import json,sys

def encode(args):
 src,dst,limit,is_data=args
 dst=Path(dst); dst.parent.mkdir(parents=True,exist_ok=True)
 if src is None:
  Image.new('RGBA',(1,1),(128,128,255,255)).save(dst,lossless=True,format='WEBP'); return
 with Image.open(src) as im:
  im=im.convert('RGBA' if 'A' in im.getbands() else 'RGB')
  im.thumbnail((limit,limit), Image.Resampling.BOX if is_data else Image.Resampling.LANCZOS)
  im.save(dst,format='WEBP',lossless=is_data,quality=83,alpha_quality=100,method=4,exact=True)
with ThreadPoolExecutor(max_workers=6) as pool: list(pool.map(encode,json.load(sys.stdin)))
`;
const job = spawnSync(process.env.PYTHON || 'python3', ['-c', python], {input: JSON.stringify(images), stdio: ['pipe','inherit','inherit']});
if (job.status !== 0) throw job.error || Error('737 WebP packing failed');
let bytes = [...assets].reduce((sum, file) => sum + statSync(file).size, 0);
for (const [name, dir, model] of manifests) {
  const files = new Set();
  for (const image of model.images) {
    const path = join(output, dir, image.uri);
    files.add(path);
    image.mimeType = 'image/webp';
    image.extras = {...image.extras, b738TransferBytes:statSync(path).size};
  }
  const data = gzipSync(JSON.stringify(model));
  mkdirSync(join(output, dir), {recursive:true});
  writeFileSync(join(output, name), data);
  bytes += data.length + [...files].reduce((sum,file) => sum + statSync(file).size, 0);
}
const maximum = 47_000_000; // leave 3 MB for sound and the loading path's code
if (bytes > maximum) throw Error(`737 pack exceeds ${maximum} bytes: ${bytes}`);
console.log(`737 packed geometry + both views' textures and indices: ${bytes.toLocaleString()} bytes`);
