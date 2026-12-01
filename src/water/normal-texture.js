import * as THREE from 'three';

let normal;
// The original CC0 authored JPEG is a source asset, not public/:
// Vite fingerprints and serves it same-origin, with no runtime third-party URL.
export function waterNormalTexture() {
  if (normal) return normal;
  if (typeof document === 'undefined') {
    // Headless/node consumers retain the same usable, flat normal default.
    normal = new THREE.DataTexture(new Uint8Array([128, 128, 255, 255]), 1, 1);
  } else {
    const pixel = document.createElement('canvas');
    pixel.width = pixel.height = 1;
    const context = pixel.getContext('2d');
    context.fillStyle = '#8080ff';
    context.fillRect(0, 0, 1, 1);
    normal = new THREE.Texture(pixel);
  }
  normal.wrapS = normal.wrapT = THREE.RepeatWrapping;
  normal.colorSpace = THREE.NoColorSpace;
  normal.magFilter = THREE.LinearFilter;
  normal.minFilter = THREE.LinearMipmapLinearFilter;
  normal.generateMipmaps = true;
  normal.anisotropy = 4;
  normal.needsUpdate = true;
  if (typeof document !== 'undefined') {
    new THREE.ImageLoader().load(new URL('./Water_001_NORM.jpg', import.meta.url).href, image => {
      // Preserve the shared object: existing tile materials see the same upload.
      normal.image = image;
      normal.needsUpdate = true;
    }, undefined, () => { /* flat normal + analytic waves remain usable offline */ });
  }
  return normal;
}
