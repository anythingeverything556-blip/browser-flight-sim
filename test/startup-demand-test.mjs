import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const main=readFileSync('src/main.js','utf8');
const source=main.slice(main.indexOf('// Flight assets are demand-loaded:'),main.indexOf('// ---------- boot ----------'));
const tick=()=>new Promise(r=>setTimeout(r,10));
function harness(aircraft='sr71') {
  let resolve,reject; const transfer=new Promise((a,b)=>{resolve=a;reject=b});
  let cockpitResolve,cockpitReject; const cockpitTransfer=new Promise((a,b)=>{cockpitResolve=a;cockpitReject=b});
  const calls={load:0,cockpit:0,windscreen:0,f27Cockpit:0,replay:0,frames:0,events:[],prepared:0,prime:0}; const nodes=new Map(); let capture;
  class Element {constructor(id){this.id=id;this.hidden=true;this.disabled=false;this.style={};this.handlers={};this.classList={add(){},remove(){}};}closest(){return this;}addEventListener(t,fn){this.handlers[t]=fn;}click(){calls.replay++;}focus(){this.focused=true;}}
  const $=id=>{if(!nodes.has(id))nodes.set(id,new Element(id));return nodes.get(id);};
  const context={console:{warn(){}},Promise,Element,$,window:{__simReady:true},location:{reload(){}},
    document:{addEventListener(type,fn){capture=fn;},querySelectorAll:()=>[]},AIRCRAFT:aircraft,quickAircraft:aircraft,IS_F27:aircraft==='f27',IS_IL76:aircraft==='il76',IS_F18C:false,IS_B738:aircraft==='b738',
    AbortController,b738Sound:aircraft==='b738'?{prime(){calls.prime++;}}:null,b738CockpitPath:'/models/b738/cockpit/model.gltf',setInterval,clearInterval,renderLoadTelemetry(){},lsStepMeta(){},
    loadTracker:{reset(){},update(id,info){calls.events.push([id,info.loaded]);},snapshot(){return {loaded:0,total:0};}},
    installAircraftFlash(){},ATMOS_UNIFORMS:{},sr71CockpitReady:true,
    logbook:{read:()=>({last:{aircraft}})},flightLoadActions:$('flight-load-actions'),lsEl:$('loadscreen'),loadUi:{},openSheet(){},
    showLoadUi(){context.lsEl.hidden=false;},lsStep:(name,status)=>calls.events.push([name,status]),
    AIRCRAFT_TYPES:{[aircraft]:{short:aircraft}},AC:{model:aircraft+'.glb'},BASE:'/',
    visual:{load(_url,onProgress){calls.load++;onProgress(0.5,{id:'airframe',loaded:10,total:20});return transfer;},loadWindscreen(url, signal){assert.match(url,/exterior-windscreen\.bin$/);calls.windscreen++;calls.signal=signal;return Promise.resolve();},preloadCockpit(url, options){ assert.match(url,/\/cockpit\//); calls.cockpit++; calls.cockpitSignal=options.signal; options.progress({group:'model index',loaded:5,total:20}); return cockpitTransfer; },registerOccluders(){},attachSelfShadow(){}},
    formatBytes:n=>String(n),
    prepareSR71Cockpit(){calls.cockpit++;return cockpitTransfer;},f27CockpitPreload(){calls.f27Cockpit++;return Promise.resolve();},chooseF27Paint:()=>Promise.resolve(),f27SelectedPaint:'x',configureCameraAircraft(){},occlusion:{},env:{sun:{}},
    wreck:{prepare(){calls.prepared++;return this.prepared=Promise.resolve();},warmPieces:()=>Promise.resolve()},
    warm:{finished:1},whenIdle:fn=>fn(),renderer:{},scene:{},camera:{},post:{enabled:false},audio:{play(){}},
    terrain:{primeAirport(){}},homeAirport:()=>({lat:32,lon:-120}),departureSelection:()=>({apt:{lat:33,lon:-120}}),
    state:{},performance,frame(){},syncHiddenPump(){},withAssetDeadline:p=>p,
    requestAnimationFrame(fn){if(fn===context.frame){calls.frames++;return;}setTimeout(fn,0);},setTimeout};
  vm.createContext(context);vm.runInContext(source,context);
  const click=id=>{let stopped=false;capture({target:$(id),preventDefault(){},stopImmediatePropagation(){stopped=true;}});return stopped;};
  return {calls,nodes,$,context,click,resolve,reject,cockpitResolve,cockpitReject};
}
for(const aircraft of ['sr71','da40','c172','sf50','f27','il76','b738']) {
  const h=harness(aircraft);assert.equal(h.calls.load,0,aircraft+' no menu model');
  assert.equal(h.calls.prime,0,'no menu audio download');
  assert(h.click('just-fly'));assert.equal(h.$('loadscreen').hidden,false,'same-click feedback');
  assert.equal(h.calls.prime,aircraft==='b738'?1:0,'only 737 control audio primes on flight preparation');
  h.click('start-btn');await tick();assert.equal(h.calls.load,1,'deduplicated model transfer');
  assert.equal(h.calls.replay,0,'no spawn before required assets');assert.equal(h.calls.frames,0);
  assert.equal(h.calls.cockpit,['sr71','b738'].includes(aircraft)?1:0,'required cockpit loads in parallel with the exterior');
  if (aircraft==='b738') {
    assert.match(h.$('ls-title').textContent,/Downloading your 737/);
    assert.match(h.$('ls-sub').textContent,/Loading the exterior and cockpit now/);
    assert.equal(h.calls.windscreen,1,'737 exterior glazing loads in parallel');
    assert.equal(h.calls.signal,h.calls.cockpitSignal,'both models share a deadline');
    assert.ok(h.calls.events.some(([key,n])=>key.includes('/cockpit/')&&n===5),'cockpit bytes are reported');
  }
  assert.equal(h.calls.f27Cockpit,aircraft==='f27'?1:0,'F27 cockpit starts in parallel with the exterior');
  h.resolve();await tick();
  if(['sr71','b738'].includes(aircraft)) {
    assert.equal(h.calls.replay,0,'aircraft does not enter flight until the cockpit is ready');
    h.cockpitResolve({root:{}});await tick();
  }
  assert.equal(h.calls.replay,1,aircraft+' replay');assert.equal(h.calls.frames,1,aircraft+' frame');assert.equal(h.context.window.__flightAssetsReady,true);
  h.click('start-btn');assert.equal(h.calls.frames,1,'only one frame loop');
}
{
  const h=harness(); h.click('sr71-start-cockpit'); await tick();
  assert.equal(h.calls.cockpit,1,'explicit cockpit start runs the prepare step');
  h.resolve(); await tick(); assert.equal(h.calls.replay,0,'no empty cockpit reveal');
  h.cockpitResolve({root:{}}); await tick(); assert.equal(h.calls.replay,1);
}
{
  const h=harness();h.click('start-btn');await tick();
  h.$('flight-load-back').handlers.click();assert.equal(h.$('loadscreen').hidden,true);
  h.resolve();h.cockpitResolve({root:{}});await tick();assert.equal(h.calls.replay,0,'cancelled start not replayed');assert.equal(h.calls.frames,0,'no unsolicited home rendering');
  h.click('just-fly');assert.equal(h.calls.frames,1,'prepared aircraft starts later without another transfer');assert.equal(h.calls.load,1);
}
{
  const h=harness();h.click('start-btn');await tick();h.reject(Error('Model offline'));await tick();
  assert.match(h.$('ls-sub').textContent,/Model offline/);assert.equal(h.$('flight-load-retry').hidden,false);
  h.$('flight-load-back').handlers.click();assert.equal(h.$('loadscreen').hidden,true);assert.equal(h.$('start-btn').disabled,false);
  assert.equal(h.calls.replay,0);assert.equal(h.calls.frames,0);
}
{
  const h=harness();h.context.quickAircraft='sr71';h.context.AIRCRAFT='sf50';assert.equal(h.click('just-fly'),false,'cross-aircraft quick selection redirects before loading');
}
{
  const h=harness('b738');h.click('start-btn');await tick();
  h.reject(new Error('Exterior texture unavailable'));await tick();
  assert.equal(h.calls.signal.aborted,true,'exterior failure cancels outstanding aircraft downloads');
  assert.equal(h.calls.replay,0);assert.equal(h.$('flight-load-retry').hidden,false);
  assert.match(h.$('ls-sub').textContent,/Exterior texture unavailable/);
}
{
  const h=harness('b738');h.click('start-btn');await tick();
  h.resolve();h.cockpitReject(Error('Cockpit texture unavailable'));await tick();
  assert.equal(h.calls.replay,0,'missing cockpit cannot land the user in an empty view');
  assert.equal(h.$('flight-load-retry').hidden,false);
  assert.match(h.$('ls-sub').textContent,/Cockpit texture unavailable/);
}
console.log('PASS demand startup: seven aircraft, required cockpit gate and download progress, cancellation/resume and failure recovery');

const cockpitSource=main.slice(main.indexOf('let sr71RequestedView'),main.indexOf('let flightExtrasScheduled'));
{
  const nodes=new Map();const $=id=>{if(!nodes.has(id))nodes.set(id,{hidden:true,addEventListener(){}});return nodes.get(id);};
  let resolve,reject,count=0;let transfer=new Promise((a,b)=>{resolve=a;reject=b});
  const context={$,AIRCRAFT:'sr71',flightAssetsReady:true,Promise,console:{warn(){}},rig:{view:'orbit'},setView(){},
    visual:{preloadCockpit(opts){assert.equal(opts.fullPanels,true);count++;return transfer;},cockpitTextures:()=>[],cockpit:[]},
    settings:{gfx:'ultra'},renderPreset:'max',MACHINE:{isLean:false},toast(){},setTimeout,clearTimeout,withAssetDeadline:p=>p,warmTextures:()=>Promise.resolve(),warmSR71CockpitScene:()=>Promise.resolve(),renderer:{capabilities:{getMaxAnisotropy:()=>16}},
    applyView:view=>{context.rig.view=view;}};
  vm.createContext(context);vm.runInContext(cockpitSource,context);
  const first=context.requestSR71View('cockpit');await tick();assert.equal(context.rig.view,'orbit');assert.equal($('sr71-view-feedback').hidden,false);
  await context.requestSR71View('chase');resolve({root:{traverse(){}}});await first;
  assert.equal(context.rig.view,'chase','late cockpit completion cannot overwrite chosen exterior');
  await context.requestSR71View('cockpit');assert.equal(context.rig.view,'cockpit');assert.equal(count,1,'background/explicit view reuse same prep');
  vm.runInContext('sr71CockpitReady=null;sr71CockpitPrepared=false',context);context.rig.view='orbit';transfer=Promise.reject(Error('Cockpit offline'));
  await context.requestSR71View('cockpit');assert.equal(context.rig.view,'orbit');assert.equal($('sr71-view-retry').hidden,false);
  transfer=Promise.resolve({root:{traverse(){}}});await context.requestSR71View('cockpit');assert.equal(context.rig.view,'cockpit');
}
console.log('PASS cockpit: exterior retained during transfer/failure, explicit retry, deduplicated preparation, stale request cancellation');

const b738Source=main.slice(main.indexOf('let b738CockpitFirstFrame;'),main.indexOf('function setView('));
{
  const status={hidden:true}; const $=id=>{assert.equal(id,'b738-view-status');return status;};
  const ctx={$,state:{},rig:{view:'orbit',recenterCockpit(){}},shaderFailures(){return 0;},
    visual:{},applyView(view){ctx.rig.view=view;}};
  vm.createContext(ctx);vm.runInContext(b738Source,ctx);
  ctx.requestB738View('cockpit');assert.equal(ctx.rig.view,'orbit','no cockpit until startup completes');
  ctx.visual.cockpitModel={};
  ctx.requestB738View('cockpit',true);
  assert.equal(ctx.rig.view,'cockpit','cockpit switches in the same call without any loader or shader warm-up');
  assert.equal(status.hidden,true,'normal cockpit entry has no overlay');
  ctx.b738CockpitRenderFailed();
  assert.equal(ctx.rig.view,'orbit');assert.equal(status.hidden,false);
  ctx.requestB738View('chase');assert.equal(ctx.rig.view,'chase');assert.equal(status.hidden,true);
}
console.log('PASS 737 cockpit: required at startup, synchronous switching, retained exterior on render failure');
