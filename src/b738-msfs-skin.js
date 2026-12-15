import { DoubleSide, Matrix4, Quaternion, ShaderChunk, Vector3, VectorKeyframeTrack } from 'three';

// Experimental conversion for the optimized PMDG 3.0.112 BW exterior.
// Its BLEND4 positions use a different axis convention from rigid glTF
// vertices. Rebase once while the scene is still in its local coordinate
// system. This is a visual approximation, not an MSFS behavior emulator.
const REBASED = Symbol('b738-skin-rebased');
const WINDING_FIXED = Symbol('b738-winding-fixed');
const HIDDEN_BY_DEFAULT = new Set(['TPX200S_Tug', 'TPUhose_helper', 'TPU_S_Hose_NGXu', 'GPU_S_Hose_NGXu', 'ngx_pitot_covers', '7X7X_test_flight_sensors', '7X7X_drogue_mast', 'DRONE_COLLISION_OUT', 'DRONE_COLLISION_IN', 'Occluder']);

// MSFS visibility behaviors are not present here. Keep the still fan visible
// and stow ground support, overlapping variants, detached hoses and frost.
export function b738StowedExterior(name = '') {
  return HIDDEN_BY_DEFAULT.has(name) || /^tail_drogue_line\d+$/i.test(name) ||
    /^7X7X_engine[12]_(?:slow|medium|blurred)_helper$/i.test(name) ||
    /^(?:left_tyre|right_tyre|nose_wheel)_blurred(?:_b)?_helper$/i.test(name) ||
    /^(?:LMLG|RMLG|NLG)_wheel_chocks$/i.test(name) || /^(?:LMLG|RMLG)_hose\d+$/i.test(name) ||
    name.toLowerCase().includes('frost');
}

export function hideB738NonflightEquipment(root) {
  if (!root?.isObject3D) throw new TypeError('Expected a Three.js object root.');
  root.traverse(object => {
    if (b738StowedExterior(object.name)) object.visible = false;
  });
}

export function pruneB738StowedExterior(json) {
  // GLTFLoader sanitizes names before the same rule is applied at runtime.
  // Keep nodes and transforms intact for joints and animation bindings.
  const visited = new Set();
  function stow(index) {
    if (visited.has(index)) return;
    visited.add(index);
    const node = json.nodes[index];
    delete node.mesh;
    delete node.skin;
    for (const child of node.children || []) stow(child);
  }
  // A shared glTF node could also be visible under another parent, or serve
  // as the visible root of another scene. The preview source is a tree.
  const parents = new Map();
  for (const node of [...json.nodes, ...(json.scenes || []).map(scene => ({children:scene.nodes}))]) {
    for (const child of node.children || []) {
      if (parents.has(child)) throw Error('Cannot prune a shared 737 exterior node');
      parents.set(child, node);
    }
  }
  for (const [index, node] of json.nodes.entries()) {
    // Match the unsanitized name too, so the offline pass is never broader
    // than the established runtime visibility rule.
    if (b738StowedExterior(node.name)) stow(index);
  }
  return json;
}

// The BW exterior uses reversed triangles for both rigid and skinned meshes,
// even after rebasing the skin axes. Three's double-sided lighting would flip
// the authored normals on the visible faces. Correct indices, not normals or UVs.
// Keep the separately authored cockpit on its existing rigid-only conversion.
function correctB738Winding(root, includeSkinned) {
  if (!root?.isObject3D) throw new TypeError('Expected a Three.js object root.');
  const surfaces = new Set(), skipped = new Set();
  root.traverse(object => {
    if (object.isMesh && object.geometry?.index) {
      (object.isSkinnedMesh && !includeSkinned ? skipped : surfaces).add(object.geometry);
    }
  });
  for (const geometry of surfaces) {
    if (skipped.has(geometry)) throw new Error('737 geometry shared by rigid and skinned meshes is unsupported.');
    if (geometry.index.count % 3 !== 0) throw new Error('737 indices must be triangles.');
  }
  for (const geometry of surfaces) {
    if (geometry[WINDING_FIXED]) continue;
    const index = geometry.index.clone();
    for (let i = 0; i < index.count; i += 3) {
      const b = index.getX(i + 1);
      index.setX(i + 1, index.getX(i + 2));
      index.setX(i + 2, b);
    }
    index.needsUpdate = true;
    geometry.setIndex(index);
    geometry[WINDING_FIXED] = true;
  }
}
export const correctB738RigidWinding = root => correctB738Winding(root, false);
export const correctB738ExteriorWinding = root => correctB738Winding(root, true);

const CABIN_GLASS = /^(?:cabin_(?:outer|inner)_glass|glass_hole_inner)$/i;
const PAINT = /^NG3 (?:Fuselage [123]x?|Tail|Enginex?)$/i;
const PAINT_DECAL = /^(?:Decal Sheet [12]|DECALS2)$/i;
const EXTERIOR_DETAIL = /^(?:NG3 (?:Fuselage [123]x?|Tail|Enginex?|(?:Left|Right) Wing|Landing Gear)|Left Eyebrow(?: Aft)?)$/i;
const FUSELAGE = /^NG3 Fuselage /i;
const GEAR_SURFACE = /^(?:NG3 Landing Gear|Gearbay)$/i;
const WING_TAIL_FINISH = /^NG3 (?:(?:Left|Right) Wing|Tail)$/i;
const DECAL_SHEET = /^Decal Sheet [12]$/i;
const hasWingTailFinish = (name, plain) => WING_TAIL_FINISH.test(name) && !(plain && PAINT.test(name));
// In the BW source atlases these rows contain unpainted equipment, not the
// promotional livery. Sample only those rows in the unbranded paint shader.
const UNPAINTED = {
  'NG3 Fuselage 1': 'smoothstep(0.823, 0.826, vMapUv.y)',
  'NG3 Fuselage 1x': 'smoothstep(0.823, 0.826, vMapUv.y)',
  'NG3 Fuselage 2': 'smoothstep(0.825, 0.828, vMapUv.y)',
  'NG3 Engine': '1.0 - smoothstep(0.697, 0.700, vMapUv.y)',
  'NG3 Enginex': '1.0 - smoothstep(0.697, 0.700, vMapUv.y)',
};

// The MSFS normal sheets are BC5/RG: decoded B is a constant, not normal Z.
// Reconstruct the third component in the shader, leaving the texture intact.
export function useB738TwoChannelNormals(material) {
  if (!material.normalMap) return;
  const prev = material.onBeforeCompile;
  material.onBeforeCompile = function (shader, renderer) {
    prev.call(this, shader, renderer);
    shader.fragmentShader = shader.fragmentShader.replace('#include <normal_fragment_maps>', ShaderChunk.normal_fragment_maps.replace(
      'mapN.xy *= normalScale;', 'mapN.z = sqrt(max(0.0, 1.0 - dot(mapN.xy, mapN.xy)));\nmapN.xy *= normalScale;'));
  };
  material.customProgramCacheKey = () => 'b738-rg-normal-v1';
  material.normalScale.set(0.55, -0.55);
  material.normalMap.anisotropy = 8;
}

// These rectangles are on both BW wing albedo atlases, not on the decal
// sheets. Sample adjacent clean paint only over the escape-arrow ink. Leave
// the structural seams, normal/finish maps, and original decoded pixels alone.
function removeB738EscapeArrows(material) {
  if (!material.map) return;
  const previous = material.onBeforeCompile, key = material.customProgramCacheKey();
  material.onBeforeCompile = function(shader, renderer) {
    previous.call(this, shader, renderer);
    shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>', `
      #ifdef USE_MAP
      vec4 sampledDiffuseColor = texture2D(map, vMapUv);
      vec2 uv = vMapUv;
      bool arrow = (uv.x > .915 && uv.x < .975 && uv.y > .377 && uv.y < .411)
        || (uv.x > .879 && uv.x < .906 && uv.y > .425 && uv.y < .488)
        || (uv.x > .931 && uv.x < .975 && uv.y > .446 && uv.y < .498)
        || (((uv.x > .879 && uv.x < .904) || (uv.x > .929 && uv.x < .955))
          && uv.y > .510 && uv.y < .668);
      vec2 dx = dFdx(uv), dy = dFdy(uv);
      if (arrow) sampledDiffuseColor = textureGrad(map, vec2(clamp(uv.x, .887, .946), .690), dx, dy);
      diffuseColor *= sampledDiffuseColor;
      #endif`);
  };
  material.customProgramCacheKey = () => `${key}:b738-escape-ink-v1`;
}

function applyB738Paint(material, airframeInverse, useBelly) {
  const detail = material.map ? UNPAINTED[material.name] : null;
  const prev = material.onBeforeCompile, key = material.customProgramCacheKey();
  material.onBeforeCompile = function (shader, renderer) {
    prev.call(this, shader, renderer);
    if (detail) shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>',
      `float b738Detail = clamp(${detail}, 0.0, 1.0);\n      diffuseColor *= mix(vec4(1.0), texture2D(map, vMapUv), b738Detail);`);
    if (!useBelly) return;
    shader.uniforms.b738AirframeInverse = {value:airframeInverse};
    shader.vertexShader = 'uniform mat4 b738AirframeInverse; varying vec3 vB738Airframe;\n' + shader.vertexShader.replace(
      '#include <project_vertex>', 'vB738Airframe = (b738AirframeInverse * modelMatrix * vec4(transformed, 1.0)).xyz;\n#include <project_vertex>');
    const afterMap = detail ? '#include <alphamap_fragment>' : '#include <color_fragment>';
    shader.fragmentShader = 'varying vec3 vB738Airframe;\n' + shader.fragmentShader.replace(afterMap, `${afterMap}
      float height = vB738Airframe.y - 0.30 * smoothstep(7.0, 17.0, -vB738Airframe.z);
      float aa = max(0.003, fwidth(height));
      float belly = 1.0 - smoothstep(-0.37-aa, -0.37+aa, height);
      float line = 1.0 - smoothstep(0.025-aa, 0.025+aa, abs(height + 0.25));
      diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(0.065, 0.16, 0.27), belly ${detail ? '* (1.0 - b738Detail)' : ''});
      diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(0.07, 0.34, 0.42), line ${detail ? '* (1.0 - b738Detail)' : ''});`);
  };
  material.customProgramCacheKey = () => `${key}:earthwing-paint-v2:${useBelly}:${detail || 'solid'}`;
}

// Remove fetches for maps this exterior approximation cannot render. Keep
// occlusion, light maps, and all used source albedo bytes. Plain paint is an
// optional solid-colour livery, not a resampling of the original paint maps.
export function prepareB738ExteriorMaterials(json, plain = false) {
  for (const m of json.materials || []) {
    const name = m.name || '', noGlassTexture = CABIN_GLASS.test(name) || /^WINDSHIELD_noice$/i.test(name);
    if (!EXTERIOR_DETAIL.test(name)) delete m.normalTexture;
    // The packed material maps include the house paint pattern. The plain
    // finish uses uniforms instead of transferring those multi-megabyte maps.
    const wingTail = hasWingTailFinish(name, plain);
    if (!GEAR_SURFACE.test(name) && !wingTail && m.pbrMetallicRoughness) delete m.pbrMetallicRoughness.metallicRoughnessTexture;
    if (noGlassTexture || (PAINT.test(name) && !wingTail)) delete m.occlusionTexture;
    if (noGlassTexture || (plain && ((PAINT.test(name) && !Object.hasOwn(UNPAINTED, name)) || PAINT_DECAL.test(name)))) {
      if (m.pbrMetallicRoughness) delete m.pbrMetallicRoughness.baseColorTexture;
    }
  }
}

// Approximate MSFS channel conventions and close the intentionally empty
// cabin/shell. The separately rendered flight deck still has clear glazing.
export function approximateB738Materials(root, plain = false) {
  if (!root?.isObject3D) throw new TypeError('Expected a Three.js object root.');
  const processed = new Set(), inverse = new Matrix4();
  if (plain) root.userData.b738PaintInverse = inverse;
  root.traverse(object => {
    if (!object.isMesh || !object.material) return;
    for (const material of (Array.isArray(object.material) ? object.material : [object.material])) {
      if (!material?.isMeshStandardMaterial || processed.has(material)) continue;
      processed.add(material);
      // The passenger cabin was intentionally removed. Make cabin windows dark
      // rather than exposing an empty see-through fuselage; leave flight-deck
      // windshield materials alone. This is a visual stand-in, not an interior.
      const windshield = /^WINDSHIELD_noice$/i.test(material.name);
      if (CABIN_GLASS.test(material.name) || windshield) {
        material.map = null;
        material.aoMap = null;
        material.color.setRGB(...(windshield ? [0.009, 0.017, 0.023] : [0.014, 0.022, 0.033]));
        material.transparent = false;
        material.opacity = 1;
        material.depthWrite = true;
        material.side = DoubleSide;
        material.metalness = 0;
        material.roughness = windshield ? 0.19 : 0.6;
        // The authored inner pane sits several centimetres behind the outer
        // pane. Keep it as a recessed backing for the frame at oblique angles.
        if (/^cabin_inner_glass$/i.test(material.name)) {
          material.color.setRGB(.008, .012, .017);
          material.roughness = .86;
        }
        material.needsUpdate = true;
        continue;
      }
      if (plain && PAINT_DECAL.test(material.name)) { material.visible = false; continue; }
      if (plain && PAINT.test(material.name)) {
        if (!Object.hasOwn(UNPAINTED, material.name)) material.map = null;
        material.color.set(material.name === 'NG3 Tail' ? 0x1c4560 : 0xe3e7ea);
      }
      if (/glass|windshield/i.test(material.name)) continue;
      const gear = GEAR_SURFACE.test(material.name), wingTail = hasWingTailFinish(material.name, plain);
      const packedFinish = gear || wingTail, anisotropy = wingTail ? 16 : 8;
      // Keep the authored RGB occlusion/roughness/metallic sheet on the wings
      // and tail, including the rudder. A flat finish erases the distinction
      // between painted skins, scuffed panels and metal leading edges.
      material.metalness = packedFinish && material.metalnessMap ? (gear ? 0.78 : 0.65) : 0;
      material.roughness = packedFinish && material.roughnessMap ? 0.95 : PAINT.test(material.name) ? 0.32 : 0.72;
      if (material.map) material.map.anisotropy = Math.max(anisotropy, material.map.anisotropy);
      if (packedFinish) {
        if (material.aoMap) { material.aoMapIntensity = 0.70; material.aoMap.anisotropy = anisotropy; }
        if (material.roughnessMap) material.roughnessMap.anisotropy = anisotropy;
      } else {
        material.metalnessMap = null;
        material.roughnessMap = null;
      }
      if (EXTERIOR_DETAIL.test(material.name)) useB738TwoChannelNormals(material);
      else material.normalMap = null;
      if (plain && (FUSELAGE.test(material.name) || Object.hasOwn(UNPAINTED, material.name))) {
        applyB738Paint(material, inverse, FUSELAGE.test(material.name));
      }
      if (wingTail && material.normalMap) material.normalMap.anisotropy = anisotropy;
      if (/^NG3 (?:Left|Right) Wing$/.test(material.name)) removeB738EscapeArrows(material);
      if (DECAL_SHEET.test(material.name) && material.transparent) {
        // A view-space bias works with both the logarithmic fragment depth
        // path and reversed-Z. Fixed-function offsets did not in log depth.
        material.depthWrite = false;
        const previous = material.onBeforeCompile, key = material.customProgramCacheKey();
        material.onBeforeCompile = function(shader, renderer) {
          previous.call(this, shader, renderer);
          shader.vertexShader = shader.vertexShader.replace('#include <project_vertex>', `
            #include <project_vertex>
            mvPosition.xyz *= max(.999, 1.0 - .004 / max(.01, length(mvPosition.xyz)));
            gl_Position = projectionMatrix * mvPosition;`);
        };
        material.customProgramCacheKey = () => `${key}:b738-stencils-v1`;
      }
      material.needsUpdate = true;
    }
  });
}

// Some control surfaces have their own local coordinate frame instead of the
// packed airframe frame. This estimated bind frame uses the first joint's axes
// and aligns weighted vertex and joint centroids. It is intentionally specific
// to the inspected model and remains an approximation of the MSFS renderer.
const SLAT = /^(?:X[01]_)?(?:left|right)_ob_slat(?:_1)?$/i;
const LOCAL_SURFACES = /^(?:(?:left|right)_aileron(?:001)?|left_elevator(?:001)?|LEFT_ELEVATOR_1)$/;
function fitLocalFrame(meshes) {
  const skeleton = meshes[0].skeleton;
  const q = new Quaternion(), scale = new Vector3(), origin = new Vector3();
  skeleton.bones[0].matrixWorld.decompose(origin, q, scale);
  const rotation = new Matrix4().makeRotationFromQuaternion(q);
  const raw = new Vector3(), target = new Vector3(), joint = new Vector3(), offset = new Vector3();
  let sum = 0;
  for (const mesh of meshes) {
    const geometry = mesh.geometry, positions = geometry.getAttribute('position');
    const indices = geometry.index, ids = geometry.getAttribute('skinIndex'), weights = geometry.getAttribute('skinWeight');
    if (!positions || !indices || !ids || !weights) throw new Error('737 local surface lacks indexed skin attributes.');
    const stride = Math.max(1, Math.floor(indices.count / 5000));
    for (let i = 0; i < indices.count; i += stride) {
      const index = indices.getX(i);
      raw.fromBufferAttribute(positions, index).applyMatrix4(rotation);
      target.set(0, 0, 0);
      let weightSum = 0;
      for (let j = 0; j < 4; j++) {
        const weight = weights.getComponent(index, j);
        if (!weight) continue;
        const bone = skeleton.bones[ids.getComponent(index, j)];
        if (!bone) throw new Error('737 local surface references a missing joint.');
        target.addScaledVector(joint.setFromMatrixPosition(bone.matrixWorld), weight);
        weightSum += weight;
      }
      offset.add(target.sub(raw.multiplyScalar(weightSum)));
      sum += weightSum;
    }
  }
  if (!sum) throw new Error('737 local surface has no joint weights.');
  offset.multiplyScalar(1 / sum);
  // The aileron's weighted centre is pulled inboard by its wing-flex joints.
  // Register the whole skin to the rear-wing cutout and the independently
  // authored balance tab instead. The shared paint edges locate the inner
  // end and the tab slot; keep the skin rigid in the bind frame rather than
  // squeezing the inner span. Preserve the source joints, weights and clips.
  const aileron = meshes.find(mesh => /^(?:left|right)_aileron(?:001)?$/i.test(mesh.name));
  if (aileron) {
    offset.x += aileron.name.startsWith('left_') ? .820 : -.820;
    offset.y += .057;
    offset.z -= .387;
  }
  // The weighted joint centre is not the centre of the elevator's chord.
  // Register both mirrored skins to the stabilizer cutout and the separate
  // rigid trim-tab hinge. Offsets are in the BW bind frame before animation;
  // keep the original joint weights, rigid tabs, materials and clip travel.
  if (meshes.some(mesh => /^(?:left_elevator(?:001)?|LEFT_ELEVATOR_1)$/i.test(mesh.name))) {
    offset.y += .035;
    offset.z -= .26;
  }
  const slat = meshes.some(m => SLAT.test(m.name));
  if (slat) offset.z += .27;
  return { rotation, offset, slat };
}

function transformAttribute(attribute, rotation, offset = null, frame = null) {
  if (!attribute) return;
  const v = new Vector3();
  for (let i = 0; i < attribute.count; i++) {
    v.fromBufferAttribute(attribute, i).applyMatrix4(rotation);
    if (offset) v.add(offset);
    const span=Math.abs(v.x);
    if(frame?.slat){const inner=Math.max(0,Math.min(1,(6.1-span)/2));v.y+=.66-Math.min(11,Math.max(0,span-4.5))*.024+.035*inner;v.x+=Math.sign(v.x)*.23*inner;}
    attribute.setXYZ(i, v.x, v.y, v.z);
  }
  attribute.needsUpdate = true;
}

export function rebaseB738Skins(root) {
  if (!root?.isObject3D) throw new TypeError('Expected a Three.js object root.');
  if (root[REBASED]) return;
  root.updateMatrixWorld(true);
  const geometries = new Set(), skeletons = new Set(), surfaces = new Map();
  root.traverse(object => {
    if (!object.isSkinnedMesh || !(LOCAL_SURFACES.test(object.name) || SLAT.test(object.name))) return;
    if (!surfaces.has(object.skeleton)) surfaces.set(object.skeleton, []);
    surfaces.get(object.skeleton).push(object);
  });
  const fits = new Map([...surfaces].map(([skeleton, meshes]) => [skeleton, fitLocalFrame(meshes)]));
  const packedRotation = new Matrix4().set(0, -1, 0, 0, 0, 0, -1, 0, 1, 0, 0, 0, 0, 0, 0, 1);
  root.traverse(object => {
    if (!object.isSkinnedMesh) return;
    if (!geometries.has(object.geometry)) {
      const geometry = object.geometry;
      const frame = fits.get(object.skeleton);
      const rotation = frame?.rotation ?? packedRotation;
      transformAttribute(geometry.getAttribute('position'), rotation, frame?.offset, frame);
      transformAttribute(geometry.getAttribute('normal'), rotation);
      transformAttribute(geometry.getAttribute('tangent'), rotation);
      geometry.computeBoundingBox();
      geometry.computeBoundingSphere();
      geometries.add(geometry);
    }
    // Compute inverse rest poses before animation or attaching to a parent.
    if (!skeletons.has(object.skeleton)) {
      object.skeleton.calculateInverses();
      skeletons.add(object.skeleton);
    }
  });
  root[REBASED] = true;
}

// Translate the first Fowler carriage pivot as it leaves the closed slot.
// The nested vane, flap, fasteners and track-driven motion stay articulated.
// Coordinates in the source bind frame are X span, Y up and +Z forward.
export function registerB738FlapCarriages(root, clips) {
  root.updateMatrixWorld(true);
  const inverseRoot = root.matrixWorld.clone().invert(), mat = new Matrix4();
  const p = new Vector3(), q = new Vector3(), local = new Vector3();
  for (const side of ['left', 'right']) {
    for (const [mode, id, aft] of [['inbd', 8, .165], ['outbd', 15, .125]]) {
      const name = `flap_bone${id}_${side}`, pivot = root.getObjectByName(name);
      const clip = clips.find(c => c.name === `ngx_${side}_${mode}_trail_flaps`);
      if (!pivot || !clip || clip.tracks.some(t => t.name === `${name}.position`)) continue;
      mat.multiplyMatrices(inverseRoot, pivot.parent.matrixWorld).invert();
      p.set(0, 0, -aft).applyMatrix4(mat).sub(q.set(0, 0, 0).applyMatrix4(mat));
      const rest = pivot.position.clone(), phases = [0, .035, .125, .25, .4, 1];
      const positions = phases.flatMap((_, i) => local.copy(rest).addScaledVector(p, [1, 1, 1, .95, .90, .90][i]).toArray());
      clip.tracks.push(new VectorKeyframeTrack(`${name}.position`, phases.map(x => x * clip.duration), positions));
    }
    // Dress the outboard tip back to the physical aileron gap without moving
    // the whole flap off its track. Include the associated screw/decal mesh.
    for (const name of [side === 'left' ? 'left_flap_outboard' : 'right_outboard_flap', `${side}_ob_flap_screws`]) {
      const part = root.getObjectByName(name);
      part?.traverse(mesh => {
        if (!mesh.isMesh || mesh.isSkinnedMesh) return;
        const g = mesh.geometry.clone(), a = g.getAttribute('position');
        mat.multiplyMatrices(inverseRoot, mesh.matrixWorld);
        const toLocal = mat.clone().invert();
        for (let i = 0; i < a.count; i++) {
          p.fromBufferAttribute(a, i).applyMatrix4(mat);
          p.x -= Math.sign(p.x) * .165 * Math.min(1, Math.max(0, (Math.abs(p.x) - 9.75) / 1.03)) ** 2;
          p.applyMatrix4(toLocal);
          a.setXYZ(i, p.x, p.y, p.z);
        }
        a.needsUpdate = true; g.computeBoundingBox(); g.computeBoundingSphere(); mesh.geometry = g;
      });
    }
  }
}
