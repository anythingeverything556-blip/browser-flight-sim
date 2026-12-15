import { defineConfig } from 'vite';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, cp, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

// dev and preview servers answer /api/metar and /api/traffic the way the Cloudflare Pages functions in functions/api/ do in production
const proxy = {
  // worldwide lists map to one upstream path here (the Pages function also merges the three emergency squawks)
  '/api/traffic': { target: 'https://api.adsb.lol', changeOrigin: true, rewrite: (p) => { const q = new URL(p, 'http://x').searchParams; const list = { mil: '/v2/mil', ladd: '/v2/ladd', pia: '/v2/pia', emergency: '/v2/sqk/7700' }[q.get('list')]; return list || `/v2/point/${q.get('lat')}/${q.get('lon')}/${Math.min(250, +q.get('dist') || 54)}`; } },
  '/api/metar': { target: 'https://aviationweather.gov', changeOrigin: true, rewrite: (p) => { const u = p.replace('/api/metar', '/api/data/metar'); return u + (u.includes('?') ? '&' : '?') + 'format=json'; } },
};
// Cache the shared engine and map separately, but let Rollup split the optional
// GLTF/Draco/Meshopt loaders with the aircraft that actually uses them. A single
// node_modules vendor bucket makes every dynamic aircraft import eager again.
const vendor = (id) => {
  if (id.includes('/node_modules/three/') && !id.includes('/examples/')) return 'three';
  if (id.includes('/node_modules/leaflet/')) return 'leaflet';
};
const B738_EXTERIOR_RAW = 'PMDG_738NG3_BW_LOD0.gltf';
const B738_EXTERIOR_PACKED = 'PMDG_738NG3_BW_LOD0.fast.gltf.pack';
const B738_VC_PACKED = 'cockpit/PMDG_737-800NG_VC.fast.gltf.pack';
const B738_MODEL_BUDGET = 41_511_867;
const B738_WEB_LITE = (process.env.B738_WEB_LITE ?? '1') === '1';
const B738_PACKED_ONLY = (process.env.B738_PACKED_ONLY ?? (B738_WEB_LITE ? '1' : '0')) === '1';
const publicFiltered = () => {
  let config;
  // The owner archive retains the full textures, but a normal build must
  // match the deployed bandwidth-budgeted variant. Opt out explicitly.
  const web737 = B738_WEB_LITE;
  const repaint = process.env.B738_LIVERY || (web737 ? 'ok-mvc' : 'blue-bw');
  if (!['blue-bw', 'ok-mvc'].includes(repaint)) throw Error(`Unsupported 737 livery: ${repaint}`);
  const okMvc = repaint === 'ok-mvc';
  const compact = B738_PACKED_ONLY;
  if (web737 && (!okMvc || !compact)) throw Error('B738_WEB_LITE requires B738_LIVERY=ok-mvc and B738_PACKED_ONLY=1');
  return {
    name: 'public-filtered',
    apply: 'build',
    configResolved(resolved) { config = resolved; },
    transformIndexHtml(html) {
      return okMvc ? html.replace('<!-- b738-livery-credit -->', '<p>The 737-800 flies in <a href="https://mouseviator.com/flight-simulation/mouseviator-repaint-for-pmdg-737-800-ng-for-microsoft-flight-simulator-2024/">Mouseviator OK-MVC</a> by Radek Henys, adapted with permission for non-commercial use. Third-party artwork and trademarks remain with their respective owners.</p>') : html;
    },
    async writeBundle() {
      const source = resolve(config.root, 'public');
      // The DA40 corresponding source is required, but only the listed
      // downloads and their index belong in the public build.
      const da40Source = resolve(source, 'models/da40/source');
      const da40Downloads = ['da40-flightgear.tar.gz.part1', 'da40-flightgear.tar.gz.part2', 'da40-converter-and-fg1000.zip'];
      const excludedFiles = new Set([
        resolve(source, 'images/aircraft-b738.webp'),
        resolve(source, 'images/earthwing-b738-home-720.webp'),
        resolve(source, 'images/earthwing-b738-home-1440.webp'),
        resolve(source, 'models/SF50.glb'),
        resolve(source, 'models/sr71/cockpit/cockpit.gltf'),
        resolve(source, 'models/sr71/cockpit/cockpit.bin.zst.part00'),
        resolve(source, 'models/sr71/cockpit/cockpit.animations.bin.zst.part00'),
      ]);
      // A compact release includes the packed manifests and their payloads.
      // Blue BW stays in the owner source and is the default for other builds.
      const out = resolve(config.root, config.build.outDir), b738 = resolve(source, 'models/b738');
      const overlay = resolve(config.root, web737 ? 'asset-build/b738-ok-mvc-web' : 'asset-build/b738-ok-mvc');
      const keep = new Set([resolve(b738, 'exterior-windscreen.bin')]), replacements = new Set();
      const hasB738Owner = existsSync(b738) || existsSync(overlay);
      if (!hasB738Owner) console.warn('Public source build: private 737 model assets are not supplied; the 737 is unavailable in this build.');
      const manifests = [B738_EXTERIOR_PACKED, B738_VC_PACKED, ...(!compact && okMvc ? [B738_EXTERIOR_RAW] : [])];
      if (hasB738Owner && (compact || okMvc)) {
        for (const name of manifests) {
          const useOverlay = web737 || (okMvc && name !== B738_VC_PACKED);
          const manifest = resolve(b738, name), input = useOverlay ? resolve(overlay, name) : manifest;
          const bytes = await readFile(input);
          const model = JSON.parse(name.endsWith('.pack') ? gunzipSync(bytes) : bytes);
          if (useOverlay) replacements.add(name);
          else keep.add(manifest);
          for (const {uri} of [...model.buffers, ...model.images]) {
            if (useOverlay && /^(?:paint-ok-mvc\/PMDG_NG3_[A-Z0-9_]+|lite\/(?:\d{3}|unused))\.webp$/.test(uri)) {
              const relative = resolve(overlay, dirname(name), uri).slice(overlay.length + 1);
              if (!(await stat(resolve(overlay, relative))).isFile()) throw Error(`Missing 737 repaint asset: ${uri}`);
              replacements.add(relative);
              continue;
            }
            const folder = dirname(manifest), asset = resolve(folder, uri);
            if (!asset.startsWith(folder + sep) || !(await stat(asset)).isFile()) throw Error(`Invalid 737 model asset: ${uri}`);
            for (let p = asset; p.startsWith(b738 + sep); p = dirname(p)) keep.add(p);
          }
        }
      }
      const b738Sounds = resolve(b738, 'sounds');
      await cp(source, out, {
        recursive: true,
        filter: (p) => !excludedFiles.has(p) && p !== da40Source && !p.startsWith(da40Source + sep) &&
          (!compact || !p.startsWith(b738 + sep) || keep.has(p) || p === b738Sounds || p.startsWith(b738Sounds + sep)),
      });
      const da40SourceOut = resolve(out, 'models/da40/source');
      await mkdir(da40SourceOut, { recursive: true });
      await copyFile(resolve(da40Source, 'index.html'), resolve(da40SourceOut, 'index.html'));
      const checksums = [];
      for (const name of da40Downloads) {
        const bytes = await readFile(resolve(da40Source, name));
        await writeFile(resolve(da40SourceOut, name), bytes);
        checksums.push(`${createHash('sha256').update(bytes).digest('hex')}  ${name}`);
      }
      await writeFile(resolve(da40SourceOut, 'SHA256SUMS.txt'), checksums.join('\n') + '\n');
      // Copy only referenced, approved WebPs and the remapped manifest(s), not
      // the vendor package, research folders, or any extra livery contents.
      for (const name of replacements) {
        const target = resolve(out, 'models/b738', name);
        await mkdir(dirname(target), { recursive: true });
        await copyFile(resolve(overlay, name), target);
      }
      if (web737 && hasB738Owner) {
        const folder = resolve(out, 'models/b738');
        const entries = await readdir(folder, {recursive:true, withFileTypes:true});
        // Count the whole graph, including shared/unused files, metadata and the
        // extra exterior windscreen. Independent on-demand audio is not a model.
        const totals = { exterior:0, cockpit:0, sounds:0 };
        for (const entry of entries.filter(e => e.isFile())) {
          const path = resolve(entry.parentPath, entry.name);
          const group = path.startsWith(resolve(folder, 'cockpit') + sep) ? 'cockpit'
            : path.startsWith(resolve(folder, 'sounds') + sep) ? 'sounds' : 'exterior';
          if (group !== 'sounds' && /\.(?:gltf|bin)$/i.test(entry.name) && path !== resolve(folder, 'exterior-windscreen.bin')) {
            throw Error(`Raw asset in packed-only 737 output: ${entry.name}`);
          }
          totals[group] += (await stat(path)).size;
        }
        const bytes = totals.exterior + totals.cockpit;
        if (bytes > B738_MODEL_BUDGET) throw Error(`737 models exceed the ${B738_MODEL_BUDGET}-byte cap: ${bytes} bytes`);
        console.log(`737 compact models: ${totals.exterior} exterior + ${totals.cockpit} cockpit = ${bytes} bytes; control audio: ${totals.sounds} bytes separately`);
      }
    },
  };
};
export default defineConfig({
  define: { __B738_PACKED_ONLY__: JSON.stringify(B738_PACKED_ONLY) },
  server: { proxy, allowedHosts: true }, preview: { proxy, allowedHosts: true }, plugins: [publicFiltered()],
  // Keep the decoder beside its relative Wasm URL in dev. Prebundling it
  // into .vite/deps leaves the 737's geometry worker requesting an HTML 404.
  optimizeDeps: { exclude: ['brotli-dec-wasm'] },
  build: { copyPublicDir: false, chunkSizeWarningLimit: 1100, rollupOptions: { input: { main: fileURLToPath(new URL('./index.html', import.meta.url)), guidance: fileURLToPath(new URL('./guidance.html', import.meta.url)) }, output: { manualChunks: vendor } } },
});
