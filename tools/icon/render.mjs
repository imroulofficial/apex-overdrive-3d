// Generates every icon asset from the studio's master icon (tools/icon/master.png, square).
//
//   node tools/icon/render.mjs [path/to/master.png]
//
// Output:
//   tools/icon/out/play-store-512.png            Play Store listing icon (upload it in Play Console;
//                                                kept out of public/ so it is not bundled in the AAB)
//   public/assets/icon/splash.webp               in-game splash logo, 360 px (148 CSS px, about 2.4x)
//   android/app/src/main/res/drawable-nodpi/
//     splash_logo.webp                           native splash logo, 592 px (148 dp at 4x), 22 %
//                                                rounded corners like the in-game splash
//   android/app/src/main/res/mipmap-<density>/
//     ic_launcher.png                            legacy icon, 48 dp, rounded corners
//     ic_launcher_round.png                      legacy round icon, 48 dp
//     ic_launcher_foreground.png                 adaptive foreground, 108 dp: the art in the
//                                                visible 72 dp centre, transparent margin
//     ic_launcher_background.png                 adaptive background, 108 dp: the art enlarged
//                                                and blurred, so masks and parallax never show
//                                                an edge around the foreground
//
// v77: the system splash and MainActivity's hold layer show splash_logo (res/drawable/splash_icon.xml,
// res/values/splash.xml) at the same size and place as the logo of the game's own splash.
import sharp from 'sharp';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const res = path.join(root, 'android/app/src/main/res');
const master = path.resolve(process.argv[2] ?? path.join(here, 'master.png'));

const DENSITIES = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };

const meta = await sharp(master).metadata();
if (meta.width !== meta.height) throw new Error(`master icon must be square, got ${meta.width}x${meta.height}`);
if (meta.width < 512) throw new Error(`master icon must be at least 512 px, got ${meta.width}`);

const resized = (size) => sharp(master).resize(size, size, { kernel: 'lanczos3' }).png().toBuffer();
const maskSvg = (size, shape) =>
  Buffer.from(
    shape === 'circle'
      ? `<svg width="${size}" height="${size}"><circle cx="${size / 2}" cy="${size / 2}" r="${size / 2}"/></svg>`
      : `<svg width="${size}" height="${size}"><rect width="${size}" height="${size}" rx="${size * 0.18}"/></svg>`
  );
const masked = async (size, shape) =>
  sharp(await resized(size)).composite([{ input: maskSvg(size, shape), blend: 'dest-in' }]).png().toBuffer();

// Play Store: a plain square (Play rounds the corners itself).
const store = await resized(512);
await mkdir(path.join(here, 'out'), { recursive: true });
await sharp(store).toFile(path.join(here, 'out/play-store-512.png'));
await mkdir(path.join(root, 'public/assets/icon'), { recursive: true });
await sharp(await resized(360)).webp({ quality: 88 }).toFile(path.join(root, 'public/assets/icon/splash.webp'));
{
  const S = 592;
  const corner = Buffer.from(`<svg width="${S}" height="${S}"><rect width="${S}" height="${S}" rx="${Math.round(S * 0.22)}" fill="#fff"/></svg>`);
  await mkdir(path.join(res, 'drawable-nodpi'), { recursive: true });
  await sharp(master).resize(S, S, { kernel: 'lanczos3' }).ensureAlpha().composite([{ input: corner, blend: 'dest-in' }]).webp({ quality: 88, alphaQuality: 100 }).toFile(path.join(res, 'drawable-nodpi/splash_logo.webp'));
}

for (const [density, k] of Object.entries(DENSITIES)) {
  const dir = path.join(res, `mipmap-${density}`);
  await mkdir(dir, { recursive: true });
  const legacy = Math.round(48 * k);
  const layer = Math.round(108 * k);
  const visible = Math.round(72 * k);
  await sharp(await masked(legacy, 'rounded')).toFile(path.join(dir, 'ic_launcher.png'));
  await sharp(await masked(legacy, 'circle')).toFile(path.join(dir, 'ic_launcher_round.png'));
  const inset = Math.round((layer - visible) / 2);
  await sharp({ create: { width: layer, height: layer, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: await resized(visible), left: inset, top: inset }])
    .png()
    .toFile(path.join(dir, 'ic_launcher_foreground.png'));
  await sharp(master)
    .resize(layer, layer, { kernel: 'lanczos3' })
    .blur(Math.max(1, layer * 0.03))
    .modulate({ brightness: 0.9 })
    .png()
    .toFile(path.join(dir, 'ic_launcher_background.png'));
}

console.log(`Icons written from ${path.relative(root, master)}`);
