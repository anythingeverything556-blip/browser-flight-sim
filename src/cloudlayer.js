// Cumulus towers need real vertical stature: 1400 m of cauliflower at scattered cover, building to 2400 m tall billowing towers as
// coverage closes into banks (the flat-ish shadowed floors and domed tops come from the shape profile in the noise/shaders).
export const cloudTop = (base, cover) => base + 1400 + 1000 * cover;
export const CIRRUS_ALT = 9500;
// A shell cannot be hit sooner than its radial distance from the eye. Turn
// that bound into view-axis depth using the widest ray in the whole frustum.
export function cloudForegroundDepth(alt, base, top, tanX, tanY) {
  const toDeck = Math.max(0, base - alt, alt - top);
  return Math.max(0, Math.min(toDeck, Math.abs(alt - CIRRUS_ALT)) - 2) / Math.hypot(1, tanX, tanY);
}
export const CLOUD_DEPTH_GLSL = `
uniform float uCloudMinDist;
bool cloudSky(float d) { return depthSky(d) || depthW(d) < uCloudMinDist; }
`;
export const clearSkyEdge = (cover) => {
  const t = Math.min(1, Math.max(0, (cover - 0.85) / 0.15));
  return 0.38 - 0.03 * t * t * (3 - 2 * t);
};
export const CLEAR_SKY_WIDTH = 0.08;
// The sky is clear only once the final wisps are imperceptible. Same envelope for all renderers.
export const MIN_CLOUD_COVER = 0.004;
export const CLOUD_FADE_GLSL = `float cloudFade(float cover) { return smoothstep(${MIN_CLOUD_COVER.toFixed(3)}, 0.22, cover); }`;
// Integrate wind, do not multiply the current wind by elapsed app time (a preset then teleports the field).
// v and offset use x/z coordinates (Vector2.y is z). Integrate the exponential blend analytically.
export function advectClouds(v, offset, targetX, targetZ, dt) {
  const tau = 2.5, tail = -tau * Math.expm1(-dt / tau), k = tail / tau;
  offset.x += targetX * dt + (v.x - targetX) * tail;
  offset.y += targetZ * dt + (v.y - targetZ) * tail;
  v.x += (targetX - v.x) * k;
  v.y += (targetZ - v.y) * k;
}

// Where the cloud field sits on the Earth. The clouds are drawn at (position relative to the world origin) + anchor - wind * time, and the
// world origin moves to every spawn, so without an anchor every flight, at every airport, on every day, showed the same cloud field round
// the aircraft. The anchor is the origin's absolute position (same map projection as geo.js) plus a per-day shift: the same place on the
// same day shows the same sky, other places and other days do not. Wrapped to ANCHOR_WRAP so the GPU's 32-bit floats stay precise
// (a wrap boundary only matters between two origins, never inside one flight). evo0 starts the clouds' slow growth at a per-day phase.
export const ANCHOR_WRAP = 524288;
// The cloud field's offset (anchor + camera - wind * time) is ~10^5-10^6 m. Fed to the GPU whole, every noise lookup started at a texture
// coordinate in the hundreds (tens of thousands of texels), where the Direct3D texture units' fixed-point addressing (Chrome on Windows)
// made the clouds grainy and flicker. The noise textures repeat every 1.0, so the shaders get only the fractional part of offset * scale
// for each lookup (worked out here in double precision) and add it to coordinates built from small camera-relative positions.
const fr = (v) => v - Math.floor(v);
// Each horizontal texture lookup and its fractional origin use the exact same basis.
// Cirrus uses crossing headings instead of two fixed east-west stretches.
export function cloudTexOffsets(ox, oz, out = [new Float64Array(4), new Float64Array(4), new Float64Array(4)]) {
  const [a, b, c] = out;
  a[0] = fr(ox / 3200); a[1] = fr(oz / 3200); a[2] = fr((0.8 * ox - 0.6 * oz) / 7800); a[3] = fr((0.6 * ox + 0.8 * oz) / 7800);
  b[0] = fr(ox / 1550); b[1] = fr(oz / 1550); b[2] = fr(ox / 760); b[3] = fr(oz / 760);
  c[0] = fr((.8 * ox - .6 * oz) / 21600); c[1] = fr((.6 * ox + .8 * oz) / 12800);
  c[2] = fr((.6 * ox + .8 * oz) / 11200); c[3] = fr((-.8 * ox + .6 * oz) / 7900);
  return out;
}
// A deterministic, world-anchored field, not rows of spawn points or frame-to-frame RNG.
// Rotated, differently scaled octaves and a two-axis domain warp break the grid's
// orientation. The coverage and height fields are shared by visible and shadow passes.
export const CLOUD_FIELD_GLSL = `
float wxHash(vec2 p) {
  vec3 v = fract(vec3(p.x, p.y, p.x + p.y) * vec3(.1031,.11369,.13787));
  v += dot(v, v.yzx + 19.19);
  return fract((v.x + v.y) * v.z);
}
float wxNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f*f*f*(f*(f*6.0-15.0)+10.0);
  return mix(mix(wxHash(i), wxHash(i+vec2(1,0)), f.x),
             mix(wxHash(i+vec2(0,1)), wxHash(i+vec2(1,1)), f.x), f.y);
}
vec2 weatherMap(vec2 xz) {
  const mat2 r = mat2(.80,.60,-.60,.80);
  const mat2 s = mat2(.36,-.932952,.932952,.36);
  vec2 p = xz / 12300.0;
  vec2 warp = vec2(wxNoise(s*p*.82+vec2(21.7,4.2)), wxNoise(r*p*.73+vec2(3.1,39.0)));
  vec2 q = p + (warp-.5)*1.85;
  float broad = wxNoise(s*p*.23+vec2(9.4,1.7));
  float cells = wxNoise(r*q+vec2(1.1,12.3));
  float detail = wxNoise(s*q*2.31+vec2(8.6,18.4));
  float cover = .19*broad + .52*cells + .29*detail;
  float height = .66*wxNoise(r*q*.67+vec2(13.7,5.1)) + .34*detail;
  return vec2(cover, height);
}
vec2 cloudWetness(float cover, float fieldValue) {
  float closed = smoothstep(.82,1.0,cover);
  // Mid-coverage weather should leave genuinely clear gaps, not a faint deck
  // stretched between every cloud. Only broken/overcast weather fills the gaps.
  float edge = mix(.65,.31,smoothstep(.12,.95,cover));
  float clearWeight = mix(smoothstep(edge-.025,edge+.12,fieldValue),1.0,closed);
  float localCover = mix(clamp(cover*(.42+1.08*smoothstep(.33,.79,fieldValue)),0.0,1.0),1.0,closed);
  return vec2(clearWeight,localCover);
}
float cloudHeightProfile(float hn, vec2 wx, float closed) {
  // The reported base is the lower envelope. Different puffs lift off at
  // slightly different heights; a wet overcast still forms a contiguous deck.
  float lift = mix(.075*wx.y*wx.y+.046*wx.x,0.0,closed);
  float lower = smoothstep(lift,lift+mix(.135,.087,closed),hn);
  float cap = mix(mix(.60,1.0,smoothstep(.14,.84,wx.y)),.96,closed);
  return lower*(1.0-smoothstep(cap*.67,cap,hn));
}
vec2 cloudDomainShift(vec2 wx) {
  return vec2(wx.x*5600.0+wx.y*1700.0,wx.y*5800.0-wx.x*1300.0);
}
`;
const R_EARTH_M = 6371000, D2R_ = Math.PI / 180;
const hash01 = (n) => { let s = (n * 2654435761) >>> 0; s = Math.imul(s ^ (s >>> 15), 2246822519) >>> 0; s = Math.imul(s ^ (s >>> 13), 3266489917) >>> 0; return ((s ^ (s >>> 16)) >>> 0) / 4294967296; };
export function cloudAnchor(lat0, lon0, date = new Date()) {
  const day = Math.floor(date.getTime() / 86400000), wrap = (v) => ((v % ANCHOR_WRAP) + ANCHOR_WRAP) % ANCHOR_WRAP;
  const x = lon0 * D2R_ * R_EARTH_M * Math.cos(lat0 * D2R_), z = -lat0 * D2R_ * R_EARTH_M;
  return { x: wrap(x + hash01(day) * ANCHOR_WRAP), z: wrap(z + hash01(day + 7919) * ANCHOR_WRAP), evo0: hash01(day + 104729) * 64, day };
}
