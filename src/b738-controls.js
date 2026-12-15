import { B738, NOTCHES } from './b738-flight.js';

// All three legs share one modeled travel value. Per-leg damage overrides it.
export function b738GearLamp(fdm, leg) {
  const state = fdm?.gearPos;
  if (fdm?.gearBroken?.[leg]) return 'unsafe';
  if (!Number.isFinite(state)) return 'off';
  if (fdm.gearDown ? state < 1 : state > 0) return 'transit';
  return state >= 1 ? 'locked' : 'off';
}

// Simulator controls only: this is not the PMDG systems or an FCOM procedure.
export function makeB738Controls({ fdm, toast, casKt, sound }) {
  const notImplemented = () => toast('Not implemented in this 737 prototype', true);
  const parked = () => fdm.onGround && Math.hypot(fdm.vel?.x ?? 0, fdm.vel?.z ?? 0) < 0.8 && (fdm.throttle ?? 0) < 0.05;
  const toggleDoors = group => {
    const doors = fdm.b738Doors ||= { passenger:false, cargo:false };
    const label = group === 'passenger' ? 'Passenger doors' : 'Cargo doors';
    if (!doors[group] && !parked()) { toast(`Stop on the ground at idle before opening ${label.toLowerCase()}`, true); return; }
    doors[group] = !doors[group];
    toast(`${label} ${doors[group] ? 'opening' : 'closing'}`);
  };
  const play = id => { if (sound) void sound.play(id).catch(error => console.warn(`737 ${id} audio:`, error)); };
  let flapAudioPlaying = false, flapTimer, flapAudioEnabled = true;
  let previousFlap, previousSlat, previousCmd;
  const stopFlapAudio = () => {
    clearTimeout(flapTimer);
    if (!flapAudioPlaying) return;
    flapAudioPlaying = false;
    sound.stop('flapMovement');
  };
  const syncFlapAudio = () => {
    if (!sound) return;
    const target = NOTCHES[fdm.flapCmd];
    const moving = flapAudioEnabled && !fdm.crashed && target && Number.isFinite(fdm.flaps) && Number.isFinite(fdm.slats)
      && (Math.abs(target.flap - fdm.flaps) > 0.01 || Math.abs(target.slat - fdm.slats) > 0.01);
    if (!moving) {
      if (flapAudioEnabled) { previousCmd = fdm.flapCmd; previousFlap = fdm.flaps; previousSlat = fdm.slats; }
      stopFlapAudio(); return;
    }
    // Stop even when the sim ceases to step, and only restart on a new
    // selection or measured surface motion. Mouse/camera changes don't reset it.
    if (previousCmd === fdm.flapCmd && previousFlap === fdm.flaps && previousSlat === fdm.slats) return;
    previousCmd = fdm.flapCmd; previousFlap = fdm.flaps; previousSlat = fdm.slats;
    clearTimeout(flapTimer);
    flapTimer = setTimeout(stopFlapAudio, 2200);
    flapTimer.unref?.();
    if (!flapAudioPlaying) { flapAudioPlaying = true; play('flapMovement'); }
  };
  const flapsTo = n => {
    const i = Math.max(0, Math.min(NOTCHES.length - 1, n));
    const prior = fdm.flapCmd;
    fdm.setFlaps(i);
    if (i !== prior) play(i > prior ? 'flapLeverDown' : 'flapLeverUp');
    syncFlapAudio(); // first apply on the command, inside the user gesture
    const limit = NOTCHES[i].vfe * fdm.mx.vlim;
    toast(`Flaps ${NOTCHES[i].name}${casKt() > limit ? ` — above ${Math.round(limit)} KIAS` : ''}`, casKt() > limit);
  };
  return {
    gear() {
      const down = !fdm.gearDown;
      if (!fdm.setGear(down)) { toast('Weight on wheels — gear locked down', true); return; }
      sound?.stop(down ? 'gearUp' : 'gearDown');
      sound?.stop(down ? 'gearLeverUp' : 'gearLeverDown');
      play(down ? 'gearLeverDown' : 'gearLeverUp');
      play(down ? 'gearDown' : 'gearUp');
      toast(`Gear ${down ? 'down' : 'up'}${casKt() > B738.VLO ? ' — above prototype gear limit' : ''}`);
    },
    flapsDown() { flapsTo(Math.min(NOTCHES.length - 1, fdm.flapCmd + 1)); },
    flapsUp() { flapsTo(fdm.flapCmd - 1); },
    spoilers() {
      fdm.setSpoilers(!fdm.speedbrakesSelected);
      if (fdm.spoilerCmd) play('speedBrakeLever');
      else sound?.stop('speedBrakeLever');
      toast(fdm.spoilerCmd ? 'Speedbrakes out' : 'Speedbrakes in');
    },
    reverse() {
      const deploy = !fdm.reverserCmd;
      if (!fdm.setReverser(deploy)) { toast('Reverse is locked out in flight', true); return; }
      sound?.stop(deploy ? 'reverseDisengage' : 'reverseEngage');
      play(deploy ? 'reverseEngage' : 'reverseDisengage');
      toast(fdm.reverserCmd ? 'Reverse selected' : 'Reverse stowed');
    },
    doors() { toggleDoors('passenger'); },
    cargo() { toggleDoors('cargo'); },
    paratroop: notImplemented,
    stopFlapAudio,
    setFlapAudioEnabled(enabled) {
      flapAudioEnabled = enabled;
      if (!enabled) stopFlapAudio();
    },
    frame() {
      syncFlapAudio();
      const doors = fdm.b738Doors;
      if ((doors?.passenger || doors?.cargo) && !parked()) {
        doors.passenger = doors.cargo = false;
        toast('Doors closing for departure');
      }
      return 1;
    },
    warnTone(w) { return w.pullUp ? 2 : w.stall ? 1 : w.overspeed ? 4 : w.gearUnsafe ? 3 : 0; },
  };
}
