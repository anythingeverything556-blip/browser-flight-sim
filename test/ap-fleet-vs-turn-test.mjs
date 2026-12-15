// Closed-loop selected V/S and altitude capture while turning, using all seven
// production flight models. Manual-throttle cases simulate pilot power changes.
// Synthetic simulator scenarios; not pilot, aircraft or real-device validation.
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { FlightModel } from '../src/flight.js';
import { HornetModel } from '../src/f18c.js';
import { C172Model } from '../src/c172.js';
import { DA40Model } from '../src/da40.js';
import { SF50Model } from '../src/sf50.js';
import { F27Model } from '../src/f27.js';
import { IL76Model } from '../src/il76.js';
import { Autopilot, SR71_AP, attitude } from '../src/autopilot.js';
import { C172_AP, DA40_AP, F27_AP } from '../src/propap.js';
import { SF50_AP, apTrimServo } from '../src/sf50ap.js';
import { IL76_AP } from '../src/il76ap.js';
import { F18C_AP } from '../src/f18cap.js';
import { isa } from '../src/atmosphere.js';
import { airData, trueAirspeedFromCas } from '../src/airdata.js';
const FT=3.28084, KT=1.943844, dt=1/60, flat=()=>0;
const fleet=[['SR-71',FlightModel,SR71_AP,300,12000],['F/A-18C',HornetModel,F18C_AP,250,8000],
 ['C172',C172Model,C172_AP,105,5000],['DA40',DA40Model,DA40_AP,125,5000],
 ['SF50',SF50Model,SF50_AP,180,10000],['F27',F27Model,F27_AP,180,5000],['Il-76',IL76Model,IL76_AP,250,10000]];
const failures=[];
for (const [name,Model,cfg,kias,altFt] of fleet) {
 const f=new Model(),alt=altFt/FT,wind=new THREE.Vector3();
 if(f.setMode)f.setMode('realistic');
 f.reset(new THREE.Vector3(0,alt,0),90,trueAirspeedFromCas(kias/KT,isa(alt)),false,0,{gearDown:false,flapNotch:0});
 f.unlimitedFuel=true; if(f.setFlaps)f.setFlaps(0);if('flaps'in f)f.flaps=0;if('slats'in f)f.slats=0;
 if('gearPos'in f){f.gearDown=false;f.gearPos=0;} if(f.trimLevel&&name!=='F/A-18C')f.trimLevel(0);
 f.step(dt,flat,wind);const ap=new Autopilot(cfg);
 Object.assign(ap.target,{alt,hdg:90,spd:kias/KT});Object.assign(ap.modes,{alt:true,hdg:true,spd:!cfg.manualThrottle});
 ap.engage({ctrl:f.ctrl,throttle:f.throttle});
 // A repeated browser timestamp must not disconnect any aircraft's AP.
 const sensorState={fdm:f,out:f.out,att:attitude(f.quat),alt:f.pos.y,vs:f.vel.y,
   ias:name==='SR-71'?f.out.ias:airData(f.out).cas,nav:{},rudder:0};
 const zero=ap.update(0,sensorState);
 assert.equal(ap.on,true,`${name}: zero-time frame must keep AP engaged`);
 assert.deepEqual([zero.de,zero.da,zero.dr,zero.th],[f.ctrl.de,f.ctrl.da,f.ctrl.dr,f.throttle]);
 function step(){
  const att=attitude(f.quat),ias=name==='SR-71'?f.out.ias:airData(f.out).cas;
  const o=ap.update(dt,{fdm:f,out:f.out,att,alt:f.pos.y,vs:f.vel.y,ias,nav:{},rudder:0});
  Object.assign(f.ctrl,{de:o.de,da:o.da,dr:o.dr});if(ap.modes.spd||ap.modes.mach||o.thrOverride)f.throttle=o.th;
  if((cfg.manualThrottle||name==='SF50')&&!f.onGround)apTrimServo(ap,f,dt,.6);
  f.step(dt,flat,wind);
 }
 for(let i=0;i<90/dt;i++)step();
 for(const direction of [1,-1]){
  const start=f.pos.y,target=start+direction*500/FT,cruise=f.throttle;
  Object.assign(ap.target,{alt:target,vs:direction*500/196.85,hdg:direction>0?135:45});
  Object.assign(ap.modes,{alt:false,vs:true,hdg:true});
  if(cfg.manualThrottle)f.throttle=Math.min(1,Math.max(0,cruise+direction*.08));
  let capturedAt=null,maxError=0;
  for(let i=0;i<240/dt;i++){
   step();if(!ap.on||f.crashed)break;
   if(ap.modes.alt && capturedAt===null){capturedAt=i*dt;if(cfg.manualThrottle)f.throttle=cruise;}
   if(capturedAt!==null)maxError=Math.max(maxError,Math.abs(f.pos.y-target)*FT);
  }
  const hdg=attitude(f.quat).heading,headingError=Math.abs(((hdg-ap.target.hdg+540)%360)-180);
  const data={name,direction,capturedAt,finalAltitudeError:(f.pos.y-target)*FT,maxError,headingError,ias:(name==='SR-71'?f.out.ias:airData(f.out).cas)*KT,on:ap.on,crashed:f.crashed};
  console.log('FLEET_VS_TURN',JSON.stringify(data));
  if(capturedAt===null||!ap.on||f.crashed||Math.abs(data.finalAltitudeError)>120||headingError>5)failures.push(data);
 }
}
assert.deepEqual(failures,[],'fleet V/S climbs and descents must capture altitude and complete the commanded turn');
console.log('PASS all seven aircraft V/S climb, descent and simultaneous heading changes');
