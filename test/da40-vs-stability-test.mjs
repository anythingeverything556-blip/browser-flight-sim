// Simulator-only DA40 V/S tracking in climbs and descents with steady wind.
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { DA40Model } from '../src/da40.js';
import { DA40_AP } from '../src/propap.js';
import { Autopilot, attitude } from '../src/autopilot.js';
import { apTrimServo } from '../src/sf50ap.js';
import { isa } from '../src/atmosphere.js';
import { airData, trueAirspeedFromCas } from '../src/airdata.js';
const FT=3.28084,KT=1.943844,dt=1/60,flat=()=>0;
for(const direction of [1,-1])for(const rate of [500,900])for(const crosswind of [-5,0,5])for(const gust of [0,.5]){
 const f=new DA40Model(),wind=new THREE.Vector3(0,0,crosswind),alt=5000/FT,power=direction>0?1:.35;
 f.reset(new THREE.Vector3(0,alt,0),90,trueAirspeedFromCas(115/KT,isa(alt)),false,0,{gearDown:false,flapNotch:0});
 f.unlimitedFuel=true;f.setFlaps(0);f.flaps=0;f.trimLevel(0);f.step(dt,flat,wind);
 const ap=new Autopilot(DA40_AP);Object.assign(ap.target,{alt:(direction>0?12000:500)/FT,vs:direction*rate/196.85,hdg:90});
 Object.assign(ap.modes,{alt:false,vs:true,hdg:true});ap.engage({ctrl:f.ctrl,throttle:f.throttle});f.throttle=power;
 let min=Infinity,max=-Infinity,minIas=Infinity,maxIas=0,maxDeStep=0,lastDe=f.ctrl.de,protection=false;
 for(let i=0;i<180/dt;i++){
  const ias=airData(f.out).cas,o=ap.update(dt,{fdm:f,out:f.out,att:attitude(f.quat),alt:f.pos.y,vs:f.vel.y,ias,nav:{},rudder:0});
  assert.equal(o.thrOverride,false);assert.equal(o.th,power);
  if(i>=60/dt){const vs=f.vel.y*196.85;min=Math.min(vs,min);max=Math.max(vs,max);minIas=Math.min(minIas,ias*KT);maxIas=Math.max(maxIas,ias*KT);maxDeStep=Math.max(maxDeStep,Math.abs(o.de-lastDe));protection ||= !!ap.status.prot;}
  lastDe=o.de;Object.assign(f.ctrl,{de:o.de,da:o.da,dr:o.dr});apTrimServo(ap,f,dt,.6);
  wind.y=gust*Math.sin(i*dt/9);f.step(dt,flat,wind);
  assert.ok(ap.on&&!f.crashed,`DA40 AP/aircraft failed`);
 }
 const data={direction,rate,crosswind,gust,min,max,minIas,maxIas,maxDeStep,protection};console.log('DA40_VS',JSON.stringify(data));
 assert.ok(Number.isFinite(min)&&Number.isFinite(max)&&maxDeStep<.1,JSON.stringify(data));
 assert.ok(min>direction*rate-350&&max<direction*rate+350,`V/S swung too far: ${JSON.stringify(data)}`);
}
console.log('PASS DA40 V/S stability scenarios');
