import * as THREE from 'three';

// Race camera with three views (settings.cameraView, cycled from the HUD camera button only):
//   chase    Dynamic Chase Cam: a damped follow behind the car that lags a little in turns and
//            widens with speed
//   close    Close Follow Cam: the same follow, lower and tighter on the bumper
//   hood     Hood / Bumper View (as in versionCode 68): locked to the car's heading and pitch
//            just above the bonnet, looking down the road (on the front bumper for a model
//            whose bonnet can't be found); the player's own bonnet in the bottom of the view
// The view never changes by itself: only setView() (the camera button) picks one. Every view
// kicks the FOV on nitro and shakes on impacts. Also drives the pre-race fly-in (which ends
// on the chosen view) and the post-finish orbit.
//
// Free look (race/freeLook.js), Chase and Close only: a finger dragged on empty screen orbits
// the camera round the car without touching the car's input; let go and the view eases back
// behind the car in FREE_LOOK.returnTime seconds. In the hood view a drag does nothing.
//
// Obstacles: in the follow views the camera is kept on the road side of the barriers. When a
// wall, a cliff or a fence would come between the camera and the car, the camera slides in
// along its line to the car (quickly) and back out once the way is clear (slowly).

import { CAMERA_VIEWS } from '../data/controls.js';

const BASE_FOV = 64;
// Follow views: distance and height grow with speed (per m/s, up to 70 m/s); `follow` is the
// yaw catch-up rate, `look` how far ahead of the car it aims and at what height.
const FOLLOW = {
  chase: { dist: 6.4, distK: 0.022, height: 2.25, heightK: 0.006, follow: 5.5, ahead: 5, lookY: 1.05, fov: 0 },
  close: { dist: 4.5, distK: 0.012, height: 1.55, heightK: 0.004, follow: 7.5, ahead: 6, lookY: 0.95, fov: 2 },
};
// How the follow yaw trails the car: the travel direction (velocity) takes over from the nose
// between `travelFrom` and `travelTo` m/s forward, by `travel` of the gap (`drift` while
// sliding), and never more than `maxOffset` radians off the nose.
// The follow yaw never turns faster than `maxRate` rad/s (a spinning car does not whip it).
export const FOLLOW_YAW = { travelFrom: 3, travelTo: 12, travel: 0.5, drift: 0.65, driftRate: 3, maxOffset: 0.6, maxRate: 3.5 };
// Hood view (versionCode 68): `back` metres behind the nose and `lift` above the highest point
// of the bonnet from there forward, aimed `ahead` metres down the road with a wider base FOV for
// the sense of speed. Without a bonnet height it rides on the bumper, `bumper` of the roof line up.
export const HOOD_SPAN = 1.4; // metres of bonnet Race measures, back from the nose
export const HOOD = { back: HOOD_SPAN, lift: 0.3, bumper: 0.55, ahead: 30, drop: 0.6, fov: 8, shake: 0.35 };
// Free look: radians per pixel of drag, the orbit limits (any way round, a little tilt), and
// the time it takes to ease back once released.
export const FREE_LOOK = { yawPerPx: 0.009, pitchPerPx: 0.006, orbitPitch: [-0.25, 0.5], returnTime: 1.2 };
// Obstacle avoidance: stay `margin` metres inside the barrier line; slide in at `pullIn`/s and
// back out at `easeOut`/s; never closer than `minReach` of the full distance. Only the
// horizontal range shrinks: the camera keeps its height, so close in it looks down over the
// roof rather than into the bodywork.
export const OCCLUSION = { margin: 0.6, pullIn: 10, easeOut: 2.2, minReach: 0.1, samples: 4, refine: 4 };

// Frame-rate independent easing (v76): the share of the way to a target covered in `dt` seconds
// at `rate` per second, the same whatever the frame time.
export const expK = (dt, rate) => 1 - Math.exp(-rate * Math.max(0, dt));

// Follows a target that moves during the frame (v76). The old follow eased the camera by
// min(1, dt * rate) of the way to where the car is now; that trails a moving car by a distance
// that depends on the frame time (at 50 m/s about 3.3 m at 60 FPS, 2.5 m at 30 FPS), so every
// uneven frame moved the car on screen. This is the exact answer of a first-order lag to a
// target moving in a straight line through the frame: the same trail at any frame rate.
export function lagFollow(out, prevTarget, target, rate, dt) {
  if (!(dt > 0)) return out;
  const a = Math.exp(-rate * dt);
  const err = (prevTarget - out) * a + ((target - prevTarget) * (1 - a)) / (rate * dt);
  return target - err;
}
// The follow views' lag rate. 15/s keeps the distance the camera trailed the car by at 60 FPS
// before (rate 12, Euler steps): the look is unchanged on a 60 Hz phone.
export const FOLLOW_LAG = 15;

const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const wrapAngle = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const smooth01 = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

export class ChaseCamera {
  constructor(camera) {
    this.camera = camera;
    this.yaw = 0;
    this.pos = new THREE.Vector3();
    this.look = new THREE.Vector3();
    this.fov = BASE_FOV;
    this.shake = 0;
    this.mode = 'chase';
    this.view = 'chase';
    // Player car bounds in its own frame (x forward, y up); Race sets it from the model.
    this.size = { nose: 2.2, roof: 1.3, bonnet: null };
    this.t = 0;
    this.track = null; // for keeping the camera off the barriers (setTrack)
    this.reach = 1; // fraction of the follow distance the camera is out at (obstacles)
    this.driftK = 0; // eased 0..1 while the car slides
    this.camSpeed = 0; // eased road speed for the follow distance (a crash does not yank it)
    // Free-look offsets: yaw (+ = look right) and pitch (+ = from higher up / look up).
    this.free = { yaw: 0, pitch: 0, held: false, fromYaw: 0, fromPitch: 0, t: 0 };
    this._v = new THREE.Vector3();
    this._l = new THREE.Vector3();
    this._p = new THREE.Vector3();
    this._l2 = new THREE.Vector3();
    this._proj = { i: -1 };
    // Follow views (v76): the eased camera point and the targets of the frame before.
    this.follow = { x: 0, y: 0, z: 0, tx: 0, ty: 0, tz: 0, camY: 0, primed: false };
    this._worldUp = new THREE.Vector3(0, 1, 0);
  }

  // The view only ever changes here (the camera button / Settings). A view change is the
  // player's own action, so it cuts straight to the new view.
  setView(view, car) {
    this.view = CAMERA_VIEWS.includes(view) ? view : 'chase';
    this.resetFreeLook();
    if (car && this.mode === 'chase') this.snap(car);
  }

  setTrack(track) {
    this.track = track;
    this._proj.i = -1;
  }

  // Nose (front-most x), roof (top y) and bonnet height (top y over the front HOOD_SPAN, or
  // null) of the player's car, in metres from its origin.
  setCarSize(nose, roof, bonnet = null) {
    if (nose > 0.5) this.size.nose = nose;
    if (roof > 0.5) this.size.roof = roof;
    this.size.bonnet = bonnet > 0.2 && bonnet < this.size.roof ? bonnet : null;
  }

  snap(car) {
    this.yaw = car.heading;
    this.driftK = car.drifting ? 1 : 0;
    this.camSpeed = Math.min(car.speed, 70);
    this.reach = this.clearReach(car, this.idealFor(car, this.pos, this.look));
    this.applyReach(car, this.pos, this.reach);
    this.camY = this.pos.y;
    this.camera.position.copy(this.pos);
    const f = this.follow;
    f.x = f.tx = this.pos.x;
    f.y = f.ty = this.pos.y;
    f.z = f.tz = this.pos.z;
    f.camY = this.pos.y;
    f.primed = true;
    this.camera.up.copy(this._worldUp);
    this.camera.lookAt(this.look);
  }

  bump(amount) {
    this.shake = Math.min(1, this.shake + amount);
  }

  // ---- Free look (race/freeLook.js) ----
  // A drag of (dx, dy) pixels round the car (Chase and Close). Never touches the car: only the
  // view offsets move. In the hood view it does nothing: it looks straight ahead.
  freeLookDrag(dx, dy) {
    if (this.view === 'hood') return;
    const f = this.free;
    f.held = true;
    const [p0, p1] = FREE_LOOK.orbitPitch;
    f.yaw = clamp(f.yaw + dx * FREE_LOOK.yawPerPx, -Math.PI, Math.PI);
    f.pitch = clamp(f.pitch + dy * FREE_LOOK.pitchPerPx, p0, p1);
  }

  // The finger lifted: ease back behind the car from where it is.
  freeLookRelease() {
    const f = this.free;
    if (!f.held) return;
    f.held = false;
    f.fromYaw = f.yaw;
    f.fromPitch = f.pitch;
    f.t = 0;
  }

  resetFreeLook() {
    const f = this.free;
    f.yaw = f.pitch = f.fromYaw = f.fromPitch = 0;
    f.held = false;
    f.t = 0;
  }

  get freeLooking() {
    return this.free.held || this.free.yaw !== 0 || this.free.pitch !== 0;
  }

  updateFreeLook(dt) {
    const f = this.free;
    if (f.held || (f.yaw === 0 && f.pitch === 0)) return;
    f.t += dt;
    const k = f.t >= FREE_LOOK.returnTime ? 1 : ease(f.t / FREE_LOOK.returnTime);
    f.yaw = k >= 1 ? 0 : f.fromYaw * (1 - k);
    f.pitch = k >= 1 ? 0 : f.fromPitch * (1 - k);
  }

  // ---- Poses ----
  // The follow pose for the current yaw (plus the free-look orbit). Returns the point the
  // camera looks at the car from (its roof line), for the obstacle check.
  idealFor(car, pos, look, view = this.view) {
    if (view === 'hood') {
      this.hoodFor(car, pos, look);
      return null;
    }
    const F = FOLLOW[view] ?? FOLLOW.chase;
    const speed = this.camSpeed;
    const dist = F.dist + speed * F.distK;
    const height = F.height + speed * F.heightK;
    const orbit = this.free.yaw;
    const yaw = this.yaw - orbit;
    // Free-look tilt swings the camera up or down round the car at the same range.
    const range = Math.hypot(dist, height - F.lookY);
    const elev = Math.atan2(height - F.lookY, dist) + this.free.pitch;
    const e = clamp(elev, -0.05, 1.2);
    const fx = Math.cos(yaw);
    const fz = -Math.sin(yaw);
    const flat = Math.cos(e) * range;
    pos.set(car.pos.x - fx * flat, car.pos.y + F.lookY + Math.sin(e) * range, car.pos.z - fz * flat);
    // Looking round, the aim moves from down the road onto the car itself.
    const ahead = F.ahead * (1 - smooth01(0, 0.7, Math.abs(orbit)));
    look.set(car.pos.x + fx * ahead, car.pos.y + F.lookY, car.pos.z + fz * ahead);
    return this._l2.set(car.pos.x, car.pos.y + F.lookY, car.pos.z);
  }

  // On the nose (versionCode 68), following heading and pitch rigidly (no roll, so the horizon
  // stays level).
  hoodFor(car, pos, look) {
    const cp = Math.cos(car.pitch);
    const sp = Math.sin(car.pitch);
    const fx = Math.cos(car.heading) * cp;
    const fz = -Math.sin(car.heading) * cp;
    const { nose, roof, bonnet } = this.size;
    const x = bonnet === null ? nose + 0.05 : nose - HOOD.back;
    const y = bonnet === null ? roof * HOOD.bumper : bonnet + HOOD.lift;
    // Car-frame (x forward, y up) -> world, pitching about the car's right axis.
    pos.set(car.pos.x + fx * x - Math.cos(car.heading) * sp * y, car.pos.y + sp * x + cp * y, car.pos.z + fz * x + Math.sin(car.heading) * sp * y);
    const a = HOOD.ahead;
    look.set(pos.x + fx * a, pos.y + sp * a - HOOD.drop, pos.z + fz * a);
  }

  // ---- Obstacles ----
  // How far out (0..1 of the line from the car to `pos`) the camera can sit without a barrier
  // between them: the road's barriers stand at track.fenceOffset either side of the centre
  // line, so points past that (less a margin) are behind the wall, the cliff or the fence.
  clearReach(car, from) {
    const track = this.track;
    if (!track || !from) return 1;
    const lim = track.fenceOffset - OCCLUSION.margin;
    const pr = this._proj;
    // A car already off the road (trails, run-off zones) has nothing to measure against.
    if (Math.abs(car.proj?.d ?? 0) > lim || car.zone || car.proj?.trail) return 1;
    const p = this._p;
    const out = (k) => {
      p.lerpVectors(from, this.pos, k);
      track.project(p.x, p.z, pr.i ?? -1, pr);
      return Math.abs(pr.d) > lim;
    };
    let lo = 0;
    let hi = -1;
    for (let i = 1; i <= OCCLUSION.samples; i++) {
      const k = i / OCCLUSION.samples;
      if (out(k)) {
        hi = k;
        break;
      }
      lo = k;
    }
    if (hi < 0) return 1;
    for (let i = 0; i < OCCLUSION.refine; i++) {
      const mid = (lo + hi) / 2;
      if (out(mid)) hi = mid;
      else lo = mid;
    }
    return Math.max(OCCLUSION.minReach, lo);
  }

  // Pulls `pos` in toward the car to `reach` of its horizontal range (height kept).
  applyReach(car, pos, reach) {
    if (reach >= 1 || this.view === 'hood') return;
    pos.x = car.pos.x + (pos.x - car.pos.x) * reach;
    pos.z = car.pos.z + (pos.z - car.pos.z) * reach;
  }

  intro(car, duration = 3) {
    this.mode = 'intro';
    this.t = 0;
    this.duration = duration;
    this.car = car;
    this.yaw = car.heading;
    this.resetFreeLook();
  }

  orbit(car) {
    this.mode = 'orbit';
    this.t = 0;
    this.car = car;
    this.resetFreeLook();
  }

  update(dt, car, { boostTier = 0 } = {}) {
    const cam = this.camera;
    this.updateFreeLook(dt);
    // Range and height follow the speed smoothly, so a hit that kills the speed does not pull
    // the camera in with a jolt.
    this.camSpeed += (Math.min(car.speed, 70) - this.camSpeed) * expK(dt, 2.5);
    cam.up.copy(this._worldUp);
    if (this.mode === 'intro') {
      // Sweep from a high aerial over the grid down to the chosen view, landing exactly on it
      // so the race starts without a cut.
      this.t = Math.min(1, this.t + dt / this.duration);
      const k = ease(this.t);
      this.yaw = car.heading;
      this.idealFor(car, this.pos, this.look);
      const a = car.heading + Math.PI * 0.85 * (1 - k);
      const r = 6.8 + 26 * (1 - k);
      const sweep = this._v.set(car.pos.x - Math.cos(a) * r, car.pos.y + 2.3 + 18 * (1 - k), car.pos.z + Math.sin(a) * r);
      const land = k * k * k;
      cam.position.copy(sweep).lerp(this.pos, land);
      cam.lookAt(this._l.copy(car.pos).lerp(this.look, k));
      this.camY = cam.position.y;
      this.fov = BASE_FOV;
      if (this.t >= 1) {
        this.mode = 'chase';
        this.snap(car);
      }
      this.follow.primed = false;
    } else if (this.mode === 'orbit') {
      this.t += dt;
      const a = car.heading + Math.PI * 0.6 + this.t * 0.35;
      const r = 8.5;
      cam.position.set(car.pos.x + Math.cos(a) * r, car.pos.y + 2.6, car.pos.z - Math.sin(a) * r);
      cam.lookAt(this._l.set(car.pos.x, car.pos.y + 0.8, car.pos.z));
      this.fov += (54 - this.fov) * Math.min(1, dt * 2);
    } else if (this.view === 'hood') {
      this.yaw = car.heading;
      this.hoodFor(car, this.pos, this.look);
      cam.position.copy(this.pos);
      this.camY = this.pos.y;
      const speedK = Math.min(1, car.speed / 70);
      const targetFov = BASE_FOV + HOOD.fov + speedK * 12 + (boostTier === 2 ? 16 : boostTier === 1 ? 7 : 0);
      this.fov += (targetFov - this.fov) * expK(dt, targetFov > this.fov ? 6 : 2.5);
      this.applyShake(cam, boostTier, HOOD.shake, dt);
      cam.lookAt(this.look);
      this.follow.primed = false;
    } else {
      const F = FOLLOW[this.view] ?? FOLLOW.chase;
      const turn = wrapAngle(this.followYaw(car, dt) - this.yaw) * expK(dt, F.follow);
      this.yaw += clamp(turn, -FOLLOW_YAW.maxRate * dt, FOLLOW_YAW.maxRate * dt);
      const from = this.idealFor(car, this.pos, this.look);
      // Obstacles: slide in fast, back out slowly, so a wall never pops the view.
      const reach = this.clearReach(car, from);
      this.reach += (reach - this.reach) * expK(dt, reach < this.reach ? OCCLUSION.pullIn : OCCLUSION.easeOut);
      this.applyReach(car, this.pos, this.reach);
      // The camera trails its ideal point by the same distance at any frame rate (lagFollow).
      const f = this.follow;
      if (!f.primed) {
        f.x = f.tx = cam.position.x;
        f.z = f.tz = cam.position.z;
        f.y = f.ty = this.camY ?? this.pos.y;
        f.camY = cam.position.y;
        f.primed = true;
      }
      // Smooth vertical so jumps feel weighty rather than glued...
      f.y = lagFollow(f.y, f.ty, this.pos.y, car.airborne ? 3 : 8, dt);
      f.ty = this.pos.y;
      // ...but never so far behind that a big jump leaves the camera under the car.
      const floor = car.pos.y + Math.min(F.height * 0.6, (this.pos.y - car.pos.y) * 0.9);
      const prevCamY = this.camY ?? f.y;
      f.y = Math.max(f.y, floor);
      this.camY = f.y;
      f.camY = Math.max(lagFollow(f.camY, prevCamY, this.camY, FOLLOW_LAG, dt), floor);
      f.x = lagFollow(f.x, f.tx, this.pos.x, FOLLOW_LAG, dt);
      f.z = lagFollow(f.z, f.tz, this.pos.z, FOLLOW_LAG, dt);
      f.tx = this.pos.x;
      f.tz = this.pos.z;
      cam.position.set(f.x, f.camY, f.z);
      if (!this.freeLooking) this.look.y = this.look.y * 0.6 + (this.camY - 1.2) * 0.4;
      const speedK = Math.min(1, car.speed / 70);
      const targetFov = BASE_FOV + F.fov + speedK * 10 + (boostTier === 2 ? 18 : boostTier === 1 ? 8 : 0);
      this.fov += (targetFov - this.fov) * expK(dt, targetFov > this.fov ? 6 : 2.5);
      this.applyShake(cam, boostTier, 1, dt);
      cam.lookAt(this.look);
    }
    if (Math.abs(cam.fov - this.fov) > 0.01) {
      cam.fov = this.fov;
      cam.updateProjectionMatrix();
    }
  }

  // The yaw the follow views trail toward: the nose at low speed and in reverse, blending
  // smoothly into the direction of travel as the car gets going (more of it in a slide, so a
  // drift shows the car sideways), never more than FOLLOW_YAW.maxOffset off the nose. Every
  // weight is continuous, so no threshold makes the camera jump.
  followYaw(car, dt) {
    const Y = FOLLOW_YAW;
    this.driftK += ((car.drifting ? 1 : 0) - this.driftK) * expK(dt, Y.driftRate);
    const forward = car.forward ?? car.speed;
    const w = smooth01(Y.travelFrom, Y.travelTo, forward);
    if (w <= 0) return car.heading;
    const travel = Math.atan2(-car.vel.y, car.vel.x);
    const gap = wrapAngle(travel - car.heading);
    const share = Y.travel + (Y.drift - Y.travel) * this.driftK;
    return car.heading + clamp(gap * share * w, -Y.maxOffset, Y.maxOffset);
  }

  // Impact shake and the nitro tier-2 rumble (v76): smooth noise (a few sines in time) instead
  // of a new random offset every frame, which read as frame-rate-dependent jitter. Same size.
  applyShake(cam, boostTier, scale, dt) {
    this.shakeT = (this.shakeT ?? 0) + dt;
    const t = this.shakeT;
    if (this.shake > 0.001) {
      const s = this.shake * 0.35 * scale;
      cam.position.x += (Math.sin(t * 47.3) * 0.3 + Math.sin(t * 31.1 + 1.7) * 0.2) * s;
      cam.position.y += (Math.sin(t * 41.9 + 0.6) * 0.3 + Math.sin(t * 27.7 + 2.9) * 0.2) * s;
      this.shake *= Math.pow(0.02, dt);
    }
    if (boostTier === 2) {
      cam.position.x += (Math.sin(t * 38.3 + 0.4) * 0.3 + Math.sin(t * 23.9 + 2.2) * 0.2) * 0.05 * scale;
      cam.position.y += (Math.sin(t * 33.7 + 1.1) * 0.3 + Math.sin(t * 19.3 + 0.3) * 0.2) * 0.05 * scale;
    }
  }
}
