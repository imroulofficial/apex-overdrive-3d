import * as THREE from 'three';
import { surfaceMix, blendSurface, dominantSurface, trailMix, deckMix, roadsideMix, ICE, LOOSE, WET_SLICK, SURFACE_IDS } from './surface.js';
import { DEFAULT_PHYSICS, TYRES, physicsFor } from '../data/carPhysics.js';
import { proximityFactor, PROXIMITY } from './modes/rules.js';
import { TRAIL, Trail } from './trails.js';
import { wetGrip, PUDDLE } from '../data/weather.js';

// Arcade vehicle model. Velocity lives in world space; each step it is split into forward and
// lateral parts relative to the heading. Grip bleeds off the lateral part (fast when gripping,
// slowly while drifting), and speed is preserved through the turn so cornering feels fluid
// rather than draggy. Vertical motion follows the road until it falls away faster than
// gravity (ramp lips), at which point the car flies ballistically until it lands. Grip, top
// speed and rolling drag follow the surface under the car (asphalt, gravel, grass).

export const GRAVITY = 24;
export const NITRO = {
  max: 100,
  blueCost: 25, // Blue Nitro fires from a quarter-full bar (blueprint §Nitro)
  pulseExtra: 25,
  sweetMin: 0.16, // seconds after the first tap
  sweetMax: 0.42,
  blueAccel: 12,
  pulseAccel: 24,
  blueTop: 1.18,
  pulseTop: 1.36,
  blueTime: 1.9,
  pulseTime: 2.3,
};

// Perfect Exit (blueprint §2.3): let go of a drift at a corner's apex for a speed burst.
export const PERFECT = {
  minDrift: 0.6, // seconds of drifting before an exit can be perfect
  kick: 7, // m/s added along the heading at once
  time: 1.2, // seconds of extra pull afterwards
  accel: 10,
  top: 1.1,
  nitro: 8,
};

// Real elements on the arcade core (versionCode 80, data/carPhysics.js). None of them changes
// what the garage stats give on clean dry asphalt at full throttle or full brake:
//   AERO    air drag 0.5 rho CdA v^2 / mass. The engine curve already ends at the car's top
//           speed, so with the throttle open the engine covers the drag exactly; lift off and
//           the air slows the car with the square of its speed (a light, draggy Tempesta
//           most). The two aero cars gain grip and steering bite with the square of their
//           speed (`downforce` at 250 km/h).
//   WEIGHT  load transfer from the car's own acceleration, its centre of gravity and its
//           wheelbase / track: braking moves weight onto the nose (sharper turn-in, a lighter
//           tail), accelerating squats it onto the rear, cornering rolls it outward (a little
//           less grip the harder it leans). The body shows the same numbers (raceCars.js).
//   TYRES   loose surfaces cost each tyre type more or less grip (surface.js blendSurface),
//           water on the road more or less (TYRES.wet), braking on a loose surface less bite.
// Mass itself is in the car-to-car contact (contact.js): momentum, not equal shares.
export const AERO = { rho: 1.2, ref: 69.4, maxDownforce: 1.35 }; // ref: 250 km/h in m/s
export const WEIGHT = {
  brakeRef: 28, // m/s^2 of full braking = a pitch load of 1 on the reference car
  latRef: 60, // m/s^2 of cornering = a roll load of 1 on the reference car
  pitchRef: 0.5 / 2.7, // cg / wheelbase of the reference car
  rollRef: 0.5 / 1.6, // cg / track of the reference car
  rate: 7, // 1/s: how fast the load (and the body) follows (suspension)
  turnIn: 0.12, // steering bite per unit of nose load (braking)
  squat: 0.05, // steering lost per unit of tail load (accelerating)
  tail: 0.06, // lateral grip lost per unit of nose load (the tail goes light)
  roll: 0.05, // lateral grip lost per unit of roll load, squared
};
export const ROLLING = { coast: 1.45, rolling: 0.3 }; // engine braking + tyre rolling, m/s^2

// Car stats (0-100, the four garage bars) -> physics. Lateral grip follows handling.
// `feel` (data/cars.js) gives each car its character on top of the numbers:
//   weight  heavier: slower turn-in and launch, but it carries speed (less rolling drag off
//           the asphalt)
//   power   torque curve exponent in the throttle falloff (1 - (v/top)^power): low pulls hard
//           off the line and fades early, high keeps pulling right up to top speed
//   drift   how readily the tail slides and how loose it stays mid-drift
// The default feel (1, 2, 1) reproduces the Phase 2-12 tuning exactly.
export const DEFAULT_FEEL = { weight: 1, power: 2, drift: 1 };
export function statsToParams({ speed, accel, handling, nitro }, feel = DEFAULT_FEEL) {
  const { weight = 1, power = 2, drift = 1 } = feel ?? DEFAULT_FEEL;
  return {
    topSpeed: 46 + speed * 0.2,
    accel: (11 + accel * 0.06) / Math.sqrt(weight),
    launch: 1.1 + accel * 0.006 + (2 - power) * 0.12,
    power,
    grip: (6 + handling * 0.06) / Math.pow(drift, 0.35),
    steerRate: (1.25 + handling * 0.006) / Math.pow(weight, 0.4),
    yawResponse: 10 / Math.pow(weight, 0.7),
    momentum: 1 / weight,
    driftRate: (1.1 + handling * 0.0065) * Math.pow(drift, 0.3),
    driftGrip: (3.0 + handling * 0.012) / Math.pow(drift, 0.5),
    nitroTime: 0.8 + nitro / 200,
    nitroPower: 0.85 + nitro / 300,
  };
}

// The params for car `car` (data/cars.js) with `stats`: the stats as always, plus its physical
// data (mass, weight, tyres, aero). Every racer, player or rival, is built this way.
export function carParams(stats, car) {
  return withPhysics(statsToParams(stats, car?.feel), car?.id);
}

export function withPhysics(params, carId) {
  const phys = physicsFor(carId);
  params.phys = phys;
  params.tyre = TYRES[phys.tyre] ?? TYRES.touring;
  return params;
}

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
// At a fork the car follows whichever centre line is closer, once it is closer by this much
// (metres), so it does not flicker between two lines that still overlap.
const SWITCH_MARGIN = 0.6;
// Where a zone ends a car caught between the two corridors goes to the one it is inside
// (within this many metres of that road's wall limit) instead of being pushed through a fence.
const HANDOVER = 0.8;
// Grounded, a change in road height bigger than this over one step (metres, plus a share of
// the distance travelled: a ~24 degree grade) is a seam between two surfaces, not a slope:
// the car follows it without picking up vertical speed, so it cannot launch off it. Ramp
// faces are real slopes and always count.
const SEAM = { base: 0.06, grade: 0.45 };
// The trail's dirt ribbon is drawn this far under its driving height (race/setPieces.js).
export const TRAIL_SURFACE = -0.035;
// Wall contact moves the car back by at most this much per step (metres); the rest is taken
// out of its velocity and resolved over the next steps, so a corridor that suddenly narrows
// (a trail fence, a fork zone ending) never teleports it sideways.
const WALL_PUSH = 0.3;

export class Vehicle {
  // skills: the player's car, which can earn Perfect Exits.
  constructor(track, params, { passiveNitro = 1.2, skills = false } = {}) {
    this.track = track;
    this.params = params;
    this.passiveNitro = passiveNitro;
    this.skills = skills;
    this.mix = {}; // surface shares as the effects read them (asphalt, gravel, grass, dirt)
    this.ground = {}; // the same with kerbs, pavement, snow and planks (physics)
    this.surf = {};
    // Weight transfer: pitch > 0 = load on the nose (braking), roll > 0 = turning left (load on
    // the right-hand wheels). About -1..1 on the reference car.
    this.load = { pitch: 0, roll: 0 };
    this.loadScale = { phys: null, pitch: 1, roll: 1 };
    this.pos = new THREE.Vector3();
    this.vel = new THREE.Vector2(); // (x, z)
    // Where the car is on the highway and, on a redwood trail, on the trail. `proj` is the one
    // the car is following (same fields either way; `trail` set on a trail).
    this.mainProj = { trail: null };
    this.trailProj = {};
    this.proj = this.mainProj;
    this.trail = null;
    this.zone = null; // the trail whose fork or merge zone the car is in (both walls of the Y)
    this.events = [];
    // Footprint for car-to-car contact: two discs along the car (`offset` metres either side
    // of the centre, `radius` = half the width). Race.js fits it to the car's model.
    this.collider = { offset: 1.15, radius: 1 };
    // Half length and half width of the body on the ground (Race.js fits them to the model):
    // the fences hold its corners, not just its centre, and cars and props hit its outline.
    this.size = { halfLength: 2.3, halfWidth: 1.0 };
    this.reset(0, 0);
  }

  // Road height `along` metres ahead of the car's centre and `lateral` metres to its right
  // (a point on the car's floor plan, not the road's). The visual suspension (raceCars.js
  // CarVisual) casts its wheel, nose and tail rays with it.
  groundAt(along, lateral = 0) {
    return this.groundUnder(along, lateral, false);
  }

  // The same point on the surface as it is drawn: on the kerb hump through a corner, a few
  // centimetres down on the gravel and grass, just under the trail's dirt (Track
  // surfaceOffset). The visual suspension rests the wheels and body on this.
  visualGroundAt(along, lateral = 0) {
    return this.groundUnder(along, lateral, true);
  }

  groundUnder(along, lateral, visual) {
    const pr = this.proj;
    const fx = Math.cos(this.heading);
    const fz = -Math.sin(this.heading);
    // The car's right in the ground plane (nose +X, right +Z in car space).
    const rx = -fz;
    const rz = fx;
    if (this.overlap) {
      // Fork or merge zone: both roads, blended as the physics does (groundHeight()).
      const mp = this.mainProj;
      const tp = this.trailProj;
      const ms = along * (fx * mp.tx + fz * mp.tz) + lateral * (rx * mp.tx + rz * mp.tz);
      const md = along * (fx * mp.rx + fz * mp.rz) + lateral * (rx * mp.rx + rz * mp.rz);
      const ts = along * (fx * tp.tx + fz * tp.tz) + lateral * (rx * tp.tx + rz * tp.tz);
      const td = along * (fx * tp.rx + fz * tp.rz) + lateral * (rx * tp.rx + rz * tp.rz);
      let hy = this.track.heightAt(mp.s + ms, mp.d + md);
      let ty = tp.trail.surfaceAt(tp.ls + ts, this.track.roadY(mp.s + ms));
      if (visual) {
        hy += this.track.surfaceOffset(mp.s + ms, mp.d + md);
        ty += TRAIL_SURFACE;
      }
      return hy + (ty - hy) * Trail.weight(mp.d + md, tp.d + td);
    }
    const ds = along * (fx * pr.tx + fz * pr.tz) + lateral * (rx * pr.tx + rz * pr.tz);
    if (pr.trail) {
      let y = pr.trail.heightAt(pr.ls + ds);
      if (this.mainFresh && pr.trail.tieAt(pr.ls + ds) > 0) {
        const mp = this.mainProj;
        const ms = along * (fx * mp.tx + fz * mp.tz) + lateral * (rx * mp.tx + rz * mp.tz);
        y = pr.trail.surfaceAt(pr.ls + ds, this.track.roadY(mp.s + ms));
      }
      return y + (visual ? TRAIL_SURFACE : 0);
    }
    const dd = along * (fx * pr.rx + fz * pr.rz) + lateral * (rx * pr.rx + rz * pr.rz);
    const y = this.track.heightAt(pr.s + ds, pr.d + dd);
    if (!visual) return y;
    const shown = y + this.track.surfaceOffset(pr.s + ds, pr.d + dd);
    // Past the asphalt the drawn terrain can sit above the road bed (Alpine's coarse cells on
    // a cut slope): the wheels ride on whichever surface is on top.
    const cover = this.track.coverAt;
    if (!cover || Math.abs(pr.d + dd) <= this.track.halfWidth) return shown;
    const c = cover(this.pos.x + fx * along + rx * lateral, this.pos.z + fz * along + rz * lateral);
    // (Far above is something overhead, such as the hillside over a tunnel mouth: not ground.)
    return c > shown && c < shown + 1.2 ? c : shown;
  }

  // Height of the ground under the car's centre. In a fork or merge zone the highway and the
  // trail overlap and the car can be on either: the ground hands over smoothly between them
  // (Trail.weight), so switching which centre line it follows never steps the road height.
  groundHeight() {
    if (!this.overlap) return this.proj.y;
    const mp = this.mainProj;
    const tp = this.trailProj;
    return mp.y + (tp.y - mp.y) * Trail.weight(mp.d, tp.d);
  }

  // On the climbing face of a jump ramp (not its side slopes): the one place a steep rise in
  // the road is meant to throw the car into the air.
  get onRampFace() {
    const pr = this.proj;
    return !pr.trail && this.track.onRampFace(pr.s, pr.d);
  }

  // How far the car's body reaches across projection p's road from its centre: half its width
  // when straight, up to half its length when sideways (yaw relative to the road).
  reachAcross(p) {
    const fx = Math.cos(this.heading);
    const fz = -Math.sin(this.heading);
    const along = Math.abs(fx * p.tx + fz * p.tz); // |cos| of the yaw to the road
    const across = Math.abs(fx * p.rx + fz * p.rz); // |sin|
    return across * this.size.halfLength + along * this.size.halfWidth;
  }

  // `trail`: put it back on that trail (s is then the trail's lap mapping, proj.s on a trail)
  // rather than on the highway beside it, which on a shortcut is tens of metres away (C4).
  reset(s, d, trail = null) {
    let f;
    let y;
    if (trail) {
      const ls = trail.localS(s);
      f = trail.frame(ls, {});
      f.trail = trail;
      y = trail.heightAt(ls);
    } else {
      f = this.track.routeFrame(s, {});
      y = this.track.routeHeight(s, d);
    }
    this.pos.set(f.x + f.rx * d, y, f.z + f.rz * d);
    this.heading = Math.atan2(-f.tz, f.tx);
    this.vel.set(0, 0);
    this.vy = 0;
    this.yawRate = 0;
    this.airborne = false;
    this.airTime = 0;
    this.pitch = 0;
    this.drifting = false;
    this.driftDir = 0;
    this.driftTime = 0;
    this.driftScore = 0; // current combo
    this.driftExitTimer = 0;
    this.driftDistance = 0; // metres travelled while drifting, whole race
    this.proximityScore = 0; // Drift Touge: extra points earned drifting close to the rail
    this.nearRail = 0;
    this.releaseS = -1; // where the player began letting go of the drift
    this.perfectT = 0;
    this.slip = 0;
    this.nitro = 35;
    this.tier = 0;
    this.boostT = 0;
    this.lastTap = -10;
    this.canPulse = false;
    this.braking = false;
    this.brake = 0; // pedal 0..1 this step
    this.forward = 0;
    this.wrongWay = 0;
    this.wallScrape = 0;
    this.hint = -1;
    this.trailHint = -1;
    this.trail = f.trail ?? null;
    if (this.trail) this.trailHint = f.i;
    this.puddle = 0;
    this.onWood = false;
    this.load.pitch = 0;
    this.load.roll = 0;
    this.contact = 0; // the hardest knock from another car since the driver last looked
    this.locate();
    this.updateSurface();
    this.gripFeel = this.surf.grip;
    this.events.length = 0;
  }

  // Puts the car back on the road at `s`, pointing the right way (the race's safety net for a
  // car stuck on a fence or lost the wrong way). The race tallies carry on: drift distance,
  // the rail bonus, the nitro bar and any events this step already raised.
  recover(s, d) {
    const { driftDistance, proximityScore, nitro } = this;
    const events = this.events.slice();
    this.reset(s, d);
    this.driftDistance = driftDistance;
    this.proximityScore = proximityScore;
    this.nitro = nitro;
    this.events.push(...events);
  }

  // Projects the car onto the highway and, near or on a trail, onto the trail; decides which
  // one it is following. Returns that projection.
  locate() {
    const track = this.track;
    const mp = this.mainProj;
    const tp = this.trailProj;
    const x = this.pos.x;
    const z = this.pos.z;
    this.mainWasFresh = this.mainFresh;
    this.mainFresh = false;
    this.zone = null;
    this.overlap = false; // the highway projection is fresh too (fork and merge zones)
    let t = this.trail;
    if (t) {
      t.project(x, z, this.trailHint, tp);
      this.trailHint = tp.i;
      if (tp.ls >= t.length || tp.ls <= 0) t = null;
      else if (tp.ls <= t.forkEnd || tp.ls >= t.mergeStart) {
        this.projectMain(tp.s);
        this.overlap = true;
        if (!track.forced) {
          this.zone = t;
          if (Math.abs(mp.d) < Math.abs(tp.d) - SWITCH_MARGIN) t = null;
        }
      } else if (!track.forced && Math.abs(tp.d) > t.wallLimitAt(tp.ls) + HANDOVER) {
        // Past the zone but outside the trail's corridor, inside the highway's: it was on the
        // highway side of the Y when the zone ended. It belongs there, not thrown back.
        this.projectMain(tp.s);
        if (Math.abs(mp.d) <= track.wallLimit + HANDOVER) t = null;
      }
      if (!t && !this.mainFresh) this.projectMain(tp.s);
    } else {
      this.projectMain(-1);
      const c = track.trailAt(mp.s);
      if (c && (track.forced || c.inZone(mp.s))) {
        c.project(x, z, Math.round(c.localS(mp.s) / c.spacing), tp);
        this.trailHint = tp.i;
        if (tp.ls > 0 && tp.ls < c.length) {
          this.overlap = true;
          if (track.forced) t = c;
          else {
            this.zone = c;
            if (Math.abs(tp.d) < Math.abs(mp.d) - SWITCH_MARGIN) t = c;
          }
        }
      } else if (c && mp.d * c.side > track.wallLimit + HANDOVER) {
        // Past the zone but beyond the highway's rail on the trail's side: it was on the trail
        // side of the Y when the zone ended, so it follows the trail.
        c.project(x, z, Math.round(c.localS(mp.s) / c.spacing), tp);
        this.trailHint = tp.i;
        if (tp.ls > 0 && tp.ls < c.length && Math.abs(tp.d) <= c.wallLimitAt(tp.ls) + HANDOVER) t = c;
      }
    }
    // Near the fork and merge the trail's surface follows the highway's (Trail.surfaceAt).
    if (t || this.overlap) {
      const tr = tp.trail;
      if (tr.tieAt(tp.ls) > 0) {
        if (!this.mainFresh) this.projectMain(tp.s);
        tp.y = tr.surfaceAt(tp.ls, mp.roadY);
      }
    }
    this.trail = t;
    this.proj = t ? tp : mp;
    return this.proj;
  }

  // Highway projection; `nearS` seeds the search when coming off a trail (unless the highway
  // projection was kept up to date last step, which is the better seed).
  projectMain(nearS) {
    if (nearS >= 0 && !this.mainWasFresh) this.hint = this.track.index(nearS).i;
    this.mainFresh = true;
    this.track.project(this.pos.x, this.pos.z, this.hint, this.mainProj);
    this.hint = this.mainProj.i;
  }

  get speed() {
    return this.vel.length();
  }

  get phys() {
    return this.params.phys ?? DEFAULT_PHYSICS;
  }

  get mass() {
    return this.phys.mass;
  }

  // Yaw inertia of a box of the car's footprint (kg m^2).
  get inertia() {
    const { halfLength, halfWidth } = this.size;
    return (this.mass * (4 * halfLength * halfLength + 4 * halfWidth * halfWidth)) / 12;
  }

  // Air drag deceleration at speed v (m/s^2).
  dragAt(v) {
    return (0.5 * AERO.rho * this.phys.cdA * v * v) / this.mass;
  }

  // How fast a driver can take a corner the track's profile rates at `profile` m/s in this
  // car right now: slower on less grip (sqrt: lateral grip ~ v^2 / r), faster with downforce.
  cornerScale(profile) {
    return Math.sqrt(Math.min(1.25, (this.gripFeel ?? 1) * (1 + this.downforceAt(profile))));
  }

  // Downforce grip gain at speed v (0 = none).
  downforceAt(v) {
    const df = this.phys.downforce;
    if (!df) return 0;
    const q = v / AERO.ref;
    return Math.min(df * AERO.maxDownforce, df * q * q);
  }

  // Surface under the tyres, then the weather on top: a wet road loses grip, dirt turns to mud,
  // standing water in a puddle drags and slides.
  updateSurface() {
    const track = this.track;
    const pr = this.proj;
    this.onWood = false;
    if (pr.trail) trailMix(track.halfWidth, this.overlap ? this.mainProj.d : null, pr.d, TRAIL.core, this.mix);
    else if (track.onBridge(pr.s)) {
      deckMix(this.mix);
      this.onWood = true;
    } else surfaceMix(track.halfWidth, pr.d, this.mix);
    const g = this.ground;
    const mx = this.mix;
    g.asphalt = mx.asphalt ?? 0;
    g.gravel = mx.gravel ?? 0;
    g.grass = mx.grass ?? 0;
    g.dirt = mx.dirt ?? 0;
    g.kerb = mx.kerb ?? 0;
    g.pavement = mx.pavement ?? 0;
    g.snow = mx.snow ?? 0;
    g.sand = mx.sand ?? 0;
    g.wood = mx.wood ?? 0;
    if (this.onWood) {
      g.asphalt = 0;
      g.wood = 1;
    } else if (!pr.trail) roadsideMix(track, pr.s, pr.d, g);
    const tyre = this.params.tyre ?? null;
    const S = blendSurface(g, this.surf, tyre);
    this.surface = this.onWood ? 'wood' : dominantSurface(this.mix);
    this.groundSurface = dominantSurface(g);
    this.puddle = 0;
    if (track.wet > 0) {
      const m = g;
      const wg = wetGrip(track.wet);
      const tw = tyre?.wet ?? 1;
      const loose = 1 - 0.08 * track.wet;
      // Water on the firm surfaces (asphalt, kerbs, pavement, planks), mud on the dirt.
      let k = m.dirt * (1 - (1 - wg.mud) * tw);
      let kd = k;
      let firm = 0;
      for (let i = 0; i < SURFACE_IDS.length; i++) {
        const id = SURFACE_IDS[i];
        const share = m[id];
        if (!share || id === 'dirt') continue;
        if (LOOSE[id]) {
          k += share * loose;
          kd += share * loose;
        } else {
          const slick = (WET_SLICK[id] ?? 1) * tw;
          k += share * (1 - (1 - wg.grip) * slick);
          kd += share * (1 - (1 - wg.driftGrip) * slick);
          firm += share;
        }
      }
      S.grip *= k;
      S.driftGrip *= kd;
      S.steer *= wg.steer;
      if (!pr.trail && !this.onWood && firm > 0.5) {
        const p = track.puddleAt(pr.s, pr.d);
        if (p > 0.1) {
          this.puddle = p;
          S.grip *= 1 + (PUDDLE.grip - 1) * p;
          S.driftGrip *= 1 + (PUDDLE.grip - 1) * p * 0.5;
          S.steer *= 1 + (PUDDLE.steer - 1) * p;
          S.drag += PUDDLE.drag * p;
        }
      }
    }
    // Black ice on the tarmac.
    if (!pr.trail && !this.onWood && track.iceLevel > 0) {
      const ice = track.iceAt(pr.s) * (this.ground.asphalt + this.ground.kerb);
      if (ice > 0) {
        S.grip *= 1 + (ICE.grip - 1) * ice;
        S.driftGrip *= 1 + (ICE.driftGrip - 1) * ice;
        S.steer *= 1 + (ICE.steer - 1) * ice;
        if (ice > 0.3) this.surface = 'ice';
      }
    }
  }

  // Keeps the car inside one wall: `side` +1 = the right of projection p, -1 = the left.
  // `limit` is where the centre of a car `carHalfWidth` wide stops (track.wallLimit); the
  // car's own reach across the road at its current yaw moves that in or out, so a long car
  // sideways stops with its corner at the rail instead of through it. The narrowest reach
  // stays the old 1.0 m, so a car driving straight meets the wall exactly where it did.
  wall(p, side, limit) {
    const reach = Math.max(this.track.carHalfWidth, this.reachAcross(p));
    const over = p.d * side - (limit + this.track.carHalfWidth - reach);
    if (over <= 0) return;
    const push = Math.min(over, WALL_PUSH);
    this.pos.x -= p.rx * side * push;
    this.pos.z -= p.rz * side * push;
    const vn = (this.vel.x * p.rx + this.vel.y * p.rz) * side;
    if (vn > 0) {
      this.vel.x -= p.rx * side * vn * 1.25;
      this.vel.y -= p.rz * side * vn * 1.25;
      const loss = Math.min(0.3, vn * 0.018);
      this.vel.multiplyScalar(1 - loss);
      // Glance off: turn the nose back toward the road direction.
      const roadHeading = Math.atan2(-p.tz, p.tx);
      let diff = roadHeading - this.heading;
      diff = Math.atan2(Math.sin(diff), Math.cos(diff));
      if (Math.abs(diff) < Math.PI / 2) this.heading += diff * Math.min(1, 0.04 * vn);
      if (vn > 9 && this.drifting) this.endDrift('wall');
      this.emit('wall', vn);
      this.wallScrape = 0.15;
    }
    if (over > push) {
      // Still outside after the capped push: stop moving outward and come back in over the
      // next steps instead of jumping there.
      const out = (this.vel.x * p.rx + this.vel.y * p.rz) * side;
      if (out > -2) {
        this.vel.x -= p.rx * side * (out + 2);
        this.vel.y -= p.rz * side * (out + 2);
      }
    }
  }

  // Letting go of the drift now would land a Perfect Exit (HUD hint).
  get apexReady() {
    return this.skills && this.drifting && this.driftTime >= PERFECT.minDrift && !!this.track.apexAt(this.proj.s, this.driftDir);
  }

  emit(type, value = 0) {
    this.events.push({ type, value });
  }

  addNitro(v) {
    this.nitro = Math.min(NITRO.max, this.nitro + v);
  }

  tapNitro(time) {
    const since = time - this.lastTap;
    if (this.tier === 1 && this.canPulse && since >= NITRO.sweetMin && since <= NITRO.sweetMax) {
      this.canPulse = false;
      this.lastTap = time;
      if (this.nitro < NITRO.pulseExtra) {
        this.emit('nitroEmpty');
        return;
      }
      this.nitro -= NITRO.pulseExtra;
      this.tier = 2;
      this.boostT = NITRO.pulseTime * this.params.nitroTime;
      // Explosive kick along the heading.
      this.vel.x += Math.cos(this.heading) * 6;
      this.vel.y -= Math.sin(this.heading) * 6;
      this.emit('pulse');
      return;
    }
    if (this.tier > 0 && since < NITRO.sweetMin) return; // finger bounce
    if (this.nitro < NITRO.blueCost) {
      this.emit('nitroEmpty');
      return;
    }
    this.nitro -= NITRO.blueCost;
    this.lastTap = time;
    if (this.tier === 0) {
      this.tier = 1;
      this.boostT = NITRO.blueTime * this.params.nitroTime;
      this.canPulse = true;
      this.emit('blue');
    } else {
      this.boostT += NITRO.blueTime * 0.65 * this.params.nitroTime;
      this.canPulse = this.tier === 1;
      this.emit(this.tier === 2 ? 'pulseExtend' : 'blue');
    }
  }

  startDrift(dir) {
    this.drifting = true;
    this.driftDir = dir;
    this.driftTime = 0;
    this.driftScore = 0;
    this.driftExitTimer = 0;
    this.releaseS = -1;
    // Snappy entry: kick the tail out.
    this.yawRate = -dir * this.params.driftRate * 1.1;
    this.heading -= dir * 0.1;
    this.emit('driftStart', dir);
  }

  // reason: 'release' (the driver let go), 'slow', 'air', 'wall' or 'forced'.
  endDrift(reason = 'forced') {
    if (!this.drifting) return;
    this.drifting = false;
    this.nearRail = 0;
    const t = this.driftTime;
    let kick = t > 0.8 ? Math.min(6, 2 + t * 1.4) : 0;
    const at = this.releaseS >= 0 ? this.releaseS : this.proj.s;
    const perfect = reason === 'release' && this.skills && t >= PERFECT.minDrift && this.track.apexAt(at, this.driftDir);
    if (perfect) {
      kick += PERFECT.kick;
      this.perfectT = PERFECT.time;
      this.addNitro(PERFECT.nitro);
    }
    if (kick) {
      this.vel.x += Math.cos(this.heading) * kick;
      this.vel.y -= Math.sin(this.heading) * kick;
    }
    this.emit('driftEnd', Math.round(this.driftScore));
    if (perfect) this.emit('perfectExit', perfect.radius);
    this.driftScore = 0;
  }

  // Load transfer from the longitudinal acceleration `ax` (m/s^2, + forward) and the lateral
  // one `ay` (+ = turning left): how much weight moves onto the nose (pitch) and across
  // (roll), following through the suspension at WEIGHT.rate.
  transfer(ax, ay, dt) {
    const ph = this.phys;
    // The car's own pitch and roll scale, worked out once per set of physics (pooled cars change it).
    const kk = this.loadScale;
    if (kk.phys !== ph) {
      kk.phys = ph;
      kk.pitch = ph.cg / ph.wheelbase / WEIGHT.pitchRef;
      kk.roll = ph.cg / ph.track / WEIGHT.rollRef;
    }
    const pitch = clamp(-ax / WEIGHT.brakeRef, -0.6, 1.1) * kk.pitch;
    const roll = clamp(ay / WEIGHT.latRef, -1.2, 1.2) * kk.roll;
    const k = Math.min(1, dt * WEIGHT.rate);
    this.load.pitch += (pitch - this.load.pitch) * k;
    this.load.roll += (roll - this.load.roll) * k;
  }

  // input: { steer -1..1 (right +), throttle 0..1, brake 0..1 or bool, brakePressed bool, nitroTaps [] }
  // One step of steering, engine, brakes and grip (on the ground) or air control (flying):
  // the new heading, velocity, slip and load. `vF` is the forward speed at the step's start.
  drive(dt, input, time, pr, steer, brake, vF) {
    const P = this.params;
    const track = this.track;
    const S = this.surf;
    let fx;
    let fz;
    const load = this.load;
    if (!this.airborne) {
      // Yaw.
      const speed = Math.abs(vF);
      const df = this.downforceAt(speed);
      const auth = Math.min(1, speed / 8) * (1 - 0.35 * Math.min(1, speed / P.topSpeed)) * (1 + 0.6 * df);
      // Weight on the nose bites the front tyres in (and lightens the tail); weight on the
      // rear under power washes the front out a little; a hard lean costs some grip.
      const pitch = load.pitch;
      const roll = load.roll;
      const bite = pitch > 0 ? 1 + WEIGHT.turnIn * pitch : 1 + WEIGHT.squat * pitch;
      const hold = (pitch > 0 ? 1 - WEIGHT.tail * pitch : 1) * (1 - WEIGHT.roll * roll * roll) * (df ? 1 + df : 1);
      let gripK;
      if (this.drifting) {
        const rel = steer * this.driftDir;
        const target = -this.driftDir * P.driftRate * (0.72 + 0.45 * rel) * (1 + 0.12 * brake);
        this.yawRate += (target - this.yawRate) * Math.min(1, dt * 6);
        if (Math.abs(this.slip) > 0.95) this.yawRate *= 0.85;
        gripK = P.driftGrip * S.driftGrip * (1 + 0.5 * df);
      } else {
        const target = -steer * P.steerRate * S.steer * auth * bite * Math.sign(vF || 1);
        this.yawRate += (target - this.yawRate) * Math.min(1, dt * (P.yawResponse ?? 10));
        gripK = P.grip * S.grip * hold;
      }
      // Loose surfaces tug the car about a little.
      if (S.jitter > 0) this.yawRate += Math.sin(time * 17.3 + this.pos.x * 0.7) * Math.sin(time * 6.1 + this.pos.z) * S.jitter * Math.min(1, Math.abs(vF) / 30) * dt * 6;
      this.heading += this.yawRate * dt;
      fx = Math.cos(this.heading);
      fz = -Math.sin(this.heading);
      const rx = -fz;
      const rz = fx;
      vF = this.vel.x * fx + this.vel.y * fz;
      let vR = this.vel.x * rx + this.vel.y * rz;

      // Longitudinal.
      const topMul = (this.tier === 2 ? NITRO.pulseTop : this.tier === 1 ? NITRO.blueTop : 1) * (this.perfectT > 0 ? PERFECT.top : 1);
      const top = P.topSpeed * topMul * S.top;
      const throttle = brake > 0 && !this.drifting ? 0 : input.throttle ?? 1;
      let a = 0;
      if (throttle > 0 && vF < top) a += P.accel * throttle * (1 - (Math.max(0, vF) / top) ** (P.power ?? 2)) * (vF < 18 ? P.launch : 1);
      if (vF > top) a -= (vF - top) * 1.4;
      if (this.tier > 0) a += (this.tier === 2 ? NITRO.pulseAccel : NITRO.blueAccel) * P.nitroPower;
      if (this.perfectT > 0) a += PERFECT.accel;
      a -= S.drag * Math.max(0, vF) * (P.momentum ?? 1); // rolling resistance off the asphalt
      // Air drag, which the open throttle covers (the stats' acceleration and top speed are
      // what is left over); lifting off, the air slows the car.
      const drag = this.dragAt(vF) * Math.sign(vF);
      a -= drag * (1 - Math.min(1, throttle));
      this.braking = false;
      if (brake > 0 && !this.drifting) {
        this.braking = vF > 0.5;
        // Brake force follows the pedal; reversing needs it held past halfway. Loose ground
        // gives the tyres less to bite on.
        // The air helps (the brakes then do the rest), so full braking on dry asphalt stops the
        // car exactly as before.
        const bite = 1 - (1 - Math.min(1, S.grip)) * 0.5;
        if (vF > 0.5) a += drag * (1 - Math.min(1, throttle)) - Math.max(28 * brake * bite, drag);
        else a -= brake > 0.5 ? 8 : 0; // brake, then reverse slowly
      }
      // Off the pedals: engine braking and tyre rolling resistance (the air is above).
      if (throttle === 0 && !brake) a -= Math.sign(vF) * (ROLLING.coast + ROLLING.rolling);
      if (this.drifting && brake) a -= 3 * brake; // handbrake drag
      vF += a * dt;
      if (vF < -10) vF = -10;

      // Lateral grip. Speed is preserved through the turn: the lateral loss becomes a
      // rotation of the velocity rather than drag (minus a little tyre scrub).
      const vR0 = vR;
      vR *= Math.exp(-gripK * dt);
      let mag = Math.hypot(vF, vR);
      if (vF > 2 && mag > 1e-3) {
        const scrub = this.drifting ? 0.1 : 0.015 * Math.abs(this.yawRate);
        const k = (Math.hypot(vF, vR0) * (1 - scrub * dt)) / mag;
        vF *= k;
        vR *= k;
        mag *= k;
      }
      this.vel.set(vF * fx + vR * rx, vF * fz + vR * rz);
      this.slip = mag > 3 ? Math.atan2(vR, Math.abs(vF)) : 0;
      this.forward = vF;
      this.transfer(a, vF * this.yawRate, dt);

      if (this.drifting) {
        this.driftTime += dt;
        this.driftDistance += mag * dt;
        const q = clamp((Math.abs(this.slip) - 0.12) / 0.4, 0, 1) * clamp(mag / 35, 0, 1.4);
        this.addNitro(q * 13 * dt);
        const points = q * mag * dt * 12;
        this.driftScore += points;
        // Drift Touge (`proximity` on): hugging the guardrail pays extra.
        this.nearRail = this.proximity ? proximityFactor(pr.d, pr.trail ? pr.trail.wallLimitAt(pr.ls) : track.wallLimit) : 0;
        if (this.nearRail > 0 && q > 0) {
          const bonus = points * PROXIMITY.bonus * this.nearRail;
          this.driftScore += bonus;
          this.proximityScore += bonus;
        }
        const rel = steer * this.driftDir;
        if (rel < -0.35 || (Math.abs(steer) < 0.15 && brake < 0.1)) {
          if (this.driftExitTimer === 0) this.releaseS = pr.s;
          this.driftExitTimer += dt;
        } else {
          this.driftExitTimer = 0;
          this.releaseS = -1;
        }
        if (this.driftExitTimer > 0.28) this.endDrift('release');
        else if (vF < 10) this.endDrift('slow');
      }
    } else {
      // In the air: keep momentum, a little air control. No extra air drag here: every ramp
      // and gap is built for the v79 flight, so a jump lands where it always did.
      this.yawRate += (-steer * 0.5 - this.yawRate) * Math.min(1, dt * 3);
      this.heading += this.yawRate * dt;
      this.vel.multiplyScalar(1 - 0.02 * dt);
      this.transfer(0, 0, dt);
      fx = Math.cos(this.heading);
      fz = -Math.sin(this.heading);
      this.forward = this.vel.x * fx + this.vel.y * fz;
      this.braking = false;
    }
  }

  step(dt, input, time) {
    const P = this.params;
    const track = this.track;
    let pr = this.locate();
    this.updateSurface();
    const S = this.surf;
    // The grip the driver feels through the wheel (surface, tyres, water, ice), over about
    // half a second: drivers (ai.js) set their corner speeds by it.
    this.gripFeel += (S.grip - this.gripFeel) * Math.min(1, dt * 2);
    if (this.perfectT > 0) this.perfectT = Math.max(0, this.perfectT - dt);

    const taps = input.nitroTaps;
    for (let i = 0; i < taps.length; i++) this.tapNitro(taps[i]);
    if (this.boostT > 0) {
      this.boostT -= dt;
      if (this.boostT <= 0) {
        this.boostT = 0;
        this.tier = 0;
        this.canPulse = false;
      }
    }
    this.addNitro(this.passiveNitro * dt);

    let fx = Math.cos(this.heading);
    let fz = -Math.sin(this.heading);
    let vF = this.vel.x * fx + this.vel.y * fz;
    const steer = input.steer;
    // Analog brake (touch pedals) or a bool (keys, AI, the drift button).
    const brake = input.brake === true ? 1 : +input.brake || 0;
    this.brake = brake;

    if (!this.airborne && !this.drifting && input.brakePressed && Math.abs(steer) > 0.25 && vF > 14) {
      this.startDrift(Math.sign(steer));
    }

    // Tyres and engine on the ground, momentum in the air (their own method: a smaller step
    // keeps the JIT inlining its helpers, so per-frame numbers are not boxed on the heap).
    this.drive(dt, input, time, pr, steer, brake, vF);
    fx = Math.cos(this.heading);
    fz = -Math.sin(this.heading);

    // Integrate horizontal motion.
    this.pos.x += this.vel.x * dt;
    this.pos.z += this.vel.y * dt;
    pr = this.locate();
    const run = Math.hypot(this.vel.x, this.vel.y) * dt;

    // Vertical: follow the ground or fly.
    const lastGround = this.groundY ?? this.pos.y;
    const ground = this.groundHeight();
    this.groundY = ground; // for the contact shadow (raceCars.js)
    if (!this.airborne) {
      const predicted = this.pos.y + this.vy * dt - 0.5 * GRAVITY * dt * dt;
      // Takes off from real upward speed (a ramp, a crest), or off an edge the ground drops
      // away from by more than a seam (the end of a ramp's side slope): it falls from there
      // instead of snapping down.
      const drop = predicted - ground;
      // In a fork or merge zone the ground is the blend of two roads, and a car crossing it at
      // an angle picks up a little vertical speed from the blend alone: there it only leaves the
      // ground off a real edge, never off that (a 2-3 cm hop otherwise, C1).
      const edge = drop > SEAM.base + SEAM.grade * run;
      if (drop > 0.03 && (edge || (this.vy > 1 && !this.overlap))) {
        this.airborne = true;
        this.airTime = 0;
        if (this.drifting) this.endDrift('air');
        this.emit('takeoff', this.vy);
      } else {
        const rise = ground - this.pos.y;
        // A seam (two surfaces meeting a little apart): follow it, keep the slope speed.
        if (Math.abs(rise) <= SEAM.base + SEAM.grade * run || this.onRampFace) this.vy = clamp(rise / dt, -30, 30);
        this.pos.y = ground;
      }
    }
    if (this.airborne) {
      this.airTime += dt;
      this.vy -= GRAVITY * dt;
      this.pos.y += this.vy * dt;
      if (this.pos.y <= ground) {
        // How hard it lands is how fast it meets the ground, not how fast it falls: coming
        // down onto a slope that falls away under it (a jump on a descent) it lands softer,
        // onto one that rises, harder (C11).
        const impact = Math.max(0, -this.vy + (ground - lastGround) / dt);
        this.pos.y = ground;
        this.vy = 0;
        this.airborne = false;
        this.emit('land', impact);
        if (this.airTime > 0.45) this.emit('air', this.airTime);
      }
    }

    // Barrier fences. In a fork or merge zone the two outer walls of the Y hold the car, and
    // the inner ones only where they are actually built.
    this.wallScrape = Math.max(0, this.wallScrape - dt);
    const zone = this.zone;
    if (zone) {
      const mp = this.mainProj;
      const tp = this.trailProj;
      const side = zone.side;
      const tLimit = zone.wallLimitAt(tp.ls);
      this.wall(mp, -side, track.wallLimit);
      this.wall(tp, side, tLimit);
      // The inner walls, where they stand: the highway's rail on the trail's side outside its
      // gap, and the trail's inner log fence once it is off the highway. Each holds only a car
      // on its own side of it.
      const mainRail = mp.s > zone.forkEndS && mp.s < zone.mergeStartS;
      const onMain = mp.d * side <= track.fenceOffset;
      const trailFence = zone.innerFenced(tp.ls);
      const onTrail = -tp.d * side <= zone.halfWidthAt(tp.ls) + 0.3;
      if (mainRail && onMain) this.wall(mp, side, track.wallLimit);
      else if (trailFence && onTrail) this.wall(tp, -side, tLimit);
      else {
        // The gore between the two arms of the Y is fenced off: a car outside both corridors
        // goes back into the nearer one instead of running down it into a rail's end.
        const eMain = mp.d * side - track.wallLimit;
        const eTrail = -tp.d * side - tLimit;
        if (eMain > 0 && eTrail > 0) {
          if (eMain <= eTrail) this.wall(mp, side, track.wallLimit);
          else this.wall(tp, -side, tLimit);
        }
      }
    } else if (this.trail) {
      const limit = this.trail.wallLimitAt(pr.ls);
      this.wall(pr, 1, limit);
      this.wall(pr, -1, limit);
    } else {
      this.wall(pr, 1, track.wallLimit);
      this.wall(pr, -1, track.wallLimit);
    }

    // Wrong way?
    const along = fx * pr.tx + fz * pr.tz;
    this.wrongWay = along < -0.3 && this.speed > 4 ? this.wrongWay + dt : 0;

    // Visual pitch from the ground under the axles, or the flight path in the air.
    let targetPitch;
    if (this.airborne) {
      targetPitch = clamp(Math.atan2(this.vy, Math.max(10, this.speed)) * 0.7, -0.35, 0.35);
    } else {
      const fa = fx * pr.tx + fz * pr.tz;
      const fr = fx * pr.rx + fz * pr.rz;
      const t = pr.trail;
      const front = t ? t.heightAt(pr.ls + 1.3 * fa) : track.heightAt(pr.s + 1.3 * fa, pr.d + 1.3 * fr);
      const back = t ? t.heightAt(pr.ls - 1.3 * fa) : track.heightAt(pr.s - 1.3 * fa, pr.d - 1.3 * fr);
      targetPitch = Math.atan2(front - back, 2.6);
    }
    this.pitch += (targetPitch - this.pitch) * Math.min(1, dt * (this.airborne ? 3 : 14));
  }
}
