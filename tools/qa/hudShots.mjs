// Headless race camera screenshots (SwiftShader), versionCode 78: the three views of versionCode
// 68 (Chase, Close, Hood) for every car, the hood view steering hard left / right, at night, in
// the rain, on a low-end GPU, on a small phone and a tablet, and a free-look drag in Chase.
//
//   npm run build && node tools/qa/hudShots.mjs [--out dir] [--root dir] [--cars id,...]
//     [--only name,...] [--stage ec-01] [--lowend]
//
// --root serves another checkout's dist/ (e.g. a v68 worktree), for side-by-side shots: the
// harness only uses what v68 already had (window.__app, race.update, race.chase, bloom).
// The race is stepped by hand at 30 FPS (r.update; only the last frames are drawn) so every
// shot is taken at a known race time. The free-look drag is real pointer input on the canvas.
import { preview } from 'vite';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const root = path.resolve(arg('root', path.resolve(here, '../..')));
const OUT = path.resolve(arg('out', path.join(root, 'qa-shots')));
const STAGE = arg('stage', 'ec-01');
const ONLY = arg('only', null)?.split(',');
const LOWEND = process.argv.includes('--lowend');
const CARS = arg('cars', 'rp1-vanta,kz-kestrel,sv-stallion,rb-ridgeback,ag-aurelia,mz-monza,tm-tempesta,rpx-hyperion').split(',');

// Phone 720x1600 at 2x in landscape is 800x360 CSS px; a common 20:9 phone 915x412; a 10"
// tablet 1280x800.
const SIZES = { phone: [915, 412, 2], small: [800, 360, 2], tablet: [1280, 800, 1.5] };
const SHOTS = [
  ...CARS.map((car) => ({ name: `hood-${car}`, car, size: 'phone', view: 'hood', at: 6 })),
  { name: 'hood-hard-left', size: 'phone', view: 'hood', at: 6, steer: -1 },
  { name: 'hood-hard-right', size: 'phone', view: 'hood', at: 6, steer: 1 },
  { name: 'hood-night', size: 'phone', view: 'hood', at: 6, stage: 'nc-01' },
  { name: 'hood-rain', size: 'phone', view: 'hood', at: 6, stage: 'ec-09' },
  { name: 'hood-lowend', size: 'phone', view: 'hood', at: 6, lowend: true },
  { name: 'hood-small-phone-720x1600', size: 'small', view: 'hood', at: 6 },
  { name: 'hood-tablet', size: 'tablet', view: 'hood', at: 6 },
  { name: 'chase', size: 'phone', view: 'chase', at: 6 },
  { name: 'close', size: 'phone', view: 'close', at: 9 },
  { name: 'chase-free-look-mid-drag', size: 'phone', view: 'chase', at: 6, drag: true },
].filter((s) => !ONLY || ONLY.includes(s.name));

const pw = await import(process.env.PLAYWRIGHT_MODULE ?? 'playwright');
const chromium = pw.chromium ?? pw.default.chromium;
await mkdir(OUT, { recursive: true });
const server = await preview({ root, preview: { port: 4357, strictPort: false }, logLevel: 'error' });
const url = `${server.resolvedUrls.local[0]}?debug`;

for (const shot of SHOTS) {
  const [w, h, dpr] = SIZES[shot.size];
  // One browser per shot: SwiftShader tabs are not reliable over many races.
  const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'] });
  try {
    const context = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: dpr, isMobile: true, hasTouch: true });
    const page = await context.newPage();
    page.setDefaultTimeout(10 * 60 * 1000);
    page.on('pageerror', (e) => console.error(`[${shot.name}] page error:`, e.message));
    const lowend = LOWEND || !!shot.lowend;
    if (lowend) {
      await page.addInitScript(() => {
        for (const C of [window.WebGLRenderingContext, window.WebGL2RenderingContext]) {
          const get = C?.prototype.getParameter;
          if (get) C.prototype.getParameter = function (p) { return p === 0x9246 ? 'PowerVR Rogue GE8320' : get.call(this, p); };
        }
      });
    }
    await page.goto(url);
    await page.waitForFunction(() => window.__app && window.__garage, null, { timeout: 180000 });
    await page.evaluate(async ({ stage, view, lowend, car }) => {
      const app = window.__app;
      app.ads.maybeShowInterstitial = async () => false;
      app.ads.setBanner = () => {};
      if (app.dialogue) app.dialogue.play = async () => {};
      if (!lowend) window.__garage.setQuality('high');
      if (car) {
        // Own the car for the shot (in memory only; the harness never saves).
        if (!app.state.cars[car]) app.state.cars[car] = JSON.parse(JSON.stringify(app.state.cars[app.state.car]));
        if (!app.state.ownedCars.includes(car)) app.state.ownedCars.push(car);
        app.state.car = car;
      }
      app.state.settings.cameraView = view;
      app.state.settings.showFps = false;
      document.querySelector('#splash')?.classList.add('is-done');
      await app.startRace(app.pickStage(stage));
    }, { stage: shot.stage ?? STAGE, view: shot.view, lowend, car: shot.car ?? null });
    // The race HUD clock and the wipe use wall time: wait for the wipe to leave.
    await page.waitForTimeout(1200);
    await page.evaluate(async ({ at, steer }) => {
      const r = window.__app.race;
      r.stop();
      r.running = true; // stepped by hand from here, but still a live race (free look allowed)
      r.autopilot();
      const draw = () => (r.render ? r.render() : r.bloom.render(r.scene, r.camera));
      const step = (d = false) => {
        r.update(1 / 30);
        if (d) draw();
      };
      let guard = 0;
      while (r.phase !== 'racing' && guard++ < 900) step();
      while (r.raceTime < at && guard++ < 2000) step();
      if (steer !== undefined) {
        // The player's own input from here: a held steering lock, throttle on.
        r.player.ai = null;
        const held = { steer, throttle: 1, brake: 0, brakePressed: false, nitroTaps: [] };
        r.input.read = () => held;
        for (let i = 0; i < 12; i++) step(i > 9);
      } else for (let i = 0; i < 3; i++) step(true);
    }, shot);
    if (shot.drag) {
      await page.mouse.move(w * 0.5, h * 0.42);
      await page.mouse.down();
      for (let i = 1; i <= 8; i++) {
        await page.mouse.move(w * 0.5 + i * 22, h * 0.42 + i * 2);
        await page.evaluate(() => {
          const r = window.__app.race;
          for (let k = 0; k < 2; k++) {
            r.update(1 / 30);
            r.render ? r.render() : r.bloom.render(r.scene, r.camera);
          }
        });
      }
    }
    const info = await page.evaluate(() => {
      const r = window.__app.race;
      r.render ? r.render() : r.bloom.render(r.scene, r.camera);
      const v = r.player.vehicle;
      const s = r.chase.size;
      const c = r.camera.position;
      // The camera in the car's frame (x forward, y up): where it sits on the bonnet.
      const dx = c.x - v.pos.x;
      const dz = c.z - v.pos.z;
      const fwd = dx * Math.cos(v.heading) - dz * Math.sin(v.heading);
      return { car: window.__app.state.car, view: r.chase.view, nose: +s.nose.toFixed(2), roof: +s.roof.toFixed(2), bonnet: s.bonnet == null ? null : +s.bonnet.toFixed(2), camFwd: +fwd.toFixed(2), camUp: +(c.y - v.pos.y).toFixed(2), fov: +r.camera.fov.toFixed(1), kmh: Math.round(Math.abs(v.forward ?? v.speed) * 3.6), quality: window.__garage.qualityLevel, info: r.renderer.info.render };
    });
    await page.screenshot({ path: path.join(OUT, `${shot.name}.png`) });
    if (shot.drag) await page.mouse.up();
    console.log(shot.name, JSON.stringify(info));
  } catch (err) {
    console.error(`[${shot.name}] failed:`, err.message);
  } finally {
    await browser.close();
  }
}
server.httpServer.close();
