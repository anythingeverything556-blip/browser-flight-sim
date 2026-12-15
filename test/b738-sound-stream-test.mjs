import assert from 'node:assert/strict';
import { B738SoundStream } from '../src/b738-sound-stream.js';

const made = [];
const factory = () => {
  const audio = { paused: true, currentTime: 0, readyState: 0, playCalls: 0, loadCalls: 0,
    async play() { this.playCalls++; this.paused = false; },
    pause() { this.paused = true; },
    removeAttribute(attr) { assert.equal(attr, 'src'); this.src = ''; },
    load() { this.loadCalls++; } };
  made.push(audio); return audio;
};
const stream = new B738SoundStream('https://example.test/aircraft', {
  motor: { url: 'engines/idle.ogg', loop: true, gain: 0.4 },
  gear: { url: 'gear.ogg' },
}, factory);
assert.equal(made.length, 0, 'no eager audio requests');
stream.stop('motor');
assert.equal(made.length, 0, 'stopping an unused sound does not fetch it');
await stream.play('motor');
assert.equal(made[0].src, 'https://example.test/aircraft/engines/idle.ogg');
assert.equal(made[0].preload, 'none');
assert.equal(made[0].volume, 0.4);
assert.equal(made[0].loop, true);
stream.setGain('motor', 0.7);
assert.equal(made[0].volume, 0.7);
stream.setMasterGain(0.5);
assert.equal(made[0].volume, 0.35, 'master volume applies to playing voices');
stream.setMasterGain(0);
assert.equal(made[0].volume, 0, 'muting silences existing voices');
stream.setMasterGain(0.5);
assert.throws(() => stream.setMasterGain(NaN), RangeError);
assert.throws(() => stream.setGain('motor', NaN), RangeError);
stream.stop('motor');
assert.equal(made[0].paused, true);
await stream.play('gear');
assert.equal(made[1].volume, 0.5, 'master volume applies to new voices');
made[1].currentTime = 2;
await stream.play('gear');
assert.equal(made[1].currentTime, 0, 'one-shot re-trigger restarts the voice');
assert.equal(made[1].playCalls, 2);
assert.throws(() => stream.stop('missing'), RangeError);
for (const url of ['../evil.ogg', '/x.ogg', 'https://evil.test/x.ogg', '%2e%2e/x.ogg', 'a?x']) {
  assert.throws(() => new B738SoundStream('https://example.test/', { x: { url } }, factory), TypeError);
}
const warm = new B738SoundStream('/', { x: { url: 'x.ogg' }, y: { url: 'y.ogg', loop: true } }, factory);
const warmStart = made.length;
warm.prime(); warm.prime();
assert.deepEqual(made.slice(warmStart).map(a => [a.preload, a.loadCalls, a.playCalls]), [['auto',1,0],['auto',1,0]], 'prime loads samples once without playing');
await warm.play('y'); warm.prime();
assert.equal(made.at(-1).loadCalls, 1, 'priming again does not reset an active sound');
warm.dispose();
const denied = new B738SoundStream('/', { x: { url: 'x.ogg' } }, () => ({ play: () => Promise.reject(new Error('autoplay denied')) }));
await assert.rejects(denied.play('x'), /autoplay denied/);
stream.dispose();
assert.equal(made[0].src, '');
assert.equal(made[0].loadCalls, 1);
assert.throws(() => stream.stop('motor'), /disposed/);
await assert.rejects(stream.play('motor'), /disposed/);
stream.dispose();
console.log('PASS lazy audio transport, retrigger, stop, volume, failure handling and path validation');
