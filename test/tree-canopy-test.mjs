import assert from 'node:assert/strict';
import fs from 'node:fs';

// Forest canopy from satellite photos sits near 3 % reflectance; through the filmic tone
// curve that rendered as black blobs. Dark canopies are lifted to ~9 % (hue kept), lighter
// trees are untouched, and the lift is capped.
const src = fs.readFileSync(new URL('../src/trees.js', import.meta.url), 'utf8');
const m = src.match(/vTint \*= clamp\(([0-9.]+) \/ max\(tintLum, 1e-4\), 1\.0, ([0-9.]+)\);/);
assert.ok(m, 'canopy lift present in the tree vertex shader');
const [target, cap] = [+m[1], +m[2]];
assert.ok(target >= 0.06 && target <= 0.12 && cap <= 3, `target ${target}, cap ${cap}`);
assert.ok(src.indexOf('float tintLum = dot(vTint') > src.indexOf('vTint = pow(mix(vec3(luminance), tint, 0.69)'), 'lift applies after the sRGB to linear step');

// Mirror of the shader maths for the photo colours the tree worker produces.
const lin = (c) => c ** 2.2, lum = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
const vTint = (rgb) => { const l = lum(rgb); const t = rgb.map((c) => lin(l + (c - l) * 0.69)); const k = Math.min(cap, Math.max(1, target / Math.max(lum(t), 1e-4))); return t.map((c) => c * k); };
const spruce = vTint([0.114, 0.239, 0.128]); // mean measured over Zurich forest
assert.ok(lum(spruce) > 0.07, `dark conifer canopy lifted to about twice its photo value (${lum(spruce).toFixed(3)})`);
assert.ok(spruce[1] > spruce[0] && spruce[1] > spruce[2], 'still green');
const birch = [0.45, 0.6, 0.35], b0 = vTint(birch);
assert.deepEqual(b0.map((v) => +v.toFixed(5)), birch.map((c) => { const l = lum(birch); return +lin(l + (c - l) * 0.69).toFixed(5); }), 'light canopy unchanged');
assert.match(src, /flashBase = vTint \* t\.rgb \* 1\.12/, 'impostor uses unlit colour for lightning');
assert.match(src, /flashBase = base;[\s\S]*col \+= flashBase \* flashIllumination\(transpose\(mat3\(viewMatrix\)\) \* vMV\)/, 'near and impostor trees receive camera-relative lightning');
console.log('tree-canopy-test ok');
