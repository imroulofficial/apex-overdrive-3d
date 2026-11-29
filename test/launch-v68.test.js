// Opening (versionCode 78): exactly the launch of versionCode 68, the build live in Production.
// The v76/v77 opening (black system splash, native hold layer, LaunchSplashPlugin, splash_logo,
// splash_icon) is gone; the launch theme shows the v68 brand splash, MainActivity registers only
// the Meta plugin before super.onCreate, and the web splash has no native handshake.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, access } from 'node:fs/promises';

const read = (p) => readFile(new URL(`../${p}`, import.meta.url), 'utf8');
const exists = (p) => access(new URL(`../${p}`, import.meta.url)).then(() => true, () => false);
const RES = 'android/app/src/main/res';
const JAVA = 'android/app/src/main/java/com/redpenstudio/apexoverdrive';

test('the v68 launch theme: brand splash drawable on black, no v77 splash icon', async () => {
  const styles = await read(`${RES}/values/styles.xml`);
  const launch = styles.slice(styles.indexOf('name="AppTheme.NoActionBarLaunch"'));
  assert.match(launch, /parent="Theme.SplashScreen"/);
  assert.match(launch, /name="android:windowBackground">@drawable\/splash</);
  assert.match(launch, /name="windowSplashScreenBackground">@android:color\/black</);
  assert.match(launch, /name="postSplashScreenTheme">@style\/AppTheme.NoActionBar</);
  assert.doesNotMatch(styles, /splash_icon|splash_background|splash_logo/);
  for (const p of ['drawable/splash.png', 'drawable-land-xxhdpi/splash.png', 'drawable-port-xxhdpi/splash.png']) assert.ok(await exists(`${RES}/${p}`), p);
  for (const p of ['drawable/splash_icon.xml', 'values/splash.xml', 'drawable-nodpi/splash_logo.webp']) assert.ok(!(await exists(`${RES}/${p}`)), p);
});

test('MainActivity: no native splash hold, the Meta plugin still registered before super.onCreate', async () => {
  const main = await read(`${JAVA}/MainActivity.java`);
  assert.doesNotMatch(main, /installSplashScreen|SplashHold|LaunchSplash/);
  assert.ok(!(await exists(`${JAVA}/LaunchSplashPlugin.java`)));
  const reg = main.indexOf('registerPlugin(MetaMeasurementPlugin.class)');
  assert.ok(reg > 0 && reg < main.indexOf('super.onCreate(savedInstanceState)'));
});

test('the web splash has no native handshake (v68 index.html)', async () => {
  const html = await read('index.html');
  assert.doesNotMatch(html, /LaunchSplash|__splashReadyAt/);
  assert.match(html, /<div id="splash" class="splash">/);
});
