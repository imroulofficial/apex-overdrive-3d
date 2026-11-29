package com.redpenstudio.apexoverdrive;

import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import android.util.Log;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.WebView;
import android.widget.FrameLayout;
import android.widget.ImageView;
import androidx.core.splashscreen.SplashScreen;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;

// True immersive fullscreen: status and navigation bars are hidden and come back only as
// transient overlays on an edge swipe (the WindowInsetsController equivalent of the deprecated
// SYSTEM_UI_FLAG_IMMERSIVE_STICKY). The game draws under the display cutout and every
// surface behind the WebView is black, so no white strip can show on any aspect ratio.
//
// Opening (versionCode 77): the game's logo on its background colour from the very first frame.
// Android draws the system splash (res/values/styles.xml AppTheme.NoActionBarLaunch: the logo on
// black) the moment the icon is tapped; installSplashScreen gives older Android the same picture.
// The system splash leaves with the activity's first frame, and that frame already has the hold
// layer on top: the same logo, the same size, in the same place. The hold layer stays over the
// WebView until the game's own splash has drawn that logo too (LaunchSplashPlugin.ready, from
// index.html), then fades out over it in 120 ms: one picture all the way, no black, no Android icon.
public class MainActivity extends BridgeActivity {

    private static final String TAG = "ApexLaunch";
    // The hold layer never stays longer than this, even if the page never says it is ready.
    private static final long HOLD_MAX_MS = 10000;
    private static final long FADE_MS = 120;

    private View splashHold;
    private long createdAt;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        createdAt = SystemClock.uptimeMillis();
        SplashScreen splash = SplashScreen.installSplashScreen(this);
        // No exit animation: the system splash goes with the activity's first frame, which shows
        // the hold layer's identical picture.
        splash.setOnExitAnimationListener(provider -> provider.remove());
        // Local plugins; must be registered before super.onCreate.
        registerPlugin(LaunchSplashPlugin.class);
        registerPlugin(MetaMeasurementPlugin.class);
        super.onCreate(savedInstanceState);
        Window window = getWindow();
        WindowCompat.setDecorFitsSystemWindows(window, false);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            WindowManager.LayoutParams attrs = window.getAttributes();
            attrs.layoutInDisplayCutoutMode = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R
                ? WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
                : WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
            window.setAttributes(attrs);
        }
        window.getDecorView().setBackgroundColor(Color.BLACK);
        if (getBridge() != null && getBridge().getWebView() != null) {
            getBridge().getWebView().setBackgroundColor(Color.BLACK);
        }
        hideSystemBars();
        addSplashHold();
    }

    // The hold layer: the system splash's picture (the logo, @dimen/splash_logo, centred on
    // @color/splash_background) over everything in the activity's content.
    private void addSplashHold() {
        if (splashHold != null) return;
        FrameLayout hold = new FrameLayout(this);
        hold.setBackgroundColor(getColor(R.color.splash_background));
        hold.setClickable(true); // nothing under it can be touched while it shows
        ImageView logo = new ImageView(this);
        logo.setImageResource(R.drawable.splash_logo);
        logo.setScaleType(ImageView.ScaleType.FIT_CENTER);
        int size = getResources().getDimensionPixelSize(R.dimen.splash_logo);
        hold.addView(logo, new FrameLayout.LayoutParams(size, size, Gravity.CENTER));
        addContentView(hold, new ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        splashHold = hold;
        hold.postDelayed(this::removeSplashHold, HOLD_MAX_MS);
    }

    // The game's splash has drawn its logo (LaunchSplashPlugin). Wait until the WebView's next
    // drawn frame really contains it (postVisualStateCallback), then fade the hold layer out.
    void releaseSplashHold() {
        if (splashHold == null) return;
        WebView web = getBridge() != null ? getBridge().getWebView() : null;
        if (web == null) {
            removeSplashHold();
            return;
        }
        web.postVisualStateCallback(1, new WebView.VisualStateCallback() {
            @Override
            public void onComplete(long requestId) {
                removeSplashHold();
            }
        });
    }

    private void removeSplashHold() {
        final View hold = splashHold;
        if (hold == null) return;
        splashHold = null;
        Log.i(TAG, "web splash ready " + (SystemClock.uptimeMillis() - createdAt) + " ms after onCreate");
        hold.animate().alpha(0f).setDuration(FADE_MS).withEndAction(() -> {
            ViewGroup parent = (ViewGroup) hold.getParent();
            if (parent != null) parent.removeView(hold);
        }).start();
    }

    @Override
    public void onResume() {
        super.onResume();
        hideSystemBars();
    }

    // Dialogs, the IME, ads and the Play purchase sheet can bring the bars back; re-hide them
    // whenever the game window regains focus.
    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) hideSystemBars();
    }

    private void hideSystemBars() {
        Window window = getWindow();
        View decor = window.getDecorView();
        WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(window, decor);
        controller.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
        controller.hide(WindowInsetsCompat.Type.systemBars());
    }
}
