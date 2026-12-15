import assert from 'node:assert/strict';
import fs from 'node:fs';
import { cloudForegroundDepth, CIRRUS_ALT } from '../src/cloudlayer.js';

// The jet in front of clouds: the cloud layer must neither paint the sky's cloud onto the jet's outline nor
// leave a hole of the jet's empty march in the sky beside it (which the half-rate march rotated off the jet
// every other frame while the view turned).
const read = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');
const vc = read('../src/vclouds.js'), post = read('../src/post.js');

// march: a ray cut short by the jet/cockpit is flagged by storing -(T + 1)
assert.match(vc, /const NEAR_OBJ = '600\.0';/);
assert.match(vc, /sceneT < \$\{NEAR_OBJ\} \? vec4\(o\.rgb, -o\.a - 1\.0\) : o;/, 'near-truncated march flagged');
assert.match(vc, /bool nearObj = !centerSky && sceneT < \$\{NEAR_OBJ\};/, 'upsample uses the same range');
// upsample: flag read unfiltered, decoded, and a tap is used only by pixels of its own kind
assert.match(vc, /vec4 s = texelFetch\(tLow, ivec2\(c\), 0\);\s*bool tapNear = s\.a < -0\.5;\s*if \(tapNear\) s\.a = -s\.a - 1\.0;/);
assert.match(vc, /if \(tapNear != nearObj\) continue;/);
// empty-tile scan decodes the flag (a flagged clear texel is still empty)
assert.match(vc, /float a = c\.a < -0\.5 \? -c\.a - 1\.0 : c\.a;/);
// composite: preserve sky behind near objects, use exact scene depth only
assert.match(post, /vec4 c = cloudAt\(uv, zc\);/);
assert.doesNotMatch(post, /vec4 c = textureLod\(tClouds, uv, 0\.0\);/, 'no plain bilinear cloud upscale');
assert.match(vc, /float sceneT = cloudSky\(dz\) \? 1e12/);
assert.match(post, /cloudOccluded = uCloudMinDist > 0\.0 && !depthSky\(cd\) && depthW\(cd\) < uCloudMinDist/);
assert.match(post, /if \(abs\(log2\(1\.0 \+ z\) - lc\) >= 0\.35\) continue;/);
assert.equal(cloudForegroundDepth(3000, 1500, 3900, 1, 1), 0);
assert.equal(cloudForegroundDepth(CIRRUS_ALT, 1500, 3900, 1, 1), 0);
assert.ok(cloudForegroundDepth(11000, 1500, 3900, 1, 1) < 1500 / Math.sqrt(3));
assert.ok(cloudForegroundDepth(7200, 1500, 3900, 1, 1) > 1200);

// JS mirror of the encoding: every transmittance survives the round trip, flagged values are never mistaken for plain ones
const enc = (T, near) => (near ? -T - 1 : T), dec = (a) => (a < -0.5 ? [-a - 1, true] : [a, false]);
for (const T of [0, 0.25, 0.5, 0.999, 1]) for (const near of [false, true]) {
  const [t, n] = dec(enc(T, near)); assert.ok(Math.abs(t - T) < 1e-9 && n === near, `T ${T} near ${near}`);
}

// JS mirror of cloudAt: a jet pixel next to sky texels borrows no clouds from sky texels
const W = (z) => Math.log2(1 + Math.min(z, 6e4));
const cloudAt = (taps, zc) => { let acc = 0, ws = 0; for (const { w, z, a } of taps) { if (Math.abs(W(z) - W(zc)) >= 0.35) continue; acc += a * w; ws += w; } return ws ? acc / ws : 0; };
const edge = [{ w: 0.25, z: 6e4, a: 0.97 }, { w: 0.25, z: 6e4, a: 0.97 }, { w: 0.25, z: 25, a: 0 }, { w: 0.25, z: 26, a: 0 }];
assert.ok(cloudAt(edge, 25) < 0.01, 'jet outline keeps its own (empty) cloud');
assert.ok(cloudAt(edge, 6e4) > 0.96, 'sky beside the jet keeps the full cloud');
console.log('cloud-edge-test ok');
