package com.redpenstudio.apexoverdrive;

import android.app.Activity;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

// The game's own splash (index.html) calls ready() once it has drawn its logo; MainActivity then
// lets go of the native splash layer that held the same logo over the WebView until then.
@CapacitorPlugin(name = "LaunchSplash")
public class LaunchSplashPlugin extends Plugin {

    @PluginMethod
    public void ready(PluginCall call) {
        Activity activity = getActivity();
        if (activity instanceof MainActivity) {
            ((MainActivity) activity).runOnUiThread(() -> ((MainActivity) activity).releaseSplashHold());
        }
        call.resolve();
    }
}
