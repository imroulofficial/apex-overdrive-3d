// Ad footage audio: renders <shot>.wav from <shot>.audio.json (see audioPage.js), then muxes
// it into <shot>-<format>-audio.mp4 next to the silent clips.
//
//   PLAYWRIGHT_MODULE=… node tools/ad-capture/audio.mjs <shot…> [--dir ad-footage/raw] [--gain dB]
//
// For the 120 fps clip the log is in 120 fps frames, so the WAV runs at real time (5 s); its
// half-speed version gets the audio slowed with it (see slowmo.mjs).
import { createServer } from 'vite';
import { readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const DIR = path.resolve(root, arg('dir', 'ad-footage/raw'));
const GAIN = 10 ** (Number(arg('gain', 0)) / 20);
const shots = process.argv.slice(2).filter((a, i, all) => !a.startsWith('--') && !all[i - 1]?.startsWith('--'));

// The garage sends no car-mixer frames, so its track is the game's own garage sounds at the
// shot's beats (shots.js garage.changes): the throttle stab of the headlight toggle (sfx.lights)
// as it opens, a UI tap per paint change, a confirm on the rim change, a double blip to close.
const EXTRA = {
  garage: [
    [0.15, { m: { type: 'rev', kind: 'stab' } }],
    [0.55, { ui: 'tap' }],
    [1.35, { ui: 'tap' }],
    [2.1, { ui: 'confirm' }],
    [2.75, { ui: 'tap' }],
    [3.55, { ui: 'tap' }],
    [4.1, { m: { type: 'rev', kind: 'double' } }],
  ],
};

// 24-bit PCM WAV, stereo.
function wav24(left, right, rate) {
  const n = left.length;
  const buf = Buffer.alloc(44 + n * 6);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + n * 6, 4);
  buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(2, 22);
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 6, 28);
  buf.writeUInt16LE(6, 32);
  buf.writeUInt16LE(24, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(n * 6, 40);
  let o = 44;
  for (let i = 0; i < n; i++) {
    for (const d of [left, right]) {
      const s = Math.max(-1, Math.min(1, d[i] * GAIN));
      buf.writeIntLE(Math.round(s * 8388607), o, 3);
      o += 3;
    }
  }
  return buf;
}

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? 'playwright');
const server = await createServer({ root, server: { port: 5720 + Math.floor(Math.random() * 200), strictPort: false }, logLevel: 'error' });
await server.listen();
const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
try {
  const page = await browser.newPage();
  page.on('pageerror', (e) => console.error('page error:', e.message));
  page.on('console', (m) => m.type() === 'error' && console.error('console:', m.text()));
  await page.goto(`${server.resolvedUrls.local[0]}tools/ad-capture/audio.html`);
  await page.waitForFunction(() => window.__ready, null, { timeout: 120000 });
  for (const shot of shots) {
    const data = JSON.parse(await readFile(path.join(DIR, `${shot}.audio.json`), 'utf8'));
    for (const [t, e] of EXTRA[shot] ?? []) data.log.push({ f: data.preFrames + Math.round(t * data.fps), ...e });
    const res = await page.evaluate((d) => window.__render(d), data);
    const f32 = (b) => new Float32Array(Uint8Array.from(Buffer.from(b, 'base64')).buffer);
    const left = f32(res.left);
    const right = f32(res.right);
    const out = path.join(DIR, `${shot}.wav`);
    await writeFile(out, wav24(left, right, res.rate));
    console.log(`${shot}: ${(left.length / res.rate).toFixed(3)} s, peak ${(20 * Math.log10(res.peak * GAIN)).toFixed(1)} dBFS -> ${out}`);
    for (const fmt of ['9x16', '1x1']) {
      const v = path.join(DIR, `${shot}-${fmt}.mp4`);
      if (!existsSync(v)) continue;
      const o = path.join(DIR, `${shot}-${fmt}-audio.mp4`);
      execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', v, '-i', out, '-map', '0:v', '-map', '1:a', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '320k', '-shortest', '-movflags', '+faststart', o]);
      console.log(`  ${o}`);
    }
  }
} finally {
  await browser.close();
  await server.close();
}
