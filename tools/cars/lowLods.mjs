// The drive-file colour bake for the Blender cars (versionCode 75), made from the files the game
// already ships (public/assets/models/), so no Blender run is needed. (The cockpit cabins this
// also made up to versionCode 77 are gone with the cockpit view in versionCode 78.)
//
//   <file>_drive.glb        the player's car: the cabin parts (interior, driver, steering
//                           wheel, the dash) and the rims and tyres get their texture's colour baked
//                           into vertex attributes (_BAKEDCOLOR, and _BAKEDPBR: roughness and
//                           metalness from its ORM map), so race/raceCars.js can fold
//                           them into its vertex-colour atlas (one draw instead of one per
//                           material) on every tier
//
//   node tools/cars/lowLods.mjs [--cars rp1_vanta,...]
//
// Idempotent: the drive bake overwrites its attribute.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { dequantize, meshopt, prune } from '@gltf-transform/functions';
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer';

const here = path.dirname(fileURLToPath(import.meta.url));
const DIR = path.resolve(here, '../../public/assets/models');
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : fallback;
};
const FILES = arg('cars', 'rp1_vanta,kz_kestrel,sv_stallion,rb_ridgeback,ag_aurelia,mz_monza,tm_tempesta,rpx_hyperion').split(',');

// Materials whose texture colour is baked into the vertices (any node: the dash's Interior
// parts sit in the body mesh).
const DRIVE_BAKE = /^(Interior|Driver|Rim|Tyre)$/;
// ... and every textured part of the cabin nodes (the steering wheel's Body parts) and of the
// uprights (discs and calipers).
const DRIVE_BAKE_NODES = /^(interior|driver|steering_wheel)$/;

await MeshoptDecoder.ready;
await MeshoptEncoder.ready;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder });


// sRGB 8-bit -> linear.
const LIN = new Float32Array(256).map((_, i) => {
  const c = i / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
});

const toSrgb8 = (c) => Math.round(255 * (c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(Math.min(1, c), 1 / 2.4) - 0.055));

// Box-filtered sample of an 8-bit RGB image at uv (5 taps over ~1/64 of the image, so a vertex
// never lands on a single stray texel): the three channels, through `curve` (sRGB -> linear or
// plain 0..1).
function sample(img, t, curve) {
  const out = [0, 0, 0];
  for (const [du, dv] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) {
    const u = t[0] + du / 128;
    const v = t[1] + dv / 128;
    const x = Math.min(img.w - 1, Math.max(0, Math.floor((u - Math.floor(u)) * img.w)));
    const y = Math.min(img.h - 1, Math.max(0, Math.floor((v - Math.floor(v)) * img.h)));
    const k = (y * img.w + x) * 3;
    for (let c = 0; c < 3; c++) out[c] += curve(img.data[k + c]) / 5;
  }
  return out;
}
const PLAIN = (b) => b / 255;

async function bakeDrive(file) {
  const src = path.join(DIR, `${file}_drive.glb`);
  const doc = await io.read(src);
  for (const p of doc.getRoot().listMeshes().flatMap((m) => m.listPrimitives())) p.setAttribute('_BAKEDCOLOR', null).setAttribute('_BAKEDPBR', null);
  await doc.transform(dequantize());
  const images = new Map();
  const pixels = async (tex) => {
    if (!images.has(tex)) {
      const { data, info } = await sharp(Buffer.from(tex.getImage())).removeAlpha().raw().toBuffer({ resolveWithObject: true });
      images.set(tex, { data, w: info.width, h: info.height });
    }
    return images.get(tex);
  };
  // VEC4 normalized bytes (glTF vertex attributes align to 4 bytes).
  const bytes = (prim, name, data) => {
    const attr = doc.createAccessor().setType('VEC4').setBuffer(prim.getAttribute('POSITION').getBuffer()).setNormalized(true).setArray(data);
    prim.setAttribute(name, attr);
  };
  let baked = 0;
  const cabinMeshes = new Set(doc.getRoot().listNodes().filter((n) => DRIVE_BAKE_NODES.test(n.getName()) && n.getMesh()).map((n) => n.getMesh()));
  // The uprights' discs and calipers too, so they join the player car's one atlas draw.
  const under = (n) => n.listChildren().flatMap((c) => [c, ...under(c)]);
  for (const up of doc.getRoot().listNodes().filter((n) => /^upright_/.test(n.getName()))) for (const n of under(up)) if (n.getMesh()) cabinMeshes.add(n.getMesh());
  for (const mesh of doc.getRoot().listMeshes()) {
    for (const prim of mesh.listPrimitives()) {
      const mat = prim.getMaterial();
      if (!DRIVE_BAKE.test(mat?.getName() ?? '') && !cabinMeshes.has(mesh)) continue;
      const tex = mat?.getBaseColorTexture();
      const uv = prim.getAttribute('TEXCOORD_0');
      if (!tex || !uv) continue;
      const img = await pixels(tex);
      const ormTex = mat.getMetallicRoughnessTexture();
      const orm = ormTex && (await pixels(ormTex));
      const f = mat.getBaseColorFactor();
      const n = uv.getCount();
      // Colour: sRGB-encoded bytes, read back as linear colour (raceCars.js withBakedColor).
      // PBR: roughness, metalness (glTF ORM: green, blue) times the material's factors.
      const col = new Uint8Array(n * 4);
      const pbr = new Uint8Array(n * 4);
      const t = [0, 0];
      for (let i = 0; i < n; i++) {
        uv.getElement(i, t);
        const c = sample(img, t, (b) => LIN[b]);
        for (let k = 0; k < 3; k++) col[i * 4 + k] = toSrgb8(c[k] * f[k]);
        col[i * 4 + 3] = 255;
        const o = orm ? sample(orm, t, PLAIN) : [1, 1, 1];
        pbr[i * 4] = Math.round(255 * Math.min(1, o[1] * mat.getRoughnessFactor()));
        pbr[i * 4 + 1] = Math.round(255 * Math.min(1, o[2] * mat.getMetallicFactor()));
        pbr[i * 4 + 3] = 255;
      }
      bytes(prim, '_BAKEDCOLOR', col);
      bytes(prim, '_BAKEDPBR', pbr);
      baked += n;
    }
  }
  await doc.transform(prune({ keepAttributes: true }), meshopt({ encoder: MeshoptEncoder, level: 'high' }));
  await io.write(src, doc);
  console.log(`${file}_drive.glb  baked colours on ${baked} vertices, ${(await fs.stat(src)).size >> 10} KB`);
}

for (const file of FILES) {
  await bakeDrive(file);
}
