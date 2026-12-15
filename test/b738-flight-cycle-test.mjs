// Deterministic FDM-only cycle on flat terrain, not an operating procedure.
import { Vector3 } from 'three';
import { B738Model, B738_CG, NOTCH_TAKEOFF } from '../src/b738-flight.js';
import { attitude } from '../src/autopilot.js';
import assert from 'node:assert/strict';
const clamp=(x,l,h)=>Math.max(l,Math.min(h,x));
const wind=new Vector3(), ground=()=>0, dt=1/120, KT=1.943844, rad=Math.PI/180;
const mode = process.env.B738_CYCLE_MODE || 'realistic';
const f=new B738Model(); f.setMode(mode); f.fuel=10000;
f.reset(new Vector3(0,B738_CG.y,0),90,0,true);
f.setFlaps(NOTCH_TAKEOFF); f.flaps=5;f.slats=14;f.setTakeoffTrim();
f.parkingBrake=false;
const fuel = f.fuel;
let phase='roll',t=0,lift,down,clean=false,gearExtended=false,xdown;
let retracted=false, maxSpoilers=0, maxReverse=0, establishedGlide=null;
const fields=()=>({t:+t.toFixed(2),x:+f.pos.x.toFixed(1),y:+f.pos.y.toFixed(2),z:+f.pos.z.toFixed(2),v:+((f.out.ias||0)*KT).toFixed(1),vs:+f.vel.y.toFixed(2),pitch:+(attitude(f.quat).pitch/rad).toFixed(2),th:+f.throttle.toFixed(2),gear:+f.gearPos.toFixed(3),flaps:+f.flaps.toFixed(1),crash:f.crashed});
const changed=p=>{phase=p; console.log(p,JSON.stringify(fields()));};
let integrate=0;
for(let i=0;i<480/dt;i++){
 t=i*dt;
 const a=attitude(f.quat), kias=(f.out.ias||0)*KT;
 const height=f.pos.y-B738_CG.y, forward=Math.max(1,Math.abs(f.vel.x));
 const apBank=clamp(((90-a.heading+540)%360-180)*rad*.8 - f.pos.z*.002 - f.vel.z*.012,-.2,.2);
 f.ctrl.da=clamp(2*(apBank-a.bank)-1.2*f.w.x,-.4,.4);
 let targetPitch=0, targetSpeed=175, targetVS=0;
 if(phase==='roll'){
  f.throttle=1; targetPitch=kias>138?8*rad:0;
 } else if(phase==='climb'||phase==='level'){
  targetSpeed=phase==='climb'?193:185;
  targetVS=clamp((300-height)*.24,-1,6.2);
  if(height>24&&!clean){assert.ok(f.setGear(false));f.setFlaps(0);clean=true;}
  if(phase==='climb'&&height>=293){changed('level');}
  if(phase==='level'&&f.pos.x>7300){changed('configure');}
 } else if(phase==='configure'||phase==='descent'){
  if(!gearExtended){assert.ok(f.setGear(true));f.setFlaps(7);gearExtended=true;}
  targetSpeed=phase==='configure'?158:156;
  if(phase==='configure'&&f.flaps>=29.9&&f.gearPos>=.995&&kias<166)changed('descent');
  targetVS=phase==='configure'?clamp((300-height)*.24,-1,2):height>14?-forward*Math.tan(3*rad):clamp(-0.55-.20*height,-2.6,-.55);
 } else if(phase==='rollout'){
  f.throttle=0; f.brakes=.74; f.setSpoilers(true); if(f.vel.length()*KT>37) f.setReverser(true); else f.setReverser(false);
  if(f.vel.length()<1.3) f.parkingBrake=true;
  if(f.vel.length()<.25){changed('stopped');break;}
 }
 if(phase!=='roll'&&phase!=='rollout'){
   const err=targetSpeed-kias;integrate=clamp(integrate+err*dt*.003,-.35,.35);
   f.throttle=clamp(.47+err*.018+integrate+(phase==='climb'?.13:0),0,1);
   const trim=f.trimSolve(f.vel.length(),Math.atan2(targetVS,forward)/rad,f.flaps,f.gearPos,f.slats);
   targetPitch=clamp(trim.alpha+Math.atan2(targetVS,forward)+clamp((targetVS-f.vel.y)*.017,-.07,.07),-6*rad,(phase==='descent'&&height<18?6.6:11)*rad);
 }
 f.ctrl.de=clamp(4.3*(targetPitch-a.pitch)-1.6*f.w.z,-1,1);
 f.step(dt,ground,wind);
 if (phase === 'climb' || phase === 'level') retracted ||= f.gearPos < .005 && f.flaps < .01;
 if (phase === 'rollout') {
  maxSpoilers = Math.max(maxSpoilers, f.spoilers);
  maxReverse = Math.max(maxReverse, Math.min(...f.engines.map(engine => engine.rev)));
 }
 assert.equal(f.crashed,null,JSON.stringify(fields()));
 if(phase==='roll'&&!f.onGround&&height>0.5){lift=fields();changed('climb');}
 if(phase==='descent' && height < 115 && height > 100 && !establishedGlide) establishedGlide = -Math.atan2(f.vel.y, forward)/rad;
 if(phase==='descent'&&f.onGround){down=fields();xdown=f.pos.x;changed('rollout');}
 if(i%(30/dt)===0)console.log('sample',phase,JSON.stringify(fields()));
}
assert.ok(lift&&down&&clean&&retracted&&gearExtended&&phase==='stopped');
assert.ok(lift.v >= 150 && lift.v <= 170 && lift.pitch >= 6 && lift.pitch <= 10, `flaps 5 liftoff: ${JSON.stringify(lift)}`);
assert.ok(establishedGlide > 2.5 && establishedGlide < 3.6, `established path: ${establishedGlide} deg`);
console.log(`Prototype trajectory sample: ${lift.v} KIAS at ${lift.pitch}° pitch at liftoff; ${establishedGlide.toFixed(2)}° on approach`);
assert.ok(maxSpoilers > .99 && maxReverse > .99, 'rollout deployed speedbrakes and thrust reverser');
assert.ok(f.fuel<fuel&&f.pos.x>xdown&&Math.abs(f.pos.z)<20);
console.log(`PASS ${mode} continuous no-wind flat-field FDM flight: takeoff, climb, level, configuration, approach/flare, touchdown and full-stop rollout; not a browser or real-aircraft flight check.`);
