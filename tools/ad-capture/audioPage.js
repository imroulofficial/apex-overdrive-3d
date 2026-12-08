// Ad footage audio (page side): replays a shot's car-mixer log (capture.mjs / director.js)
// through the game's own audio code, offline: the same mixer graph (audio/mixer.js), the same
// car-mixer AudioWorklet with the same samples and baked one-shots (audio/carMixer.js), each
// logged message posted at its frame's time. Music stays off (the edit adds its own).
import { createMixer } from '/src/audio/mixer.js';
import { CarMixer } from '/src/audio/carMixer.js';
import { ui } from '/src/audio/sfx.js';

const SR = 48000;
const LEAD = 0.5; // s of offline time before the first logged frame

async function render({ fps, frames, preFrames, log, tail = 0, noEngine = false }) {
  const total = preFrames + frames;
  const seconds = LEAD + total / fps + tail + 0.5;
  const ac = new OfflineAudioContext(2, Math.ceil(seconds * SR), SR);
  const mix = createMixer(ac);
  mix.music.gain.value = 0;
  const car = new CarMixer(mix);
  await car.loaded;
  if (!car.live) throw new Error('car mixer did not load');
  // The race had started its engine before the log began.
  if (!noEngine) car.post({ type: 'engine', on: true });
  const byFrame = new Map();
  for (const e of log) {
    // The game's own garage/UI one-shots (audio/sfx.js `ui`) are scheduled ahead on the clock.
    if (e.ui) {
      ui[e.ui](mix, LEAD + e.f / fps);
      continue;
    }
    if (!byFrame.has(e.f)) byFrame.set(e.f, []);
    byFrame.get(e.f).push(e);
  }
  const Q = 128 / SR;
  for (const [f, list] of byFrame) {
    const t = Math.ceil((LEAD + f / fps) / Q) * Q;
    ac.suspend(t).then(() => {
      for (const e of list) {
        if (e.frame) car.node.port.postMessage(Float32Array.from(e.frame));
        else car.node.port.postMessage(e.m);
      }
      ac.resume();
    });
  }
  const buf = await ac.startRendering();
  // The kept frames only (from the first kept frame), plus `tail` seconds.
  const a = Math.round((LEAD + preFrames / fps) * SR);
  const n = Math.round((frames / fps + tail) * SR);
  const out = [0, 1].map((c) => buf.getChannelData(c).slice(a, a + n));
  let peak = 0;
  for (const d of out) for (let i = 0; i < d.length; i++) peak = Math.max(peak, Math.abs(d[i]));
  const b64 = (d) => {
    const bytes = new Uint8Array(d.buffer);
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(s);
  };
  return { rate: SR, peak, left: b64(out[0]), right: b64(out[1]) };
}

window.__render = render;
window.__ready = true;
