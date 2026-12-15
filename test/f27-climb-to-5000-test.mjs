// F27 climb and capture through 5,000 ft, using the actual flight model.
// Synthetic scenarios; pilot sets power and these are not real flight tests.
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { F27Model } from '../src/f27.js';
import { F27_AP } from '../src/propap.js';
import { Autopilot, attitude } from '../src/autopilot.js';
import { apTrimServo } from '../src/sf50ap.js';
import { isa } from '../src/atmosphere.js';
import { airData, trueAirspeedFromCas } from '../src/airdata.js';
const FT=3.28084, KT=1.943844, dt=1/60, flat=()=>0;
for (const power of [.85,1]) for (const rate of [500,800,1200]) for (const gear of [false,true]) {
 const f=new F27Model(), wind=new THREE.Vector3(), alt=1000/FT;
 f.unlimitedFuel=true;f.reset(new THREE.Vector3(0,alt,0),90,trueAirspeedFromCas(160/KT,isa(alt)),false,0,{gearDown:gear,flapNotch:0});
 f.gearDown=gear;f.gearPos=gear?1:0;f.setFlaps(0);f.flaps=0;f.trimLevel(0);f.step(dt,flat,wind);
 const ap=new Autopilot(F27_AP);
 Object.assign(ap.target,{alt:5000/FT,vs:rate/196.85,hdg:90});
 Object.assign(ap.modes,{alt:false,vs:true,hdg:true});ap.engage({ctrl:f.ctrl,throttle:f.throttle});
 f.throttle=power;let captured=false,captureTime=0,min=Infinity,max=-Infinity,low=0,high=0,time=0,warnedLow=false;
 for(let i=0;i<900/dt;i++){
  const o=ap.update(dt,{fdm:f,out:f.out,att:attitude(f.quat),alt:f.pos.y,vs:f.vel.y,ias:airData(f.out).cas,nav:{},rudder:0});
  assert.equal(o.thrOverride,false);assert.equal(o.th,f.throttle);
  Object.assign(f.ctrl,{de:o.de,da:o.da,dr:o.dr});apTrimServo(ap,f,dt,.6);f.step(dt,flat,wind);
  assert.ok(ap.on&&!f.crashed,`rate ${rate}, gear ${gear}: AP or aircraft failed`);
  time=i*dt;
  warnedLow ||= /SPEED LOW|V\/S UNABLE/.test(ap.status.warn);
  if(time>=45&&f.pos.y*FT<4500){const v=f.vel.y*196.85;min=Math.min(min,v);max=Math.max(max,v);if(v<rate*.5)low++;if(v>rate*1.5)high++;}
  if(ap.modes.alt && !captured){captured=true;captureTime=time;f.throttle=gear?.85:.70;}
  if(captured && time-captureTime>=300)break;
 }
 console.log('F27_CLIMB',JSON.stringify({rate,gear,power,time,alt:f.pos.y*FT,ias:airData(f.out).cas*KT,min,max,lowSecs:low*dt,highSecs:high*dt,captured,warnedLow,warn:ap.status.warn,prot:ap.status.prot}));
 assert.ok(captured,`rate ${rate}, gear ${gear}, power ${power}: did not capture 5,000 ft`);
 assert.ok(Math.abs(f.pos.y*FT-5000)<120,`rate ${rate}, gear ${gear}, power ${power}: did not hold near 5,000 ft after capture`);
 // With adequate energy and no redline intervention, 500 fpm must not spend
 // long periods above 750 fpm. This is a simulator regression bound, not a
 // guarantee of constant vertical speed under wind or engine limitations.
 if(power===.85 && rate===500 && !gear) assert.ok(max<750,`500 fpm excursion ${max}`);
 if(power===.85 && rate===1200 && gear) assert.ok(warnedLow,'energy-limited climb must warn instead of inventing power');
}
console.log('PASS F27 climb and altitude capture');
