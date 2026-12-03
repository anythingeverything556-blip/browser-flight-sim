// layers: 2 sun-shadow casters (shadows.js), 5 canopy droplets (glasswater.js), 6 cockpit hidden-surface mask (occlusion.js), 7 engine plume and vapour
// (drawn into their own target that shares the scene depth and is added after the clouds, see post.js)
import { Scene } from 'three';

export const FX_LAYER = 7;

// Auxiliary render passes can borrow their exclusive root list without
// reparenting live objects. Callers update transforms if the main scene hasn't
// already done it this frame. Never add/remove objects through this Scene.
export function subsetScene(roots) {
  const scene = new Scene();
  scene.matrixWorldAutoUpdate = false;
  scene.children = roots;
  return scene;
}
