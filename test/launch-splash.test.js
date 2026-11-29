// Opening (versionCode 77): the game's logo from the first frame. The system splash, the native
// hold layer and the game's own splash must be the same picture: the same logo, the same size,
// the same background colour, and the hold layer must let go only when the page says so.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';

const read = (p) => readFile(new URL(`../${p}`, import.meta.url), 'utf8');
const RES = 'android/app/src/main/res';

test('the launch theme shows the game logo on the game background, no default icon', async () => {
  const styles = await read(`${RES}/values/styles.xml`);
  const launch = styles.slice(styles.indexOf('name="AppTheme.NoActionBarLaunch"'));
  for (const attr of ['windowSplashScreenAnimatedIcon', 'android:windowSplashScreenAnimatedIcon']) {
    assert.match(launch, new RegExp(`name="${attr}"[^>]*>@drawable/splash_icon<`));
  }
  for (const attr of ['windowSplashScreenBackground', 'android:windowSplashScreenBackground', 'android:windowBackground']) {
    assert.match(launch, new RegExp(`name="${attr}"[^>]*>@color/splash_background<`));
  }
  assert.match(launch, /name="postSplashScreenTheme">@style\/AppTheme.NoActionBar</);
  const icon = await read(`${RES}/drawable/splash_icon.xml`);
  assert.match(icon, /android:width="288dp"/);
  assert.match(icon, /@drawable\/splash_logo/);
  assert.ok((await stat(new URL(`../${RES}/drawable-nodpi/splash_logo.webp`, import.meta.url))).size < 160 * 1024);
});

test('one logo size and one background colour for the native and the web splash', async () => {
  const values = await read(`${RES}/values/splash.xml`);
  const dp = Number(values.match(/name="splash_logo">(\d+)dp</)[1]);
  const colour = values.match(/name="splash_background">(#[0-9a-fA-F]{6})</)[1].toLowerCase();
  // 148 dp rounded square (22 % corners) inside Android 12's 192 dp visible circle.
  const r = 0.22 * dp;
  assert.ok((dp / 2 - r) * Math.SQRT2 + r <= 96, 'the logo fits inside the system splash circle');
  const css = await read('src/ui/style.css');
  const icon = css.match(/\.splash-icon \{[^}]*\}/)[0];
  assert.match(icon, new RegExp(`width: ${dp}px; height: ${dp}px; margin: -${dp / 2}px 0 0 -${dp / 2}px`));
  assert.match(icon, /left: 50%; top: 50%/);
  assert.match(icon, /border-radius: 22%/);
  assert.equal(css.match(/--bg: (#[0-9a-fA-F]{6})/)[1].toLowerCase(), colour);
  // The logo itself never fades in (it is already on screen natively).
  assert.doesNotMatch(css, /\.splash-icon[^{]*\{[^}]*animation/);
});

test('MainActivity installs the splash and holds the logo until the page is ready', async () => {
  const main = await read('android/app/src/main/java/com/redpenstudio/apexoverdrive/MainActivity.java');
  const onCreate = main.slice(main.indexOf('protected void onCreate'));
  assert.ok(onCreate.indexOf('SplashScreen.installSplashScreen(this)') < onCreate.indexOf('super.onCreate'));
  assert.match(main, /registerPlugin\(LaunchSplashPlugin\.class\)/);
  assert.match(main, /addSplashHold\(\)/);
  assert.match(main, /postVisualStateCallback/);
  assert.match(main, /HOLD_MAX_MS = \d+/);
  const html = await read('index.html');
  assert.match(html, /nativePromise\('LaunchSplash', 'ready'\)/);
  const plugin = await read('android/app/src/main/java/com/redpenstudio/apexoverdrive/LaunchSplashPlugin.java');
  assert.match(plugin, /@CapacitorPlugin\(name = "LaunchSplash"\)/);
});

test('Android resource XML comments hold no "--" (aapt refuses them, the release build fails)', async () => {
  for (const p of ['android/app/src/main/res/values/splash.xml', 'android/app/src/main/res/values/styles.xml', 'android/app/src/main/res/drawable/splash_icon.xml']) {
    const xml = await read(p);
    for (const [, body] of xml.matchAll(/<!--([\s\S]*?)-->/g)) assert.ok(!body.includes('--'), `${p}: "--" inside a comment`);
  }
});
