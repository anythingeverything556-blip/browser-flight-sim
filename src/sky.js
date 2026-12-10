import * as THREE from 'three';
import { isReversed } from './depth.js';
import {
  ATMOS_UNIFORMS,
  ATM_FRAG,
  ATM_LUT_SIZE,
  LUT_FRAG,
  MIE_BOOST,
  SKY_K,
  horizonAngle,
  skyRadiance,
  aces,
  skyAmbient,
  sunColor,
} from './atmos.js';
import { D2R } from './geo.js';
import { celestialState, makeStarCatalog, smoothWeather, smoothstep, clamp, nightAdaptation } from './celestial-math.js';
import { CELESTIAL_COMMON, CELESTIAL_FRAG, STAR_VERTEX, STAR_FRAGMENT, FAR_CLIP } from './celestial-shaders.js';

const _T = `${FAR_CLIP}
    varying vec3 vDir;
    void main() {
      vDir = position;
      gl_Position = farClip(projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0));
    }`,
  yT = `
#include <common>
#include <dithering_pars_fragment>
${ATM_FRAG}
${CELESTIAL_COMMON}
varying vec3 vDir;
void main() {
  vec3 d = normalize(vDir);
  vec3 L = atmSky(d);
  #ifndef ATM_HDR
  ${CELESTIAL_FRAG}
  // Match the haze seen against the terrain at the horizon without coloring
  // the entire view uniformly, including the high sky seen above fog.
  float fogRay = min(36000.0, 3.5 * uAtmGroundHaze.y / max(0.015, d.y));
  gl_FragColor = vec4(atmWeatherHaze(atmTone(L), d * fogRay), 1.0);
  #include <colorspace_fragment>
  #include <dithering_fragment>
  #else
  gl_FragColor = vec4(L * ${SKY_K.toFixed(1)}, 1.0);
  #endif
}`;
// Captured terrain is display-referred (atmTone output). Invert atmTone so the
// reflection map holds scene radiance on the same scale as the HDR sky (L * SKY_K).
// The matrices are the exact inverses of the two in atmTone (atmos.js).
function captureMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: { uAtm: ATMOS_UNIFORMS.uAtm, tCap: { value: null } },
    vertexShader: 'varying vec3 vDir; void main() { vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `
uniform vec4 uAtm; uniform samplerCube tCap; varying vec3 vDir;
vec3 invTone(vec3 v) {
  vec3 y = clamp(mat3(0.643038, 0.059269, 0.005962, 0.311187, 0.931436, 0.063929, 0.045775, 0.009295, 0.930118) * v, 0.0, 0.985);
  vec3 A = 1.0 - 0.983729 * y, B = 0.0245786 - 0.432951 * y, C = -(0.000090537 + 0.238081 * y);
  vec3 x = (-B + sqrt(max(B * B - 4.0 * A * C, 0.0))) / (2.0 * A);
  return max(mat3(1.764741, -0.147028, -0.036337, -0.675778, 1.160252, -0.162436, -0.088963, -0.013224, 1.198773) * x, 0.0);
}
void main() {
  vec4 c = textureCube(tCap, normalize(vDir));
  if (c.a < 0.5) discard;
  gl_FragColor = vec4(invTone(c.rgb) * (${SKY_K.toFixed(1)} / max(uAtm.z, 1e-3)), 1.0);
}`,
    side: THREE.BackSide,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
}
function hm(s) {
  const t = new THREE.ShaderMaterial({
    uniforms: ATMOS_UNIFORMS,
    vertexShader: _T,
    fragmentShader: yT,
    depthTest: !s,
    depthWrite: false,
    side: THREE.BackSide,
    toneMapped: !1,
    dithering: !s,
  });
  return (s && (t.defines = { ATM_HDR: 1 }), t);
}
class Environment {
  constructor(t, e) {
    // Draw after depth-writing opaque objects, but before transparent glass and
    // clouds. Fixed far depth lets the GPU reject sky behind the cockpit/terrain
    // without running the sky shader. It never alters the foreground depth.
    const background = new THREE.Group();
    background.renderOrder = 100;
    t.add(background);
    ((this.sky = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 24), hm(false))),
      (this.sky.frustumCulled = false),
      background.add(this.sky),
      (this.sun = new THREE.DirectionalLight(16777215, 3)),
      t.add(this.sun),
      t.add(this.sun.target),
      (this.moonLight = new THREE.DirectionalLight(0xb8c3d6, 0)),
      t.add(this.moonLight),
      t.add(this.moonLight.target),
      (this.moonDir = new THREE.Vector3(0, 1, 0)));
    const n = this.sun.shadow;
    (n.mapSize.set(2048, 2048),
      (n.bias = isReversed(e) ? 4e-4 : -4e-4), // reversed depth: the shadow compare is >= (nearer the sun = larger), so the bias flips sign
      (n.camera._reversedDepth = isReversed(e)),
      (n.normalBias = 0.04),
      Object.assign(n.camera, { left: -22, right: 22, top: 22, bottom: -22, near: 1, far: 200 }),
      n.camera.updateProjectionMatrix(),
      (this.hemi = new THREE.HemisphereLight(13622511, 5722179, 0.8)),
      t.add(this.hemi),
      (t.fog = new THREE.FogExp2(11059416, 12e-6)),
      (this.scene = t),
      (this.renderer = e),
      (t.environmentIntensity = 1.25),
      (this.hour = 15),
      (this.day = 172),
      (this.sunDir = new THREE.Vector3()),
      (this.daylight = 1),
      (this.night = 0),
      (this.lutRT = new THREE.WebGLRenderTarget(ATM_LUT_SIZE[0], ATM_LUT_SIZE[1], {
        type: 1016,
        magFilter: 1006,
        minFilter: 1006,
        depthBuffer: !1,
      })),
      (this.lutRT.texture.generateMipmaps = !1),
      (ATMOS_UNIFORMS.uAtmLut.value = this.lutRT.texture),
      (this.lutMat = new THREE.ShaderMaterial({
        uniforms: { uP: { value: new THREE.Vector4() } },
        vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
        fragmentShader: LUT_FRAG,
        depthTest: !1,
        depthWrite: !1,
      })),
      (this.lutScene = new THREE.Scene()),
      this.lutScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.lutMat)),
      (this.lutCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1)),
      (this.lutKey = ''),
      (this.lutAt = -1e9),
      (this.envAt = -1e9),
      (this.sunCol = [1, 1, 1]),
      (this.amb = [0, 0, 0]),
      (this.ref = null),
      (this.pmrem = new THREE.PMREMGenerator(e)),
      (this.envScene = new THREE.Scene()),
      (this.envSky = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 16), hm(!0))),
      (this.envSky.frustumCulled = !1),
      this.envScene.add(this.envSky),
      (this.groundDome = new THREE.Mesh(
        new THREE.SphereGeometry(900, 32, 16, 0, Math.PI * 2, Math.PI / 2 + 0.02, Math.PI / 2),
        new THREE.MeshBasicMaterial({ color: 2762272, side: 1 }),
      )),
      this.envScene.add(this.groundDome),
      (this.capMesh = new THREE.Mesh(new THREE.SphereGeometry(800, 48, 24), captureMaterial())),
      (this.capMesh.frustumCulled = !1),
      (this.capMesh.visible = !1),
      (this.capMesh.renderOrder = 2),
      this.envScene.add(this.capMesh),
      (this.captureDirty = !1),
      (this.envKey = ''),
      (this.envRT = null),
      (this.envRTSize = 0),
      (this.envSize = 256));
    const catalog = makeStarCatalog(), geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(catalog.positions, 3));
    geometry.setAttribute('aColor', new THREE.BufferAttribute(catalog.colors, 3));
    geometry.setAttribute('aSize', new THREE.BufferAttribute(catalog.sizes, 1));
    geometry.setAttribute('aBrightness', new THREE.BufferAttribute(catalog.brightness, 1));
    this.starMat = new THREE.ShaderMaterial({
      uniforms: { ...ATMOS_UNIFORMS, uRotation: { value: new THREE.Matrix3() }, uPixelRatio: { value: 1 }, uVisibility: { value: 0 } },
      vertexShader: STAR_VERTEX, fragmentShader: ATM_FRAG + STAR_FRAGMENT,
      // Opaque queue + additive blending: after the sky, still behind glass and clouds.
      transparent: false, blending: THREE.AdditiveBlending, depthTest: true, depthWrite: false, toneMapped: false,
    });
    this.stars = new THREE.Points(geometry, this.starMat);
    this.stars.frustumCulled = false;
    this.stars.renderOrder = 1;
    this.stars.visible = false;
    background.add(this.stars);
    this.fogDay = new THREE.Color();
    this.fogRadiance = [0, 0, 0];
    this.sunDiscCol = [1, 1, 1];
    this.moonCol = [1, 1, 1];
    this._weather = null;
    this._weatherAt = null;
  }
  renderLut(t, e, n) {
    const i = this.renderer,
      r = i.getRenderTarget();
    (this.lutMat.uniforms.uP.value.set(t, e, n, horizonAngle(t)),
      i.setRenderTarget(this.lutRT),
      i.render(this.lutScene, this.lutCam),
      i.setRenderTarget(r),
      (ATMOS_UNIFORMS.uAtm.value.y = horizonAngle(t)));
  }
  // Existing four-argument callers and overcast/visibility properties still work.
  // Optional weather: cover is effective cloud cover ABOVE the camera (0..1).
  update(lat, alt, dt, runClock, weather) {
    if (runClock) {
      const elapsed = this.hour + dt / 3600, days = Math.floor(elapsed / 24);
      this.hour = ((elapsed % 24) + 24) % 24;
      this.day += days; // do not reset lunar phase at midnight, or wrap a lunar year early
    }
    const now = performance.now();
    const realDt = this._weatherAt === null ? 0 : clamp((now - this._weatherAt) / 1000, 0, 0.15);
    this._weatherAt = now;
    this._weather = smoothWeather(this._weather, weather || { cover: this.overcast || 0, visibility: this.visibility || 1 }, realDt);
    const wx = this._weather, oc = wx.cover, g = ATMOS_UNIFORMS;
    g.uAtmWeather.value.set(oc, wx.precip, wx.visibility, wx.storm);
    const y = clamp(alt, 2, 90000), state = celestialState(lat, this.day, this.hour, y);
    this.elev = state.elevation; this.az = state.azimuth;
    this.sunDir.fromArray(state.sun); this.moonDir.fromArray(state.moon);
    this.moonPhase = state.phase;
    const p = this.elev / D2R;
    this.daylight = 0.025 + 0.975 * smoothstep(-8, 12, p);
    this.night = 1 - smoothstep(-13, -1, p);
    // Keep the afternoon highlights below the shoulder while preserving a
    // genuine dark-adapted night. Twilight is not an artificial exposure lift.
    const exposure = 0.59 + 0.15 * this.daylight;
    this.renderer.toneMappingExposure = exposure;
    const mie = MIE_BOOST / wx.visibility;
    g.uAtm.value.set(y, horizonAngle(y), SKY_K * exposure / 0.6, mie);
    g.uAtmSun.value.copy(this.sunDir);
    sunColor(y, this.elev, mie, this.sunCol);
    g.uAtmSunCol.value.fromArray(this.sunCol);
    // A partially set disc still has an upper limb above the geometric horizon.
    // Do not reuse centre-ray transmittance, which becomes zero all at once.
    sunColor(y, Math.max(this.elev, horizonAngle(y) + 0.0003), mie, this.sunDiscCol);
    g.uSunDiscTrans.value.fromArray(this.sunDiscCol);
    const moonEl = Math.asin(clamp(this.moonDir.y, -1, 1));
    sunColor(y, Math.max(moonEl, horizonAngle(y) + 0.0003), mie, this.moonCol);
    g.uMoonTrans.value.fromArray(this.moonCol);
    g.uMoonRadius.value = state.moonRadius;
    this.moonI = 0.26 * state.phase ** 1.6 * Math.max(0, this.moonDir.y) ** 0.4
      * smoothstep(horizonAngle(y), horizonAngle(y) + 0.045, moonEl)
      * (1 - smoothstep(-6, 4, p)) * Math.exp(-2.8 * oc - wx.precip - wx.storm);
    g.uMoon.value.set(this.moonDir.x, this.moonDir.y, this.moonDir.z, this.moonI);
    this.moonLight.intensity = 1.5 * this.moonI;
    this.moonLight.color.setRGB(0.82 * this.moonCol[0], 0.86 * this.moonCol[1], 0.94 * this.moonCol[2]);
    this.moonLight.position.copy(this.sun.target.position).addScaledVector(this.moonDir, 60);
    this.moonLight.target.position.copy(this.sun.target.position);
    const adapted = nightAdaptation(this.night, this.moonI, oc, y);
    g.uNightAdapt.value.set(adapted.amount, adapted.moon, adapted.access, adapted.air);
    g.uAtmNight.value.fromArray(adapted.sky);
    const key = `${Math.round(Math.log(1 + y / 60) * 14)}|${Math.round(p * 10)}|${mie.toFixed(2)}`;
    if (key !== this.lutKey && (now - this.lutAt > 250 || Math.abs(p - (this._lutElevation ?? p)) > 2)) {
      this.lutKey = key; this.lutAt = now; this._lutElevation = p;
      this.renderLut(y, this.elev, mie);
      skyAmbient(y, this.elev, mie, this.amb);
      skyRadiance(y, horizonAngle(y) + 0.01, Math.PI * 0.75, this.elev, mie, this.fogRadiance);
      if (!this.ref) {
        const direct = sunColor(2, 50 * D2R, MIE_BOOST), ambient = skyAmbient(2, 50 * D2R, MIE_BOOST);
        this.ref = direct.map((c, k) => c * Math.sin(50 * D2R) + Math.PI * ambient[k]);
        g.uAtmRef.value.fromArray(this.ref);
      }
    }
    const tint = c => {
      const lum = c[0] * 0.2126 + c[1] * 0.7152 + c[2] * 0.0722;
      return c.map(v => (v + (lum * 0.88 - v) * oc * 0.78) * (1 - 0.42 * oc) * (1 - 0.32 * wx.storm));
    };
    const ambient = tint(this.amb);
    // Cloud/terrain shaders share this diffuse sky irradiance. Solar-only
    // ambient made an opaque cloud deck absolute black even after the clear
    // sky was readable. Keep the night source consistent with atmSky; the
    // hemisphere lights below already have their own mesopic calibration.
    g.uAtmAmb.value.fromArray(ambient.map((c, k) => c + adapted.sky[k] * 0.9 * adapted.access + [0.0032, 0.00335, 0.0035][k] * adapted.moon * adapted.air));
    // Match atmSky at the same fog azimuth, including moon scatter and access.
    const fogEl = horizonAngle(y) + 0.01, sa = Math.atan2(this.sunDir.z, this.sunDir.x) + Math.PI * 0.75;
    const fogMoonDot = Math.cos(fogEl) * (Math.cos(sa) * this.moonDir.x + Math.sin(sa) * this.moonDir.z) + Math.sin(fogEl) * this.moonDir.y;
    const fogLunar = adapted.moon * (0.0035 + 0.0015 * Math.max(0, fogMoonDot) ** 6) * Math.exp(-y / 12000);
    const fog = tint(this.fogRadiance).map((c, k) => c + adapted.sky[k] * (0.72 + 0.4 * Math.exp(-0.01 / 0.24)) * adapted.access + [0.93, 0.96, 1][k] * fogLunar);
    this.fogDay.fromArray(aces(fog, g.uAtm.value.z));
    this.scene.fog.color.copy(this.fogDay);
    this.scene.fog.density = (1.15e-5 * Math.exp(-Math.max(0, alt) / 7000) + 2e-7) / wx.visibility;
    const beam = (1 - 0.88 * oc) * (1 - 0.4 * wx.precip) * (1 - 0.45 * wx.storm);
    this.sun.intensity = 3.15 * beam * smoothstep(-0.8, 0.3, p - horizonAngle(y) / D2R);
    this.sun.color.fromArray(this.sunCol);
    const h0 = Math.PI * ambient[0] * 4.4 + adapted.hemi[0], h1 = Math.PI * ambient[1] * 4.4 + adapted.hemi[1], h2 = Math.PI * ambient[2] * 4.4 + adapted.hemi[2];
    this.hemi.color.setRGB(h0, h1, h2); this.hemi.intensity = 1;
    const sunUp = Math.max(0, this.sunDir.y) * this.sun.intensity;
    this.hemi.groundColor.setRGB(
      (h0 + this.sunCol[0] * sunUp) * (0.14 + this.night * 0.24),
      (h1 + this.sunCol[1] * sunUp) * (0.12 + this.night * 0.25),
      (h2 + this.sunCol[2] * sunUp) * (0.09 + this.night * 0.26),
    );
    this.scene.environmentIntensity = (0.40 + 0.68 * this.daylight) * (1 - 0.35 * oc);
    this.starMat.uniforms.uRotation.value.fromArray(state.rotation);
    this.starMat.uniforms.uPixelRatio.value = Math.min(2.5, this.renderer.getPixelRatio());
    this.starMat.uniforms.uVisibility.value = (1 - smoothstep(-16, -5, p)) * Math.exp(-3.5 * oc - 1.5 * wx.precip - 2 * wx.storm);
    this.stars.visible = this.starMat.uniforms.uVisibility.value > 0;
    // Refresh large time/weather changes promptly; slow continuous movement stays
    // on the coarse 15s budget. No disc/glare/stars enter the reflection map.
    const envKey = `${Math.round(Math.log(1 + y / 600) * 2.5)}|${Math.round(p / 4)}|${mie.toFixed(1)}|${Math.round(oc * 5)}|${Math.round(wx.storm * 4)}|${Math.round(this.moonI * 40)}`;
    const jumped = Math.abs(p - (this._envElevation ?? p)) > 3 || Math.abs(oc - (this._envCover ?? oc)) > 0.15 || Math.abs(wx.storm - (this._envStorm ?? wx.storm)) > 0.15;
    this.didRefreshEnv = false;
    if (envKey !== this.envKey && (!this.envRT || now - this.envAt > (jumped ? 1500 : 15000))) {
      this._envElevation = p; this._envCover = oc; this._envStorm = wx.storm;
      this.refreshEnv(envKey);
      this.didRefreshEnv = true;
    } else if (this.captureDirty && this.envRT) {
      this.refreshEnv(this.envKey); // lighting unchanged: no didRefreshEnv, so shadows are not redrawn
    }
    this.captureDirty = false;
  }
  // Terrain cube captured around the aircraft (reflection-probe.js); folded into the next reflection map.
  setCapture(texture) {
    this.capMesh.material.uniforms.tCap.value = texture;
    this.capMesh.visible = !!texture;
    this.captureDirty = !!texture;
  }
  refreshEnv(t) {
    ((this.envAt = performance.now()),
      (this.envKey = t),
      this.groundDome.material.color.setRGB(...this.amb.map((c, k) => 0.07 * (Math.PI * (c + ATMOS_UNIFORMS.uAtmNight.value.getComponent(k) * ATMOS_UNIFORMS.uNightAdapt.value.z) + this.sunCol[k] * Math.max(0, this.sunDir.y)))));
    const n = this.pmrem,
      a = n._allocateTargets;
    this.envRT && this.envRTSize === this.envSize && (n._allocateTargets = () => this.envRT);
    let e;
    try {
      e = n.fromScene(this.envScene, 0, 0.1, 2e3, { size: this.envSize });
    } finally {
      n._allocateTargets = a;
    }
    (e !== this.envRT && (this.envRT && this.envRT.dispose(), (this.envRT = e), (this.envRTSize = this.envSize)),
      (this.scene.environment = e.texture));
  }
  dispose() {
    (this.envRT && this.envRT.dispose(), (this.envRT = null), (this.scene.environment = null), this.pmrem.dispose());
  }
}

export { Environment };
