import * as THREE from 'three';
import { VERGE, ICE, LAYOUT } from './surface.js';
import { Trail } from './trails.js';

// Race spline: a closed Catmull-Rom loop resampled every ~2 m. All driving queries (lap
// progress, lateral offset, road height, ramps, walls) run against these samples, which keeps
// the physics cheap and independent of render geometry.

const SAMPLE_SPACING = 2;
const LATERAL_ACCEL = 34; // m/s², the AI's cornering budget
const AI_BRAKE = 15; // m/s²
const MAX_PROFILE_SPEED = 90;
// Corners for the Perfect Exit: stretches tighter than this radius, apex at the tightest point.
const CORNER_RADIUS = 200;
const CORNER_MIN_LENGTH = 14; // metres
export const APEX_WINDOW = { before: 6, after: 22 }; // metres around the apex that count
// Width of the side slope along both edges of a jump ramp (metres).
export const RAMP_SIDE = 1;
// Raised rumble-strip kerbs through the corners: curvature tighter than `radius` metres,
// padded `pad` samples either side; `profile` is [offset from the asphalt edge, height] across
// the strip and `lift` raises the whole ribbon off the road (race/trackMeshes.js).
export const KERB = { radius: 150, pad: 8, lift: 0.015, profile: [[-0.2, 0], [0.05, 0.06], [0.55, 0.07], [0.95, 0]] };
// The shoulder strips fall away from the asphalt edge: gravel to `gravelDrop`, then the grass
// verge on to `vergeDrop` at the rail (metres, negative = below the road).
export const SHOULDER = { gravel: LAYOUT.gravel, gravelDrop: -0.02, vergeDrop: -0.05 };

export class Track {
  constructor(def) {
    this.def = def;
    this.halfWidth = def.width / 2;
    this.shoulder = VERGE; // gravel shoulder + grass verge beyond the edge line, still drivable
    // The rendered terrain's height at (x, z), where a biome's terrain mesh can rise over the
    // verge (alpineScenery.js sets it; null elsewhere). Only the cars' visual ground reads it.
    this.coverAt = null;
    this.fenceOffset = this.halfWidth + this.shoulder + 0.4;
    this.carHalfWidth = 1.0;
    this.wallLimit = this.halfWidth + this.shoulder - this.carHalfWidth;

    const curve = new THREE.CatmullRomCurve3(
      def.points.map(([x, y, z]) => new THREE.Vector3(x, y, z)),
      true,
      'centripetal'
    );
    const n = Math.round(curve.getLength() / SAMPLE_SPACING);
    const pts = curve.getSpacedPoints(n);
    pts.pop(); // closed: last point duplicates the first
    this.n = n;

    this.px = new Float32Array(n);
    this.py = new Float32Array(n);
    this.pz = new Float32Array(n);
    this.tx = new Float32Array(n);
    this.tz = new Float32Array(n);
    this.s = new Float32Array(n + 1);
    this.curv = new Float32Array(n);
    this.vmax = new Float32Array(n);

    pts.forEach((p, i) => {
      this.px[i] = p.x;
      this.py[i] = p.y;
      this.pz[i] = p.z;
    });
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      this.s[i + 1] = this.s[i] + Math.hypot(this.px[j] - this.px[i], this.py[j] - this.py[i], this.pz[j] - this.pz[i]);
      const a = (i - 1 + n) % n;
      const dx = this.px[j] - this.px[a];
      const dz = this.pz[j] - this.pz[a];
      const len = Math.hypot(dx, dz) || 1;
      this.tx[i] = dx / len;
      this.tz[i] = dz / len;
    }
    this.length = this.s[n];
    this.spacing = this.length / n;

    // Signed curvature (positive = turning right) over a ±12 m window.
    const w = 6;
    for (let i = 0; i < n; i++) {
      const a = (i - w + n) % n;
      const b = (i + w) % n;
      const angA = Math.atan2(this.tz[a], this.tx[a]);
      const angB = Math.atan2(this.tz[b], this.tx[b]);
      let d = angB - angA;
      d = Math.atan2(Math.sin(d), Math.cos(d));
      this.curv[i] = d / (2 * w * this.spacing);
    }
    for (let i = 0; i < n; i++) {
      const k = Math.abs(this.curv[i]);
      this.vmax[i] = Math.min(MAX_PROFILE_SPEED, Math.sqrt(LATERAL_ACCEL / Math.max(k, 1e-5)));
    }
    // Black ice (track def `ice`, lap fractions): the AI's profile takes those stretches at the
    // speed the ice allows at its slickest.
    this.iceSpans = (def.ice ?? []).map((r) => ({ s0: r.from * this.length, s1: r.to * this.length }));
    for (const r of this.iceSpans) {
      for (let i = 0; i < n; i++) if (this.s[i] >= r.s0 - ICE.ramp && this.s[i] <= r.s1) this.vmax[i] *= Math.sqrt(ICE.grip);
    }
    // Braking passes so the profile slows down *before* each corner.
    for (let pass = 0; pass < 2; pass++) {
      for (let k = n - 1; k >= 0; k--) {
        const next = this.vmax[(k + 1) % n];
        this.vmax[k] = Math.min(this.vmax[k], Math.sqrt(next * next + 2 * AI_BRAKE * this.spacing));
      }
    }

    this.ramps = (def.ramps ?? []).map((r) => ({ ...r, s0: r.at * this.length }));
    this.corners = this.findCorners();

    // Biome set-pieces that change how the road drives: the timber bridge deck and the dirt
    // trails. `forced` (the Redwood Loop route) closes the highway along every trail.
    this.bridge = def.bridge ? { s0: def.bridge.from * this.length, s1: def.bridge.to * this.length } : null;
    this.trails = (def.trails ?? []).map((t) => new Trail(this, t));
    this.kerbSpans = this.findKerbs();
    this.forced = false;
    // Weather: `wet` 0..1 (grip, puddles), set per stage by the race.
    this.wet = 0;
    this.puddles = [];
    // How slick the black ice is today (0..1), set per stage from the weather.
    this.iceLevel = 0;
  }

  // 0..1: how icy the road is at s (0 off the ice; patches fade in and out over ICE.ramp m).
  iceAt(s) {
    if (this.iceLevel <= 0) return 0;
    const ss = this.wrapS(s);
    for (const r of this.iceSpans) {
      if (ss < r.s0 || ss > r.s1) continue;
      const edge = Math.min(ss - r.s0, r.s1 - ss) / ICE.ramp;
      return this.iceLevel * Math.min(1, edge);
    }
    return 0;
  }

  onBridge(s) {
    const b = this.bridge;
    return !!b && s >= b.s0 && s <= b.s1;
  }

  // The trail whose stretch of highway contains s, if any.
  trailAt(s) {
    const ss = this.wrapS(s);
    for (const t of this.trails) if (t.covers(ss)) return t;
    return null;
  }

  // Puddles: [{ s, d, r }] in this track's metres, sorted by s (see race/routes.js).
  setPuddles(list) {
    this.puddles = [...list].sort((a, b) => a.s - b.s);
  }

  // 0..1: how deep in a puddle the point (s, d) is (0 when dry or outside every puddle).
  puddleAt(s, d) {
    if (this.wet <= 0 || !this.puddles.length) return 0;
    const L = this.length;
    let best = 0;
    for (const p of this.puddles) {
      let ds = s - p.s;
      if (ds > L / 2) ds -= L;
      else if (ds < -L / 2) ds += L;
      if (Math.abs(ds) > p.r * 2) continue;
      const q = (ds / (p.r * 2)) ** 2 + ((d - p.d) / p.r) ** 2;
      if (q < 1) best = Math.max(best, 1 - q);
    }
    return best;
  }

  // Where the route actually runs at highway position s: on a closed (forced) stretch that is
  // the trail. Gates, pylons and grid slots use this.
  routeFrame(s, out = {}) {
    const ss = this.wrapS(s);
    const t = this.forced && this.trailAt(ss);
    if (t) {
      const f = t.frame(t.localS(ss), out);
      f.trail = t;
      f.ls = t.localS(ss);
      return f;
    }
    this.frame(ss, out);
    out.trail = null;
    return out;
  }

  routeHeight(s, d) {
    const ss = this.wrapS(s);
    const t = this.forced && this.trailAt(ss);
    return t ? t.heightAt(t.localS(ss)) : this.heightAt(ss, d);
  }

  // Look-ahead along the path a car is actually following (AI pure pursuit): along its trail,
  // back onto the highway past the merge, or into a forced trail ahead.
  pathFrame(proj, ahead, out = {}) {
    const t = proj.trail;
    if (t) {
      const ls = proj.ls + ahead;
      if (ls <= t.length) return t.frame(ls, out);
      return this.frame(t.s1 + (ls - t.length), out);
    }
    return this.routeFrame(proj.s + ahead, out);
  }

  // Corner speed profile along that path.
  pathSpeed(proj, ahead) {
    const t = proj.trail;
    if (t) {
      const ls = proj.ls + ahead;
      return ls <= t.length ? t.speedAt(ls) : this.speedAt(t.s1 + (ls - t.length));
    }
    const ss = this.wrapS(proj.s + ahead);
    const f = this.forced && this.trailAt(ss);
    return f ? f.speedAt(f.localS(ss)) : this.speedAt(ss);
  }

  pathCurvature(proj, ahead) {
    const t = proj.trail;
    if (t) {
      const ls = proj.ls + ahead;
      return ls <= t.length ? t.curvatureAt(ls) : this.curvatureAt(t.s1 + (ls - t.length));
    }
    return this.curvatureAt(proj.s + ahead);
  }

  // Driftable corners from the spline curvature: { s0, s1, apexS, dir (+1 right), radius }.
  findCorners() {
    const n = this.n;
    const k0 = 1 / CORNER_RADIUS;
    const sign = (i) => (Math.abs(this.curv[i]) > k0 ? Math.sign(this.curv[i]) : 0);
    // Start scanning outside a corner so none is split across the seam.
    let start = 0;
    while (start < n && sign(start) !== 0) start++;
    const corners = [];
    let run = null;
    for (let k = 1; k <= n; k++) {
      const i = (start + k) % n;
      const sg = sign(i);
      if (run && sg !== run.dir) {
        if ((run.len + 1) * this.spacing >= CORNER_MIN_LENGTH) {
          corners.push({ s0: this.s[run.from], s1: this.s[run.to], apexS: this.s[run.apex], dir: run.dir, radius: 1 / Math.abs(this.curv[run.apex]) });
        }
        run = null;
      }
      if (sg !== 0 && !run) run = { dir: sg, from: i, to: i, apex: i, len: 0 };
      else if (run) {
        run.to = i;
        run.len += 1;
        if (Math.abs(this.curv[i]) > Math.abs(this.curv[run.apex])) run.apex = i;
      }
    }
    return corners.sort((a, b) => a.apexS - b.apexS);
  }

  // Stretches [s0, s1] with raised kerbs (race/trackMeshes.js draws them from this list):
  // tighter than KERB.radius, padded by KERB.pad samples either way, never on the bridge.
  findKerbs() {
    const out = [];
    let start = -1;
    for (let i = 0; i <= this.n; i++) {
      const on = i < this.n && Math.abs(this.curv[i]) > 1 / KERB.radius && !this.onBridge(this.s[i]);
      if (on && start < 0) start = i;
      if (!on && start >= 0) {
        const from = Math.max(0, start - KERB.pad);
        const to = Math.min(this.n, i + KERB.pad);
        out.push({ from, to, s0: this.s[from], s1: to >= this.n ? this.length : this.s[to] });
        start = -1;
      }
    }
    return out;
  }

  inKerb(s) {
    const ss = this.wrapS(s);
    for (const k of this.kerbSpans) if (ss >= k.s0 && ss <= k.s1) return true;
    return false;
  }

  // How far the rendered surface at (s, d) sits above the driving height heightAt(s, d): the
  // raised kerb hump through the corners, the gravel shoulder and grass verge falling away a
  // few centimetres outside the asphalt (trackMeshes.js profiles). Only the cars' visual
  // suspension uses it (wheels sit on the kerb they are drawn on); physics stays flat.
  surfaceOffset(s, d) {
    const ad = Math.abs(d);
    const hw = this.halfWidth;
    if (ad <= KERB.profile[0][0] + hw) return 0;
    if (this.rampHeight(s, d) > 0 || this.onBridge(s)) return 0;
    if (ad < hw + KERB.profile[KERB.profile.length - 1][0] && this.inKerb(s)) {
      const p = KERB.profile;
      for (let i = 0; i < p.length - 1; i++) {
        const a = hw + p[i][0];
        const b = hw + p[i + 1][0];
        if (ad <= b) return KERB.lift + p[i][1] + ((p[i + 1][1] - p[i][1]) * (ad - a)) / (b - a);
      }
    }
    if (ad <= hw) return 0;
    const gv = SHOULDER.gravel;
    if (ad <= hw + gv) return (SHOULDER.gravelDrop * (ad - hw)) / gv;
    if (this.def.urban) return SHOULDER.gravelDrop;
    const t = Math.min(1, (ad - hw - gv) / Math.max(0.1, this.shoulder - gv));
    return SHOULDER.gravelDrop + (SHOULDER.vergeDrop - SHOULDER.gravelDrop) * t;
  }

  // The corner whose apex window contains s, turning the way `dir` drifts (or any way if 0).
  apexAt(s, dir = 0) {
    for (const c of this.corners) {
      if (dir && c.dir !== dir) continue;
      const ds = this.delta(c.apexS, s);
      if (ds >= -APEX_WINDOW.before && ds <= APEX_WINDOW.after) return c;
    }
    return null;
  }

  wrapS(s) {
    const L = this.length;
    return ((s % L) + L) % L;
  }

  // Forward distance from a to b along the loop, in (-L/2, L/2].
  delta(a, b) {
    let d = b - a;
    const L = this.length;
    if (d > L / 2) d -= L;
    else if (d <= -L / 2) d += L;
    return d;
  }

  index(s) {
    const ss = this.wrapS(s);
    let i = Math.min(this.n - 1, Math.floor(ss / this.spacing));
    while (i > 0 && this.s[i] > ss) i--;
    while (i < this.n - 1 && this.s[i + 1] <= ss) i++;
    // One result object, refilled (callers read it at once): this runs many times a frame.
    const out = (this._ix ??= { i: 0, t: 0 });
    out.i = i;
    out.t = (ss - this.s[i]) / (this.s[i + 1] - this.s[i] || 1);
    return out;
  }

  // Road frame at arc length s: centre, tangent and right vector (horizontal).
  frame(s, out = {}) {
    const { i, t } = this.index(s);
    const j = (i + 1) % this.n;
    out.x = this.px[i] + (this.px[j] - this.px[i]) * t;
    out.y = this.py[i] + (this.py[j] - this.py[i]) * t;
    out.z = this.pz[i] + (this.pz[j] - this.pz[i]) * t;
    let tx = this.tx[i] + (this.tx[j] - this.tx[i]) * t;
    let tz = this.tz[i] + (this.tz[j] - this.tz[i]) * t;
    const len = Math.hypot(tx, tz) || 1;
    tx /= len;
    tz /= len;
    out.tx = tx;
    out.tz = tz;
    out.rx = -tz;
    out.rz = tx;
    out.i = i;
    return out;
  }

  point(s, d, target = new THREE.Vector3()) {
    const f = this.frame(s, this._f || (this._f = {}));
    return target.set(f.x + f.rx * d, this.heightAt(s, d), f.z + f.rz * d);
  }

  curvatureAt(s) {
    return this.curv[this.index(s).i];
  }

  speedAt(s) {
    return this.vmax[this.index(s).i];
  }

  // Jump ramp surface: rises along its length over [from, to] across the road, and falls away
  // to the road over RAMP_SIDE metres beyond either edge (a side slope, never a vertical step,
  // so a wheel or a car coming in from the side rides up and down it).
  rampHeight(s, d) {
    for (const r of this.ramps) {
      if (d <= r.from - RAMP_SIDE || d >= r.to + RAMP_SIDE) continue;
      const ds = this.delta(r.s0, s);
      if (ds < 0 || ds > r.length) continue;
      const k = Math.min(1, (d - (r.from - RAMP_SIDE)) / RAMP_SIDE, (r.to + RAMP_SIDE - d) / RAMP_SIDE);
      return r.height * (ds / r.length) * k;
    }
    return 0;
  }

  // On a ramp's climbing face (its full-height width, side slopes excluded).
  onRampFace(s, d) {
    for (const r of this.ramps) {
      if (d < r.from || d > r.to) continue;
      const ds = this.delta(r.s0, s);
      if (ds >= 0 && ds <= r.length) return true;
    }
    return false;
  }

  roadY(s) {
    const { i, t } = this.index(s);
    const j = (i + 1) % this.n;
    return this.py[i] + (this.py[j] - this.py[i]) * t;
  }

  heightAt(s, d) {
    return this.roadY(s) + this.rampHeight(s, d);
  }

  // Projects a world (x, z) onto the track. `hint` is the previous sample index (or -1).
  project(x, z, hint, out) {
    const n = this.n;
    let best = 0;
    let bestD = Infinity;
    if (hint >= 0) {
      for (let k = -14; k <= 14; k++) {
        const i = (hint + k + n) % n;
        const dx = this.px[i] - x;
        const dz = this.pz[i] - z;
        const d2 = dx * dx + dz * dz;
        if (d2 < bestD) {
          bestD = d2;
          best = i;
        }
      }
    }
    if (hint >= 0 && bestD <= 900) {
      // The window may have stopped short of the nearest sample (a hint far behind, e.g. from
      // a trail's lap mapping): walk on downhill until no neighbour is closer.
      for (let moved = true; moved; ) {
        moved = false;
        for (let step = -1; step <= 1; step += 2) {
          const i = (best + step + n) % n;
          const dx = this.px[i] - x;
          const dz = this.pz[i] - z;
          const d2 = dx * dx + dz * dz;
          if (d2 < bestD) {
            bestD = d2;
            best = i;
            moved = true;
          }
        }
      }
    }
    if (hint < 0 || bestD > 900) {
      for (let i = 0; i < n; i++) {
        const dx = this.px[i] - x;
        const dz = this.pz[i] - z;
        const d2 = dx * dx + dz * dz;
        if (d2 < bestD) {
          bestD = d2;
          best = i;
        }
      }
    }
    // Choose the segment on the correct side of the nearest sample.
    let a = best;
    let b = (best + 1) % n;
    let t = this.segT(a, b, x, z);
    if (t < 0) {
      b = a;
      a = (a - 1 + n) % n;
      t = this.segT(a, b, x, z);
    }
    t = Math.min(1, Math.max(0, t));
    const sx = this.px[b] - this.px[a];
    const sz = this.pz[b] - this.pz[a];
    const len = Math.hypot(sx, sz) || 1;
    const tx = sx / len;
    const tz = sz / len;
    const cx = this.px[a] + sx * t;
    const cz = this.pz[a] + sz * t;
    const sb = b === 0 ? this.length : this.s[b];
    out.i = a;
    out.s = this.s[a] + (sb - this.s[a]) * t;
    out.tx = tx;
    out.tz = tz;
    out.rx = -tz;
    out.rz = tx;
    out.d = (x - cx) * out.rx + (z - cz) * out.rz;
    out.roadY = this.py[a] + (this.py[b] - this.py[a]) * t;
    out.y = out.roadY + this.rampHeight(out.s, out.d);
    return out;
  }

  segT(a, b, x, z) {
    const sx = this.px[b] - this.px[a];
    const sz = this.pz[b] - this.pz[a];
    return ((x - this.px[a]) * sx + (z - this.pz[a]) * sz) / (sx * sx + sz * sz || 1);
  }
}
