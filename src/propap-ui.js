import { supportsApMode } from './propap.js';

// Availability, labels and teleport all use the same hardware/profile contract.
export function configurePropApUi(doc, cfg) {
  if (!cfg.manualThrottle) return;
  const get = id => doc.getElementById(id);
  get('ap-aircraft-fit').textContent = cfg.label;
  get('sheet-ap').querySelector('.panel-summary').textContent = 'The autopilot helps fly. You control the throttle (E / Q), or turn on the game\'s optional A/THR (Shift+T) for speed hold. Move the stick or trim to take over.';
  get('sheet-ap').querySelector('.note').textContent = 'Representative two-axis functions through this game panel, not added switches in the original cockpit. NAV follows the Map route; APPR follows the tuned ILS and disconnects at 200 ft AGL. SPD and FLCH need the game\'s A/THR (the real fit has no autothrottle). No autoland, automatic take-off, go-around or recovery. Low/high-speed pitch relief is a game aid, not certified envelope protection; manage power and disconnect if unable to hold.';
  for (const b of get('ap-modes').querySelectorAll('[data-m]')) {
    b.disabled = !supportsApMode(cfg, b.dataset.m);
    if (b.disabled) b.title = 'Not fitted to this representative autopilot';
  }
  for (const key of ['spd', 'mach']) {
    const input = get('ap-' + key), dial = input.closest('.dial');
    const available = key === 'spd'; // the Hornet's cruise ATC, or the game's optional A/THR on the other two-axis fits
    input.disabled = !available; dial.hidden = !available; dial.style.display = available ? '' : 'none';
  }
  if (cfg.cruiseAutoThrottle) {
    get('sheet-ap').querySelector('.panel-summary').textContent = 'You control the throttle, or use cruise ATC to hold speed. Move the stick to take over flying.';
    const speed = get('ap-modes').querySelector('[data-m="spd"] small');
    if (speed) speed.textContent = 'SPD · captures current speed first';
    get('sheet-ap').querySelector('.note').textContent = 'Simplified game ATC, not the real aircraft software: no approach AoA mode, afterburner, independent ATC, autoland or automatic take-off. Flaps HALF/FULL or an engine loss disconnect cruise ATC. Monitor speed and power.';
  }
  for (const id of ['ap-takeoff', 'ap-cruise', 'ap-goaround']) { get(id).disabled = true; get(id).hidden = true; }
  get('tp-ap').parentElement.style.display = '';
  get('tp-ap').parentElement.querySelector('span').textContent = cfg.cruiseAutoThrottle ? 'Autopilot holds altitude and heading — optional cruise ATC' : 'Autopilot holds altitude and heading — manual throttle unless A/THR is on';
}

// Describe actual guidance, not just selected buttons: NAV can be selected
// while its signal is lost, and APPR can be waiting for its signal.
export function describeAp(ap) {
  const status = ap.status || {}, modes = ap.modes || {}, cfg = ap.cfg || {};
  if (!ap.on) return {
    title: 'Autopilot is off',
    detail: 'You are flying. Turn it on after take-off; selected choices will not fly the plane yet.',
    power: 'You control the throttle.',
    warning: status.warn || ''
  };
  const lateral = status.navLost ? 'Route signal lost: holding a direction until it returns.' : ({
    HDG: 'Holding a direction.', LNAV: 'Following your route.', LOC: 'Following runway guidance sideways.',
    WLV: 'Keeping the wings level.', ORBIT: 'Flying a holding orbit.', ROLLOUT: 'Following the runway on the ground.'
  })[status.lat] || 'Direction guidance is starting; watch the instruments.';
  const vertical = ({
    ALT: 'Holding the selected height.', 'V/S': 'Following the selected climb or descent rate.',
    FLCH: 'Changing height using a speed schedule.', 'G/S': 'Following the runway glide path.',
    'V/S HOLD': 'Holding a vertical rate.', PITCH: 'Holding pitch.', RECOVER: 'Recovery mode is active.'
  })[status.vert] || 'Height guidance is starting; watch the instruments.';
  const power = cfg.cruiseAutoThrottle
    ? (modes.spd ? 'Cruise speed control is on. Moving the throttle turns it off.' : 'You control the throttle. Cruise speed control is optional.')
    : cfg.manualThrottle && !ap.athr ? 'You control the throttle; add or reduce power as needed, or turn on A/THR.'
      : cfg.manualThrottle ? 'A/THR holds the speed. Moving the throttle turns it off.'
      : 'Speed modes can control power. Keep watching the throttle and speed.';
  return { title: 'Autopilot is on', detail: `${lateral} ${vertical}`, power, warning: [status.prot, status.warn].filter(Boolean).join(' · ') };
}
