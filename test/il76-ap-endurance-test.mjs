// Long Il-76 holds at two cruise conditions, including a bounded wind change.
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { IL76Model } from '../src/il76.js';
import { IL76_AP } from '../src/il76ap.js';
import { Autopilot, attitude } from '../src/autopilot.js';
import { isa } from '../src/atmosphere.js';
import { airData, trueAirspeedFromCas } from '../src/airdata.js';
const FT=3.28084, KT=1.943844, dt=1/120, ground=()=>0;
for(const [altFt,kias] of [[10000,250],[20000,220]]) {
 const f=new IL76Model(),alt=altFt/FT,wind=new THREE.Vector3(); f.setMode('realistic');
 f.reset(new THREE.Vector3(0,alt,0),90,trueAirspeedFromCas(kias/KT,isa(alt)),false,0);
 f.unlimitedFuel=true; f.setFlaps(0); f.flaps=0; f.slats=0; f.gearDown=false; f.gearPos=0; f.trimLevel(0); f.step(dt,ground,wind);
 const ap=new Autopilot(IL76_AP); Object.assign(ap.target,{alt,hdg:90,spd:kias/KT});
 Object.assign(ap.modes,{alt:true,hdg:true,spd:true}); ap.engage({ctrl:f.ctrl,throttle:f.throttle});
 let maxErr=0,min=Infinity,max=0;
 for(let i=0;i<900/dt;i++) {
  const t=i*dt; // vary wind gradually, then let the aircraft settle.
  wind.set(t>240&&t<420 ? 3*Math.sin((t-240)*Math.PI/180)**2 : 0, 0, 0);
  const att=attitude(f.quat),ias=airData(f.out).cas;
  const c=ap.update(dt,{fdm:f,out:f.out,att,vs:f.vel.y,alt:f.pos.y,ias,nav:{}});
  assert.ok(ap.on,ap.status.warn); Object.assign(f.ctrl,{de:c.de,da:c.da,dr:c.dr}); if(ap.modes.spd||c.thrOverride)f.throttle=c.th;
  f.step(dt,ground,wind); assert.equal(f.crashed,null);
  if(t>600) {maxErr=Math.max(maxErr,Math.abs(f.pos.y-alt)*FT); min=Math.min(min,ias*KT); max=Math.max(max,ias*KT);}
 }
 console.log(`Il-76 FL${Math.round(altFt/100)}: post-disturbance altitude error ${maxErr.toFixed(1)} ft, speed range ${(max-min).toFixed(1)} kt`);
 assert.ok(maxErr<80,'post-disturbance altitude oscillation'); assert.ok(max-min<5,'post-disturbance speed oscillation');
}
console.log('PASS Il-76 15-minute cruise stability and wind disturbance');
