// Node-side facts about each shot (the scripts themselves are page-side, in shots.js): the
// seeded save it starts from, its frame rate, its length (0.5 s handles at both ends included)
// and how much simulated pre-roll runs before the first kept frame.
import { seededSave } from '../store/shots.mjs';

// Sound on (the race's car-mixer messages are what audio.mjs replays), music off (the edit
// adds its own), High graphics with the top bloom level ('medium' is the richest valid level).
function save(car, extra = {}) {
  const s = seededSave({ car, ...extra });
  s.settings = { ...s.settings, quality: 'high', sound: true, music: false, bloom: 'medium', cameraView: 'chase', showFps: false };
  return s;
}

export const SHOT_META = {
  test: { save: save('tm-tempesta'), fps: 60, seconds: 1, preroll: 0.5 },
  'hook-a-nitro-squeeze': { save: save('tm-tempesta'), fps: 60, seconds: 5, preroll: 1.5 },
  'hook-b-ramp-jump': { save: save('rpx-hyperion'), fps: 120, seconds: 5, preroll: 1.5 },
  'hook-c-neon-battle': { save: save('rpx-hyperion'), fps: 60, seconds: 5, preroll: 1.5 },
  'alpine-drift': { save: save('kz-kestrel'), fps: 60, seconds: 5, preroll: 1.5 },
  'coast-chase': { save: save('sv-stallion'), fps: 60, seconds: 5, preroll: 1.5 },
  'neon-run': { save: save('rp1-vanta'), fps: 60, seconds: 5, preroll: 1.5 },
  garage: { save: save('rpx-hyperion'), fps: 60, seconds: 5, preroll: 2.5 },
  'finish-win': { save: save('tm-tempesta'), fps: 60, seconds: 5, preroll: 1.5 },
};
