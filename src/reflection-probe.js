import * as THREE from 'three';

// Captures the terrain around the aircraft into a small cube map, one face per frame,
// so the airframe reflects the real ground around it instead of a flat ground colour.
// The terrain shader writes display-referred colour; sky.js converts it back to scene
// radiance (invTone) before it enters the reflection map.
const _clear = new THREE.Color();

export class ReflectionProbe {
  constructor(renderer, size = 128) {
    this.renderer = renderer;
    this.rt = new THREE.WebGLCubeRenderTarget(size, { type: THREE.HalfFloatType, generateMipmaps: false });
    // The near plane must sit well below wheel height or the downward face clips the runway away.
    this.cam = new THREE.CubeCamera(0.05, 2e5, this.rt);
    this.face = 6;
    this.startedAt = -1e9;
    this.interval = 1500;
  }

  // True when step() will render a face this frame.
  due(now) { return this.face < 6 || now - this.startedAt >= this.interval; }

  // Renders the next face from `position`; returns true when a capture's sixth face has just been drawn.
  step(now, target, position) {
    if (!this.due(now)) return false;
    if (this.face >= 6) { this.face = 0; this.startedAt = now; }
    const r = this.renderer, cam = this.cam;
    if (cam.coordinateSystem !== r.coordinateSystem) { cam.coordinateSystem = r.coordinateSystem; cam.updateCoordinateSystem(); }
    cam.position.copy(position);
    cam.updateMatrixWorld(true);
    const prevTarget = r.getRenderTarget(), prevFace = r.getActiveCubeFace(), prevLevel = r.getActiveMipmapLevel();
    const prevAlpha = r.getClearAlpha(), prevAutoClear = r.autoClear;
    r.getClearColor(_clear);
    // Alpha 0 marks directions with no terrain; sky.js keeps its own sky and ground there.
    r.setClearColor(0x000000, 0);
    r.autoClear = true;
    try {
      r.setRenderTarget(this.rt, this.face);
      r.render(target, cam.children[this.face]);
    } finally {
      r.setRenderTarget(prevTarget, prevFace, prevLevel);
      r.setClearColor(_clear, prevAlpha);
      r.autoClear = prevAutoClear;
    }
    return ++this.face === 6;
  }

  dispose() { this.rt.dispose(); }
}
