// Contact between oriented boxes on the ground plane: cars are boxes of their model's real
// length and width (Vehicle.size), so corners touch where the bodywork does. Pure geometry,
// no allocation per call (one result object, refilled): it runs for every pair of cars every
// physics step.

// A box: centre (x, z), heading h (nose along (cos h, -sin h) like Vehicle), half length hl,
// half width hw.

const out = { depth: 0, nx: 0, nz: 0, px: 0, pz: 0 };
const AXES = new Float64Array(8);
const CORNERS = [[1, 1], [1, -1], [-1, 1], [-1, -1]];

function radius(h, hl, hw, nx, nz) {
  const fx = Math.cos(h);
  const fz = -Math.sin(h);
  return hl * Math.abs(fx * nx + fz * nz) + hw * Math.abs(-fz * nx + fx * nz);
}

// Deepest point of box (x, z, h, hl, hw) along direction (dx, dz): the corner (or the middle of
// the edge when two corners tie) furthest that way. Writes px, pz, and in `edge` the two
// corners when it is an edge (edge.n = 2).
const edge = { n: 0, ax: 0, az: 0, bx: 0, bz: 0 };
function support(x, z, h, hl, hw, dx, dz) {
  const fx = Math.cos(h);
  const fz = -Math.sin(h);
  const rx = -fz;
  const rz = fx;
  let best = -Infinity;
  let sx = 0;
  let sz = 0;
  let n = 0;
  for (let i = 0; i < 4; i++) {
    const a = CORNERS[i][0];
    const l = CORNERS[i][1];
    const cx = x + fx * hl * a + rx * hw * l;
    const cz = z + fz * hl * a + rz * hw * l;
    const p = cx * dx + cz * dz;
    if (p > best + 0.02) {
      best = p;
      sx = cx;
      sz = cz;
      n = 1;
      edge.ax = cx;
      edge.az = cz;
    } else if (p > best - 0.02) {
      sx += cx;
      sz += cz;
      n += 1;
      best = Math.max(best, p);
      edge.bx = cx;
      edge.bz = cz;
    }
  }
  edge.n = n;
  out.px = sx / n;
  out.pz = sz / n;
}

// Edge against face: the contact is the middle of the part of the incident edge that lies
// over the reference face (box rx, rz, rh, rhl, rhw), not the middle of the whole edge, so a
// car that hits another's tail half-on is pushed on the side it hit (and turns).
function clipEdge(rx0, rz0, rh, rhl, rhw, nx, nz) {
  if (edge.n !== 2) return;
  const tx = -nz;
  const tz = nx;
  const c = rx0 * tx + rz0 * tz;
  const r = radius(rh, rhl, rhw, tx, tz);
  const a = edge.ax * tx + edge.az * tz;
  const b = edge.bx * tx + edge.bz * tz;
  const lo = Math.max(Math.min(a, b), c - r);
  const hi = Math.min(Math.max(a, b), c + r);
  if (hi < lo) return;
  const mid = (lo + hi) / 2;
  const shift = mid - (a + b) / 2;
  out.px += tx * shift;
  out.pz += tz * shift;
}

// Separating-axis test of boxes A and B. Returns null when apart, else (one shared object)
// { depth, nx, nz } with the unit normal pointing from A to B, and (px, pz) the contact point.
export function boxContact(ax, az, ah, ahl, ahw, bx, bz, bh, bhl, bhw) {
  AXES[0] = Math.cos(ah);
  AXES[1] = -Math.sin(ah);
  AXES[2] = -AXES[1];
  AXES[3] = AXES[0];
  AXES[4] = Math.cos(bh);
  AXES[5] = -Math.sin(bh);
  AXES[6] = -AXES[5];
  AXES[7] = AXES[4];
  const dx = bx - ax;
  const dz = bz - az;
  let depth = Infinity;
  let nx = 0;
  let nz = 0;
  let fromA = true;
  for (let k = 0; k < 4; k++) {
    const ux = AXES[2 * k];
    const uz = AXES[2 * k + 1];
    const c = dx * ux + dz * uz;
    const o = radius(ah, ahl, ahw, ux, uz) + radius(bh, bhl, bhw, ux, uz) - Math.abs(c);
    if (o <= 0) return null;
    // Prefer A's axes on a near tie, so the result does not flicker between faces.
    if (o < depth - 1e-6) {
      depth = o;
      const s = c < 0 ? -1 : 1;
      nx = ux * s;
      nz = uz * s;
      fromA = k < 2;
    }
  }
  // Contact point: the other box's deepest corner into the face that separates them least.
  if (fromA) {
    support(bx, bz, bh, bhl, bhw, -nx, -nz);
    clipEdge(ax, az, ah, ahl, ahw, nx, nz);
  } else {
    support(ax, az, ah, ahl, ahw, nx, nz);
    clipEdge(bx, bz, bh, bhl, bhw, nx, nz);
  }
  out.depth = depth;
  out.nx = nx;
  out.nz = nz;
  return out;
}

// Is the point (x, z) inside the box, grown by `margin` (metres)? Returns how far inside it
// is along the box's nearest side (> 0 inside), and that side's outward normal in nx, nz.
const inside = { depth: 0, nx: 0, nz: 0 };
export function pointInBox(x, z, bx, bz, bh, bhl, bhw, margin = 0) {
  const fx = Math.cos(bh);
  const fz = -Math.sin(bh);
  const dx = x - bx;
  const dz = z - bz;
  const a = dx * fx + dz * fz;
  const l = dx * -fz + dz * fx;
  const da = bhl + margin - Math.abs(a);
  const dl = bhw + margin - Math.abs(l);
  if (da <= 0 || dl <= 0) return null;
  if (da < dl) {
    const s = a < 0 ? -1 : 1;
    inside.nx = fx * s;
    inside.nz = fz * s;
    inside.depth = da;
  } else {
    const s = l < 0 ? -1 : 1;
    inside.nx = -fz * s;
    inside.nz = fx * s;
    inside.depth = dl;
  }
  return inside;
}

// Car contact by momentum (versionCode 80): each car has its real mass (data/carPhysics.js)
// and the yaw inertia of its footprint, and the hit is an impulse at the contact point.
//   restitution  how much of the closing speed comes back as bounce: car bodies crumple and
//                 rub, they do not bounce like balls
//   friction     sliding friction between the two bodies: a side-swipe scrubs speed off both
//                and drags their noses together
//   spin         how much of the physical yaw from an off-centre hit reaches the car (the rest
//                is soaked up by the tyres, so a nudge turns it, not spins it round)
//   maxSpin      the most one contact turns a car (rad/s)
//   maxPush      the most overlap resolved per step (m), shared by inverse mass
//   separate     the speed (m/s per metre of overlap, at most `maxSeparate`) two cars still
//                inside each other drift apart at, so they never stick
//   airClear     how far per step a car in the air over another drifts clear of it (m)
export const CONTACT = { restitution: 0.18, friction: 0.32, spin: 0.15, maxSpin: 0.5, maxPush: 0.8, separate: 4, maxSeparate: 1.5, airClear: 0.3 };
// Height gap below which a car in the air above another is eased clear before it lands.
const AIRBORNE_CLEAR = 3.4;
// Moment arm of a unit impulse along direction (ux, uz) applied at (rx, rz): rz ux - rx uz.
const arm = (rx, rz, ux, uz) => rz * ux - rx * uz;
// A car's footprint corner radius (the reach of its box from the centre), kept on its size.
const cornerReach = (size) => size.reach ?? (size.reach = Math.hypot(size.halfLength, size.halfWidth));
const clampSpin = (w) => Math.max(-CONTACT.maxSpin, Math.min(CONTACT.maxSpin, w));
const massOf = (v) => v.mass ?? 1500;
const inertiaOf = (v) => v.inertia ?? (massOf(v) * (4 * v.size.halfLength ** 2 + 4 * v.size.halfWidth ** 2)) / 12;

// Two cars (Vehicles) touching: pushed apart along the face they overlap least through (the
// lighter car moves further), then an impulse at the contact point along that normal (bounce)
// and across it (friction), each car's velocity changing by impulse / mass and its yaw by the
// impulse's moment about its centre / inertia. A 2350 kg SUV leaning on a 740 kg open-wheeler
// moves it three times as far as it moves itself. Boxes of each car's real size (Vehicle.size);
// no randomness, so a race replays the same and two cars can't end a step inside each other
// (C5).
export function collideCars(a, b) {
  const dx0 = b.pos.x - a.pos.x;
  const dz0 = b.pos.z - a.pos.z;
  // Quick reject on the boxes' circumscribed circles (corner to corner counts too).
  const reach = cornerReach(a.size) + cornerReach(b.size);
  const dy = Math.abs(a.pos.y - b.pos.y);
  if (dx0 * dx0 + dz0 * dz0 > reach * reach || dy > AIRBORNE_CLEAR) return;
  const c = boxContact(a.pos.x, a.pos.z, a.heading, a.size.halfLength, a.size.halfWidth, b.pos.x, b.pos.z, b.heading, b.size.halfLength, b.size.halfWidth);
  if (!c) return;
  const { nx, nz, px, pz, depth } = c;
  if (dy > 1.8) {
    // One car flying over the other (a jump): no hit at this height, but the one in the air
    // drifts clear sideways as it comes down, so it lands beside the other car, not inside it.
    const top = a.pos.y > b.pos.y ? a : b;
    if (!top.airborne) return;
    const sign = top === a ? -1 : 1;
    const step = Math.min(depth, CONTACT.airClear);
    top.pos.x += nx * step * sign;
    top.pos.z += nz * step * sign;
    return;
  }
  const ma = massOf(a);
  const mb = massOf(b);
  const ia = 1 / ma;
  const ib = 1 / mb;
  const share = ia / (ia + ib); // A's part of the separation
  const push = Math.min(depth, CONTACT.maxPush);
  a.pos.x -= nx * push * share;
  a.pos.z -= nz * push * share;
  b.pos.x += nx * push * (1 - share);
  b.pos.z += nz * push * (1 - share);
  // Lever arms from each centre to the contact point; a point's velocity is v + w (rz, -rx)
  // (yaw w about +y, heading convention of Vehicle).
  const rax = px - a.pos.x;
  const raz = pz - a.pos.z;
  const rbx = px - b.pos.x;
  const rbz = pz - b.pos.z;
  const wa = a.yawRate;
  const wb = b.yawRate;
  const rvx = b.vel.x + wb * rbz - (a.vel.x + wa * raz);
  const rvz = b.vel.y - wb * rbx - (a.vel.y - wa * rax);
  const rel = rvx * nx + rvz * nz;
  if (rel >= 0) {
    // Still overlapping but not closing: ease them apart so they cannot stay stuck together.
    if (depth > 0.05) {
      const sep = Math.min(CONTACT.maxSeparate, depth * CONTACT.separate) - rel;
      if (sep > 0) {
        a.vel.x -= nx * sep * share;
        a.vel.y -= nz * sep * share;
        b.vel.x += nx * sep * (1 - share);
        b.vel.y += nz * sep * (1 - share);
      }
    }
    return;
  }
  const Ia = inertiaOf(a);
  const Ib = inertiaOf(b);
  const an = arm(rax, raz, nx, nz);
  const bn = arm(rbx, rbz, nx, nz);
  const kn = ia + ib + (an * an) / Ia + (bn * bn) / Ib;
  const j = (-(1 + CONTACT.restitution) * rel) / kn;
  // Friction along the contact face, at most friction x the normal impulse.
  const tx = -nz;
  const tz = nx;
  const relT = rvx * tx + rvz * tz;
  const at = arm(rax, raz, tx, tz);
  const bt = arm(rbx, rbz, tx, tz);
  const kt = ia + ib + (at * at) / Ia + (bt * bt) / Ib;
  const jt = Math.max(-CONTACT.friction * j, Math.min(CONTACT.friction * j, -relT / kt));
  // Impulse on B is +J, on A -J (J = n j + t jt).
  const Jx = nx * j + tx * jt;
  const Jz = nz * j + tz * jt;
  a.vel.x -= Jx * ia;
  a.vel.y -= Jz * ia;
  b.vel.x += Jx * ib;
  b.vel.y += Jz * ib;
  a.yawRate += clampSpin((arm(rax, raz, -Jx, -Jz) / Ia) * CONTACT.spin);
  b.yawRate += clampSpin((arm(rbx, rbz, Jx, Jz) / Ib) * CONTACT.spin);
  // What each car felt, for the sound, camera shake and the drivers' reaction: its own change
  // of speed (the light car feels the hit, the heavy one barely), scaled so two equal cars
  // report the closing speed as before.
  const felt = (Math.hypot(Jx, Jz) * 2) / (1 + CONTACT.restitution);
  a.emit('bump', felt * ia);
  b.emit('bump', felt * ib);
  a.contact = Math.max(a.contact ?? 0, felt * ia);
  b.contact = Math.max(b.contact ?? 0, felt * ib);
}
