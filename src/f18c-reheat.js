import * as T from 'three';
import { FX_LAYER } from './layers.js';

// Centred on the actual animated nozzle petals, Z starts 10–13 cm inside
// their aft lip. Coordinates are in the source model's metre-space.
export const HORNET_NOZZLES = [[.524,.183,-7.71],[-.523,.183,-7.71]];

export function hornetReheat(engine, fdm) {
  return engine?.abLit && engine.lit && engine.thrust > 0 && !fdm.crashed
    ? T.MathUtils.clamp(engine.ab || 0, 0, 1) : 0;
}

function material(index) {
  return new T.ShaderMaterial({
    uniforms:{time:{value:0},power:{value:0},seed:{value:index*2.7},uLength:{value:1},eye:{value:new T.Vector3()}},
    side:T.FrontSide,transparent:true,depthWrite:false,blending:T.AdditiveBlending,toneMapped:false,
    vertexShader:`
      #include <common>
      #include <logdepthbuf_pars_vertex>
      uniform float uLength;
      varying vec3 vP;
      void main(){
        vP=vec3(position.xy,position.z*uLength);
        gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
        #include <logdepthbuf_vertex>
      }`,
    fragmentShader:`
      #include <common>
      #include <logdepthbuf_pars_fragment>
      uniform float time,power,seed,uLength;
      uniform vec3 eye;
      varying vec3 vP;
      float hash(vec3 p){p=fract(p*.3183099+vec3(.17,.31,.73));p*=17.;return fract(p.x*p.y*p.z*(p.x+p.y+p.z));}
      float noise(vec3 p){
        vec3 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
        return mix(mix(mix(hash(i),hash(i+vec3(1,0,0)),f.x),mix(hash(i+vec3(0,1,0)),hash(i+vec3(1,1,0)),f.x),f.y),
                   mix(mix(hash(i+vec3(0,0,1)),hash(i+vec3(1,0,1)),f.x),mix(hash(i+vec3(0,1,1)),hash(i+vec3(1,1,1)),f.x),f.y),f.z);
      }
      void main(){
        #include <logdepthbuf_fragment>
        vec3 ray=normalize(vP-eye);
        float aa=dot(ray.xy,ray.xy), bb=dot(vP.xy,ray.xy), cc=dot(vP.xy,vP.xy)-.235225;
        float radial=aa<.00001?1e4:(-bb+sqrt(max(0.,bb*bb-aa*cc)))/aa;
        float axial=abs(ray.z)<.00001?1e4:((ray.z>0.?0.:-uLength)-vP.z)/ray.z;
        float ds=max(0.,min(radial,axial))*.0833333;
        float jitter=hash(vec3(floor(gl_FragCoord.xy),seed));
        vec3 light=vec3(0.);
        for(int i=0;i<12;i++){
          vec3 p=vP+ray*(float(i)+.35+.3*jitter)*ds;
          float z=clamp(-p.z/max(uLength,.001),0.,1.);
          float eddy=noise(vec3(p.xy*10.,16.*z-5.*time+seed));
          float flow=noise(vec3(p.xy*19.+3.,27.*z-8.*time-seed));
          vec2 bend=vec2(sin(12.*z-3.*time+seed),cos(18.*z-2.4*time+seed))*z*.045;
          float r=length(p.xy-bend)/max(.012,(.385+.045*eddy)*pow(1.-z,.57));
          float edge=exp(-r*r*1.75)*(1.-smoothstep(.58,1.02,r));
          float fade=smoothstep(0.,.025,z)*(1.-smoothstep(.20,.95,z+(eddy-.5)*.19));
          // Crisp supersonic Mach shock diamonds along core exhaust cone
          float diamondWave=pow(.5+.5*cos(54.*z+3.1*r*r+0.8*eddy),6.);
          float cells=diamondWave*exp(-r*r*5.2-z*3.6);
          float pilot=exp(-z*11.)*exp(-r*r*2.2);
          vec3 hot=mix(vec3(.86,.26,.06),vec3(1.,.58,.28),flow);
          vec3 diamondCol=mix(vec3(1.,.78,.45),vec3(.72,.82,1.),exp(-z*5.5));
          light+=edge*fade*(hot*(.30+.58*eddy)+cells*diamondCol*1.45+pilot*vec3(.24,.36,.82));
        }
        light=1.-exp(-light*ds*(.85+power*2.2));
        gl_FragColor=vec4(light*min(1.,power*2.8),1.);
      }`
  });
}

export class HornetReheat {
  constructor(model){
    this.root=new T.Group();this.root.name='Hornet nozzle reheat';model.add(this.root);this.time=0;
    const geo=new T.CylinderGeometry(.485,.485,1,32,1,false);
    geo.translate(0,.5,0).rotateX(-Math.PI/2);
    this.engines=HORNET_NOZZLES.map((xyz,index)=>{
      const group=new T.Group();group.name=`Hornet nozzle ${index+1}`;group.position.set(...xyz);this.root.add(group);
      const mesh=new T.Mesh(geo,material(index));mesh.name='Volumetric exhaust';mesh.layers.set(FX_LAYER);mesh.renderOrder=7;
      mesh.onBeforeRender=(_renderer,_scene,camera)=>group.worldToLocal(camera.getWorldPosition(mesh.material.uniforms.eye.value));
      group.add(mesh);group.visible=false;return {group,mesh,intensity:0};
    });
    this.position=new T.Vector3();this.aft=new T.Vector3();this.q=new T.Quaternion();
  }
  materials(){return this.engines.map(e=>e.mesh.material);}
  update(dt,fdm,camera,ground,view){
    this.time+=dt;
    for(const [i,fx] of this.engines.entries()){
      const strength=hornetReheat(fdm.engines[i],fdm);
      const u=fx.mesh.material.uniforms;u.time.value=this.time;u.power.value=strength;
      fx.intensity=strength;fx.group.visible=strength>.01&&view!=='cockpit';
      if(!fx.group.visible)continue;
      const thin=1+.24*(1-T.MathUtils.clamp((fdm.out.rho??1.225)/1.225,0,1));
      let length=(2.55+3.15*strength)*thin;
      fx.group.getWorldPosition(this.position);fx.group.getWorldQuaternion(this.q);
      this.aft.set(0,0,-1).applyQuaternion(this.q);
      if(this.aft.y<-.02&&Number.isFinite(ground))length=Math.min(length,Math.max(0,(this.position.y+camera.y-ground-.10)/-this.aft.y));
      fx.group.visible=length>.12;
      u.uLength.value=length;
      fx.mesh.scale.set(1,1,length);
    }
  }
}
