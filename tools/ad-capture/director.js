// Ad footage capture: the page side (browser module, served by the vite dev server from tools/,
// so it is never part of the app bundle or the release build).
//
// It drives the real game (?debug build of the dev server): starts a stage with the cars and
// colours a shot asks for, stops the game's own frame loop and then steps the race by hand at
// a fixed timestep (no wall clock anywhere), places a scripted camera for each output format,
// renders through the game's own bloom chain and lets capture.mjs screenshot the canvas.
// Every message the race sends to the car mixer (audio/carMixer.js) is logged per frame, so
// audio.mjs can replay the same sound offline, in sync with the frames.
import * as THREE from 'three';
import { RIVALS, ALPINE_RIVALS, NEON_RIVALS, BOSSES } from '/src/data/rivals.js';
import { CarMixer } from '/src/audio/carMixer.js';
import { mulberry32, wrapAngle } from '/src/race/noise.js';
import { MobileBloom } from '/src/render/bloom.js';

const ALL = [...RIVALS, ...ALPINE_RIVALS, ...NEON_RIVALS, ...BOSSES];
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const expK = (dt, rate) => 1 - Math.exp(-rate * Math.max(0, dt));
const smooth = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));

// ---- Audio log: every car-mixer message, stamped with the frame it was sent in ----
const audioLog = [];
let frameNo = -1; // -1: before the shot (not logged)
const origSend = CarMixer.prototype.sendFrame;
const origPost = CarMixer.prototype.post;
CarMixer.prototype.post = function (m) {
  if (frameNo >= 0) audioLog.push({ f: frameNo, m: structuredClone(m) });
  return origPost.call(this, m);
};
CarMixer.prototype.sendFrame = function (c) {
  const r = origSend.call(this, c);
  if (frameNo >= 0) audioLog.push({ f: frameNo, frame: Array.from(this.frame) });
  return r;
};

// ---- Scripted drivers ----
// Follows a lane (metres from the centre line, a function of shot time) at a target speed
// (m/s, a function of shot time) through the same car physics as everyone (vehicle.step).
export class Director {
  constructor(v, track, { lane, speed, nitroAt = [], drift = null }) {
    this.v = v;
    this.track = track;
    this.laneFn = lane;
    this.speedFn = speed;
    this.nitroAt = [...nitroAt];
    this.drift = drift;
    this.input = { steer: 0, throttle: 1, brake: false, brakePressed: false, nitroTaps: [] };
    this.avoid = v.proj.d;
    this._f = {};
  }

  update(dt, ctx) {
    const v = this.v;
    const input = this.input;
    input.nitroTaps.length = 0;
    input.brakePressed = false;
    const t = window.__ad.t;
    while (this.nitroAt.length && t >= this.nitroAt[0]) {
      this.nitroAt.shift();
      input.nitroTaps.push(ctx.time);
    }
    const speed = Math.max(0, v.forward);
    const target = this.laneFn(t);
    this.avoid += (target - this.avoid) * Math.min(1, dt / 0.25);
    const look = 9 + speed * 0.5;
    const f = this._f;
    this.track.pathFrame(v.proj, look, f);
    const tx = f.x + f.rx * this.avoid - v.pos.x;
    const tz = f.z + f.rz * this.avoid - v.pos.z;
    const desired = Math.atan2(-tz, tx);
    let err = wrapAngle(desired - v.heading);
    if (v.airborne) err *= 0.3;
    input.steer = clamp(-err * 2.6, -1, 1);
    const want = this.speedFn(t);
    if (want == null) {
      input.throttle = 1;
      input.brake = false;
    } else {
      input.throttle = speed < want ? clamp((want - speed) * 0.5 + 0.35, 0, 1) : 0.15;
      input.brake = speed > want + 3;
    }
    return input;
  }
}

// ---- The capture session ----
class Capture {
  constructor() {
    this.app = window.__app;
    this.formats = {};
    this.preroll = 0;
  }

  get race() {
    return this.app.race;
  }

  // Rival line-up for the stage: { rivalId: { car, color, finish } } overrides of data/rivals.js
  // (the in-memory objects only; nothing is saved).
  setRivals(over = {}) {
    for (const [id, o] of Object.entries(over)) {
      const r = ALL.find((x) => x.id === id);
      if (r) Object.assign(r, o);
    }
  }

  async start({ stageId, car, paint = 'factory', rim = 'stock', smoke = 'white', nitroFx = 'blue', rivals = {}, seed = 7 }) {
    const app = this.app;
    this.setRivals(rivals);
    const st = app.state;
    st.car = car;
    st.cars[car] = { ...st.cars[car], paint, rim, smoke, nitroFx, upgrades: { topSpeed: 5, acceleration: 5, handling: 5, nitro: 5 } };
    window.__seed(seed);
    await app.startRace(stageId);
    const r = app.race;
    r.stop();
    // The game's own loop is stopped; from here every frame is stepped by hand.
    window.__seed(seed + 1);
    return { track: r.track.length, laps: r.course.laps, distance: r.course.distance, startS: r.course.startS, racers: r.racers.map((x) => ({ id: x.id, car: x.car ?? car, name: x.name })) };
  }

  // ---- Garage (the showroom turntable) ----
  // Stops the garage's own loop; from here the turntable, the lights and the paint fades are
  // stepped by hand like the race.
  async garage({ car, paint = 'factory', rim = 'stock' }) {
    const g = window.__garage;
    const st = this.app.state;
    st.car = car;
    st.cars[car] = { ...st.cars[car], paint, rim };
    this.app.showCar(car);
    let guard = 0;
    while (g.carId !== car && guard++ < 600) await new Promise((r) => setTimeout(r, 100));
    g.stop();
    this.mode = 'garage';
    this.g = g;
    g.car.door?.close?.();
    return { car: g.carId };
  }

  // Skips the intro sweep and the countdown (sim only, nothing rendered).
  toRacing() {
    const r = this.race;
    let guard = 0;
    while (r.phase !== 'racing' && guard++ < 2000) r.update(1 / 60);
    return r.phase;
  }

  racer(id) {
    return id === 'player' ? this.race.player : this.race.racers.find((x) => x.id === id);
  }

  // Puts a car on the road: `s` metres along the track, `d` from the centre (negative = left),
  // moving at `speed` m/s, `dist` metres along the course (for the race order and the finish).
  place(id, { s, d = 0, speed = 30, dist = null }) {
    const r = this.race;
    const x = this.racer(id);
    const v = x.vehicle;
    const s0 = r.track.wrapS(s);
    v.reset(s0, d);
    v.vel.set(Math.cos(v.heading) * speed, -Math.sin(v.heading) * speed);
    v.forward = speed;
    v.locate();
    if (v.prevPose) {
      const p = v.prevPose;
      p.x = v.pos.x;
      p.y = v.pos.y;
      p.z = v.pos.z;
      p.heading = v.heading;
      p.pitch = 0;
      p.forward = speed;
      p.vx = v.vel.x;
      p.vz = v.vel.y;
      p.yawRate = 0;
    }
    x.lastS = v.proj?.s ?? s0;
    if (dist != null) {
      x.dist = dist;
      x.progress = dist;
      x.lapsDone = Math.floor(dist / r.track.length);
    }
    if (x.ai && !(x.ai instanceof Director)) x.ai.reset();
    x.visual.update(v, 0, r.time);
    return { x: v.pos.x, z: v.pos.z, heading: v.heading };
  }

  // A scripted driver for a car (the player included): see Director.
  direct(id, opts) {
    const x = this.racer(id);
    x.ai = new Director(x.vehicle, this.race.track, opts);
    return true;
  }

  // The game's own AI for a car, with a fixed random stream; `tweak` sets driver fields.
  aiDrive(id, { skill = 0.99, seed = 3, tweak = {} } = {}) {
    const r = this.race;
    const x = this.racer(id);
    if (id === 'player') r.autopilot(skill);
    if (x.ai) {
      x.ai.rand = mulberry32(seed);
      x.ai.reset();
      Object.assign(x.ai, tweak);
    }
  }

  // Wraps a car's driver: `fn(input, racer, t)` edits the inputs after the driver decides.
  wrapDriver(id, fn) {
    const x = this.racer(id);
    const ai = x.ai;
    const inner = ai.update.bind(ai);
    const cap = this;
    ai.update = (h, ctx) => {
      const input = inner(h, ctx);
      fn(input, x, cap.t, ctx);
      return input;
    };
  }

  // Removes a rival from the scene (out of the race, hidden).
  bench(id) {
    const x = this.racer(id);
    x.out = true;
    x.visual.root.visible = false;
    // Its wheels are instanced apart from the body (raceCars.js syncWheels follows the root):
    // send the root far away or they stay on the grid.
    x.visual.root.position.set(1e5, -1e4, 1e5);
    x.visual.root.updateMatrixWorld(true);
    x.vehicle.pos.set(1e5, -1e4, 1e5);
  }

  // Fixed-step simulation, nothing rendered. dt 1/60 (or 1/120 for the 120 fps clip).
  step(dt, n = 1) {
    if (this.mode === 'garage') {
      const g = this.g;
      for (let i = 0; i < n; i++) {
        g.showroom.turntable.rotation.y += (this.spin ?? 0.5) * dt;
        g.showroom.update(dt);
        g.car.update(dt);
        g.paint.update(dt);
      }
      return;
    }
    const r = this.race;
    for (let i = 0; i < n; i++) r.update(dt);
  }

  // ---- Output formats ----
  // Viewport: the page is 540 CSS px wide at DPR 2 (1080 px). `h` CSS px tall.
  setFormat(name, h) {
    if (this.mode === 'garage') {
      const g = this.g;
      const canvas = g.renderer.domElement;
      canvas.style.width = '540px';
      canvas.style.height = `${h}px`;
      Object.defineProperty(window, 'innerWidth', { configurable: true, get: () => 540 });
      Object.defineProperty(window, 'innerHeight', { configurable: true, get: () => h });
      g.resize();
      this.current = this.formats[name] ??= { name, h, rig: {} };
      return this.current;
    }
    const r = this.race;
    const canvas = r.renderer.domElement;
    canvas.style.width = '540px';
    canvas.style.height = `${h}px`;
    canvas.style.right = 'auto';
    canvas.style.bottom = 'auto';
    let f = this.formats[name];
    if (!f) {
      f = this.formats[name] = { name, h, bloom: name === this.firstFormat ? r.bloom : null, rig: {} };
      this.firstFormat ??= name;
      if (!f.bloom) {
        f.bloom = new MobileBloom(r.renderer);
        f.bloom.setLevel(r.bloom.level);
        f.bloom.setFxaa(r.bloom.fxaa);
        f.bloom.setParams({ threshold: r.bloom.threshold, strength: r.bloom.strength });
      }
    }
    r.renderer.setSize(540, h, false);
    r.camera.aspect = 540 / h;
    r.camera.updateProjectionMatrix();
    r.bloom = f.bloom;
    f.bloom.resize();
    this.current = f;
    return f;
  }

  // Renders the current state through the current format's camera rig.
  render(rig) {
    if (this.mode === 'garage') {
      const g = this.g;
      const cam = g.camera;
      if (rig) {
        cam.position.set(...rig.pos);
        cam.lookAt(...rig.look);
        cam.fov = rig.fov;
      }
      cam.updateProjectionMatrix();
      g.renderer.render(g.scene, cam);
      return;
    }
    const r = this.race;
    const f = this.current;
    const cam = r.camera;
    if (rig) this.applyRig(f, rig);
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld(true);
    const ph = f.h * r.renderer.getPixelRatio() * (r.bloom.scale ?? 1);
    r.smoke.setViewport(ph, cam.fov);
    r.sparks.setViewport(ph, cam.fov);
    r.waterfall?.userData.setViewport(ph, cam.fov);
    r.culling.update(cam);
    // The speed lines hang off the race camera: only on the chase-style rigs (lines: true).
    const lines = r.speedLines.mesh ?? r.speedLines.lines?.mesh;
    const had = lines?.visible;
    if (lines && !rig?.lines) lines.visible = false;
    r.bloom.render(r.scene, cam);
    if (lines) lines.visible = had;
  }

  // Camera rigs. All positions in the frame of a car (x ahead, y up, z right) or of the road.
  //   { kind: 'follow', car, at: [ahead, up, side], look: [ahead, up, side], fov, yawRate, posRate, roll }
  //   { kind: 'world', pos: [x, y, z], car, look: [ahead, up, side], fov }     (fixed camera, pans)
  //   { kind: 'orbit', car, radius, up, angle (rad, 0 = behind), look, fov }
  //   { kind: 'road', s, d, up, car, look, fov }   (a point by the road at track s, d)
  //   shake: amplitude (m) of a handheld shake this frame
  applyRig(f, rig) {
    if (this.mode === 'garage') return;
    const r = this.race;
    const cam = r.camera;
    const x = this.racer(rig.car ?? 'player');
    const root = x.visual.root;
    const p = root.position;
    const v = x.vehicle;
    const st = (f.rig[rig.key ?? 'main'] ??= { yaw: v.heading, pos: null, look: null, y: p.y, fov: rig.fov ?? 60 });
    const dt = this.frameDt ?? 1 / 60;
    if (rig.reset) {
      st.yaw = v.heading;
      st.pos = null;
      st.look = null;
      st.y = p.y;
    }
    st.yaw += wrapAngle(v.heading - st.yaw) * (rig.yawRate === Infinity ? 1 : expK(dt, rig.yawRate ?? 6));
    st.y += (p.y - st.y) * expK(dt, rig.yRate ?? 8);
    const yaw = rig.yaw ?? st.yaw;
    const fx = Math.cos(yaw);
    const fz = -Math.sin(yaw);
    // car frame: ahead along (fx, fz), side to the right (-fz, fx)
    const carPoint = (a, u, s, out) => out.set(p.x + fx * a - fz * s, st.y + u, p.z + fz * a + fx * s);
    const pos = (this._pos ??= new THREE.Vector3());
    const look = (this._look ??= new THREE.Vector3());
    const la = rig.look ?? [0, 0.7, 0];
    carPoint(la[0], la[1], la[2], look);
    // Look at another car (or blend toward it: lookMix 0..1), in that car's own frame.
    if (rig.lookCar) {
      const o = this.racer(rig.lookCar);
      const op = o.visual.root.position;
      const oh = o.vehicle.heading;
      const lo = rig.lookCarAt ?? [0, 0.7, 0];
      const ox = op.x + Math.cos(oh) * lo[0] + Math.sin(oh) * lo[2];
      const oz = op.z - Math.sin(oh) * lo[0] + Math.cos(oh) * lo[2];
      const m = rig.lookMix ?? 1;
      look.set(look.x + (ox - look.x) * m, look.y + (op.y + lo[1] - look.y) * m, look.z + (oz - look.z) * m);
    }
    if (rig.kind === 'follow') {
      carPoint(rig.at[0], rig.at[1], rig.at[2], pos);
    } else if (rig.kind === 'orbit') {
      const a = rig.angle;
      const rad = rig.radius;
      // angle 0 = behind the car, +pi/2 = on its right
      carPoint(-Math.cos(a) * rad, rig.up, Math.sin(a) * rad, pos);
    } else if (rig.kind === 'world') {
      pos.set(...rig.pos);
    } else if (rig.kind === 'road') {
      const fr = r.track.routeFrame(rig.s, {});
      const y = r.track.routeHeight(rig.s, rig.d);
      pos.set(fr.x + fr.rx * rig.d, y + rig.up, fr.z + fr.rz * rig.d);
      if (rig.lookWorld) look.set(...rig.lookWorld);
    }
    if (rig.posRate && st.pos) {
      const k = expK(dt, rig.posRate);
      pos.set(st.pos.x + (pos.x - st.pos.x) * k, st.pos.y + (pos.y - st.pos.y) * k, st.pos.z + (pos.z - st.pos.z) * k);
    }
    if (rig.lookRate && st.look) {
      const k = expK(dt, rig.lookRate);
      look.set(st.look.x + (look.x - st.look.x) * k, st.look.y + (look.y - st.look.y) * k, st.look.z + (look.z - st.look.z) * k);
    }
    (st.pos ??= new THREE.Vector3()).copy(pos);
    (st.look ??= new THREE.Vector3()).copy(look);
    // Keep the lens above the road surface and the terrain.
    if (rig.minUp != null) {
      const ground = r.scenery?.terrain?.sample ? r.scenery.terrain.sample(pos.x, pos.z).h : -1e9;
      pos.y = Math.max(pos.y, ground + rig.minUp);
    }
    if (rig.shake) {
      const t = this.t;
      const a = rig.shake;
      const n = (k) => Math.sin(t * 37.1 + k) * 0.5 + Math.sin(t * 61.7 + k * 2.3) * 0.3 + Math.sin(t * 23.3 + k * 4.1) * 0.2;
      pos.x += n(1) * a;
      pos.y += n(2) * a * 0.7;
      pos.z += n(3) * a;
      look.x += n(4) * a * 0.5;
      look.y += n(5) * a * 0.5;
    }
    cam.position.copy(pos);
    cam.up.set(0, 1, 0);
    cam.lookAt(look);
    if (rig.roll) cam.rotateZ(rig.roll);
    cam.fov = rig.fov ?? 60;
  }

  // State the node side and the shot scripts read.
  info(ids = null) {
    if (this.mode === 'garage') return { t: +this.t.toFixed(3), cars: [], spin: +this.g.showroom.turntable.rotation.y.toFixed(3) };
    const r = this.race;
    const list = ids ? ids.map((id) => this.racer(id)) : r.racers;
    return {
      t: +this.t.toFixed(3),
      phase: r.phase,
      cars: list.map((x) => ({
        id: x.id,
        s: +x.vehicle.proj.s.toFixed(1),
        d: +x.vehicle.proj.d.toFixed(2),
        v: +x.vehicle.forward.toFixed(1),
        dist: +x.dist.toFixed(1),
        air: x.vehicle.airborne,
        drift: x.vehicle.drifting,
        tier: x.vehicle.tier,
        y: +x.vehicle.pos.y.toFixed(2),
        out: !!x.out,
        fin: !!x.finished,
      })),
      result: r.result ? { position: r.result.position } : null,
    };
  }

  // Closest centre-to-centre gap between any two visible cars (overlap check).
  minGap() {
    if (this.mode === 'garage') return { gap: 0, pair: null };
    const r = this.race;
    let best = Infinity;
    let pair = null;
    const list = r.racers.filter((x) => !x.out);
    for (let i = 0; i < list.length; i++)
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i].vehicle.pos;
        const b = list[j].vehicle.pos;
        const g = Math.hypot(a.x - b.x, a.z - b.z);
        if (g < best) [best, pair] = [g, [list[i].id, list[j].id]];
      }
    return { gap: +best.toFixed(2), pair };
  }

  beginLog() {
    audioLog.length = 0;
    frameNo = 0;
  }

  markFrame(n) {
    frameNo = n;
  }

  endLog() {
    frameNo = -1;
    return audioLog.slice();
  }
}

export function install() {
  const cap = new Capture();
  cap.t = 0;
  window.__ad = cap;
  // Nothing but the 3D canvas on screen.
  const css = document.createElement('style');
  css.textContent = 'body > *:not(#scene) { display: none !important; } #scene { background: #000 !important; }';
  document.head.append(css);
  return true;
}
