// Ad footage capture: renders one scripted shot of the real game, frame by frame, to H.264.
//
//   PLAYWRIGHT_MODULE=/opt/node22/lib/node_modules/playwright/index.mjs \
//     node tools/ad-capture/capture.mjs <shot> [--preview] [--every N] [--formats v,sq] [--out DIR]
//
// The game runs from the vite dev server (?debug) in headless Chromium with SwiftShader, at
// High graphics with the top bloom level. tools/ad-capture/director.js stops the game's frame
// loop and steps the race at a fixed timestep (1/fps s per frame): nothing depends on the wall
// clock, so every frame is exactly one frame of game time apart and the clip is perfectly
// smooth however long each frame takes to render. Both formats are rendered from the same
// simulated frame (same race, two cameras): 1080x1920 (9:16) and 1080x1080 (1:1). The HUD and
// every DOM element are hidden; only the WebGL canvas is captured.
//
// Output (out dir, default ad-footage/raw, gitignored): <shot>-9x16.mp4, <shot>-1x1.mp4 (no
// audio yet), <shot>.audio.json (car-mixer messages per frame, for audio.mjs) and
// <shot>.log.json (car positions per frame, for QA).
import { createServer } from 'vite';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { SHOT_META } from './shotMeta.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const shotId = process.argv[2];
const meta = SHOT_META[shotId];
if (!meta) {
  console.error(`unknown shot ${shotId}; one of ${Object.keys(SHOT_META).join(', ')}`);
  process.exit(1);
}
const PREVIEW = process.argv.includes('--preview');
const EVERY = Number(arg('every', PREVIEW ? 4 : 1));
const OUT = path.resolve(root, arg('out', PREVIEW ? 'ad-footage/preview' : 'ad-footage/raw'));
const FORMATS = [
  { id: 'v', name: '9x16', h: 960 },
  { id: 'sq', name: '1x1', h: 540 },
].filter((f) => (arg('formats', 'v,sq')).split(',').includes(f.id));
const DPR = PREVIEW ? Number(arg('dpr', 0.5)) : 2;
const fps = meta.fps ?? 60;
const total = Math.round(meta.seconds * fps);
const FROM = Number(arg('from', 0));
const TO = Number(arg('to', total));

const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? 'playwright');
await mkdir(OUT, { recursive: true });
const server = await createServer({ root, server: { port: 5310 + Math.floor(Math.random() * 400), strictPort: false }, logLevel: 'error' });
await server.listen();
const url = server.resolvedUrls.local[0];

function encoder(file, rate) {
  const ff = spawn('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(rate), '-i', '-', '-c:v', 'libx264', '-preset', PREVIEW ? 'veryfast' : 'slow', '-crf', PREVIEW ? '23' : '12', '-pix_fmt', 'yuv420p', '-profile:v', 'high', '-movflags', '+faststart', file], { stdio: ['pipe', 'inherit', 'inherit'] });
  const done = new Promise((resolve, reject) => ff.on('close', (c) => (c === 0 ? resolve() : reject(new Error(`ffmpeg ${c}`)))));
  return {
    write: (buf) => new Promise((resolve) => (ff.stdin.write(buf) ? resolve() : ff.stdin.once('drain', resolve))),
    end: () => {
      ff.stdin.end();
      return done;
    },
  };
}

const t0 = Date.now();
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'] });
let failed = false;
try {
  const context = await browser.newContext({ viewport: { width: 540, height: 960 }, deviceScaleFactor: DPR, isMobile: true, hasTouch: true });
  await context.addInitScript(([key, save]) => {
    // Repeatable randomness: Math.random is a seeded generator the director reseeds per shot.
    let a = 1;
    const rnd = () => {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    Math.random = rnd;
    window.__seed = (s) => (a = s * 9973 + 17);
    if (!sessionStorage.getItem('ad-seeded')) {
      localStorage.clear();
      localStorage.setItem(key, JSON.stringify(save));
      sessionStorage.setItem('ad-seeded', '1');
    }
  }, ['apex-overdrive.save.v2', meta.save]);
  const page = await context.newPage();
  page.setDefaultTimeout(30 * 60 * 1000);
  page.on('pageerror', (e) => console.error(`[page error] ${e.message}`));
  page.on('console', (m) => (m.type() === 'error' || m.text().startsWith('[ad]')) && console.error(`[console] ${m.text()}`));
  await page.goto(`${url}?debug`);
  await page.waitForFunction(() => window.__app && window.__garage, null, { timeout: 600000, polling: 1000 });
  await page.evaluate(async () => {
    const app = window.__app;
    app.ads.maybeShowInterstitial = async () => false;
    app.ads.setBanner = () => {};
    app.dialogue.play = async () => {};
    window.__garage.setQuality('high');
    document.querySelector('#splash')?.classList.add('is-done');
    await app.audioLoaded?.();
  });
  await page.evaluate(() => import('/tools/ad-capture/director.js').then((m) => m.install()));
  await page.evaluate((id) => import('/tools/ad-capture/shots.js').then((m) => (window.__shot = m.SHOTS[id])), shotId);
  const setup = await page.evaluate(() => window.__shot.setup(window.__ad));
  console.log(`[${shotId}] setup`, JSON.stringify(setup).slice(0, 600), `${Math.round((Date.now() - t0) / 1000)} s`);
  // Formats register once (the first gets the game's own bloom chain).
  for (const f of FORMATS) await page.evaluate(([n, h]) => window.__ad.setFormat(n, h), [f.name, f.h]);

  const outFps = fps / EVERY;
  const enc = Object.fromEntries(FORMATS.map((f) => [f.name, encoder(path.join(OUT, `${shotId}-${f.name}.mp4`), outFps)]));
  const log = [];
  await page.evaluate(() => window.__ad.beginLog());
  const tr = Date.now();
  // Pre-roll: simulated (and heard: the audio log starts here) but not rendered, so the cars,
  // the engine and the camera rigs are settled when the first kept frame comes.
  const PRE = Math.round((meta.preroll ?? 1) * fps);
  for (let k = -PRE; k < TO; k++) {
    const i = k + PRE;
    const info = await page.evaluate(([i, k, dt]) => {
      const cap = window.__ad;
      cap.frameDt = dt;
      cap.markFrame(i);
      cap.t = k * dt;
      window.__shot.beat?.(cap, cap.t, k);
      cap.step(dt);
      cap.t = (k + 1) * dt;
      return { ...cap.info(window.__shot.watch), gap: cap.minGap() };
    }, [i, k, 1 / fps]);
    log.push(info);
    if (k < FROM || k % EVERY) {
      // Camera rigs still update their smoothing on frames that are not kept.
      await page.evaluate((fmts) => {
        for (const [n, h] of fmts) {
          window.__ad.setFormat(n, h);
          window.__ad.applyRig(window.__ad.current, window.__shot.rig(window.__ad, n, window.__ad.t));
        }
      }, FORMATS.map((f) => [f.name, f.h]));
      continue;
    }
    for (const f of FORMATS) {
      await page.evaluate(([n, h]) => {
        const cap = window.__ad;
        cap.setFormat(n, h);
        cap.render(window.__shot.rig(cap, n, cap.t));
      }, [f.name, f.h]);
      const png = await page.screenshot({ clip: { x: 0, y: 0, width: 540, height: f.h }, type: 'png' });
      await enc[f.name].write(png);
    }
    if (k % 30 === 0) {
      const el = (Date.now() - tr) / 1000;
      console.log(`[${shotId}] frame ${k}/${TO} t=${info.t} gap=${info.gap.gap}(${info.gap.pair}) ${info.cars.map((c) => `${c.id}:${c.s}/${c.d}/${c.v}${c.air ? 'A' : ''}${c.drift ? 'D' : ''}`).join(' ')}  ${(el / (k + 1)).toFixed(2)} s/frame`);
    }
  }
  const audio = await page.evaluate(() => window.__ad.endLog());
  for (const e of Object.values(enc)) await e.end();
  if (!PREVIEW || process.argv.includes('--audio')) await writeFile(path.join(OUT, `${shotId}.audio.json`), JSON.stringify({ fps, frames: TO, preFrames: PRE, log: audio }));
  await writeFile(path.join(OUT, `${shotId}.log.json`), JSON.stringify(log));
  console.log(`[${shotId}] done in ${Math.round((Date.now() - t0) / 1000)} s`);
} catch (err) {
  failed = true;
  console.error(`[${shotId}] failed:`, err);
} finally {
  await browser.close();
  await server.close();
}
process.exit(failed ? 1 : 0);
