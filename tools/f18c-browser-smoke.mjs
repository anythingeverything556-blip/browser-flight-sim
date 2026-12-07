import puppeteer from 'puppeteer-core';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createServer } from 'node:http';
import { deflateSync } from 'node:zlib';
import { waitForEvidence, listenLoopback, writeCheckpointAround, chromeExecutable } from './qa-browser-support.mjs';
import { SECURITY_HEADERS } from '../functions/_lib/embed-policy.js';

const outDir=process.env.SMOKE_OUTPUT_DIR || '/tmp/earthwing-hornet-smoke';
await fs.mkdir(outDir,{recursive:true});
const injected=process.argv.includes('--inject-failure');
const aircraft=process.env.SMOKE_AIRCRAFT || 'f18c';
if(!['c172','sf50','sr71','il76','a380x','da40','f27','f18c'].includes(aircraft))throw new Error('Unknown SMOKE_AIRCRAFT');
const a380ExteriorOnly=aircraft==='a380x'&&process.env.SMOKE_A380X_EXTERIOR_ONLY==='1';
const modelRequests=new Set();
const root=path.resolve(process.env.SMOKE_DIST_DIR||'dist');const missingLocal=[];
const mime={'.html':'text/html','.js':'text/javascript','.css':'text/css','.json':'application/json','.webmanifest':'application/manifest+json','.png':'image/png','.webp':'image/webp','.jpg':'image/jpeg','.svg':'image/svg+xml','.woff2':'font/woff2','.wasm':'application/wasm','.glb':'model/gltf-binary','.gltf':'model/gltf+json','.m4a':'audio/mp4','.webm':'audio/webm','.ogg':'audio/ogg','.bin':'application/octet-stream','.dds':'application/octet-stream','.xml':'application/xml','.txt':'text/plain'};
// Local static Pages-convention fixture, not a claim of a live Cloudflare deployment.
const server=createServer(async(req,res)=>{
  try {
    const url=new URL(req.url,'http://fixture');const requested=decodeURIComponent(url.pathname);
    if(requested.startsWith(aircraft==='f27'?'/models/f27/':aircraft==='da40'?'/models/da40/':'/models/a380x/'))modelRequests.add(requested);
    if(url.pathname==='/api/traffic'||url.pathname==='/api/metar'){res.writeHead(200,{...SECURITY_HEADERS,'Content-Type':'application/json'});res.end(url.pathname==='/api/traffic'?JSON.stringify({ac:[]}):'[]');return;}
    let file=path.resolve(root,'.'+requested);if(!file.startsWith(root+path.sep)&&file!==root){res.writeHead(403);res.end();return;}
    try{if((await fs.stat(file)).isDirectory())file=path.join(file,'index.html');}catch{}
    let status=200,body;try{body=await fs.readFile(file);}catch{status=404;missingLocal.push(requested);file=path.join(root,'404.html');body=await fs.readFile(file);}
    res.writeHead(status,{...SECURITY_HEADERS,'Content-Type':mime[path.extname(file)]||'application/octet-stream'});res.end(body);
  }catch{res.writeHead(500);res.end();}
});
const origin=await listenLoopback(server);
function png(){
 const crc=b=>{let n=0xffffffff;for(const v of b){n^=v;for(let k=0;k<8;k++)n=(n>>>1)^((n&1)?0xedb88320:0);}return (n^0xffffffff)>>>0;};
 const chunk=(name,data)=>{const n=Buffer.from(name),len=Buffer.alloc(4),sum=Buffer.alloc(4);len.writeUInt32BE(data.length);sum.writeUInt32BE(crc(Buffer.concat([n,data])));return Buffer.concat([len,n,data,sum]);};
 const head=Buffer.alloc(13);head.writeUInt32BE(256);head.writeUInt32BE(256,4);head[8]=8;head[9]=2;
 const raw=Buffer.alloc(256*(1+256*3));for(let y=0;y<256;y++)for(let x=0;x<256;x++)raw[y*769+1+x*3]=128; // zero-metre Terrarium, synthetic red imagery
 return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',head),chunk('IDAT',deflateSync(raw)),chunk('IEND',Buffer.alloc(0))]).toString('base64');
}
const screenshotEvidence=[];
async function captureEvidence(options) {
  const entry={path:options.path,status:'pending'};screenshotEvidence.push(entry);
  return writeCheckpointAround(path.join(outDir,'smoke-checkpoint.json'),
    ()=>({aircraft,report,panels:panelResults,gameplay:gameplayChecks,f27:f27Checks,da40Motion,errors,missingLocal,modelRequests:[...modelRequests],screenshotEvidence}),
    async()=>{
      if(process.env.SMOKE_SKIP_SCREENSHOTS==='1'){entry.status='skipped';return;}
      try {const image=await page.screenshot({...options,timeout:30000});entry.status='captured';return image;}
      catch(error){entry.status='failed';entry.error=error.message;throw error;}
    });
}
let browser, page;let panelResults=[],gameplayChecks=[],da40Motion;const errors=[],requests=[],expectedCancellations=[];let report, f27ExteriorRequests, f27Checks={};
try {
 browser=await puppeteer.launch({executablePath:chromeExecutable(),headless:true,dumpio:process.env.SMOKE_GPU_LOG==='1',protocolTimeout:180000,args:['--no-sandbox','--disable-gpu-watchdog','--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-dev-shm-usage']});
 page=await browser.newPage();await page.setViewport(['da40','f27'].includes(aircraft)?{width:1280,height:800}:{width:1100,height:680});
 if(aircraft==='a380x')await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}]);
 page.on('pageerror',e=>errors.push({kind:'page',detail:e.stack||e.message}));
 page.on('console',m=>{if(m.type()==='error')errors.push({kind:'console',detail:m.text(),url:m.location().url});});
 await page.evaluateOnNewDocument(()=>{window.__smokeShaderErrors=[];window.__smokeContextEvents=[];document.addEventListener('webglcontextlost',()=>window.__smokeContextEvents.push('lost'),true);document.addEventListener('webglcontextrestored',()=>window.__smokeContextEvents.push('restored'),true);});
 page.on('requestfailed',r=>{const entry={kind:'request',detail:r.url(),reason:r.failure()?.errorText};if(new URL(r.url()).origin===origin&&new URL(r.url()).pathname==='/api/traffic'&&entry.reason==='net::ERR_ABORTED')expectedCancellations.push(entry);else errors.push(entry);});
 await page.setRequestInterception(true);
 page.on('request',async r=>{try{if(new URL(r.url()).origin===origin||/^(data:|blob:)/.test(r.url()))await r.continue();else{requests.push(r.resourceType());await r.respond({status:200,headers:{'Access-Control-Allow-Origin':'*'},contentType:'image/png',body:Buffer.from(png(),'base64')});}}catch(e){errors.push({kind:'harness',detail:e.message});if(page){report??=await page.evaluate(()=>({load:document.querySelector('#loadmsg')?.textContent,events:window.__earthwingDebug?.events(),shaderErrors:window.__smokeShaderErrors,contextEvents:window.__smokeContextEvents,frameError:window.__frameErr||null,partial:window.__sim?{started:__sim.state.started,pending:!!__sim.state.pending,view:__sim.rig.view,viewStatus:__sim.visual.viewStatus,modelTriangles:__sim.visual.stats?.tris,frame:__sim.renderer.info.render.frame,drawCalls:__sim.renderer.info.render.calls}:null})).catch(()=>null);await captureEvidence({path:path.join(outDir,'smoke-failed.png')}).catch(()=>{});}}});
 await page.evaluateOnNewDocument(({origin,png,aircraft})=>{
   localStorage.setItem('sr71sim.settings',JSON.stringify({gfx:'low',gfxV3:true,rscale:['da40','f27'].includes(aircraft)?0.85:0.5,...({cmap:false}),metarAuto:false,buildings:false,trees:false,clouds:0,traffic:false,...(aircraft==='f27'?{dynres:false}:{})}));
   const fixture=`const nativeFetch=self.fetch;self.fetch=(input,options)=>{const url=new URL(typeof input==='string'?input:input.url,${JSON.stringify(origin)});if(url.origin===${JSON.stringify(origin)})return nativeFetch(input,options);if(url.href.endsWith('/planet'))return Promise.resolve(new Response(JSON.stringify({tiles:['https://tiles.openfreemap.org/fixture/{z}/{x}/{y}.pbf']}),{headers:{'Content-Type':'application/json'}}));if(url.pathname.endsWith('.pbf'))return Promise.resolve(new Response(new Uint8Array()));return Promise.resolve(new Response(Uint8Array.from(atob(${JSON.stringify(png)}),c=>c.charCodeAt(0)),{headers:{'Content-Type':'image/png'}}));};`;
   const NativeWorker=window.Worker;window.Worker=class extends NativeWorker{constructor(url,options){if(!String(url).includes('terrain-worker')){super(url,options);return;}const resolved=new URL(url,location.href).href;const blob=URL.createObjectURL(new Blob([fixture+`await import(${JSON.stringify(resolved)});`],{type:'text/javascript'}));super(blob,{...options,type:'module'});}};
 },{origin,png:png(),aircraft});
 await page.goto(origin+'/?aircraft='+aircraft+'&livery=ba1',{waitUntil:'domcontentloaded'});await page.waitForFunction(()=>window.__sim,{timeout:120000});
 await page.evaluate(()=>{const previous=__sim.renderer.debug.onShaderError;__sim.renderer.debug.onShaderError=(gl,program,vertex,fragment)=>{window.__smokeShaderErrors.push({contextLost:gl.isContextLost(),program:gl.getProgramInfoLog(program),linked:gl.getProgramParameter(program,gl.LINK_STATUS),error:gl.getError(),shaders:[vertex,fragment].map(shader=>({type:gl.getShaderParameter(shader,gl.SHADER_TYPE),compiled:gl.getShaderParameter(shader,gl.COMPILE_STATUS),log:gl.getShaderInfoLog(shader),source:gl.getShaderSource(shader)}))});previous?.(gl,program,vertex,fragment);};});
 await page.waitForFunction(()=>window.__simReady,{timeout:180000});
 if(aircraft==='a380x')console.log('A380X exterior assets ready');
 // Quick-flight intentionally chooses only the trainer/Blackbird; Start flight preserves other selected airframes.
 await page.click(['c172','sr71'].includes(aircraft)?'#just-fly':'#start-btn');await page.waitForFunction(()=>window.__sim?.state.started&&!window.__sim.state.pending,{timeout:90000});
 const selected=await page.evaluate(()=>window.__sim.aircraft);if(selected!==aircraft)throw new Error('Smoke selected '+selected+' instead of '+aircraft);

 await page.waitForFunction(()=>__sim.visual.loaded&&__sim.renderer.info.render.calls>0&&!window.__frameErr,{timeout:40000});
 const selection=await page.evaluate(()=>({aircraft:__sim.aircraft,paint:__sim.visual.livery,gear:__sim.fdm.gearPos,ext:__sim.visual.exterior.actions.size,cab:__sim.visual.interior.actions.size,flames:__sim.visual.afterburnerFX.engines.length,frame:__sim.renderer.info.render.frame}));
 if(!selection.paint.includes('Blue Angels')||selection.ext!==28||selection.cab!==115)throw Error(JSON.stringify(selection));
 console.log('started',selection);
 await page.click('#hornet-rail');await page.waitForSelector('#hornet-panel[open]');
 const controls=await page.evaluate(async()=>{const d=document.querySelector('#hornet-panel'),buttons=[...d.querySelectorAll('button')];buttons.find(b=>b.textContent==='Toggle canopy').click();buttons.find(b=>b.textContent==='Fold / unfold wings').click();await new Promise(r=>setTimeout(r,450));const q=__sim;const x={panel:d.open,canopy:q.visual.cabinDoor.cmd,fold:q.fdm.fold,audition:!!d.querySelector('#hornet-audition, #hornet-bank-demo')};buttons.find(b=>b.textContent==='Fold / unfold wings').click();buttons.find(b=>b.textContent==='Toggle canopy').click();d.close();return x;});
 if(!controls.panel||!controls.canopy||!controls.fold||controls.audition)throw Error('Hornet panel controls: '+JSON.stringify(controls));
 await page.evaluate(()=>{const s=__sim;s.setView('cockpit');s.renderer.setPixelRatio(.72);});await page.waitForFunction(()=>__sim.rig.view==='cockpit'&&__sim.visual.displays.pages.length===3&&__sim.visual.displays.pages.every(p=>p.tex.version>1));
 await page.waitForFunction(()=>__sim.visual.glazing.uniforms.inside.value===1&&__sim.visual.outerCanopyPaint.every(m=>!m.visible));
 await page.evaluate(()=>{__sim.rig.look.pitch=-.21;});
 // Project the actual glTF bezel model into the viewport, then use a real
 // pointer event so this exercises cockpitPick and camera drag arbitration.
 const bezel=async(key,pageName)=>{
   const at=await page.evaluate(key=>{
     const {visual,camera,renderer,THREE}=__sim,o=visual.interior.nodes.get(`DDI_Push_${key}_MFD_1`);
     const pos=new THREE.Box3().setFromObject(o).getCenter(new THREE.Vector3()).project(camera);
     const r=renderer.domElement.getBoundingClientRect();
     return {x:r.left+(1+pos.x)*r.width/2,y:r.top+(1-pos.y)*r.height/2};
   },key);
   await page.mouse.click(at.x,at.y);
   await page.waitForFunction(pg=>__sim.visual.displays.selection[0]===pg,{timeout:8000},pageName);
 };
 await page.waitForFunction(()=>Math.abs(__sim.rig.look.pitch+.21)<.01);
 await bezel(18,'MENU');await bezel(15,'FCS');
 await page.click('#hornet-rail');await page.waitForSelector('#hornet-panel[open]');
 await page.select('#hornet-display-center','FPAS');
 await page.$eval('#hornet-bingo',e=>{e.value='2400';});
 await page.click('#hornet-bingo-set');
 await page.waitForFunction(()=>__sim.visual.displays.selection.join(',')==='FCS,ENGINE,FPAS'&&__sim.visual.displays.bingoLb===2400);
 await page.evaluate(()=>document.querySelector('#hornet-panel').close());
 await page.screenshot({path:outDir+'/cockpit.png',timeout:30000});
 const check=(ok,label,data)=>{if(!ok)throw Error(label+' '+JSON.stringify(data));};
 // Drive the actual bindings and measure model transforms—not action registration.
 const readMotion=()=>page.evaluate(()=>{
   const {visual:v,controls:c,fdm:f,THREE:T}=__sim,e=v.exterior.nodes,i=v.interior.nodes;
   const grip=i.get('Control_Column'),tip=v.model.worldToLocal(grip.localToWorld(new T.Vector3(0,.39,.10))).toArray();
   const surface=name=>e.get(name).quaternion.toArray();
   const visible=name=>{let n=e.get(name);if(!n?.isMesh)return false;for(;n;n=n.parent)if(!n.visible)return false;return true;};
   return {axes:{...c.axes},tip,pedals:['Rudder_Left','Rudder_Right'].map(n=>i.get(n).position.z), rudders:['Rudder_Left','Rudder_Right'].map(n=>surface(n)[1]), nose:surface('CWheel_Parent')[1],
     flaps:['FlapL','FlapR'].map(n=>surface(n)[0]),slats:['Left_Slat_Inner','Left_slat_outer','Right_Slat_inner','Right_Slat_Outer'].map(n=>surface(n)[0]),
     roll:['AileronL','AileronR'].map(n=>surface(n)[0]),tail:['Elevator_Left','Elevator_right'].map(n=>surface(n)[0]), selector:i.get('lever_flap').quaternion.x,
     flapCmd:f.flapCmd,angle:f.flaps,fullLamp:v.indicators.get('FLAPS_Light_FULL').material.emissive.r,trailing:['FlapL','FlapR','AileronL','AileronR'].map(visible)};
 });
 const keypose=async key=>{await page.keyboard.down(key);await page.evaluate(()=>__sim.advance(.95));await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));const pose=await readMotion();await page.keyboard.up(key);await page.evaluate(()=>__sim.advance(.85));return pose;};
 // Remove viewport focus from the modal's close button before flying again.
 await page.evaluate(()=>{document.activeElement?.blur();document.querySelector('#view').focus();__sim.rig.look.pitch=-.47;});
 const neutral=await readMotion(),left=await keypose('ArrowLeft'),right=await keypose('ArrowRight'),push=await keypose('ArrowUp'),pull=await keypose('ArrowDown'),yawl=await keypose('z'),yawr=await keypose('x');
 check(left.tip[0]>neutral.tip[0]+.09&&right.tip[0]<neutral.tip[0]-.09&&left.roll[0]>neutral.roll[0]&&left.roll[1]<neutral.roll[1]&&right.roll[0]<neutral.roll[0]&&right.roll[1]>neutral.roll[1], 'Bilateral stick and flaperons',{neutral,left,right});
 check(push.tip[2]>neutral.tip[2]+.06&&pull.tip[2]<neutral.tip[2]-.06&&push.tail.every(x=>x<0)&&pull.tail.every(x=>x>0),'Pitch stick and tail',{push,pull});
 check(yawl.rudders.every(x=>x<-.12)&&yawr.rudders.every(x=>x>.12)&&yawl.nose>.1&&yawr.nose<-.1&&yawl.pedals[0]>yawr.pedals[0]&&yawl.pedals[1]<yawr.pedals[1],'Rudder, steering and both pedals',{yawl,yawr});
 await page.keyboard.press('f');await page.evaluate(()=>__sim.advance(3.1));
 await page.waitForFunction(()=>__sim.visual.indicators.get('FLAPS_Light_FULL').material.emissive.r>0&&__sim.visual.exterior.nodes.get('FlapL').quaternion.x<-.29);
 const full=await readMotion();
 check(full.flapCmd===2&&full.angle===35&&full.flaps.every(x=>x<-.29)&&full.slats.every(x=>x>.14)&&full.fullLamp>0&&full.trailing.every(Boolean)&&full.selector>neutral.selector,'Full flap, slats, cockpit selector, lamp and visible trailing surfaces',{neutral,full});
 await page.keyboard.press('f');check((await readMotion()).flapCmd===2,'F must not wrap at FULL',{});
 await page.keyboard.down('Shift');await page.keyboard.press('f');await page.keyboard.press('f');await page.keyboard.up('Shift');await page.evaluate(()=>__sim.advance(3.5));
 await page.waitForFunction(()=>__sim.visual.indicators.get('FLAPS_Light_FULL').material.emissive.r===0&&Math.abs(__sim.visual.exterior.nodes.get('FlapL').quaternion.x)<.001);
 const up=await readMotion();check(up.flapCmd===0&&up.angle===0&&up.flaps.every(x=>Math.abs(x)<.001)&&up.fullLamp===0&&up.trailing.every(Boolean),'Flaps come up and FULL lamp clears',up);
 console.log('verified stick, pitch, pedals, rudders, steering, slats/flaps and FULL annunciator');
 await page.evaluate(()=>document.querySelector('#hornet-rail').click());
 await page.waitForSelector('#hornet-panel[open]');
 const lighting=await page.evaluate(()=>{const slider=document.querySelector('#hornet-light-flood'),set=value=>{slider.value=value;slider.dispatchEvent(new Event('input',{bubbles:true}));};const v=__sim.visual;set(0);const off=v.cabinLighting.flood;set(85);const on=v.cabinLighting.flood;document.querySelector('#hornet-panel').close();return {off,on};});
 await page.waitForFunction(()=>__sim.visual.cabinLights.filter(c=>c.channel==='flood').every(c=>c.lamp.visible&&c.lamp.intensity>1));
 check(lighting.off===0&&lighting.on===.85,'Floodlight slider',lighting);
 await page.screenshot({path:outDir+'/cockpit-controls.png',timeout:30000});
 const motion={neutral,left,right,push,pull,yawl,yawr,full,up,lighting};
 await page.evaluate(()=>{const s=__sim;const p=s.fdm.pos.clone();p.y+=1100;s.fdm.reset(p,90,145,false,0,{gearDown:false,flapNotch:0});s.controls.throttle=1;s.setView('orbit');const fw=new s.THREE.Vector3(1,0,0).applyQuaternion(s.fdm.quat);Object.assign(s.rig.orbit,{az:Math.atan2(fw.x,fw.z)+.70,el:.22,dist:27});});
 await page.waitForFunction(()=>__sim.visual.glazing.uniforms.inside.value===0&&__sim.visual.outerCanopyPaint.every(m=>m.visible));
 const before=await page.evaluate(()=>({x:__sim.fdm.pos.x, fuel:__sim.fdm.fuel}));await page.evaluate(()=>__sim.advance(5));
 await page.waitForFunction(()=>__sim.visual.afterburnerFX.engines.every(x=>x.group.visible),{timeout:18000});
 await page.waitForFunction(()=>__sim.audio.original?.size>=10,{timeout:20000});
 const after=await page.evaluate(()=>({x:__sim.fdm.pos.x,fuel:__sim.fdm.fuel,ab:__sim.fdm.engines.map(e=>e.ab),decoded:__sim.audio.original.size,active:__sim.audio.layers.map(x=>x.g.gain.value),frameError:window.__frameErr||null}));
 if(!(after.x>before.x+25&&after.fuel<before.fuel&&after.active.some(x=>x>0)&&!after.frameError))throw Error(JSON.stringify({before,after}));
 await page.screenshot({path:outDir+'/exterior.png',timeout:30000});
 report={selection,controls,motion,before,after,errors,shader:await page.evaluate(()=>window.__smokeShaderErrors),missingLocal};
 if(report.shader.length||errors.some(e=>e.kind==='page'))throw Error(JSON.stringify({errors:errors.slice(0,8),shader:report.shader.length}));
 console.log(JSON.stringify(report,null,2));await fs.writeFile(outDir+'/report.json',JSON.stringify(report,null,2));
} catch(e){console.error(e); const partial=await page?.evaluate(()=>({frame:window.__frameErr||null,en:window.__sim?.fdm?.engines,load:document.querySelector('#loadmsg')?.textContent,ready:window.__simReady,assets:window.__flightAssetsReady,title:document.title})).catch(()=>null);console.error(JSON.stringify({partial,errors:errors.slice(0,14),missingLocal},null,2));await page?.screenshot({path:outDir+'/failed.png'}).catch(()=>{});process.exitCode=1;}
finally{await browser?.close();server.close();}
