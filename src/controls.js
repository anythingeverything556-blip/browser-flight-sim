import { CAMERA_ACTIONS } from './camera-input.js';
import { SR71_EXTERIOR_ACTIONS } from './sr71-exterior-lights.js';
import { SR71_ACTIONS } from './sr71bindings.js';
import { SR71_COCKPIT_ACTIONS } from './sr71cockpit.js';
const Kr = (s, t, e) => Math.min(e, Math.max(t, s)),
  M2 = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', ' ', 'Home', 'End', 'F1'],
  w2 = (s) => s && (s.isContentEditable || s.closest?.('input, textarea, select, button, a[href], [role="slider"], [role="radio"], [role="combobox"], .leaflet-container') || ['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON', 'A'].includes(s.tagName));
// ---------- key bindings (Settings → Keyboard controls) ----------
// Each action has a list of keys: a KeyboardEvent.code ('KeyG', 'ArrowUp'), 'Shift+<code>' for a chord, or 'Shift' alone (held actions only).
// hold: read every frame while down; otherwise fired once on the key press. ctx: keys only conflict within one context (slew mode reuses keys).
// The defaults are the simulator's original keys, so an unedited setup behaves exactly as before.
export const KEY_ACTIONS = [
  ...CAMERA_ACTIONS,
  ...SR71_ACTIONS,
  ...SR71_EXTERIOR_ACTIONS,
  ...SR71_COCKPIT_ACTIONS,
  { id: 'pitchDown', label: 'Nose down (push)', group: 'Flight controls', hold: true, keys: ['ArrowUp', 'KeyW'] },
  { id: 'pitchUp', label: 'Nose up (pull)', group: 'Flight controls', hold: true, keys: ['ArrowDown', 'KeyS'] },
  { id: 'rollLeft', label: 'Roll left', group: 'Flight controls', hold: true, keys: ['ArrowLeft'] },
  { id: 'rollRight', label: 'Roll right', group: 'Flight controls', hold: true, keys: ['ArrowRight'] },
  { id: 'rollSteerLeft', label: 'Roll left in the air · steer left on the ground', group: 'Flight controls', hold: true, keys: ['KeyA'] },
  { id: 'rollSteerRight', label: 'Roll right in the air · steer right on the ground', group: 'Flight controls', hold: true, keys: ['KeyD'] },
  { id: 'yawLeft', label: 'Rudder left (nose-wheel steering)', group: 'Flight controls', hold: true, keys: ['KeyZ', 'Comma'] },
  { id: 'yawRight', label: 'Rudder right (nose-wheel steering)', group: 'Flight controls', hold: true, keys: ['KeyX', 'Period'] },
  { id: 'rudderLeftStep', label: 'Rudder setting 5 % more left (stays until changed)', group: 'Flight controls', keys: ['Numpad4'] },
  { id: 'rudderRightStep', label: 'Rudder setting 5 % more right (stays until changed)', group: 'Flight controls', keys: ['Numpad6'] },
  { id: 'rudderCentre', label: 'Rudder setting back to centre', group: 'Flight controls', keys: ['Numpad5'] },
  { id: 'trimDown', label: 'Pitch trim nose down', group: 'Flight controls', hold: true, keys: ['Semicolon'] },
  { id: 'trimUp', label: 'Pitch trim nose up', group: 'Flight controls', hold: true, keys: ['Quote'] },
  { id: 'throttleUp', label: 'Throttle up (hold)', group: 'Engine', hold: true, keys: ['KeyE', 'PageUp', 'Equal', 'NumpadAdd', 'BracketRight'] },
  { id: 'throttleDown', label: 'Throttle down (hold)', group: 'Engine', hold: true, keys: ['KeyQ', 'PageDown', 'Minus', 'NumpadSubtract', 'BracketLeft'] },
  { id: 'idle', label: 'Throttle to idle', group: 'Engine', keys: ['Digit0'] },
  { id: 'engine1', label: 'Select engine 1: the throttle keys then move its lever alone (again = all engines)', group: 'Engine', keys: ['Shift+Digit1'] },
  { id: 'engine2', label: 'Select engine 2', group: 'Engine', keys: ['Shift+Digit2'] },
  { id: 'engine3', label: 'Select engine 3 (four-engine aircraft)', group: 'Engine', keys: ['Shift+Digit3'] },
  { id: 'engine4', label: 'Select engine 4 (four-engine aircraft)', group: 'Engine', keys: ['Shift+Digit4'] },
  { id: 'engineAll', label: 'Select all engines and bring the levers together', group: 'Engine', keys: ['Shift+Digit0'] },
  { id: 'fullAB', label: 'Full power (SR-71: max afterburner)', group: 'Engine', keys: ['Digit9'] },
  { id: 'engineStart', label: 'Simplified engine start / stop (SR-71, C172, DA40, SF50, F27)', group: 'Engine', keys: ['Shift+KeyI'] },
  { id: 'brakes', label: 'Wheel brakes (hold)', group: 'Ground and gear', hold: true, keys: ['KeyB', 'Space'] },
  { id: 'parkingBrake', label: 'Parking brake', group: 'Ground and gear', keys: ['Shift+KeyB'] },
  { id: 'autobrake', label: 'Autobrake: off / low / medium / max', group: 'Ground and gear', keys: ['Digit6'] },
  { id: 'gear', label: 'Landing gear (Skyhawk/DA40: fixed; Vision Jet, Il-76: retractable)', group: 'Ground and gear', keys: ['KeyG'] },
  { id: 'flapsDown', label: 'Flaps: advance one notch, FULL to UP (DA40, Skyhawk, Vision Jet, F27, Il-76); Hornet stops at FULL', group: 'Ground and gear', keys: ['KeyF'] },
  { id: 'doors', label: 'Cabin door / canopy, stopped on ground (SR-71: unseal first); crew doors (Il-76)', group: 'Ground and gear', keys: ['Shift+KeyN'] },
  { id: 'spoilers', label: 'Spoilers and brake panels out / in (Il-76; deploy on touchdown by themselves in Medium and Easy)', group: 'Ground and gear', keys: ['Digit2'] },
  { id: 'reverse', label: 'Thrust reverse out / stowed, on the ground only with the thrust levers at idle; the thrust lever then sets the reverse power (Il-76)', group: 'Ground and gear', keys: ['Digit3'] },
  { id: 'cargo', label: 'Cargo hatch: clamshell doors, ramp and upper door open / close (Il-76)', group: 'Ground and gear', keys: ['Digit4'] },
  { id: 'paratroop', label: 'Paratroop doors open / close (Il-76)', group: 'Ground and gear', keys: ['Digit5'] },
  { id: 'flapsUp', label: 'Flaps up one notch to UP (DA40, Skyhawk, Vision Jet, F27, Il-76, Hornet)', group: 'Ground and gear', keys: ['Shift+KeyF'] },
  { id: 'hornetFold', label: 'Hornet wing fold (parked)', group: 'Ground and gear', keys: ['Shift+KeyY'] },
  { id: 'hornetHook', label: 'Hornet tailhook', group: 'Ground and gear', keys: ['Shift+KeyX'] },
  { id: 'hornetLights', label: 'Hornet exterior lights', group: 'Ground and gear', keys: ['Shift+KeyO'] },
  { id: 'chute', label: 'Drag chute (SR-71)', group: 'Ground and gear', keys: ['KeyC'] },
  { id: 'autopilot', label: 'Autopilot on / off', group: 'Autopilot and aids', keys: ['KeyK'] },
  { id: 'ap2', label: 'Autopilot 2 on / off (AP1+2 only with the approach armed)', group: 'Autopilot and aids', keys: ['Shift+KeyJ'] },
  { id: 'athr', label: 'Autothrust (A/THR) on / off; moving the throttle also disconnects it', group: 'Autopilot and aids', keys: ['Shift+KeyT'] },
  { id: 'apHdgDec', label: 'Autopilot heading knob left (1°)', group: 'Autopilot and aids', keys: ['Shift+Comma'] },
  { id: 'apHdgInc', label: 'Autopilot heading knob right (1°)', group: 'Autopilot and aids', keys: ['Shift+Period'] },
  { id: 'apAltInc', label: 'Autopilot altitude knob up (500 ft)', group: 'Autopilot and aids', keys: ['Shift+PageUp'] },
  { id: 'apAltDec', label: 'Autopilot altitude knob down (500 ft)', group: 'Autopilot and aids', keys: ['Shift+PageDown'] },
  { id: 'apSpdInc', label: 'Autopilot speed knob up (5 kt)', group: 'Autopilot and aids', keys: ['Shift+Equal'] },
  { id: 'apSpdDec', label: 'Autopilot speed knob down (5 kt)', group: 'Autopilot and aids', keys: ['Shift+Minus'] },
  { id: 'apVsInc', label: 'Autopilot vertical speed wheel up (100 fpm)', group: 'Autopilot and aids', keys: ['Shift+BracketRight'] },
  { id: 'apVsDec', label: 'Autopilot vertical speed wheel down (100 fpm)', group: 'Autopilot and aids', keys: ['Shift+BracketLeft'] },
  { id: 'recover', label: 'Recover from an unusual attitude', group: 'Autopilot and aids', keys: ['KeyU'] },
  { id: 'takeoff', label: 'Auto take-off (SR-71)', group: 'Autopilot and aids', keys: ['KeyT'] },
  { id: 'goAround', label: 'Go around', group: 'Autopilot and aids', keys: ['KeyJ'] },
  { id: 'autoland', label: 'Autoland on the selected arrival (Vision Jet)', group: 'Autopilot and aids', keys: ['Shift+KeyK'] },
  { id: 'safeReturn', label: 'Safe Return: emergency autoland at the nearest airport (Vision Jet)', group: 'Autopilot and aids', keys: ['Shift+KeyU'] },
  { id: 'nextView', label: 'Next view', group: 'Simulator', keys: ['KeyV'] },
  { id: 'prevView', label: 'Previous view', group: 'Simulator', keys: ['Shift+KeyV'] },
  { id: 'map', label: 'Map', group: 'Simulator', keys: ['KeyM'] },
  { id: 'pause', label: 'Pause', group: 'Simulator', keys: ['KeyP'] },
  { id: 'reset', label: 'Restart', group: 'Simulator', keys: ['KeyR'] },
  { id: 'hud', label: 'HUD overlay', group: 'Simulator', keys: ['KeyH'] },
  { id: 'instruments', label: 'Flight data strip', group: 'Simulator', keys: ['KeyI'] },
  { id: 'sound', label: 'Sound on / off', group: 'Simulator', keys: ['KeyO'] },
  { id: 'help', label: 'Help (this list)', group: 'Simulator', keys: ['Slash', 'F1'] },
  { id: 'slew', label: 'Slew mode on / off', group: 'Simulator', keys: ['KeyY'] },
  { id: 'timeWarp', label: 'Time warp: 1x, 2x, 4x, 8x, 16x (cycles; back to 1x below 1,000 ft)', group: 'Simulator', keys: ['Backquote'] },
  { id: 'cockpitMap', label: 'Moving map on / off', group: 'Simulator', keys: ['KeyN'] },
  { id: 'guideDock', label: 'Guidance display (PFD with ILS / GPS guidance) on / off', group: 'Simulator', keys: ['Shift+KeyP'] },
  { id: 'guideWindow', label: 'Open the guidance display in a separate window', group: 'Simulator', keys: ['Shift+KeyM'] },
  { id: 'tuneIls', label: 'Tune the ILS of the nearest runway ahead (no autopilot needed)', group: 'Autopilot and aids', keys: ['Backslash'] },
  { id: 'refuel', label: 'Refuel (stopped on the ground; SR-71 also from a tanker below 30,000 ft)', group: 'Ground and gear', keys: ['KeyL'] },
  { id: 'slewUp', label: 'Slew mode: climb', group: 'Slew mode', hold: true, ctx: 'slew', keys: ['PageUp'] },
  { id: 'slewDown', label: 'Slew mode: descend', group: 'Slew mode', hold: true, ctx: 'slew', keys: ['PageDown'] },
];
const ACTION = Object.fromEntries(KEY_ACTIONS.map((a) => [a.id, a]));
export const DEFAULT_KEYS = Object.fromEntries(KEY_ACTIONS.map((a) => [a.id, [...a.keys]]));
// keys the editor will not take: Escape closes menus; Ctrl / Alt / Meta chords belong to the browser (Ctrl+W closes the tab)
export const RESERVED_KEYS = new Set(['Escape', 'ControlLeft', 'ControlRight', 'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight', 'ContextMenu', 'Tab', 'CapsLock']);
// the full table from saved overrides (only actions the player changed are saved)
export function resolveKeys(over) {
  const out = {}; for (const a of KEY_ACTIONS) out[a.id] = Array.isArray(over && over[a.id]) ? over[a.id].filter((k) => typeof k === 'string') : [...a.keys];
  return out;
}
export function keyOverrides(table) {
  const out = {}; for (const a of KEY_ACTIONS) { const k = table[a.id] || []; if (k.join('|') !== a.keys.join('|')) out[a.id] = [...k]; }
  return out;
}
// bind key to action (appended); the same key is taken off any other action in the same context. Returns the actions it was taken from.
export function assignKey(table, id, key) {
  const ctx = ACTION[id].ctx || 'main', moved = [];
  if (key === 'Shift' && !ACTION[id].hold) return { ok: false, why: 'Shift alone only works for held controls' };
  for (const a of KEY_ACTIONS) if (a.id !== id && (a.ctx || 'main') === ctx && table[a.id].includes(key)) { table[a.id] = table[a.id].filter((k) => k !== key); moved.push(a.id); }
  if (!table[id].includes(key)) table[id] = [...table[id], key];
  return { ok: true, moved };
}
const NAMES = { ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', Space: 'Space', Semicolon: ';', Quote: "'", Comma: ',', Period: '.', Slash: '/', Backslash: '\\',
  BracketLeft: '[', BracketRight: ']', Minus: '−', Equal: '=', Backquote: '`', PageUp: 'PgUp', PageDown: 'PgDn', NumpadAdd: 'Num +', NumpadSubtract: 'Num −', NumpadMultiply: 'Num ×',
  NumpadDivide: 'Num ÷', NumpadEnter: 'Num Enter', NumpadDecimal: 'Num .', Enter: 'Enter', Backspace: 'Backspace', Delete: 'Del', Insert: 'Ins', Home: 'Home', End: 'End', ShiftLeft: 'Shift', ShiftRight: 'Shift', Shift: 'Shift' };
export function keyName(k) {
  if (k.startsWith('Shift+')) return 'Shift+' + keyName(k.slice(6));
  if (NAMES[k]) return NAMES[k];
  if (/^Key[A-Z]$/.test(k)) return k.slice(3);
  if (/^Digit\d$/.test(k)) return k.slice(5);
  if (/^Numpad\d$/.test(k)) return 'Num ' + k.slice(6);
  return k;
}

// Mouse stick response: a small deadzone rescaled so the output starts at 0 (no jump), then an expo blend of linear and cubic,
// so the centre is slow and precise and the edge is fast. Full deflection at `reach` of the half-screen: 80 % keeps it clear of the
// throttle lever at the right edge (touching any UI centres the stick).
export function mouseCurve(p, { dead = 0.015, expo = 0.55, reach = 0.8 } = {}) {
  const a = Math.abs(p);
  if (!(a > dead)) return 0;
  const u = Math.min(1, (a - dead) / Math.max(0.05, reach - dead));
  return Math.sign(p) * (expo * u * u * u + (1 - expo) * u);
}

// A sustained input stops at the first detent in its direction of travel.
export function detentStep(detents, from, to, gate) {
  if (gate.held) return from;
  let next;
  for (const d of detents) {
    if ((from < d && d <= to) || (from > d && d >= to)) {
      if (next == null || Math.abs(d - from) < Math.abs(next - from)) next = d;
    }
  }
  if (next != null) gate.held = true;
  return next ?? to;
}
const UI_ACTIONS = new Set([...CAMERA_ACTIONS.map(({ id }) => id), 'help', 'nextView', 'prevView', 'pause', 'reset', 'map', 'hud', 'instruments', 'sound']), // still work while paused; everything that flies the jet does not
  PAD_DEAD = 0.12, PAD_OVERRIDE = 0.3, PB_CHORD_S = 0.3;
class Controls {
  constructor({ slewMode = null } = {}) {
    ((this.keys = new Set()),
      (this.axes = { pitch: 0, roll: 0, yaw: 0 }),
      (this.yawKey = 0), (this.rudderSet = 0), (this.engSel = 0), (this.engTrim = [0, 0, 0, 0]), // rudder keys (eased), the held rudder setting, the selected engine (0 = all) and each engine's lever offset
      (this.throttle = 0),
      (this.detents = []), (this.leverScale = []), (this.detentGate = { held: false }), (this.thrSlewed = false), // the aircraft's lever detents and printed scale (main.js)
      (this.touched = !1),
      (this.touch = { pitch: null, roll: null, yaw: null, brake: false }),
      (this.brake = 0),
      (this.mouseStick = !1),
      (this.mouse = { x: 0, y: 0 }),
      (this.mouseOut = { x: 0, y: 0 }),
      (this.mouseTune = { reach: 0.8, expo: 0.55 }),
      (this.mouseMoved = !1),
      (this.handlers = {}),
      (this.manual = !1),
      (this._enabled = !0),
      (this.locked = !1),
      (this.shiftT = 0),
      (this.padLive = {}),
      (this.onGround = !1),
      (this.ground = !1),
      (this.groundFor = 0),
      (this.pbChord = !1),
      (this.chordKeys = new Set()),
      (this.suspendedKeys = new Set()),
      (this.uiShiftKeys = new Set()),
      (this.slewThrottleKeys = new Set()),
      (this.getSlewMode = slewMode),
      (this.slewMode = false),
      this.setBindings(null),
      window.addEventListener('keydown', (t) => {
        if (w2(t.target) || t.ctrlKey || t.metaKey || t.altKey) return;
        if (t.code === 'ShiftLeft' || t.code === 'ShiftRight') this.uiShiftKeys.add(t.code);
        if (M2.includes(t.key)) t.preventDefault();
        if (this.suspendedKeys.has(t.code)) return;
        if (!this.enabled || (this.locked && !UI_ACTIONS.has(this.keyBinding(t.code, t.shiftKey && !t.code.startsWith('Shift'))?.id))) {
          this.suspendedKeys.add(t.code);
          return;
        }
        if (t.repeat && !this.keys.has(t.code)) return;
        const beforeLocked = this.locked, beforeEnabled = this.enabled;
        if (!this.keys.has(t.code)) this.fire(t);
        // A remapped Pause chord may share its plain key with a flight input.
        // Do not reinsert that physical key after the handler resets controls.
        if (beforeLocked !== this.locked || beforeEnabled !== this.enabled) this.suspendedKeys.add(t.code);
        else this.keys.add(t.code);
      }),
      window.addEventListener('focusin', (t) => { if (w2(t.target)) { this.suspendKeys(); this.releaseAll(); this.centerMouse(); } }),
      window.addEventListener('keyup', (t) => { this.keys.delete(t.code); this.uiShiftKeys.delete(t.code); this.suspendedKeys.delete(t.code); this.chordKeys.delete(t.code); this.slewThrottleKeys.delete(t.code); if (t.code === 'ShiftLeft' || t.code === 'ShiftRight') this.pbChord = false; }),
      window.addEventListener('blur', () => { this.suspendKeys(); this.uiShiftKeys.clear(); this.suspendedKeys.clear(); this.releaseAll(); this.centerMouse(); }),
      window.addEventListener('mouseout', (t) => { t.relatedTarget || this.centerMouse(); }),
      window.addEventListener('mousemove', (t) => {
        if (!t.target || t.target.id !== 'view') { this.centerMouse(); return; }
        const e = (t.clientX / innerWidth) * 2 - 1,
          n = (t.clientY / innerHeight) * 2 - 1;
        (Math.abs(e - this.mouse.x) + Math.abs(n - this.mouse.y) > 0.01 && (this.mouseMoved = !0),
          (this.mouse.x = e),
          (this.mouse.y = n));
      }));
  }
  // Press and held bindings share one lookup, so the active context and the most specific chord own a key.
  setBindings(over) {
    this.bind = resolveKeys(over);
    this.press = new Map();
    this.keyContexts = { main: new Map(), slew: new Map() };
    for (const a of KEY_ACTIONS) for (const key of this.bind[a.id]) {
      this.keyContexts[a.ctx || 'main'].set(key, { id: a.id, key, chord: key.startsWith('Shift+') });
      if (!a.hold) this.press.set(key, a.id);
    }
  }
  keyBinding(code, shift) {
    // The live provider lets keydown see a slew toggle before the next animation frame.
    const contexts = (this.getSlewMode?.() ?? this.slewMode) ? ['slew', 'main'] : ['main'];
    for (const ctx of contexts) {
      const map = this.keyContexts[ctx], chord = shift && map.get('Shift+' + code), plain = map.get(code);
      // Intentional guide gesture: after holding Shift-throttle, B remains the wheel brake.
      if (chord?.id === 'parkingBrake' && plain?.id === 'brakes' && this.bind.throttleUp.includes('Shift') &&
          this.shiftT >= PB_CHORD_S && !this.pbChord && !this.chordKeys.size) return plain;
      if (chord || plain) return chord || plain;
    }
  }
  // a held control (key, trigger, d-pad) moving a lever from `from` towards `to`: stops on a detent until let go
  slewLever(from, to) { this.thrSlewed = true; this.touched = true; return detentStep(this.detents, from, to, this.detentGate); }
  held(id, excluded = null) {
    const e = this.keys;
    // Pause keeps Shift out of flight keys (it can be bound to throttle),
    // but hold-to-look/zoom bindings still need the physical modifier.
    const mods = this.locked && UI_ACTIONS.has(id) ? this.uiShiftKeys : e;
    const shift = mods.has('ShiftLeft') || mods.has('ShiftRight');
    for (const key of this.bind[id]) {
      if (key === 'Shift') {
        if ((mods.has('ShiftLeft') && !excluded?.has('ShiftLeft') || mods.has('ShiftRight') && !excluded?.has('ShiftRight')) &&
            this.keyBinding('Shift', false)?.id === id && !this.pbChord && !this.chordKeys.size &&
            ![...e].some(code => this.keyBinding(code, true)?.chord)) return true;
        continue;
      }
      const code = key.startsWith('Shift+') ? key.slice(6) : key;
      if (!e.has(code) || excluded?.has(code)) continue;
      const winner = this.keyBinding(code, shift);
      // Parking-brake chords intentionally retain the ordinary wheel brake while B is held.
      if (id === 'brakes' && key === code && winner?.id === 'parkingBrake') return true;
      if (winner?.id === id && winner.key === key &&
          (winner.chord || !this.chordKeys.has(code) || id === 'brakes')) return true;
    }
    return false;
  }
  get enabled() {
    return this._enabled;
  }
  set enabled(v) {
    this._enabled = !!v;
    if (!this._enabled) { this.suspendKeys(); this.releaseAll(); }
  }
  setEnabled(v) {
    this.enabled = v;
  }
  setLocked(v) {
    if (!!v !== !!this.locked) { this.suspendKeys(); this.releaseAll(); }
    this.locked = !!v;
  }
  suspendKeys() {
    for (const code of this.keys) this.suspendedKeys.add(code);
    this.keys.clear(); this.chordKeys.clear(); this.slewThrottleKeys.clear();
  }
  releaseAll() {
    this.touch.pitch = this.touch.roll = this.touch.yaw = null; this.touch.brake = false;
    this.axes.pitch = this.axes.roll = this.axes.yaw = 0; this.yawKey = 0; this.brake = 0; this.manual = false; this.pbChord = false; this.shiftT = 0;
    this.slew = { fwd: 0, turn: 0, up: 0 }; this.trimUp = this.trimDown = false;
  }
  centerMouse() {
    this.mouse.x = this.mouse.y = 0; this.mouseOut.x = this.mouseOut.y = 0; this.mouseMoved = false;
  }
  on(t, e) {
    this.handlers[t] = e;
  }
  fire(t) {
    const e = this.handlers, n = t.code, shift = t.shiftKey && n !== 'ShiftLeft' && n !== 'ShiftRight';
    const winner = this.keyBinding(n, shift), act = winner?.id;
    if (winner?.chord) {
      this.chordKeys.add(n);
      if (act === 'parkingBrake') this.pbChord = true;
    }
    // A held chord consumes its key without dispatching the plain key's press action.
    if (ACTION[act]?.hold) return;
    act && e[act] && (!this.locked || UI_ACTIONS.has(act)) && e[act]();
  }
  update(t, slewMode = false) {
    this.slewMode = slewMode;
    if (this.onGround === this.ground) this.groundFor = 0;
    else if ((this.groundFor += t) > 0.25) ((this.ground = this.onGround), (this.groundFor = 0));
    if (!this.enabled || this.locked) { this.releaseAll(); this.padEdges(); return; }
    const e = this.keys,
      // Exponential smoothing: the stick starts moving the instant a key goes down and eases to full over ~0.35 s. A fast
      // reversal and a quick release keep it from feeling like it lags behind the fingers.
      n = (d, p, v, slow = 1) => {
        const g = (v ? 1 : 0) - (p ? 1 : 0),
          tau = g ? (Math.sign(g) !== Math.sign(d) && d ? 0.07 : 0.14) * slow : 0.1,
          out = d + (g - d) * (1 - Math.exp(-t / tau));
        return Math.abs(out) < 0.002 && !g ? 0 : Kr(out, -1, 1);
      },
      kA = this.held('rollSteerLeft'),
      kD = this.held('rollSteerRight'),
      up = this.held('pitchDown'),
      down = this.held('pitchUp'),
      // On the ground A/D steer the nose wheel (rudder axis); in the air they roll, like the arrows.
      i = up,
      r = down,
      a = this.held('rollLeft') || (!this.ground && kA),
      l = this.held('rollRight') || (!this.ground && kD),
      h = this.held('yawLeft') || (this.ground && kA),
      u = this.held('yawRight') || (this.ground && kD);
    if (
      ((this.manual = i || r || a || l),
      (this.axes.pitch = n(this.axes.pitch, i, r)),
      (this.axes.roll = n(this.axes.roll, a, l)),
      (this.yawKey = n(this.yawKey, h, u, 3)), // the rudder comes in over about a second, so a tap is a small input
      (this.axes.yaw = Kr(this.yawKey + this.rudderSet, -1, 1)),
      this.mouseStick)
    ) {
      // light smoothing (tau 0.05 s) hides 1-px cursor steps; the curve gives fine control near the centre and full travel at the edge
      const k = 1 - Math.exp(-t / 0.05), m = this.mouseOut;
      m.x += (mouseCurve(this.mouse.x, this.mouseTune) - m.x) * k;
      m.y += (mouseCurve(this.mouse.y, this.mouseTune) - m.y) * k;
      ((this.axes.roll = m.x), (this.axes.pitch = m.y), this.mouseMoved && (this.manual = !0));
    }
    // A touch axis owns only its active pointer: keyboard, mouse and gamepad remain usable.
    if (!this.mouseStick) {
      if (this.touch.pitch !== null && !i && !r) this.axes.pitch = this.touch.pitch;
      if (this.touch.roll !== null && !a && !l) this.axes.roll = this.touch.roll;
    }
    if (this.touch.yaw !== null && !h && !u) this.axes.yaw = Kr(this.touch.yaw + this.rudderSet, -1, 1);
    if (Math.max(Math.abs(this.touch.pitch || 0), Math.abs(this.touch.roll || 0)) > 0.05) this.manual = true;
    this.mouseMoved = !1;
    this.shiftT = e.has('ShiftLeft') || e.has('ShiftRight') ? this.shiftT + t : 0;
    // throttle (default E up, Q down). Not Ctrl: held Ctrl turned W/S/G into browser shortcuts (Ctrl+W closed the tab).
    // B held for the brakes still lets Shift push the throttle (the first guide step); a Shift chord (Shift+B, Shift+V, ?) holds it off
    if (slewMode) {
      for (const id of ['pitchDown', 'pitchUp', 'rollLeft', 'rollRight', 'rollSteerLeft', 'rollSteerRight', 'slewUp', 'slewDown']) {
        for (const key of this.bind[id]) {
          const codes = key === 'Shift' ? ['ShiftLeft', 'ShiftRight'] : [key.startsWith('Shift+') ? key.slice(6) : key];
          for (const code of codes) if (e.has(code) && (key === 'Shift' ? this.held(id) : this.keyBinding(code, e.has('ShiftLeft') || e.has('ShiftRight'))?.id === id)) this.slewThrottleKeys.add(code);
        }
      }
    }
    const thrUp = this.held('throttleUp', this.slewThrottleKeys), thrDn = this.held('throttleDown', this.slewThrottleKeys);
    if (!this.thrSlewed) this.detentGate.held = false; // nothing moved the lever last frame: the hand is off it, the next push passes the detent
    this.thrSlewed = false;
    const one = this.engSel - 1; // an engine selected: the keys move its lever alone, as an offset from the master lever
    if (one >= 0 && (thrUp || thrDn)) { const own = this.throttle + this.engTrim[one]; this.engTrim[one] = this.slewLever(own, Kr(own + (thrUp ? 0.35 : -0.35) * t, 0, 1)) - this.throttle; }
    else { if (thrUp) this.throttle = this.slewLever(this.throttle, Kr(this.throttle + 0.35 * t, 0, 1));
    if (thrDn) this.throttle = this.slewLever(this.throttle, Kr(this.throttle - 0.35 * t, 0, 1)); }
    ((this.slewKeys = 0),
      (this.trimUp = this.held('trimUp')),
      (this.trimDown = this.held('trimDown')),
      (this.brake = this.held('brakes') || this.touch.brake ? 1 : 0),
      (this.slew = {
        fwd: i ? 1 : r ? -1 : 0,
        turn: l || kD ? 1 : a || kA ? -1 : 0,
        up: this.held('slewUp') ? 1 : this.held('slewDown') ? -1 : 0,
      }));
    const d = this.selectedPad();
    if (d) {
      const std = d.mapping === 'standard',
        ax = (k) => this.padAxis(d, k),
        v = ax(0),
        y = ax(1),
        x = std ? ax(2) : 0; // yaw only where axis 2 is known to be the right stick: elsewhere it is often a trigger or twist
      if (v || y) { this.axes.roll = v; this.axes.pitch = y; if (Math.max(Math.abs(v), Math.abs(y)) > PAD_OVERRIDE) this.manual = true; } // drift and light touches fly the jet but do not cancel the autopilot
      if (x && (!this.hornetPedals || (!h && !u && Math.abs(x) > .15))) this.axes.yaw = x;
      if (std) {
        const g = d.buttons[7] ? d.buttons[7].value : 0,
          _ = d.buttons[6] ? d.buttons[6].value : 0;
        (g > 0.1 || _ > 0.1) && (this.throttle = this.slewLever(this.throttle, Kr(this.throttle + (g - _) * 0.5 * t, 0, 1)));
        const dp = (d.buttons[12] && d.buttons[12].pressed ? 1 : 0) - (d.buttons[13] && d.buttons[13].pressed ? 1 : 0);
        dp && (this.throttle = this.slewLever(this.throttle, Kr(this.throttle + dp * 0.4 * t, 0, 1)));
        const w = (S) => d.buttons[S] && d.buttons[S].pressed,
          b = this.padPrev || {};
        w(1) && (this.brake = 1);
        (w(0) && !b[0] && this.handlers.gear && this.handlers.gear(),
          w(3) && !b[3] && this.handlers.nextView && this.handlers.nextView());
        this.padPrev = { 0: w(0), 3: w(3) };
      }
    }
  }
  // Known standard sticks are valid at both endpoints immediately; only ambiguous nonstandard axes need trigger initialization.
  padAxis(d, k) {
    const raw = d.axes[k] || 0, id = d.index + ':' + k;
    if (d.mapping === 'standard') return Math.abs(raw) < PAD_DEAD ? 0 : Math.sign(raw) * (Math.abs(raw) - PAD_DEAD) / (1 - PAD_DEAD);
    if (this.padLive[id] === undefined) this.padLive[id] = raw > -0.95;
    if (!this.padLive[id]) { if (raw > -0.9) this.padLive[id] = true; else return 0; }
    return Math.abs(raw) < PAD_DEAD ? 0 : Math.sign(raw) * (Math.abs(raw) - PAD_DEAD) / (1 - PAD_DEAD);
  }
  // Optional hardware access may be denied by browser policy. Keyboard/touch must still run.
  selectedPad() {
    if (!this.padLifecycle) {
      // Browsers may reuse a slot (even for the same model) between polls.
      // Object identity is not stable across getGamepads() snapshots.
      const invalidate = e => {
        if (e.gamepad?.index !== this.padIndex) return;
        this.padIdentity = null; this.padPrev = {}; this.padLive = {};
      };
      window.addEventListener('gamepadconnected', invalidate);
      window.addEventListener('gamepaddisconnected', invalidate);
      this.padLifecycle = true;
    }
    let pads;
    try { pads = Array.from(navigator.getGamepads?.() || []).filter(d => d && d.connected !== false); }
    catch { pads = []; }
    // Prefer a supported standard mapping. Among supported devices, an actively
    // used controller keeps ownership until it is idle (idle slot zero cannot mask it).
    const standard = pads.filter(d => d.mapping === 'standard'), supported = standard.length ? standard : pads;
    const active = supported.filter(d => (d.axes || []).some((v, i) => (d.mapping === 'standard' || i < 2 && v > -0.95) && Math.abs(v) > PAD_DEAD) || (d.buttons || []).some(b => b.pressed || b.value > 0.1));
    const d = active.find(d => d.index === this.padIndex) || active[0] || supported.find(d => d.index === this.padIndex) || supported[0];
    const index = d ? d.index : null;
    const identity = d ? JSON.stringify([index, d.id, d.mapping, d.axes?.length, d.buttons?.length]) : null;
    if (index !== this.padIndex || identity !== this.padIdentity) {
      this.padPrev = {}; this.padLive = {}; this.padIndex = index; this.padIdentity = identity;
    }
    return d;
  }
  // Keep button edges current while off, so a button held across resume does not fire.
  padEdges() {
    const d = this.selectedPad();
    if (d?.mapping === 'standard') this.padPrev = { 0: !!d.buttons[0]?.pressed, 3: !!d.buttons[3]?.pressed };
  }
}

export { Controls };
