import { AnimationMixer, LoopOnce, PropertyBinding } from 'three';

// Plays the supplied model's authored tracks. It intentionally does not invent
// MSFS-variable mappings: callers must supply a verified fraction for each clip.
export class B738AnimationController {
  constructor(gltf) {
    if (!gltf?.scene?.isObject3D || !Array.isArray(gltf.animations)) {
      throw new TypeError('Expected a loaded glTF scene and animation clips.');
    }
    // These leaf meshes have immutable *local* transforms. Their parents and
    // the world matrices still animate normally, including surface hinges.
    const targets = new Set(gltf.animations.flatMap(c => c.tracks.map(t => PropertyBinding.parseTrackName(t.name).nodeName)));
    gltf.scene.traverse(o=>{if(o.isMesh && !o.isSkinnedMesh && !o.children.length && !targets.has(o.name) && !targets.has(o.uuid) && o.matrixAutoUpdate){o.updateMatrix();o.matrixAutoUpdate=false;}});
    this.root = gltf.scene;
    this.mixer = new AnimationMixer(this.root);
    this.clips = new Map();
    this.actions = new Map();
    this.owners = new Map();
    this.disposed = false;
    this.dirty = false;
    for (const clip of gltf.animations) {
      if (!clip.name || this.clips.has(clip.name)) throw new Error(`Duplicate or empty animation name: ${clip.name}`);
      this.clips.set(clip.name, clip);
    }
  }
  names() { return [...this.clips.keys()]; }
  setClipFraction(name, fraction) {
    if (this.disposed) throw new Error('Animation controller is disposed.');
    const clip = this.clips.get(name);
    if (!clip) throw new RangeError(`Unknown 737 animation: ${name}`);
    if (!Number.isFinite(fraction)) throw new TypeError('Animation fraction must be finite.');
    if (!Number.isFinite(clip.duration) || clip.duration <= 0) throw new RangeError(`Invalid duration: ${name}`);
    let action = this.actions.get(name);
    if (!action) {
      // Do not silently blend two independent commands on one property.
      const tracks = new Set(clip.tracks.map(track => track.name));
      for (const track of tracks) {
        const owner = this.owners.get(track);
        if (owner && owner !== name) throw new Error(`Animation ${name} conflicts with ${owner}: ${track}`);
      }
      action = this.mixer.clipAction(clip).setLoop(LoopOnce, 1);
      action.clampWhenFinished = true;
      action.play();
      action.paused = true;
      this.actions.set(name, action);
      this.dirty = true;
      for (const track of tracks) this.owners.set(track, name);
    }
    const time = Math.max(0, Math.min(1, fraction)) * clip.duration;
    if (time !== action.time) { action.time = time; this.dirty = true; }
    return this;
  }
  evaluate() {
    if (this.disposed) throw new Error('Animation controller is disposed.');
    if (!this.dirty) return;
    this.mixer.update(0);
    this.dirty = false;
  }
  dispose() {
    if (this.disposed) return;
    this.mixer.stopAllAction();
    this.mixer.uncacheRoot(this.root);
    this.actions.clear();
    this.owners.clear();
    this.disposed = true;
  }
}
