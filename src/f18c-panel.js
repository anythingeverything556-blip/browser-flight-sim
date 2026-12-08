import {keyName} from './controls.js';
import {HORNET_BINGO_DEFAULT,HORNET_DDI_NAMES,HORNET_DDI_POSITIONS} from './f18c-displays.js';
export function mountHornetPanel({data,actions,visual,audio,bindings}){
  const rail=document.querySelector('#rail'),b=document.createElement('button');b.type='button';b.className='rail-btn';b.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16M8 4v6m8-1v6m-6-1v6"/></svg><span>F-18 Controls</span>';b.setAttribute('aria-label','F-18 Controls');b.setAttribute('aria-haspopup','dialog');b.setAttribute('aria-controls','hornet-panel');b.id='hornet-rail';rail.append(b);
  const d=document.createElement('dialog');d.id='hornet-panel';d.className='hornet-systems';d.setAttribute('aria-labelledby','hornet-title');
  d.innerHTML=`<header><div><small>F/A-18C HORNET</small><h2 id="hornet-title">F-18 Controls</h2></div><form method="dialog"><button aria-label="Close F-18 Controls">Close</button></form></header>
  <div class="hornet-body"><p id="hornet-readouts"></p><p id="hornet-action-status" role="status"></p>
  <fieldset><legend>Interior lights</legend><div id="hornet-lighting"></div></fieldset>
  <div id="hornet-buttons"></div>
  <fieldset><legend>Cockpit displays</legend>
    <p style="margin:0 0 8px">In the seat, press the bottom-middle bezel button for the Support menu, then choose a page. You can also set each display here.</p>
    <div id="hornet-display-layout" style="display:grid;grid-template-columns:max-content minmax(100px,1fr);align-items:center;gap:6px 14px"></div>
    <p>Use <b>Look at UFC</b> to zoom to the original keypad. Select <b>BINGO</b>, <b>RALT</b> or <b>BALT</b>, type a value and press <b>ENT</b>. A zero threshold disables that alert. <b>ILS</b> toggles guidance for the simulator’s active runway; it does not tune a radio.</p>
    <p style="display:flex;align-items:center;flex-wrap:wrap;gap:8px"><label for="hornet-bingo">Bingo reserve (lb)</label> <input id="hornet-bingo" type="number" min="0" max="10000" step="100" inputmode="numeric" value="${HORNET_BINGO_DEFAULT}" style="width:7em"> <button type="button" id="hornet-bingo-set">Set reserve</button></p>
  </fieldset>
  <details id="hornet-keys"><summary>Keyboard shortcuts</summary><dl></dl><p>On the ground, A/D steer the nosewheel. In flight they roll the aircraft. Use the main Controls panel to rebind keys.</p></details>
  </div>`;
  document.body.append(d);const $=s=>d.querySelector('#'+s),read=$('hornet-readouts'),status=$('hornet-action-status'),option=(v,text)=>new Option(text,v);
  const selectors=HORNET_DDI_POSITIONS.map((side,index)=>{
    const id=`hornet-display-${side.toLowerCase()}`, label=document.createElement('label'),select=document.createElement('select');
    label.htmlFor=id;label.textContent=`${side} display`;select.id=id;
    select.replaceChildren(...Object.entries(HORNET_DDI_NAMES).map(([page,name])=>option(page,name)));
    select.addEventListener('change',()=>{if(visual.displays?.select(index,select.value))audio.playOriginal('switch');});
    select.addEventListener('keydown',e=>e.stopPropagation());
    $('hornet-display-layout').append(label,select);return select;
  });
  const bingo=$('hornet-bingo');
  bingo.addEventListener('keydown',e=>e.stopPropagation());
  $('hornet-bingo-set').addEventListener('click',()=>{
    if(!bingo.reportValidity())return;
    if(visual.displays?.setBingo(bingo.valueAsNumber))status.textContent=`Bingo reserve set to ${visual.displays.bingoLb.toLocaleString()} lb.`;
    else status.textContent='Enter a fuel reserve in pounds once the cockpit loads.';
  });
  const sliders=new Map();
  for(const [key,label] of [['flood','Floodlight'],['console','Console lights'],['instruments','Instrument lights'],['hud','HUD brightness']]){
    const id=`hornet-light-${key}`,title=document.createElement('label'),input=document.createElement('input');
    title.htmlFor=id;title.textContent=label;input.id=id;input.type='range';input.min='0';input.max='100';
    input.addEventListener('input',()=>{visual.cabinLighting[key]=input.valueAsNumber/100;});
    input.addEventListener('keydown',e=>e.stopPropagation());
    $('hornet-lighting').append(title,input);sliders.set(key,input);
  }
  function show(){
    if(!d.open)return;const text=data();if(read.textContent!==text)read.textContent=text;
    selectors.forEach((select,i)=>{select.disabled=!visual.displays;if(visual.displays&&select.value!==visual.displays.selection[i])select.value=visual.displays.selection[i];});
    for(const [key,input] of sliders)input.value=Math.round(visual.cabinLighting[key]*100);
  }
  const actionGroups={
    'Aircraft systems':[['Landing gear','gear'],['Cycle flaps','flapsDown'],['Flaps up','flapsUp'],['Toggle canopy','doors'],['Fold / unfold wings','hornetFold'],['Toggle speedbrake','spoilers'],['Toggle tailhook','hornetHook'],['Toggle lights','hornetLights'],['Parking brake','parkingBrake'],['Start / stop engines','engineStart'],['Center rudder','rudderCentre']],
    'Views':[['Cockpit'],['Look at displays'],['Look at UFC'],['Look at controls'],['Exterior'],['Inspect nose paint'],['Inspect tail paint']],
  };
  const badges=[];
  for(const [group,entries] of Object.entries(actionGroups)){
    const field=document.createElement('fieldset'),legend=document.createElement('legend'),grid=document.createElement('div');legend.textContent=group;grid.className='hornet-action-grid';field.append(legend,grid);$('hornet-buttons').append(field);
    for(const [label,id] of entries){const x=document.createElement('button');x.type='button';x.append(label);if(id){const k=document.createElement('kbd');x.append(k);badges.push([k,id]);}x.addEventListener('click',()=>{status.textContent=actions[label]()||'';show();});grid.append(x);}
  }
  function showKeys(){
    const keys=(...ids)=>ids.flatMap(id=>bindings()[id]||[]).map(keyName).join(' / ')||'Unbound';
    for(const [k,id] of badges){k.textContent=keys(id);k.hidden=k.textContent==='Unbound';}
    const list=$('hornet-keys').querySelector('dl');list.replaceChildren();
    for(const [label,ids] of [['Pitch',['pitchDown','pitchUp']],['Roll',['rollLeft','rollRight']],['Pedals',['yawLeft','yawRight']],['Wheel brakes (hold)',['brakes']],['Select engine',['engine1','engine2','engineAll']],['Start / stop selected engine',['engineStart']],['Full reheat',['fullAB']],['Next / previous view',['nextView','prevView']],['HUD overlay',['hud']]]){const dt=document.createElement('dt'),dd=document.createElement('dd');dt.textContent=label;dd.textContent=keys(...ids);list.append(dt,dd);}
  }
  b.addEventListener('click',()=>{if(!d.open){bingo.value=visual.displays?.bingoLb??HORNET_BINGO_DEFAULT;showKeys();d.showModal();show();}});
  return {show};
}
