import * as THREE from 'three';

// The driver's view of every car (versionCode 77): where the driver sits and what is round the
// glass, built per car from its own cockpit file and a short style entry (CABIN_STYLES).
//
// v76 fitted a frame to the cockpit files' glass. From a real seat that glass was far too far
// ahead (the header 1 m in front of the eye on some cars): the view was a slit under a big dark
// roof, the driver seemed to sit behind the car. Here the seat comes first, as in a real car:
//   - the eye 0.50-0.60 m behind the steering wheel's rim, its height from the wheel (the seat),
//     on the wheel's centre line (left-hand drive), looking a little down and a little in
//   - the headliner just over the head, the windscreen header a thin strip at the top of the
//     view, slim A-pillars from the windscreen's real base corners, the side glass with its door
//     frame and window line, a door-top cap
//   - glass you can see: a black frit band (dots fading into the glass) along every edge, a light
//     tint, a faint reflection of the dash in the windscreen's lower part, wipers parked at the
//     bottom
//   - a small rear-view mirror at the top, centre right (dark tinted glass)
//   - per car: halo (formula), roll cage (rally), screens (EV, SUV), A-pillar width, how raked
//     and how tall the glass is, trim colours
// The player body is still cut away inside the greenhouse (cabinFrame.js clipBox): nothing of its
// decimated roof shows. Everything here is in the car model's frame (x forward, y up, z right).
// Two meshes, two draws: the trim (unlit vertex colours with the light baked in, dimmed at night
// with the cabin) and the glass (one transparent draw over the whole greenhouse).

// Shades (linear). Soft-touch plastic, fabric headliner, satin black, chrome, carbon, wood.
const C = {
  headliner: [0.16, 0.16, 0.165],
  headlinerDark: [0.035, 0.036, 0.04],
  alcantara: [0.03, 0.03, 0.032],
  softTouch: [0.028, 0.029, 0.032],
  softTouchLight: [0.085, 0.08, 0.075],
  satinBlack: [0.012, 0.012, 0.014],
  rubber: [0.006, 0.006, 0.007],
  chrome: [0.55, 0.56, 0.58],
  carbon: [0.02, 0.021, 0.024],
  tan: [0.21, 0.12, 0.06],
  cage: [0.12, 0.12, 0.125],
  mirrorGlass: [0.02, 0.026, 0.034],
  wingGlass: [0.035, 0.045, 0.06],
  wiper: [0.008, 0.008, 0.009],
  halo: [0.012, 0.012, 0.013],
};

// Per car. Distances in metres, angles in degrees.
//   behind     eye behind the wheel's rim (nearest point)
//   above      eye above the wheel's top (the seat height: low supercar seat .. high SUV seat)
//   inset      eye toward the car's centre from the wheel's centre line
//   pitch, yaw where the eye looks: down, and in toward the centre (the wheel sits a little left)
//   headroom   headliner over the eye
//   header     the windscreen's top edge ahead of the eye (glass rake: upright GT .. canopy)
//   pillar     A-pillar face width; wipers 1 or 2; frit band widths (side, bottom, top)
export const CABIN_STYLES = {
  default: { behind: 0.55, above: 0.18, inset: 0.03, pitch: 7, yaw: 4, headroom: 0.135, header: 0.34, pillar: 0.055, wipers: 2, wing: null, wingCol: C.satinBlack, frit: [0.05, 0.07, 0.09], headliner: C.headliner, trim: C.softTouch, doorTop: C.softTouch, pillarTrim: C.headliner, wiperCol: C.wiper, beltTrim: C.satinBlack, tint: [0.62, 0.7, 0.68], mirror: [0.2, 0.055] },
  // 1960s GT: upright windscreen, thin chrome-edged pillars, tan leather door tops.
  'ag-aurelia': { wing: [0.55, 0.95, 0.865, 0.045, 0.055, 0.035], wingCol: C.chrome,  above: 0.19, header: 0.32, pillar: 0.04, headliner: [0.2, 0.19, 0.17], pillarTrim: [0.2, 0.19, 0.17], doorTop: C.tan, beltTrim: C.chrome, wiperCol: C.chrome, frit: [0.025, 0.035, 0.04], tint: [0.68, 0.74, 0.7], mirror: [0.2, 0.06] },
  // Late-60s muscle: long bonnet, chrome window line, black vinyl.
  'sv-stallion': { wing: [0.57, 1.025, 0.94, 0.045, 0.055, 0.04], wingCol: C.chrome,  above: 0.19, header: 0.34, pillar: 0.05, headliner: [0.06, 0.06, 0.065], pillarTrim: [0.06, 0.06, 0.065], doorTop: C.softTouch, beltTrim: C.chrome, wiperCol: C.chrome, frit: [0.03, 0.04, 0.05], mirror: [0.22, 0.06] },
  // 70s rally saloon: upright seat, big upright windscreen, thin cage tubes behind the pillars.
  'kz-kestrel': { wing: [0.59, 1.07, 0.905, 0.05, 0.055, 0.045],  behind: 0.52, above: 0.21, header: 0.3, pillar: 0.045, cage: true, headliner: [0.13, 0.13, 0.13], pillarTrim: [0.13, 0.13, 0.13], frit: [0.03, 0.04, 0.05], mirror: [0.18, 0.055] },
  // Modern SUV: high seat, tall glass, wide pillars, big mirror.
  'rb-ridgeback': { wing: [0.57, 1.345, 1.025, 0.1, 0.1, 0.085],  above: 0.22, pitch: 9, headroom: 0.15, header: 0.38, pillar: 0.085, headliner: [0.18, 0.175, 0.17], pillarTrim: [0.18, 0.175, 0.17], frit: [0.06, 0.08, 0.1], mirror: [0.27, 0.075] },
  // Modern EV: large windscreen, glass roof feel (header far ahead, dark tinted top band).
  'rp1-vanta': { wing: [0.58, 1.10, 1.04, 0.09, 0.065, 0.055],  above: 0.15, pitch: 9, header: 0.42, pillar: 0.07, headliner: C.headlinerDark, pillarTrim: [0.05, 0.05, 0.055], frit: [0.06, 0.08, 0.12], tint: [0.58, 0.66, 0.68], mirror: [0.22, 0.06] },
  // Mid-engine supercar: low seat, swept thin pillars, Alcantara, one wiper.
  'mz-monza': { wheel: 'flat', wing: [0.49, 0.945, 1.04, 0.12, 0.07, 0.11],  behind: 0.56, above: 0.15, headroom: 0.145, header: 0.42, pillar: 0.05, wipers: 1, headliner: C.alcantara, pillarTrim: C.alcantara, doorTop: C.carbon, frit: [0.05, 0.07, 0.08], mirror: [0.2, 0.055] },
  // Hypercar: lowest seat, canopy glass with a wide view, carbon, one wiper.
  'rpx-hyperion': { wheel: 'rect', wing: [0.495, 0.795, 0.99, 0.095, 0.06, 0.1],  behind: 0.58, above: 0.14, headroom: 0.15, header: 0.42, pillar: 0.045, wipers: 1, headliner: C.carbon, pillarTrim: C.carbon, doorTop: C.carbon, frit: [0.04, 0.06, 0.07], tint: [0.6, 0.66, 0.7], mirror: [0.18, 0.05] },
  // Formula: open, very low seat, eye just above the cockpit rim, thin centre halo.
  'tm-tempesta': { open: true, behind: 0.5, above: 0.04, inset: 0, yaw: 0, pitch: 2 },
};

export function cabinStyle(id) {
  return { ...CABIN_STYLES.default, ...(CABIN_STYLES[id] ?? {}) };
}

// The seat: the driver's eye (model frame) and where it looks, from the steering wheel's bounds
// (its rim: `rimX` the rim's nearest point, `top`, `cz` its centre line).
export function seatEye(wheel, style) {
  const eye = [wheel.rimX - style.behind, wheel.top + style.above, wheel.cz + Math.sign(-wheel.cz || 1) * style.inset];
  const r = Math.PI / 180;
  return { eye, view: { pitch: style.pitch * r, yaw: style.yaw * r * (wheel.cz < 0 ? 1 : -1) } };
}

// ----------------------------------------------------------------------------------------------
// Geometry helpers: triangles with position, a baked colour and, for glass, edge distances.

class Builder {
  constructor() {
    this.pos = [];
    this.col = [];
  }

  // Light baked into the colour: from above and ahead (the glass), a floor of ambient.
  shade(n, c, k = 1) {
    const l = Math.max(0, n.x * 0.35 + n.y * 0.85) * 0.55 + Math.max(0, -n.x) * 0.25 + 0.45;
    return [c[0] * l * k, c[1] * l * k, c[2] * l * k];
  }

  tri(a, b, c, col, k = 1) {
    const n = new THREE.Vector3().subVectors(new THREE.Vector3(...b), new THREE.Vector3(...a)).cross(new THREE.Vector3().subVectors(new THREE.Vector3(...c), new THREE.Vector3(...a))).normalize();
    const s = this.shade(n, col, k);
    const s2 = this.shade(n.clone().negate(), col, k);
    // Both faces are drawn; the side toward the eye takes its own light.
    const use = n.x * -1 + n.y * -0.2 >= 0 ? s : s2;
    for (const p of [a, b, c]) {
      this.pos.push(p[0], p[1], p[2]);
      this.col.push(...use);
    }
  }

  quad(a, b, c, d, col, k = 1) {
    this.tri(a, b, c, col, k);
    this.tri(a, c, d, col, k);
  }

  // A tube along points (round, `n` sides).
  tube(pts, r, col, n = 6) {
    const P = pts.map((p) => new THREE.Vector3(...p));
    for (let i = 0; i < P.length - 1; i++) {
      const d = new THREE.Vector3().subVectors(P[i + 1], P[i]).normalize();
      const u = Math.abs(d.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
      const a = new THREE.Vector3().crossVectors(d, u).normalize();
      const b = new THREE.Vector3().crossVectors(d, a).normalize();
      const ring = (p) => Array.from({ length: n }, (_, j) => {
        const t = (j / n) * Math.PI * 2;
        return p.clone().addScaledVector(a, Math.cos(t) * r).addScaledVector(b, Math.sin(t) * r).toArray();
      });
      const r0 = ring(P[i]);
      const r1 = ring(P[i + 1]);
      for (let j = 0; j < n; j++) this.quad(r0[j], r0[(j + 1) % n], r1[(j + 1) % n], r1[j], col);
    }
  }

  // A box from a centre, half sizes and axes (unit vectors).
  box(c, h, ax = [[1, 0, 0], [0, 1, 0], [0, 0, 1]], col, k = 1) {
    const [X, Y, Z] = ax.map((v) => new THREE.Vector3(...v));
    const o = new THREE.Vector3(...c);
    const p = (i, j, l) => o.clone().addScaledVector(X, i * h[0]).addScaledVector(Y, j * h[1]).addScaledVector(Z, l * h[2]).toArray();
    const f = [
      [p(-1, -1, -1), p(-1, 1, -1), p(-1, 1, 1), p(-1, -1, 1)],
      [p(1, -1, -1), p(1, -1, 1), p(1, 1, 1), p(1, 1, -1)],
      [p(-1, -1, -1), p(-1, -1, 1), p(1, -1, 1), p(1, -1, -1)],
      [p(-1, 1, -1), p(1, 1, -1), p(1, 1, 1), p(-1, 1, 1)],
      [p(-1, -1, -1), p(1, -1, -1), p(1, 1, -1), p(-1, 1, -1)],
      [p(-1, -1, 1), p(-1, 1, 1), p(1, 1, 1), p(1, -1, 1)],
    ];
    for (const q of f) this.quad(q[0], q[1], q[2], q[3], col, k);
  }

  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    return g;
  }
}

// Glass panels: a grid over four corners (bilinear, `bulge` pushes the middle outward), with the
// distance of each vertex to the panel's four edges in metres (`edge`: left, right, bottom, top)
// and the frit band widths (`frit`), for the glass shader.
class GlassBuilder {
  constructor() {
    this.pos = [];
    this.edge = [];
    this.frit = [];
    this.kind = [];
  }

  // Corners: bl, br, tr, tl. `out` the panel's outward direction for the bulge.
  panel(bl, br, tr, tl, { frit, kind = 0, bulge = 0, out = [1, 0, 0], nu = 8, nv = 4 }) {
    const V = (p) => new THREE.Vector3(...p);
    const [A, B, Cc, D] = [V(bl), V(br), V(tr), V(tl)];
    const O = V(out).normalize();
    const at = (u, v) => {
      const bot = A.clone().lerp(B, u);
      const top = D.clone().lerp(Cc, u);
      return bot.lerp(top, v).addScaledVector(O, bulge * 4 * u * (1 - u) * (0.6 + 0.4 * v));
    };
    const wB = A.distanceTo(B);
    const wT = D.distanceTo(Cc);
    const hL = A.distanceTo(D);
    const hR = B.distanceTo(Cc);
    const vert = (u, v) => {
      const p = at(u, v);
      const w = wB + (wT - wB) * v;
      const h = hL + (hR - hL) * u;
      this.pos.push(p.x, p.y, p.z);
      this.edge.push(u * w, (1 - u) * w, v * h, (1 - v) * h);
      this.frit.push(...frit);
      this.kind.push(kind);
    };
    for (let i = 0; i < nu; i++) {
      for (let j = 0; j < nv; j++) {
        const [u0, u1, v0, v1] = [i / nu, (i + 1) / nu, j / nv, (j + 1) / nv];
        for (const [u, v] of [[u0, v0], [u1, v0], [u1, v1], [u0, v0], [u1, v1], [u0, v1]]) vert(u, v);
      }
    }
    return at;
  }

  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('edge', new THREE.Float32BufferAttribute(this.edge, 4));
    g.setAttribute('frit', new THREE.Float32BufferAttribute(this.frit, 4));
    g.setAttribute('kind', new THREE.Float32BufferAttribute(this.kind, 1));
    return g;
  }
}

const lerp3 = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);

// The greenhouse round the seat. `fit`: the car's real glass (cabinFrame.js fitGlass: the
// windscreen's base, the side glass, the beltline), `eye` and `style` from seatEye/cabinStyle.
// Returns { trim, glass } geometries (model frame) and the points the rest of the cabin uses.
export function buildCabinKit(fit, eye, style, extra = {}) {
  const T = new Builder();
  const G = new GlassBuilder();
  const [ex, ey] = eye;
  const S = style;
  // Cabin half widths at the belt and at the roof (a little tumblehome).
  const w0 = Math.max(0.55, Math.min(fit.zMax - 0.05, fit.zb + 0.1));
  const w1 = w0 - 0.07;
  // Windscreen: the real base, the top at the seat's header.
  const xb = fit.xb;
  const yb = fit.yb;
  const yh = ey + S.headroom - 0.025;
  const xh = Math.min(ex + S.header, xb - 0.2);
  const sweepB = Math.min(0.22, (xb - ex) * 0.12);
  const base = (s) => [xb - sweepB, yb + 0.02, s * w0];
  const top = (s) => [xh - 0.06, yh - 0.015, s * w1];
  const belt = Math.min(fit.belt, yb) + 0.02;
  const xB = Math.min(ex - 0.25, fit.xB ?? ex - 0.45);
  // Windscreen glass (kind 0), bulged forward.
  const [fs, fb, ft] = S.frit;
  G.panel(base(-1), base(1), top(1), top(-1), { frit: [fs, fs, fb, ft], kind: 0, bulge: 0.06, out: [1, 0.25, 0], nu: 12, nv: 6 });
  // Side glass (kind 1): from the A-pillar back to the B-pillar, belt to roof rail.
  for (const s of [-1, 1]) {
    const bl = [Math.min(base(s)[0] - 0.05, xb - 0.25), belt, s * w0];
    const tl = top(s);
    const br = [xB, belt, s * (w0 + 0.005)];
    const tr = [xB + 0.05, yh - 0.025, s * w1];
    if (s < 0) G.panel(br, bl, tl, tr, { frit: [0.02, 0.025, 0.0, 0.02], kind: 1, nu: 6, nv: 3 });
    else G.panel(bl, br, tr, tl, { frit: [0.025, 0.02, 0.0, 0.02], kind: 1, nu: 6, nv: 3 });
    // Mirror sail: the dark triangle between the pillar's base and the side glass.
    T.quad(base(s), [xb, belt, s * w0], bl, lerp3(base(s), bl, 0.5), C.satinBlack);
  }
  // A-pillars: a face toward the driver (trim), a back face along the side glass, a rubber edge
  // where the windscreen meets it.
  for (const s of [-1, 1]) {
    const a = base(s);
    const b = top(s);
    const N = 5;
    for (let i = 0; i < N; i++) {
      const p0 = lerp3(a, b, i / N);
      const p1 = lerp3(a, b, (i + 1) / N);
      const wid = (t) => S.pillar * (1.15 - 0.3 * t);
      const inw = (p, t) => [p[0] - 0.035, p[1], p[2] - s * wid(t)];
      const back = (p) => [p[0] - 0.05, p[1] - 0.005, p[2] + s * 0.004];
      const t0 = i / N;
      const t1 = (i + 1) / N;
      T.quad(p0, p1, inw(p1, t1), inw(p0, t0), S.pillarTrim, 0.9);
      T.quad(inw(p0, t0), inw(p1, t1), back(p1), back(p0), S.pillarTrim, 0.75);
      // the windscreen's rubber edge, 1 cm
      T.quad(p0, p1, [p1[0] + 0.004, p1[1], p1[2] - s * 0.012], [p0[0] + 0.004, p0[1], p0[2] - s * 0.012], C.rubber);
    }
  }
  // Header: a thin strip over the windscreen's top edge, then the headliner over the head.
  const NZ = 10;
  const hl = (i, j) => {
    const u = -1 + (2 * j) / NZ;
    const x = xh - 0.06 - ((xh - 0.06 - (xB - 0.2)) * i) / 4;
    return [x - 0.03 * u * u, yh + 0.025 + 0.02 * (1 - u * u) * (i > 0 ? 1 : 0.3), u * w1];
  };
  for (let j = 0; j < NZ; j++) {
    const u0 = -1 + (2 * j) / NZ;
    const u1 = -1 + (2 * (j + 1)) / NZ;
    const e0 = top(-1).map((v, k) => (k === 2 ? u0 * w1 : v));
    const e1 = top(-1).map((v, k) => (k === 2 ? u1 * w1 : v));
    e0[0] -= 0.06 * u0 * u0 - 0.06;
    e1[0] -= 0.06 * u1 * u1 - 0.06;
    // header lip: from the glass's top edge up to the headliner, facing the driver
    T.quad(e0, e1, hl(0, j + 1), hl(0, j), S.headliner, 0.5);
    for (let i = 0; i < 4; i++) T.quad(hl(i, j), hl(i, j + 1), hl(i + 1, j + 1), hl(i + 1, j), S.headliner, 0.85 - 0.1 * i);
  }
  // Roof rails down to the side glass's top and the door frame round the side glass.
  for (const s of [-1, 1]) {
    T.quad(hl(0, s < 0 ? 0 : NZ), hl(4, s < 0 ? 0 : NZ), [xB - 0.2, yh - 0.03, s * w1], [xh - 0.06, yh - 0.03, s * w1], S.pillarTrim, 0.7);
    // door frame: a dark strip along the side glass's top edge
    const ft0 = [xh - 0.08, yh - 0.03, s * (w1 - 0.005)];
    const ft1 = [xB, yh - 0.03, s * (w1 - 0.005)];
    T.quad(ft0, ft1, [xB, yh - 0.055, s * (w1 - 0.003)], [xh - 0.1, yh - 0.055, s * (w1 - 0.003)], C.satinBlack);
    // door top: a soft cap inside the glass at the belt, with the window line on its outer edge
    const d0 = Math.min(xb - 0.2, base(s)[0] - 0.08);
    const d1 = xB - 0.1;
    const zo = s * (w0 - 0.005);
    const zi = s * (w0 - 0.09);
    T.quad([d0, belt, zo], [d1, belt, zo], [d1, belt - 0.012, zi], [d0, belt - 0.012, zi], S.doorTop, 1);
    T.quad([d0, belt - 0.012, zi], [d1, belt - 0.012, zi], [d1, belt - 0.12, zi + s * 0.01], [d0, belt - 0.12, zi + s * 0.01], S.doorTop, 0.6);
    T.quad([d0, belt + 0.012, zo + s * 0.004], [d1, belt + 0.012, zo + s * 0.004], [d1, belt, zo], [d0, belt, zo], S.beltTrim, 1.1);
  }
  // Wipers parked along the windscreen's base, just outside the glass.
  const wiperAt = (z0, len) => {
    // lying on the glass, just outside it: a point d metres up the glass from its base
    const onGlass = (d, lift, z) => [xb - d, yb + (d * (yh - yb)) / Math.max(0.05, xb - xh) + lift, z];
    const p0 = onGlass(0.02, 0.012, z0);
    const p1 = onGlass(0.07, 0.012, z0 - len);
    T.tube([p0, lerp3(p0, p1, 0.5), p1], 0.008, S.wiperCol, 5);
    // the blade: a little up the glass from the arm, its rubber edge on the glass
    const b0 = onGlass(0.045, 0.016, z0 + 0.03);
    const b1 = onGlass(0.09, 0.016, z0 - len);
    T.tube([b0, lerp3(b0, b1, 0.5), b1], 0.009, C.wiper, 5);
  };
  if (S.wipers === 1) wiperAt(w0 * 0.45, w0 * 1.1);
  else {
    wiperAt(w0 * 0.15, w0 * 0.72);
    wiperAt(w0 * 0.9, w0 * 0.75);
  }
  // Rear-view mirror: on the windscreen just under its top, near the centre (to the driver's
  // right), a stem up to the glass, a housing, dark glass toward the driver.
  {
    const [mw, mh] = S.mirror.map((v) => v * 0.82);
    const mx = Math.min(xh + 0.18, xb - 0.12);
    const my = yh - 0.03 - mh / 2 - (mx - xh) * 0.4;
    const mz = 0.03;
    T.tube([[mx + 0.05, my + mh / 2 + 0.05, mz], [mx + 0.03, my + mh * 0.2, mz]], 0.007, C.satinBlack, 5);
    T.box([mx + 0.015, my, mz], [0.018, mh / 2 + 0.007, mw / 2 + 0.007], [[1, 0, 0], [0, 1, 0], [0, 0, 1]], C.satinBlack);
    const g0 = [mx - 0.005, my - mh / 2, mz - mw / 2];
    const g1 = [mx - 0.005, my - mh / 2, mz + mw / 2];
    const g2 = [mx - 0.005, my + mh / 2, mz + mw / 2];
    const g3 = [mx - 0.005, my + mh / 2, mz - mw / 2];
    T.quad(g0, g3, g2, g1, C.mirrorGlass, 1.6);
  }
  // Rally cage: thin tubes behind the A-pillars, along the header and down the B-pillars.
  if (S.cage) {
    for (const s of [-1, 1]) {
      const a = lerp3(base(s), top(s), 0.12);
      const b = top(s);
      const inw = (p, k) => [p[0] - 0.045, p[1] - 0.015, p[2] - s * k];
      T.tube([[a[0] - 0.1, belt - 0.12, s * (w0 - 0.05)], inw(a, 0.045), inw(lerp3(a, b, 0.5), 0.045), inw(b, 0.04)], 0.016, C.cage, 8);
    }
  }
  // Door: the inner trim panel under the door top, down to the floor, with an armrest.
  for (const s of [-1, 1]) {
    const d0 = xb - 0.25;
    const d1 = xB - 0.1;
    const zi = s * (w0 - 0.09 + 0.01);
    T.quad([d0, belt - 0.12, zi], [d1, belt - 0.12, zi], [d1, belt - 0.55, zi - s * 0.02], [d0, belt - 0.55, zi - s * 0.02], S.doorTop, 0.45);
    T.box([ex + 0.1, belt - 0.2, s * (w0 - 0.14)], [0.2, 0.025, 0.05], undefined, S.doorTop, 0.7);
  }
  // Wing mirrors: clean housings with dark glass where the body's own are cut away.
  let mirrorBoxes = null;
  if (S.wing) {
    const [cx, cy, cz, hx, hy, hz] = S.wing;
    mirrorBoxes = [];
    for (const s of [-1, 1]) {
      mirrorBoxes.push(new THREE.Box3(new THREE.Vector3(cx - hx - 0.02, cy - hy - 0.02, s * cz - hz - 0.02), new THREE.Vector3(cx + hx + 0.02, cy + hy + 0.02, s * cz + hz + 0.02)));
      // stalk from the door's top to the housing
      T.tube([[cx - 0.02, belt + 0.01, s * (w0 + 0.02)], [cx, cy - hy * 0.4, s * (cz - hz * 0.6)]], 0.012, C.satinBlack, 6);
      // housing: a rounded shell (two boxes), the glass toward the back
      // housing: a rounded shell (a superellipse section along the car, tapering forward),
      // open at the back where the glass sits
      const ring = (x, k) => Array.from({ length: 14 }, (_, j) => {
        const a = (j / 14) * Math.PI * 2;
        const c = Math.cos(a);
        const sn = Math.sin(a);
        return [x, cy + Math.sign(sn) * Math.abs(sn) ** 0.55 * hy * k, s * cz + Math.sign(c) * Math.abs(c) ** 0.55 * hz * k];
      });
      const rings = [ring(cx - hx * 0.85, 1), ring(cx + hx * 0.1, 0.97), ring(cx + hx * 0.75, 0.75), ring(cx + hx, 0.35)];
      for (let r = 0; r < rings.length - 1; r++) for (let j = 0; j < 14; j++) T.quad(rings[r][j], rings[r][(j + 1) % 14], rings[r + 1][(j + 1) % 14], rings[r + 1][j], S.wingCol, 0.9);
      // the glass: a little inside the rim, a lighter sky at the top
      const gx = cx - hx * 0.8;
      const g = (a, b) => [gx, cy + a * hy * 0.86, s * cz + b * hz * 0.86];
      T.quad(g(-1, -1), g(0.1, -1), g(0.1, 1), g(-1, 1), C.wingGlass, 1.3);
      T.quad(g(0.1, -1), g(1, -1), g(1, 1), g(0.1, 1), C.wingGlass, 2.6);
      // the rim round the glass
      const rim = ring(cx - hx * 0.86, 1.0);
      const inner = ring(cx - hx * 0.8, 0.88);
      for (let j = 0; j < 14; j++) T.quad(rim[j], rim[(j + 1) % 14], inner[(j + 1) % 14], inner[j], C.satinBlack, 1);
    }
  }
  return { trim: T.geometry(), glass: G.geometry(), points: { xb, yb, xh, yh, w0, w1, belt, xB }, mirrorBoxes, ...extra };
}

// The open formula car: a thin halo over the cockpit (centre post ahead of the eye, the hoop
// above the head), nothing else: the car's own tub and nose are the rest.
export function buildHalo(eye) {
  const T = new Builder();
  const [ex, ey] = eye;
  const pts = [];
  // the hoop: from beside the head, forward over it, to the centre post
  for (let i = 0; i <= 10; i++) {
    const t = i / 10;
    const a = Math.PI * t;
    pts.push([ex - 0.05 + 0.42 * Math.sin(a / 2), ey + 0.12 - 0.02 * t, -0.27 * Math.cos(a) * (1 - 0.2 * t)]);
  }
  const L = [];
  const R = [];
  for (let i = 0; i <= 8; i++) {
    const a = (Math.PI / 2) * (i / 8);
    L.push([ex + 0.37 * Math.sin(a), ey + 0.1 + 0.02 * Math.sin(a), -0.27 * Math.cos(a)]);
    R.push([ex + 0.37 * Math.sin(a), ey + 0.1 + 0.02 * Math.sin(a), 0.27 * Math.cos(a)]);
  }
  T.tube(L, 0.022, C.halo, 8);
  T.tube(R, 0.022, C.halo, 8);
  // centre post down to the chassis ahead
  const front = [ex + 0.37, ey + 0.12, 0];
  T.tube([[ex + 0.37, ey + 0.1, 0], [ex + 0.55, ey - 0.05, 0], [ex + 0.62, ey - 0.25, 0]], 0.02, C.halo, 8);
  T.box(front, [0.03, 0.012, 0.035], undefined, C.halo);
  return { trim: T.geometry(), glass: null, points: null };
}

// The glass shader's parts (added to a MeshBasicMaterial): frit band with dots fading into the
// glass, a light tint, the dash's faint reflection low in the windscreen, a sun band at the top.
export const GLASS_VERTEX = {
  head: 'attribute vec4 edge;\nattribute vec4 frit;\nattribute float kind;\nvarying vec4 vEdge;\nvarying vec4 vFrit;\nvarying float vKind;\nvarying vec3 vViewDir;',
  body: 'vEdge = edge;\nvFrit = frit;\nvKind = kind;\nvViewDir = normalize(-mvPosition.xyz);',
};
export const GLASS_FRAGMENT = {
  head: 'uniform vec3 uTint;\nuniform float uGlassShade;\nvarying vec4 vEdge;\nvarying vec4 vFrit;\nvarying float vKind;\nvarying vec3 vViewDir;',
  body: `
  // distance into the frit band, per edge (metres; > 0 inside the band)
  vec4 into = vFrit - vEdge;
  float band = max(max(into.x, into.y), max(into.z, into.w));
  float solid = step(0.012, band);
  // dots fading out over the band's inner 1.2 cm, on a 6 mm grid
  vec2 g = vec2(vEdge.x, vEdge.z) / 0.006;
  float dotR = clamp((band + 0.012) / 0.012, 0.0, 1.0) * 0.62;
  float dots = step(length(fract(g) - 0.5), dotR) * step(-0.012, band);
  float frit = max(solid, dots) * step(0.0005, max(max(vFrit.x, vFrit.y), max(vFrit.z, vFrit.w)));
  // the dash's reflection: a soft grey glow low in the windscreen, streaked a little
  float low = vKind < 0.5 ? (1.0 - smoothstep(0.02, 0.32, vEdge.z)) * (0.75 + 0.25 * sin(vEdge.x * 9.0)) : 0.0;
  // the sun band: darker tint toward the top of the windscreen
  float sun = vKind < 0.5 ? 1.0 - smoothstep(0.05, 0.2, vEdge.w) : 0.0;
  vec3 col = uTint * 0.14 + vec3(0.16, 0.17, 0.18) * low;
  float a = 0.08 + 0.17 * low + 0.22 * sun;
  col = mix(col, vec3(0.02, 0.05, 0.07), sun * 0.8);
  col = mix(col, vec3(0.006, 0.006, 0.007), frit);
  a = mix(a, 1.0, frit);
  diffuseColor = vec4(col * uGlassShade, a);
`,
};

// ----------------------------------------------------------------------------------------------
// Screens and per-car pieces of the dash (v77): the EV's wide floating screen, the SUV's digital
// cluster and centre screen, the hypercar's wheel display. One canvas atlas (1024 x 512) drawn
// once: no live text, only the look of a lit screen (maps, rings, bars).

// Atlas cells (u0, v0, u1, v1; v up).
export const SCREEN_CELLS = {
  wide: [0, 0.5, 1, 1], // EV: wide screen, speed ring left, map right
  cluster: [0, 0, 0.5, 0.5], // SUV: digital cluster
  centre: [0.5, 0, 1, 0.5], // SUV: centre screen (map)
};

export function screenCanvas(doc = globalThis.document) {
  const c = doc?.createElement?.('canvas');
  if (!c?.getContext) return null;
  // drawn in a 1024 x 512 layout at half size: 0.5 MB on the GPU with no mipmaps (the screens
  // are a few hundred pixels wide on a phone), so the cockpit stays as light as v76's
  c.width = 512;
  c.height = 256;
  const g = c.getContext('2d');
  if (!g) return null;
  g.scale(0.5, 0.5);
  const map = (x, y, w, h) => {
    g.fillStyle = '#0d1620';
    g.fillRect(x, y, w, h);
    g.strokeStyle = '#1f3242';
    g.lineWidth = 6;
    for (let i = 0; i < 7; i++) {
      g.beginPath();
      g.moveTo(x + ((i * 53) % w), y);
      g.lineTo(x + ((i * 97 + 40) % w), y + h);
      g.stroke();
    }
    g.strokeStyle = '#2e6fa8';
    g.lineWidth = 9;
    g.beginPath();
    g.moveTo(x + w * 0.5, y + h);
    g.bezierCurveTo(x + w * 0.52, y + h * 0.6, x + w * 0.7, y + h * 0.5, x + w * 0.66, y + h * 0.1);
    g.stroke();
    g.fillStyle = '#e8f2ff';
    g.beginPath();
    g.moveTo(x + w * 0.5, y + h * 0.78);
    g.lineTo(x + w * 0.47, y + h * 0.88);
    g.lineTo(x + w * 0.53, y + h * 0.88);
    g.fill();
  };
  const ring = (x, y, r, k, col) => {
    g.lineWidth = r * 0.12;
    g.strokeStyle = '#1b2733';
    g.beginPath();
    g.arc(x, y, r, Math.PI * 0.75, Math.PI * 2.25);
    g.stroke();
    g.strokeStyle = col;
    g.beginPath();
    g.arc(x, y, r, Math.PI * 0.75, Math.PI * (0.75 + 1.5 * k));
    g.stroke();
  };
  const bars = (x, y, w, n, k, col) => {
    for (let i = 0; i < n; i++) {
      g.fillStyle = i / n < k ? col : '#1b2733';
      g.fillRect(x + (i * w) / n, y, w / n - 4, 10);
    }
  };
  // wide (top half of the canvas: y 0..256)
  g.fillStyle = '#05080b';
  g.fillRect(0, 0, 1024, 256);
  ring(150, 128, 82, 0.6, '#38c8ff');
  bars(270, 210, 220, 10, 0.7, '#4be38a');
  map(540, 18, 470, 220);
  // cluster (bottom left: y 256..512)
  g.fillStyle = '#05080b';
  g.fillRect(0, 256, 512, 256);
  ring(130, 384, 92, 0.55, '#38c8ff');
  ring(382, 384, 92, 0.4, '#ff8a3a');
  bars(196, 470, 120, 6, 0.8, '#4be38a');
  // centre (bottom right)
  map(512, 256, 512, 256);
  return c;
}

// Screen quads in the cabin's frame: a centre, a width and height, facing the eye, and an atlas
// cell. Returns a geometry with uv, or null.
export function screenGeometry(eye, list) {
  const pos = [];
  const uv = [];
  const E = new THREE.Vector3(...eye);
  for (const { c, w, h, cell, tilt = 0 } of list) {
    const C = new THREE.Vector3(...c);
    const f = new THREE.Vector3().subVectors(E, C).setY(0).normalize(); // toward the eye, level
    const right = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), f).normalize().negate();
    const up = new THREE.Vector3(0, 1, 0).applyAxisAngle(right, -tilt);
    const [u0, v0, u1, v1] = SCREEN_CELLS[cell];
    const P = (a, b) => C.clone().addScaledVector(right, a * w * 0.5).addScaledVector(up, b * h * 0.5).addScaledVector(f, 0.002);
    const q = [[P(-1, -1), u0, v0], [P(1, -1), u1, v0], [P(1, 1), u1, v1], [P(-1, -1), u0, v0], [P(1, 1), u1, v1], [P(-1, 1), u0, v1]];
    for (const [p, u, v] of q) {
      pos.push(p.x, p.y, p.z);
      uv.push(u, v);
    }
    // a thin black bezel behind it
  }
  if (!pos.length) return null;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  return g;
}

// Per-car screens from the wheel's bounds (rimX, top, cz) and the kit's points.
export function carScreens(id, wheel, eye) {
  const { rimX, top, cz } = wheel;
  if (id === 'rp1-vanta') {
    // a wide screen floating over the dash, from behind the wheel to past the centre
    return [{ c: [rimX + 0.36, top - 0.045, cz + 0.36], w: 0.6, h: 0.13, cell: 'wide', tilt: 0.25 }];
  }
  if (id === 'rb-ridgeback') {
    return [
      { c: [rimX + 0.28, top - 0.11, cz], w: 0.26, h: 0.12, cell: 'cluster', tilt: 0.25 },
      { c: [rimX + 0.4, top - 0.06, cz + 0.43], w: 0.26, h: 0.15, cell: 'centre', tilt: 0.2 },
    ];
  }
  return [];
}

// Bezels: a black frame behind each screen (in the trim mesh).
export function screenBezels(T, eye, list) {
  for (const { c, w, h, tilt = 0 } of list) {
    const C = new THREE.Vector3(...c);
    const f = new THREE.Vector3(...eye).sub(C).setY(0).normalize();
    T.box(C.clone().addScaledVector(f, -0.008).toArray(), [w / 2 + 0.012, h / 2 + 0.012, 0.008], [
      new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), f).normalize().negate().toArray(),
      new THREE.Vector3(0, 1, 0).applyAxisAngle(new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), f).normalize().negate(), -tilt).toArray(),
      f.toArray(),
    ], C_EXPORT.satinBlack, 1);
  }
}
export const C_EXPORT = C;
export { Builder };

// A replacement steering wheel in the wheel's own frame (it turns about local x; the rim lies
// in local y-z round `c` = [x, y, z], radius `R`). The hands keep their grip at 9 and 3.
//   flat   flat-bottomed sports wheel: Alcantara rim, red top marker, three carbon spokes and
//          two shift paddles behind it (mid-engine supercar)
export function buildWheel(kind, c, R) {
  const T = new Builder();
  const [cx, cy, cz] = c;
  if (kind === 'flat') {
    const pts = [];
    const N = 40;
    for (let i = 0; i <= N; i++) {
      const a = (i / N) * Math.PI * 2;
      const y = Math.max(-0.78 * R, R * Math.sin(a));
      pts.push([cx, cy + y, cz + R * Math.cos(a)]);
    }
    T.tube(pts, 0.017, C.alcantara, 8);
    // red marker at 12 o'clock
    T.box([cx - 0.003, cy + R, cz], [0.012, 0.012, 0.018], undefined, [0.5, 0.03, 0.02], 1.3);
    // spokes: 3, 9 and 6 o'clock, carbon
    for (const [dy, dz, ly, lz] of [[0, 1, 0.012, 0.5], [0, -1, 0.012, 0.5], [-1, 0, 0.5, 0.02]]) {
      T.box([cx + 0.012, cy + dy * R * 0.45, cz + dz * R * 0.5], [0.008, dy ? (R * 0.62) / 2 : 0.022, dz ? (R * 0.68) / 2 : 0.03], undefined, C.carbon, 1.2);
      void ly;
      void lz;
    }
    // hub
    T.box([cx + 0.02, cy, cz], [0.018, 0.045, 0.06], undefined, C.carbon, 1.2);
    // paddles behind the rim, at 3 and 9 o'clock, a little above
    for (const s of [-1, 1]) {
      T.box([cx + 0.04, cy + R * 0.25, cz + s * R * 0.82], [0.004, 0.05, 0.035], undefined, [0.25, 0.25, 0.26], 1.1);
    }
  }
  if (kind === 'rect') {
    // hypercar: a rectangular racing wheel, grips at the sides, a carbon plate with a display
    // and coloured buttons, shift lights over the display, paddles behind
    const hw = R;
    const hh = R * 0.62;
    for (const s of [-1, 1]) {
      // grip: a thick bar, flaring at the top and bottom
      T.tube([[cx, cy - hh, cz + s * hw * 0.86], [cx, cy - hh * 0.5, cz + s * hw], [cx, cy + hh * 0.5, cz + s * hw], [cx, cy + hh, cz + s * hw * 0.9]], 0.021, C.alcantara, 8);
      T.box([cx + 0.04, cy + hh * 0.35, cz + s * hw * 0.7], [0.004, 0.055, 0.04], undefined, [0.25, 0.25, 0.26], 1.1);
    }
    T.tube([[cx, cy + hh, cz - hw * 0.9], [cx, cy + hh * 1.05, cz], [cx, cy + hh, cz + hw * 0.9]], 0.012, C.carbon, 6);
    T.tube([[cx, cy - hh, cz - hw * 0.86], [cx, cy - hh * 1.02, cz], [cx, cy - hh, cz + hw * 0.86]], 0.012, C.carbon, 6);
    T.box([cx + 0.014, cy, cz], [0.01, hh * 0.92, hw * 0.82], undefined, C.carbon, 1.4);
    // display
    T.box([cx + 0.002, cy + hh * 0.12, cz], [0.004, hh * 0.32, hw * 0.34], undefined, [0.01, 0.015, 0.02], 1);
    T.box([cx - 0.001, cy + hh * 0.14, cz], [0.002, hh * 0.12, hw * 0.07], undefined, [0.9, 0.9, 0.95], 2.5);
    // shift lights: green, red, blue
    for (let i = 0; i < 9; i++) {
      const col = i < 3 ? [0.05, 0.8, 0.2] : i < 6 ? [0.95, 0.1, 0.05] : [0.1, 0.3, 1.0];
      T.box([cx - 0.001, cy + hh * 0.55, cz + (i - 4) * hw * 0.085], [0.003, 0.006, hw * 0.03], undefined, col, 2);
    }
    // buttons
    for (const [a, b, col] of [[-0.45, -0.55, [0.9, 0.5, 0.05]], [-0.45, 0.55, [0.05, 0.5, 0.9]], [-0.7, -0.3, [0.85, 0.85, 0.85]], [-0.7, 0.3, [0.85, 0.1, 0.1]], [0.15, -0.6, [0.2, 0.8, 0.3]], [0.15, 0.6, [0.85, 0.85, 0.85]]]) {
      T.box([cx - 0.002, cy + a * hh, cz + b * hw], [0.006, 0.011, 0.011], undefined, col, 1.5);
    }
  }
  return T.geometry();
}
