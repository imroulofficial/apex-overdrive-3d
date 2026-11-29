// Opening timing (versionCode 77): how long after the page starts loading the game's own splash
// shows its logo, from Chrome's screencast frames (SwiftShader, mobile viewport, CPU throttled
// like a low-end phone). A frame counts as branded when the screen centre (the logo) is no
// longer the background colour; "full" is when the logo has reached its final brightness.
//
//   npm run build && node tools/perf/launch.mjs [--root dir] [--cpu 4] [--runs 5] [--label x]
//
// This measures only the web part. On the phone the WebView's own start comes before it, and
// from v77 the system splash and the native hold layer (MainActivity) show the same logo the
// whole time, so the black part on Android is the web part only up to v76.
import { preview } from 'vite';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const root = path.resolve(arg('root', path.resolve(here, '../..')));
const CPU = Number(arg('cpu', 4));
const RUNS = Number(arg('runs', 5));
const LABEL = arg('label', path.basename(root));
const pw = await import(process.env.PLAYWRIGHT_MODULE ?? 'playwright');
const chromium = pw.chromium ?? pw.default.chromium;
const server = await preview({ root, preview: { port: 4390, strictPort: false }, logLevel: 'error' });
const url = server.resolvedUrls.local[0];
const sharp = (await import('sharp')).default;

const centreLum = async (b64) => {
  const img = sharp(Buffer.from(b64, 'base64'));
  const { width, height } = await img.metadata();
  const s = 24;
  const raw = await img.extract({ left: Math.round(width / 2 - s / 2), top: Math.round(height / 2 - s / 2), width: s, height: s }).raw().toBuffer();
  let sum = 0;
  for (let i = 0; i < raw.length; i += 3) sum += raw[i] + raw[i + 1] + raw[i + 2];
  return sum / (raw.length);
};

const results = [];
for (let run = 0; run < RUNS; run++) {
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  const context = await browser.newContext({ viewport: { width: 800, height: 360 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU });
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  // Start from a black page (the phone shows black or the splash, never white), so frames held
  // over from before the game's first paint read as black, not as a logo.
  await page.goto('data:text/html,<body style="background:#000;margin:0"></body>');
  const frames = [];
  cdp.on('Page.screencastFrame', async (f) => {
    frames.push({ t: f.metadata.timestamp * 1000, data: f.data });
    cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => {});
  });
  await cdp.send('Page.startScreencast', { format: 'png', everyNthFrame: 1, maxWidth: 400, maxHeight: 180 });
  const t0 = Date.now();
  await page.goto(url, { waitUntil: 'commit' });
  await page.waitForTimeout(4000);
  await cdp.send('Page.stopScreencast');
  const nav = await page.evaluate(() => ({ origin: performance.timeOrigin, ready: window.__splashReadyAt ?? null }));
  await browser.close();
  const lums = [];
  for (const f of frames) lums.push({ t: f.t - nav.origin, l: await centreLum(f.data) });
  if (process.env.DUMP) console.log(lums.filter((x) => x.t > -200 && x.t < 1500).map((x) => `${Math.round(x.t)}:${Math.round(x.l)}`).join(" "));
  const final = Math.max(...lums.filter((x) => x.l < 240).map((x) => x.l));
  const first = lums.find((x) => x.t > 0 && x.l > 8 && x.l < 240);
  const full = lums.find((x) => x.t > 0 && x.l > final * 0.9 && x.l < 240);
  results.push({ first: first ? Math.round(first.t) : null, full: full ? Math.round(full.t) : null, ready: nav.ready && Math.round(nav.ready), frames: frames.length, wall: Date.now() - t0 });
  console.log(LABEL, 'run', run, results.at(-1));
}
const med = (k) => {
  const v = results.map((r) => r[k]).filter((x) => x != null).sort((a, b) => a - b);
  return v.length ? v[Math.floor(v.length / 2)] : null;
};
console.log(JSON.stringify({ label: LABEL, cpu: CPU, runs: RUNS, medianFirstBrandedMs: med('first'), medianFullLogoMs: med('full'), medianReadySignalMs: med('ready') }));
await server.close();
