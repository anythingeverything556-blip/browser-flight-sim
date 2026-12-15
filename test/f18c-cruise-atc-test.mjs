// Synthetic production-model tests of Earthwing's simplified Hornet cruise ATC.
// These are not NATOPS qualification or real-aircraft data.
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { HornetModel, HORNET } from '../src/f18c.js';
import { F18C_AP } from '../src/f18cap.js';
import { Autopilot, attitude } from '../src/autopilot.js';
import { airData, trueAirspeedFromCas } from '../src/airdata.js';
import { isa } from '../src/atmosphere.js';
import { apTrimServo } from '../src/sf50ap.js';
const FT=3.28084, KT=1.943844, dt=1/60, flat=()=>0;
for (const windZ of [-8,0,8]) {
 const f=new HornetModel(), alt=8000/FT, wind=new THREE.Vector3(0,0,windZ);
 f.setMode('realistic');f.unlimitedFuel=true;
 f.reset(new THREE.Vector3(0,alt,0),90,trueAirspeedFromCas(250/KT,isa(alt)),false,0,{gearDown:false,flapNotch:0});
 f.step(dt,flat,wind);
 const ap=new Autopilot(F18C_AP);Object.assign(ap.target,{alt,hdg:90,spd:airData(f.out).cas});
 ap.engage({ctrl:f.ctrl,throttle:f.throttle});ap.modes.spd=true;ap.thI=f.throttle;
 let maxThrottle=0,minSpeed=Infinity,maxSpeed=-Infinity,maxAlt=0,lastThrottle=f.throttle;
 for(let i=0;i<600/dt;i++) {
  if(i===120/dt)ap.target.hdg=180;
  const c=ap.update(dt,{fdm:f,out:f.out,att:attitude(f.quat),vs:f.vel.y,alt:f.pos.y,ias:airData(f.out).cas,nav:{},rudder:0});
  assert.ok(ap.on && ap.modes.spd && c.thrOverride && !f.crashed);
  assert.ok(c.th>=0 && c.th<=HORNET.DETENT+1e-10);
  assert.ok(Math.abs(c.th-lastThrottle)<=.12*dt+1e-9,'bounded throttle motion');lastThrottle=c.th;
  Object.assign(f.ctrl,{de:c.de,da:c.da,dr:0});f.throttle=c.th;apTrimServo(ap,f,dt,.6);f.step(dt,flat,wind);
  if(i>300/dt){const speed=airData(f.out).cas*KT;minSpeed=Math.min(minSpeed,speed);maxSpeed=Math.max(maxSpeed,speed);}
  maxAlt=Math.max(maxAlt,Math.abs(f.pos.y-alt)*FT);maxThrottle=Math.max(maxThrottle,c.th);
 }
 console.log(`ATC wind=${windZ} settled ${minSpeed.toFixed(1)}..${maxSpeed.toFixed(1)} kt, max alt error ${maxAlt.toFixed(0)} ft, max throttle ${maxThrottle.toFixed(2)}`);
 assert.ok(minSpeed>235 && maxSpeed<265, 'cruise-speed performance');
 assert.ok(maxAlt<500, 'turn altitude excursion');
 const power=f.throttle;f.setFlaps(1);
 const c=ap.update(dt,{fdm:f,out:f.out,att:attitude(f.quat),vs:f.vel.y,alt:f.pos.y,ias:airData(f.out).cas,nav:{},rudder:0});
 assert.equal(ap.modes.spd,false,'selecting flaps disconnects cruise ATC');assert.equal(c.thrOverride,false);assert.equal(c.th,power);
 assert.equal(ap.cruiseAtcDisconnect,true);
}
console.log('PASS F/A-18C opt-in cruise ATC, turns, wind, power bounds and flap disconnect');
