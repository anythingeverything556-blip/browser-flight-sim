import { cp, rm, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { build } from 'vite';

// A private local test build for small aircraft; production build is untouched.
const src = resolve('public');
const dst = resolve('.scratch/da40/dist');
await rm(dst, { recursive: true, force: true });
await build({ build: { outDir: dst, copyPublicDir: false, emptyOutDir: true } });
await cp(src, dst, { recursive: true });
await stat(resolve(dst, 'models/da40/da40-ng.glb'));
console.log('DA40 private build ready at', dst);
