#!/usr/bin/env node
// Downloads the F/A-18C Hornet runtime (and optionally full test audition) assets
// into public/models/f18c/ from the hosted Earthwing Pages deployment.
// Usage:
//   node tools/fetch-f18c-assets.mjs                 # full set (runtime + test assets)
//   node tools/fetch-f18c-assets.mjs --runtime-only  # runtime models, HD paints & 12 MP3s only
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEST = path.join(ROOT, 'public', 'models', 'f18c');
const RUNTIME_ONLY = process.argv.includes('--runtime-only');
const FORCE = process.argv.includes('--force');
const CONCURRENCY = Math.max(1, Math.min(16, Number(process.env.F18C_FETCH_CONCURRENCY) || 8));

const ALLOWED_ORIGINS = [
  'https://earthwing.pages.dev',
  'https://sr71-blackbird.pages.dev',
];
const customOrigin = process.env.F18C_ASSET_ORIGIN;
const ORIGINS = customOrigin ? [customOrigin.replace(/\/+$/, '')] : ALLOWED_ORIGINS;
const AUDIO_KEYS = ['engine', 'starter', 'apu', 'gear', 'wings', 'flaps', 'hook', 'lever', 'brake', 'switch', 'check', 'caution'];
const HEADERS = { 'User-Agent': 'Earthwing-F18C-Asset-Fetcher/1.0' };

function isGlbValid(filePath) {
  try {
    const st = fs.statSync(filePath);
    if (st.size < 28) return false;
    const fd = fs.openSync(filePath, 'r');
    const hdr = Buffer.alloc(4);
    fs.readSync(fd, hdr, 0, 4, 0);
    fs.closeSync(fd);
    return hdr.readUInt32LE(0) === 0x46546c67;
  } catch {
    return false;
  }
}

function isFileValid(rel, expectedSize) {
  if (FORCE) return false;
  const full = path.join(DEST, rel);
  if (!fs.existsSync(full)) return false;
  const st = fs.statSync(full);
  if (st.size <= 0) return false;
  if (expectedSize && st.size !== expectedSize) return false;
  if (rel.endsWith('.glb')) return isGlbValid(full);
  if (rel.endsWith('.json')) {
    try { JSON.parse(fs.readFileSync(full, 'utf8')); return true; } catch { return false; }
  }
  return true;
}

async function fetchBuffer(rel) {
  let lastErr = null;
  for (const origin of ORIGINS) {
    const url = `${origin}/models/f18c/${rel}`;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(30000) });
        if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
        const ct = (res.headers.get('content-type') || '').toLowerCase();
        if (ct.includes('text/html')) throw new Error(`Unexpected HTML response for ${url}`);
        const buf = Buffer.from(await res.arrayBuffer());
        if (rel.endsWith('.glb') && (buf.length < 28 || buf.readUInt32LE(0) !== 0x46546c67)) {
          throw new Error(`Invalid GLB header for ${url}`);
        }
        return buf;
      } catch (err) {
        lastErr = err;
        await new Promise(r => setTimeout(r, 300 * (attempt + 1)));
      }
    }
  }
  throw lastErr || new Error(`Failed to fetch ${rel}`);
}

async function ensureFile(rel, expectedSize) {
  if (isFileValid(rel, expectedSize)) return { rel, skipped: true, bytes: 0 };
  const buf = await fetchBuffer(rel);
  if (expectedSize && buf.length !== expectedSize) {
    throw new Error(`Size mismatch for ${rel}: got ${buf.length}, expected ${expectedSize}`);
  }
  const full = path.join(DEST, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  const tmp = `${full}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, buf);
  fs.renameSync(tmp, full);
  return { rel, skipped: false, bytes: buf.length };
}

async function runPool(items, fn) {
  let idx = 0, downloaded = 0, skipped = 0, bytes = 0;
  const workers = Array.from({ length: Math.min(CONCURRENCY, items.length) }, async () => {
    while (true) {
      const i = idx++;
      if (i >= items.length) return;
      const [rel, expectedSize] = items[i];
      const r = await fn(rel, expectedSize);
      if (r.skipped) skipped++;
      else { downloaded++; bytes += r.bytes; }
    }
  });
  await Promise.all(workers);
  return { downloaded, skipped, bytes };
}

async function main() {
  fs.mkdirSync(DEST, { recursive: true });
  const manifests = RUNTIME_ONLY
    ? ['liveries-hd.json']
    : ['liveries-hd.json', 'liveries.json', 'banks.json'];
  for (const m of manifests) await ensureFile(m);

  const hd = JSON.parse(fs.readFileSync(path.join(DEST, 'liveries-hd.json'), 'utf8'));
  const queue = [
    ['f18c-exterior.glb', null],
    ['f18c-cockpit.glb', null],
    ...Object.entries(hd.files || {}).map(([file, meta]) => [`paint-hd/${file}`, Array.isArray(meta) ? meta[2] : null]),
    ...AUDIO_KEYS.map(k => [`audio/${k}.mp3`, null]),
  ];

  if (!RUNTIME_ONLY) {
    const liv = JSON.parse(fs.readFileSync(path.join(DEST, 'liveries.json'), 'utf8'));
    const paintFiles = [...new Set(liv.flatMap(p => (p.maps || []).map(([, file]) => file)))];
    for (const f of paintFiles) queue.push([`paint/${f}`, null]);

    const { banks } = JSON.parse(fs.readFileSync(path.join(DEST, 'banks.json'), 'utf8'));
    const clipTokens = [...new Set(banks.flatMap(b => b.items || []).filter(i => i.token && !i.unavailable).map(i => i.token))];
    for (const token of clipTokens) queue.push([`clips/${token}.ogg`, null]);
  }

  console.log(`Fetching F/A-18C assets (${RUNTIME_ONLY ? 'runtime-only' : 'full'}: ${queue.length} files)...`);
  const t0 = Date.now();
  const res = await runPool(queue, ensureFile);
  const dt = ((Date.now() - t0) / 1000).toFixed(1);
  console.log(`F/A-18C assets ready in ${dt}s: ${res.downloaded} downloaded (${(res.bytes / 1e6).toFixed(1)} MB), ${res.skipped} up to date.`);
}

main().catch(err => {
  console.error('F/A-18C asset download failed:', err.message);
  process.exit(1);
});
