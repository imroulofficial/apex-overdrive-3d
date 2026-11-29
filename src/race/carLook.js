import * as THREE from 'three';

// versionCode 79: the cars belong to the track's world. Everything here is material settings,
// uniforms and one more instanced draw; no car geometry changes and nothing is created while a
// race runs (programs compile in Race.warmUp, the grids below are built while the race prepares).
//
//  - Paint: the albedo of very light or very saturated paint is held to what real lacquer
//    reflects (no paint brighter than the white line on the road), in the shader, so liveries,
//    factory colours and the garage's swatches all pass through it.
//  - Local light: cars take the colour of the street lights, neon and tunnel lamps they drive
//    under (LocalLights: a grid along the road built from the scenery's own light pools), as a
//    soft top-down light in their shading. By day it is zero.
//  - Tyres and rims: rubber is a dusty dark grey, never plastic black; rims pick up brake dust.
//  - Ground contact (ContactShadows): a soft footprint under every car and a dark patch at
//    every tyre; for cars without a shadow-map shadow (rivals, the low tier) the footprint leans
//    and stretches away from the sun like the shadow would.

// Paint: luminance above KNEE rolls off (soft shoulder), saturation is trimmed slightly.
export const PAINT = { knee: 0.42, shoulder: 0.3, saturation: 0.9 };
// Dusty tyre rubber (linear) and the brake dust on rims.
export const TYRE = { color: new THREE.Color(0.052, 0.049, 0.046), floor: 0.035, roughness: 0.94 };
export const RIM = { dust: new THREE.Color(0.6, 0.57, 0.53), amount: 0.18, minRoughness: 0.34 };
// How strongly a light pool lights a car body (pools are drawn additively on the road at k).
export const LOCAL = { gain: 2.4 };

const TAME = /* glsl */ `
vec3 apexTamePaint( vec3 c ) {
  float l = dot( c, vec3( 0.2126, 0.7152, 0.0722 ) );
  vec3 g = mix( vec3( l ), c, ${PAINT.saturation.toFixed(3)} );
  float k = ${PAINT.knee.toFixed(3)};
  float t = l > k ? k + ( l - k ) * ${PAINT.shoulder.toFixed(3)} / ( 1.0 + ( l - k ) * 2.0 ) : l;
  return g * ( l > 1e-4 ? t / l : 1.0 );
}
`;

// The same curve on the CPU (paint folded into an atlas's vertex colours on the low tier).
export function tamePaintColor(c, out = new THREE.Color()) {
  const l = 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
  const s = PAINT.saturation;
  const k = PAINT.knee;
  const t = l > k ? k + ((l - k) * PAINT.shoulder) / (1 + (l - k) * 2) : l;
  const f = l > 1e-4 ? t / l : 1;
  return out.setRGB((l + (c.r - l) * s) * f, (l + (c.g - l) * s) * f, (l + (c.b - l) * s) * f);
}

// One car's look uniforms: the local light it is under (linear RGB, 0 by day).
export function carLookUniforms() {
  return { uLocal: { value: new THREE.Color(0, 0, 0) } };
}

// Hooks a car material (standard or physical; vertex PBR atlases included) into the world:
// the local light term, and for paint the albedo shoulder. Idempotent; chains the material's
// own onBeforeCompile and program key.
export function blendIntoWorld(mat, look, { paint = false } = {}) {
  if (!mat || mat.userData.carLook || !(mat.isMeshStandardMaterial || mat.isMeshPhysicalMaterial)) return mat;
  mat.userData.carLook = look;
  const prev = mat.onBeforeCompile;
  mat.onBeforeCompile = (shader, renderer) => {
    prev?.call(mat, shader, renderer);
    shader.uniforms.uLocal = look.uLocal;
    let fs = shader.fragmentShader.replace('#include <common>', `#include <common>\nuniform vec3 uLocal;\n${paint ? TAME : ''}`);
    if (paint) fs = fs.replace('#include <lights_physical_fragment>', 'diffuseColor.rgb = apexTamePaint( diffuseColor.rgb );\n#include <lights_physical_fragment>');
    // The pools of light are on the road under the car: they light the roof and bonnet most,
    // the flanks less and wrap a little under the sills.
    fs = fs.replace(
      '#include <lights_fragment_end>',
      `#include <lights_fragment_end>
  {
    vec3 upV = normalize( ( viewMatrix * vec4( 0.0, 1.0, 0.0, 0.0 ) ).xyz );
    float wrapUp = 0.4 + 0.6 * clamp( dot( normal, upV ) * 0.5 + 0.5, 0.0, 1.0 );
    reflectedLight.indirectDiffuse += uLocal * wrapUp * BRDF_Lambert( material.diffuseColor );
  }`,
    );
    shader.fragmentShader = fs;
  };
  const key = mat.customProgramCacheKey.bind(mat);
  mat.customProgramCacheKey = () => `${key()}|look${paint ? '-paint' : ''}`;
  mat.needsUpdate = true;
  return mat;
}

// Dust on a baked wheel part (vertex colour + pbr attributes, see render/vertexPbr.js), by the
// model's material name ('Tyre', 'Rim' in every roster car).
export function dustWheelPart(g, mat) {
  const name = mat?.name ?? '';
  const col = g.attributes.color;
  const pbr = g.attributes.pbr;
  if (!col || !pbr) return g;
  if (/tyre|tire/i.test(name)) {
    const t = TYRE.color;
    for (let i = 0; i < col.count; i++) {
      // Keep the sidewall lettering / tread shading (the baked colour), lifted to dust.
      const l = Math.max(TYRE.floor, (col.getX(i) + col.getY(i) + col.getZ(i)) / 3);
      const k = Math.min(1.6, l / 0.05);
      col.setXYZ(i, t.r * k, t.g * k, t.b * k);
      pbr.setXY(i, Math.max(pbr.getX(i), TYRE.roughness), 0);
    }
  } else if (/(^|[^a-z])rims?([^a-z]|$)/i.test(name)) {
    const d = RIM.dust;
    const a = RIM.amount;
    for (let i = 0; i < col.count; i++) {
      col.setXYZ(i, col.getX(i) * (1 - a + a * d.r), col.getY(i) * (1 - a + a * d.g), col.getZ(i) * (1 - a + a * d.b));
      pbr.setX(i, Math.max(pbr.getX(i), RIM.minRoughness));
    }
  }
  return g;
}

// Light the cars drive under: a grid along the forward road (every STEP metres, LANES columns
// across it) of the summed light pools around each point, built once per track. `pools` are
// { s, d, r, color, k } like the Neon City's (race/neonPieces.js buildLightPools); a tunnel
// adds its lamps' sodium light (alpine). Queried per car per frame, without allocating.
const STEP = 2;
const LANES = 5;
export class LocalLights {
  constructor(track, pools = [], { tunnels = null } = {}) {
    this.track = track;
    const list = [...pools];
    if (tunnels) {
      const L = track.length;
      for (const t of tunnels) for (let s = t.from * L + 3; s < t.to * L - 3; s += 7) list.push({ s, d: 0, r: 7.5, color: 0xffc27a, k: 0.55 });
    }
    this.empty = list.length === 0;
    this.rows = Math.ceil(track.length / STEP);
    // Cover (0..1) per row: inside a tunnel the sun casts nothing on the cars.
    this.cover = new Float32Array(this.rows);
    for (const t of tunnels ?? []) {
      const s0 = t.from * track.length;
      const s1 = t.to * track.length;
      for (let i = 0; i < this.rows; i++) {
        const s = i * STEP;
        const k = THREE.MathUtils.smoothstep(s, s0 - 4, s0 + 14) * (1 - THREE.MathUtils.smoothstep(s, s1 - 14, s1 + 4));
        this.cover[i] = Math.max(this.cover[i], k);
      }
    }
    this.span = track.halfWidth + 2;
    this.grid = new Float32Array(this.empty ? 0 : this.rows * LANES * 3);
    if (this.empty) return;
    const c = new THREE.Color();
    for (const p of list) {
      c.set(p.color).multiplyScalar((p.k ?? 1) * LOCAL.gain);
      const r = p.r;
      const i0 = Math.floor((p.s - r) / STEP);
      const i1 = Math.ceil((p.s + r) / STEP);
      for (let i = i0; i <= i1; i++) {
        const ds = i * STEP - p.s;
        const row = ((i % this.rows) + this.rows) % this.rows;
        for (let j = 0; j < LANES; j++) {
          const d = -this.span + (2 * this.span * j) / (LANES - 1);
          const q = Math.hypot(ds, d - p.d) / r;
          if (q >= 1) continue;
          // The pool texture's falloff: bright core, soft edge.
          const w = (1 - q * q) * (1 - q * q);
          const o = (row * LANES + j) * 3;
          this.grid[o] += c.r * w;
          this.grid[o + 1] += c.g * w;
          this.grid[o + 2] += c.b * w;
        }
      }
    }
    this.proj = { i: -1 };
  }

  // Light at world (x, z) into `out` (a THREE.Color). `hint` keeps the projection's last index.
  at(x, z, hint, out) {
    if (this.empty) return out.setRGB(0, 0, 0);
    const p = this.track.project(x, z, hint.i ?? -1, hint);
    const s = this.track.wrapS(p.s) / STEP;
    const i = Math.floor(s);
    const fs = s - i;
    const fj = Math.max(0, Math.min(LANES - 1.001, ((p.d + this.span) / (2 * this.span)) * (LANES - 1)));
    const j = Math.floor(fj);
    const fd = fj - j;
    const g = this.grid;
    const i0 = i % this.rows;
    const i1 = (i + 1) % this.rows;
    hint.cover = this.cover[i0] * (1 - fs) + this.cover[i1] * fs;
    const r0 = i0 * LANES;
    const r1 = i1 * LANES;
    let r = 0;
    let gg = 0;
    let b = 0;
    for (let k = 0; k < 4; k++) {
      const o = ((k < 2 ? r0 : r1) + j + (k & 1)) * 3;
      const w = (k < 2 ? 1 - fs : fs) * (k & 1 ? fd : 1 - fd);
      r += g[o] * w;
      gg += g[o + 1] * w;
      b += g[o + 2] * w;
    }
    return out.setRGB(r, gg, b);
  }
}

// How much the sun shapes shadows under this weather: 0 at night and under heavy cloud, up to 1
// in clear sun (data/weather.js sun intensity and elevation).
export function sunShadowLevel(w) {
  const i = THREE.MathUtils.clamp((w.sun.intensity - 0.6) / 1.6, 0, 1);
  const e = THREE.MathUtils.smoothstep(w.sun.elevation, 0.03, 0.2);
  return i * e;
}

// ---------------------------------------------------------------------------
// Contact shadows: one instanced draw of soft footprints (a rounded rectangle the size of
// each car) and one of tyre patches, multiplied into the road. A car without a shadow-map
// shadow gets a footprint that leans away from the sun and stretches with the sun's height.
// ---------------------------------------------------------------------------

// The shapes are computed in the shader from the quad's own uv (no textures to upload):
// a rounded rectangle for a car's footprint, an ellipse for a tyre patch.
const SHAPES = {
  footprint: /* glsl */ `
    vec2 q = abs( vShape - 0.5 );
    vec2 e = max( q - vec2( 0.4 - 0.12, 0.35 - 0.12 ), 0.0 );
    float dist = length( e ) - 0.12;
    float a = 0.9 * ( 1.0 - smoothstep( -0.07, 0.1, dist ) );`,
  tyre: /* glsl */ `
    float r = length( ( vShape - 0.5 ) * 2.0 );
    float a = 0.95 * ( 1.0 - smoothstep( 0.15, 1.0, r ) );`,
};

// A multiply decal: the shape's coverage times the instance's darkness (instance colour, red).
function multiplyMaterial(shape) {
  const mat = new THREE.MeshBasicMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.MultiplyBlending,
    premultipliedAlpha: true,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    toneMapped: false,
    fog: false,
  });
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying vec2 vShape;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvShape = uv;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vShape;')
      .replace('#include <dithering_fragment>', `#include <dithering_fragment>\n{${SHAPES[shape]}\n  gl_FragColor = vec4( vec3( 1.0 - a * vColor.r ), 1.0 );\n}`);
  };
  mat.customProgramCacheKey = () => `contact-${shape}`;
  return mat;
}

function batch(shape, capacity, name) {
  const geo = new THREE.PlaneGeometry(1, 1);
  geo.rotateX(-Math.PI / 2);
  const mesh = new THREE.InstancedMesh(geo, multiplyMaterial(shape), capacity);
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3).fill(1), 3);
  mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
  mesh.frustumCulled = false;
  mesh.renderOrder = 1;
  mesh.count = 0;
  mesh.name = name;
  return mesh;
}

export const CONTACT_SHADOW = {
  ao: 0.62, // footprint darkness straight under a car (ambient occlusion)
  sun: 0.2, // extra darkness of a sun-leaning footprint in full sun
  tyre: 0.75, // tyre patch darkness
  lean: 0.42, // footprint shift per unit of 1/tan(sun elevation), metres
  maxLean: 1.5,
};

export class ContactShadows {
  constructor(capacity = 16) {
    this.mesh = new THREE.Group();
    this.mesh.name = 'contact-shadows';
    this.body = batch('footprint', capacity, 'contact-footprints');
    this.tyres = batch('tyre', capacity * 4, 'contact-tyres');
    this.mesh.add(this.body, this.tyres);
    this.m = new THREE.Matrix4();
    this.q = new THREE.Quaternion();
    this.e = new THREE.Euler(0, 0, 0, 'YZX');
    this.p = new THREE.Vector3();
    this.s = new THREE.Vector3();
    this.w = new THREE.Vector3();
    // Sun on the ground: the direction shadows fall (x, z) and how far (metres per metre of
    // height), set per weather by setSun().
    this.sun = { x: 0, z: 0, len: 0, level: 0 };
    this.playerCasts = false;
  }

  dispose() {
    for (const b of [this.body, this.tyres]) {
      b.geometry.dispose();
      b.material.dispose();
      b.dispose();
    }
  }

  // `dir`: unit vector toward the sun; `level`: sunShadowLevel(); `playerCasts`: the player's
  // car has a shadow-map shadow (its footprint then stays a plain contact shadow).
  setSun(dir, level, playerCasts) {
    const flat = Math.hypot(dir.x, dir.z);
    const tan = Math.max(0.12, dir.y) / Math.max(1e-3, flat);
    this.sun.x = flat > 1e-3 ? -dir.x / flat : 0;
    this.sun.z = flat > 1e-3 ? -dir.z / flat : 0;
    this.sun.len = Math.min(CONTACT_SHADOW.maxLean, CONTACT_SHADOW.lean / tan) * level;
    this.sun.level = level;
    this.playerCasts = playerCasts;
  }

  // `racers` carry { visual, vehicle, isPlayer }; `shadeAt(racer)` (optional) is 0..1 how far
  // a car is under cover (a tunnel), where the sun's lean fades out.
  sync(racers, shadeAt = null) {
    let n = 0;
    let t = 0;
    const body = this.body;
    const tyres = this.tyres;
    const cap = body.instanceMatrix.count;
    for (const r of racers) {
      const v = r.vehicle;
      const vis = r.visual;
      const fp = vis?.footprint;
      if (!v || !fp || n >= cap || !vis.root.visible) continue;
      const lift = Math.max(0, v.pos.y - (v.groundY ?? v.pos.y));
      const k = Math.max(0, 1 - lift / 4);
      if (k <= 0) continue;
      const root = vis.root;
      const heading = root.rotation.y;
      const cover = shadeAt ? shadeAt(r) : 0;
      const sunLean = !(r.isPlayer && this.playerCasts);
      const len = sunLean ? this.sun.len * (1 - cover) * k : 0;
      // The shift along and across the car (its own axes: nose +X, right +Z after the yaw).
      const fx = Math.cos(heading);
      const fz = -Math.sin(heading);
      const along = this.sun.x * fx + this.sun.z * fz;
      const across = this.sun.x * -fz + this.sun.z * fx;
      this.e.set(root.rotation.x, heading, root.rotation.z);
      this.q.setFromEuler(this.e);
      // The road the car's tyres stand on as drawn (the ride rays, CarVisual.suspend), not the
      // physics height: the drawn road sits a few centimetres higher and hid the shadows.
      const g9 = vis.ground;
      const rays = vis.ride?.init && g9;
      const ground = rays ? (g9[0] + g9[1] + g9[2] + g9[3]) / 4 : v.pos.y - lift;
      this.p.set(v.pos.x + this.sun.x * len * 0.5, ground + 0.04, v.pos.z + this.sun.z * len * 0.5);
      const grow = 0.6 + 0.4 * k;
      // The quad is a little larger than the car: the shape's soft edge spills ~20 cm past the body.
      this.s.set((fp.length * 1.25 + Math.abs(along) * len) * grow, 1, (fp.width * 1.42 + Math.abs(across) * len) * grow);
      body.setMatrixAt(n, this.m.compose(this.p, this.q, this.s));
      const dark = (CONTACT_SHADOW.ao + (sunLean ? CONTACT_SHADOW.sun * this.sun.level * (1 - cover) : 0)) * k;
      body.instanceColor.setXYZ(n, dark, dark, dark);
      n++;
      // A dark patch where each tyre meets the road.
      for (const w of vis.wheels) {
        if (t >= tyres.instanceMatrix.count) break;
        w.wheel.getWorldPosition(this.w);
        const y = rays ? g9[w.point] : ground;
        const rad = w.radius || vis.wheelRadius || 0.33;
        this.p.set(this.w.x, y + 0.035, this.w.z);
        this.s.set(rad * 2.5 * grow, 1, rad * 1.5 * grow);
        tyres.setMatrixAt(t, this.m.compose(this.p, this.q, this.s));
        const td = CONTACT_SHADOW.tyre * k;
        tyres.instanceColor.setXYZ(t, td, td, td);
        t++;
      }
    }
    body.count = n;
    tyres.count = t;
    body.instanceMatrix.needsUpdate = true;
    body.instanceColor.needsUpdate = true;
    tyres.instanceMatrix.needsUpdate = true;
    tyres.instanceColor.needsUpdate = true;
  }
}

// The colour of the light on the world (sun and sky together, luminance 1), which the unlit
// proxies of an environment bake are tinted by, so what the cars reflect has the same tone as
// the lit scenery around them (golden at golden hour, cold under snow cloud).
export function worldLightTint(sun, hemi, sunDir, out = new THREE.Color()) {
  out.copy(hemi.color).multiplyScalar(hemi.intensity * 0.9);
  const k = sun.intensity * Math.max(0.1, sunDir.y);
  out.r += sun.color.r * k;
  out.g += sun.color.g * k;
  out.b += sun.color.b * k;
  const l = 0.2126 * out.r + 0.7152 * out.g + 0.0722 * out.b;
  if (l > 1e-4) out.multiplyScalar(1 / l);
  return out.lerp(WHITE, 0.35);
}
const WHITE = new THREE.Color(1, 1, 1);
