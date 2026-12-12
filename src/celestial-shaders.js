export const CELESTIAL_COMMON = `
// FableFlight noise3d.wgsl and sky.wgsl (MIT, Copyright 2026 Rolandjg).
// Evaluate its same 3D Perlin/Worley field only on moon pixels rather than
// allocating its 128^3 texture; this keeps the clear-sky path inexpensive.
vec3 ffHash3(vec3 p) {
  return fract(sin(vec3(dot(p, vec3(127.1,311.7,74.7)), dot(p, vec3(269.5,183.3,246.1)), dot(p, vec3(113.5,271.9,124.6)))) * 43758.5453);
}
float ffWorley(vec3 p, float freq) {
  vec3 x = p * freq, c = floor(x), f = x - c; float md = 1.0;
  for (int k = -1; k <= 1; k++) for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    vec3 o = vec3(float(i),float(j),float(k)), cell = mod(c + o, freq);
    vec3 delta = o + ffHash3(cell) - f; md = min(md, dot(delta, delta));
  }
  return 1.0 - clamp(sqrt(md), 0.0, 1.0);
}
float ffPerlin(vec3 p, float freq) {
  vec3 x = p * freq, c = floor(x), f = x - c, u = f*f*f*(f*(f*6.0-15.0)+10.0);
  float v = 0.0;
  for (int k = 0; k <= 1; k++) for (int j = 0; j <= 1; j++) for (int i = 0; i <= 1; i++) {
    vec3 o = vec3(float(i),float(j),float(k));
    vec3 g = normalize(ffHash3(mod(c + o, freq))*2.0 - 1.0);
    vec3 w = mix(1.0-u, u, o); v += w.x*w.y*w.z*dot(g, f-o);
  }
  return v;
}
float ffWfbm(vec3 p, float f) { return ffWorley(p,f)*0.625 + ffWorley(p,f*2.0)*0.25 + ffWorley(p,f*4.0)*0.125; }
vec2 ffMoonNoise(vec3 p) {
  float pf = 0.0, a = 0.5, f = 4.0;
  for (int i = 0; i < 5; i++) { pf += a*ffPerlin(p,f); a *= 0.5; f *= 2.0; }
  return vec2(mix(clamp(pf*1.1+0.5,0.0,1.0), ffWfbm(p,4.0),0.3), ffWfbm(p,8.0));
}`;
// Kept out of ATM_FRAG: point sources must not be baked into the low-res PMREM.
export const CELESTIAL_FRAG = `
  float skyHorizon = smoothstep(uAtm.y - 0.0003, uAtm.y + 0.0003, asin(clamp(d.y, -1.0, 1.0)));
  // FableFlight sky.wgsl sky_color: radiant soft solar disc through air.
  float c = dot(d, uAtmSun);
  float solarDisc = smoothstep(0.999978, 0.999990, c);
  float clearBeam = exp(-3.0 * uAtmWeather.x - 1.5 * uAtmWeather.y - 2.0 * uAtmWeather.w);
  L += uSunDiscTrans * clearBeam * (600.0 * solarDisc) * skyHorizon;
  vec3 md = uMoon.xyz;
  float mc = dot(d, md);
  // Never project a lunar disc onto the opposite hemisphere (same tangent coords).
  if (mc > 0.97 && skyHorizon > 0.0) {
    // FableFlight's moon_disc, translated from WGSL; intensity is calibrated
    // to Earthwing's atmosphere scale while phase and maria use upstream math.
    const float MR = 0.0058;
    vec3 e1 = normalize(cross(vec3(0.0,0.0,1.0), md) + vec3(1e-6,0.0,0.0)), e2 = cross(md, e1);
    vec2 q = vec2(dot(d, e1), dot(d, e2)) / MR;
    float rr = length(q), mz = sqrt(max(0.0, 1.0 - rr * rr));
    float edge = clamp((1.0 - rr) / max(fwidth(rr), 0.001) + 0.5, 0.0, 1.0);
    if (rr < 1.04) {
      vec3 nw = e1 * q.x + e2 * q.y - md * mz;
      float lit = smoothstep(-0.02, 0.1, dot(nw, uAtmSun));
      vec3 mp = vec3(q, mz);
      vec2 a = ffMoonNoise(mp * 0.38 + vec3(0.31,0.12,0.71));
      float b = ffWfbm(mp * 1.9 + vec3(0.2,0.6,0.4), 8.0);
      float maria = smoothstep(0.52,0.66,a.r*0.8+a.g*0.3);
      float alb = (1.0-0.42*maria)*(0.86+0.28*b)*(0.82+0.18*mz);
      L += vec3(1.0,0.97,0.92) * alb * (lit+0.012) * edge * 0.24 * uMoonTrans * clearBeam * skyHorizon;
    }
  }
`;
// Pin to the far plane even in telephoto cameras. Reversed depth uses the
// [0, 1] clip interval and the far endpoint is zero there.
export const FAR_CLIP = `
vec4 farClip(vec4 p) {
#ifdef USE_REVERSED_DEPTH_BUFFER
  p.z = 0.0;
#else
  p.z = p.w;
#endif
  return p;
}`;
export const STAR_VERTEX = `${FAR_CLIP}
attribute float aSize, aBrightness;
attribute vec3 aColor;
uniform mat3 uRotation;
uniform float uPixelRatio;
varying vec3 vColor, vDirection;
varying float vBrightness;
void main() {
  vec3 d = uRotation * position;
  vDirection = d; vColor = aColor; vBrightness = aBrightness;
  gl_Position = farClip(projectionMatrix * vec4(mat3(viewMatrix) * d, 1.0));
  gl_PointSize = aSize * uPixelRatio;
}`;
export const STAR_FRAGMENT = `
uniform float uVisibility;
varying vec3 vColor, vDirection;
varying float vBrightness;
void main() {
  vec2 p = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot(p, p);
  if (r2 > 1.0) discard;
  vec3 d = normalize(vDirection);
  float alt = asin(clamp(d.y, -1.0, 1.0));
  float horizon = smoothstep(uAtm.y + 0.002, uAtm.y + 0.06, alt);
  float haze = exp(-0.14 * uAtm.w * exp(-uAtm.x / 8000.0) / max(0.09, d.y + 0.09));
  float skyLum = dot(atmSky(d), vec3(0.2126, 0.7152, 0.0722));
  float contrast = 1.0 / (1.0 + 350.0 * skyLum);
  float moonGlare = 1.0 - 0.75 * uMoon.w * exp(-(1.0 - dot(d, uMoon.xyz)) * 90.0);
  float alpha = exp(-3.5 * r2) * horizon * haze * contrast * moonGlare * uVisibility * vBrightness;
  gl_FragColor = vec4(vColor, alpha);
  #include <colorspace_fragment>
}`;
