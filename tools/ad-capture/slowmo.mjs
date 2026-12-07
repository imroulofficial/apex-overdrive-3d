// Ad footage: a ready-made half-speed version of the 120 fps ramp jump. Each 120 fps frame
// becomes a 60 fps frame (no blending, no interpolation), so 5 s of action plays over 10 s.
// The audio is slowed the same way (half rate: an octave down, like a tape slow-down).
//
//   node tools/ad-capture/slowmo.mjs [shot] [--dir ad-footage/raw]
//
// Writes <shot>-halfspeed-<fmt>.mp4, <shot>-halfspeed.wav and <shot>-halfspeed-<fmt>-audio.mp4.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const i = process.argv.indexOf('--dir');
const DIR = path.resolve(root, i > 0 ? process.argv[i + 1] : 'ad-footage/raw');
const shot = process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : 'hook-b-ramp-jump';
const ff = (...a) => execFileSync('ffmpeg', ['-y', '-loglevel', 'error', ...a]);

const wav = path.join(DIR, `${shot}.wav`);
const slowWav = path.join(DIR, `${shot}-halfspeed.wav`);
if (existsSync(wav)) ff('-i', wav, '-af', 'asetrate=24000,aresample=48000', '-c:a', 'pcm_s24le', slowWav);
for (const fmt of ['9x16', '1x1']) {
  const src = path.join(DIR, `${shot}-${fmt}.mp4`);
  if (!existsSync(src)) continue;
  const out = path.join(DIR, `${shot}-halfspeed-${fmt}.mp4`);
  // setpts doubles each frame's time; -r 60 keeps every source frame exactly once.
  ff('-i', src, '-vf', 'setpts=2*PTS', '-r', '60', '-c:v', 'libx264', '-preset', 'slow', '-crf', '12', '-pix_fmt', 'yuv420p', '-profile:v', 'high', '-movflags', '+faststart', out);
  console.log(out);
  if (existsSync(slowWav)) {
    const o = path.join(DIR, `${shot}-halfspeed-${fmt}-audio.mp4`);
    ff('-i', out, '-i', slowWav, '-map', '0:v', '-map', '1:a', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '320k', '-shortest', '-movflags', '+faststart', o);
    console.log(o);
  }
}
