import * as THREE from 'three';
const {ShaderChunk} = THREE;

// Three r180 still evaluates RE_Direct for zero-intensity spots, and adding 16
// scene SpotLights forces NUM_SPOT_LIGHTS=18 across every world material (a
// 15-30s shader-compile stall plus heavy unrolled fragment loops). Keep the 16
// cockpit lamps off camera layers so world shaders stay at NUM_SPOT_LIGHTS=2,
// and evaluate only the active cockpit spots inside a non-unrolled loop on
// owned cockpit materials using Three's exact SpotLight PBR math.
// Patch only owned cockpit materials, not the shared Three shader registry.
export const SR71_MAX_COCKPIT_SPOTS = 16;

const _posArr = Array.from({length: SR71_MAX_COCKPIT_SPOTS}, () => new THREE.Vector3());
const _dirArr = Array.from({length: SR71_MAX_COCKPIT_SPOTS}, () => new THREE.Vector3(0, 0, 1));
const _colArr = Array.from({length: SR71_MAX_COCKPIT_SPOTS}, () => new THREE.Color(0, 0, 0));
const _prmArr = Array.from({length: SR71_MAX_COCKPIT_SPOTS}, () => new THREE.Vector4(0, 2, 0, 1));
const _tmpTarget = new THREE.Vector3();

export const SR71_COCKPIT_LIGHT_UNIFORMS = {
  uSr71SpotCount: {value: 0},
  uSr71SpotPos: {value: _posArr},
  uSr71SpotDir: {value: _dirArr},
  uSr71SpotCol: {value: _colArr},
  uSr71SpotParams: {value: _prmArr},
};

export function syncSr71CockpitLightUniforms(lamps) {
  let count = 0;
  for (let i = 0; i < lamps.length && count < SR71_MAX_COCKPIT_SPOTS; i++) {
    const lamp = lamps[i];
    const light = lamp.light;
    if (!light || !light.visible || !(light.intensity > 0)) continue;
    if (lamp.helper) lamp.helper.updateWorldMatrix(true, true);
    const pos = _posArr[count];
    const dir = _dirArr[count];
    pos.setFromMatrixPosition(light.matrixWorld);
    _tmpTarget.setFromMatrixPosition(light.target.matrixWorld);
    dir.copy(pos).sub(_tmpTarget);
    const len = dir.length();
    if (len > 1e-6) dir.multiplyScalar(1 / len);
    else dir.set(0, 0, 1);
    _colArr[count].copy(light.color).multiplyScalar(light.intensity);
    const coneCos = Math.cos(light.angle);
    const penumbraCos = Math.cos(light.angle * (1 - light.penumbra));
    _prmArr[count].set(light.distance, light.decay, coneCos, penumbraCos);
    count++;
  }
  SR71_COCKPIT_LIGHT_UNIFORMS.uSr71SpotCount.value = count;
  return count;
}

export function clearSr71CockpitLightUniforms() {
  SR71_COCKPIT_LIGHT_UNIFORMS.uSr71SpotCount.value = 0;
}

const start='\t\tspotLight = spotLights[ i ];';
const end='\n\t}\n\t#pragma unroll_loop_end';
const chunk=ShaderChunk.lights_fragment_begin;
const spotStart=chunk.indexOf(start);
const spotEnd=chunk.indexOf(end,spotStart);
if(spotStart<0||spotEnd<0)throw new Error('SR-71 cockpit light gate needs the supported Three spotlight chunk');
const cockpitDecl=`
uniform int uSr71SpotCount;
uniform vec3 uSr71SpotPos[ ${SR71_MAX_COCKPIT_SPOTS} ];
uniform vec3 uSr71SpotDir[ ${SR71_MAX_COCKPIT_SPOTS} ];
uniform vec3 uSr71SpotCol[ ${SR71_MAX_COCKPIT_SPOTS} ];
uniform vec4 uSr71SpotParams[ ${SR71_MAX_COCKPIT_SPOTS} ];
`;
const cockpitLoop=`
#ifdef RE_Direct
	if ( uSr71SpotCount > 0 ) {
		mat3 sr71ViewRot = mat3( viewMatrix );
		for ( int sr71Idx = 0; sr71Idx < ${SR71_MAX_COCKPIT_SPOTS}; sr71Idx ++ ) {
			if ( sr71Idx >= uSr71SpotCount ) break;
			vec3 sr71Pos = ( viewMatrix * vec4( uSr71SpotPos[ sr71Idx ], 1.0 ) ).xyz;
			vec3 sr71Vec = sr71Pos - geometryPosition;
			vec4 sr71Prm = uSr71SpotParams[ sr71Idx ];
			float sr71DistSq = dot( sr71Vec, sr71Vec );
			if ( sr71Prm.x > 0.0 && sr71DistSq >= sr71Prm.x * sr71Prm.x ) continue;
			float sr71Dist = sqrt( max( sr71DistSq, 1e-12 ) );
			vec3 sr71LDir = sr71Vec / sr71Dist;
			vec3 sr71SDir = normalize( sr71ViewRot * uSr71SpotDir[ sr71Idx ] );
			float sr71SpotAtten = getSpotAttenuation( sr71Prm.z, sr71Prm.w, dot( sr71LDir, sr71SDir ) );
			if ( sr71SpotAtten > 0.0 ) {
				IncidentLight sr71DirectLight;
				sr71DirectLight.direction = sr71LDir;
				sr71DirectLight.color = uSr71SpotCol[ sr71Idx ] * sr71SpotAtten * getDistanceAttenuation( sr71Dist, sr71Prm.x, sr71Prm.y );
				sr71DirectLight.visible = any( notEqual( sr71DirectLight.color, vec3( 0.0 ) ) );
				if ( sr71DirectLight.visible ) {
					RE_Direct( sr71DirectLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );
				}
			}
		}
	}
#endif
`;
const gated=chunk.slice(0,spotStart)+chunk.slice(spotStart,spotEnd).replace(start,start+'\n\t\tif ( any( notEqual( spotLight.color, vec3( 0.0 ) ) ) ) {')+'\n\t\t}'+chunk.slice(spotEnd)+cockpitLoop;
const installed=new WeakSet();
export function gateInactiveCockpitSpots(material){
  if(installed.has(material))return;
  installed.add(material);
  const previousCompile=material.onBeforeCompile;
  const previousKey=material.customProgramCacheKey;
  // Evaluate the old key while the old callback is still installed (Three's
  // default key calls this.onBeforeCompile.toString()). Switch state is never
  // part of the key: the enabled mask comes from light color uniforms only.
  const key=previousKey.call(material);
  material.onBeforeCompile=function(shader,renderer){
    previousCompile.call(this,shader,renderer);
    if(shader.uniforms)Object.assign(shader.uniforms,SR71_COCKPIT_LIGHT_UNIFORMS);
    shader.fragmentShader=shader.fragmentShader
      .replace('#include <common>','#include <common>\n'+cockpitDecl)
      .replace('#include <lights_fragment_begin>',gated);
  };
  material.customProgramCacheKey=()=>key+'|sr71-zero-spot-v1';
  material.needsUpdate=true;
}
