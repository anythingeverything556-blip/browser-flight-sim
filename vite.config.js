import { defineConfig } from 'vite';
import { cp } from 'node:fs/promises';
import { resolve, sep } from 'node:path';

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
const publicFiltered = () => {
  let config;
  return {
    name: 'public-filtered',
    apply: 'build',
    configResolved(resolved) { config = resolved; },
    async writeBundle() {
      const source = resolve(config.root, 'public');
      // Exclude unused source/duplicate assets from dist/ (~44.7 MB) while keeping them in public/ for tests & owner archives.
      const excludedDirs = [
        resolve(source, 'models/da40/source'),
      ];
      const excludedFiles = new Set([
        resolve(source, 'models/SF50.glb'),
        resolve(source, 'models/sr71/cockpit/cockpit.gltf'),
        resolve(source, 'models/sr71/cockpit/cockpit.bin.zst.part00'),
        resolve(source, 'models/sr71/cockpit/cockpit.animations.bin.zst.part00'),
      ]);
      await cp(source, resolve(config.root, config.build.outDir), {
        recursive: true,
        filter: (p) => !excludedFiles.has(p) && !excludedDirs.some((d) => p === d || p.startsWith(d + sep)),
      });
    },
  };
};
export default defineConfig({ server: { proxy, allowedHosts: true }, preview: { proxy, allowedHosts: true }, plugins: [publicFiltered()], build: { copyPublicDir: false, chunkSizeWarningLimit: 1100, rollupOptions: { output: { manualChunks: vendor } } } });
