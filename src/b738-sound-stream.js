// On-demand browser-audio transport for separately prepared, permission-cleared
// samples. This is not a Wwise runtime: event selection, RTPCs, mixing and
// conversion must be supplied by a verified aircraft-specific mapping.
export const B738_CONTROL_SOUNDS = Object.freeze({
  gearUp: { url: 'gearUp.ogg', gain: .72 },
  gearDown: { url: 'gearDown.ogg', gain: .72 },
  flapMovement: { url: 'flapMovement.ogg', loop: true, gain: .50 },
  // Single source-matched media choices, not the vendor's full switch/RTPC mixer.
  gearLeverUp: { url: 'gearLeverUp.wav', gain: .75 },
  gearLeverDown: { url: 'gearLeverDown.wav', gain: .75 },
  flapLeverUp: { url: 'flapLeverUp.wav', gain: .75 },
  flapLeverDown: { url: 'flapLeverDown.wav', gain: .75 },
  speedBrakeLever: { url: 'speedBrakeLever.wav', gain: .75 },
  reverseEngage: { url: 'reverseEngage.wav', gain: .70 },
  reverseDisengage: { url: 'reverseDisengage.wav', gain: .70 },
});

export class B738SoundStream {
  constructor(baseUrl, manifest, createAudio = () => new Audio()) {
    if (typeof baseUrl !== 'string' || !baseUrl || !manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
      throw new TypeError('Expected a base URL and a sound manifest.');
    }
    if (typeof createAudio !== 'function') throw new TypeError('Audio factory must be a function.');
    this.baseUrl = new URL(baseUrl, globalThis.location?.href ?? 'http://localhost/');
    this.baseUrl.pathname = this.baseUrl.pathname.replace(/\/*$/, '/');
    this.manifest = new Map();
    this.voices = new Map();
    this.masterGain = 1;
    this.createAudio = createAudio;
    this.disposed = false;
    for (const [id, entry] of Object.entries(manifest)) {
      if (!entry || typeof entry.url !== 'string' || !entry.url || /[?#\\]/.test(entry.url)) throw new TypeError(`Invalid sound path: ${id}`);
      const parts = entry.url.split('/');
      if (parts.some(part => !part || part === '.' || part === '..' || part.includes('%') || part.includes(':'))) throw new TypeError(`Invalid sound path: ${id}`);
      if (entry.loop != null && typeof entry.loop !== 'boolean') throw new TypeError(`Invalid loop flag: ${id}`);
      const gain = entry.gain ?? 1;
      if (!Number.isFinite(gain) || gain < 0 || gain > 1) throw new RangeError(`Invalid gain: ${id}`);
      this.manifest.set(id, { url: new URL(entry.url, this.baseUrl).href, loop: !!entry.loop, gain });
    }
  }
  voice(id) {
    if (this.disposed) throw new Error('Sound stream is disposed.');
    const entry = this.manifest.get(id);
    if (!entry) throw new RangeError(`Unknown sound: ${id}`);
    let audio = this.voices.get(id);
    if (!audio) {
      audio = this.createAudio();
      audio.preload = 'none';
      audio.loop = entry.loop;
      audio.volume = entry.gain * this.masterGain;
      audio.src = entry.url;
      this.voices.set(id, audio);
    }
    return audio;
  }
  // Warm the small control sounds during flight preparation, without playing
  // anything or making the flight loader wait on an audio fetch.
  prime() {
    if (this.disposed) throw new Error('Sound stream is disposed.');
    for (const id of this.manifest.keys()) {
      const audio = this.voice(id);
      if (audio.preload === 'auto') continue;
      audio.preload = 'auto';
      if (!audio.error && audio.paused && audio.readyState < 2) audio.load();
    }
  }
  async play(id) {
    const audio = this.voice(id);
    if (!audio.loop && !audio.paused) audio.currentTime = 0;
    await audio.play(); // propagate autoplay, network and decode failures to the caller
  }
  setGain(id, gain) {
    if (!Number.isFinite(gain) || gain < 0 || gain > 1) throw new RangeError('Gain must be between zero and one.');
    if (this.disposed) throw new Error('Sound stream is disposed.');
    const entry = this.manifest.get(id);
    if (!entry) throw new RangeError(`Unknown sound: ${id}`);
    entry.gain = gain;
    const audio = this.voices.get(id);
    if (audio) audio.volume = gain * this.masterGain;
  }
  setMasterGain(gain) {
    if (this.disposed) throw new Error('Sound stream is disposed.');
    if (!Number.isFinite(gain) || gain < 0 || gain > 1) throw new RangeError('Gain must be between zero and one.');
    this.masterGain = gain;
    for (const [id, audio] of this.voices) audio.volume = this.manifest.get(id).gain * gain;
  }
  stop(id) {
    if (this.disposed) throw new Error('Sound stream is disposed.');
    if (!this.manifest.has(id)) throw new RangeError(`Unknown sound: ${id}`);
    const audio = this.voices.get(id);
    if (audio) { audio.pause(); audio.currentTime = 0; }
  }
  dispose() {
    if (this.disposed) return;
    for (const audio of this.voices.values()) {
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
    }
    this.voices.clear();
    this.disposed = true;
  }
}
