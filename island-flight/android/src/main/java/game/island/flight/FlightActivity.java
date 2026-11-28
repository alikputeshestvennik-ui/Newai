package game.island.flight;

import android.app.Activity;
import android.os.Bundle;
import android.view.View;
import android.webkit.*;
import android.net.Uri;
import java.io.IOException;

public final class FlightActivity extends Activity {
    private static final String HOST = "island.invalid";
    private WebView scene;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        scene = new WebView(this);
        WebSettings settings = scene.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        scene.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onConsoleMessage(ConsoleMessage message) {
                if (message.messageLevel() == ConsoleMessage.MessageLevel.ERROR ||
                    message.messageLevel() == ConsoleMessage.MessageLevel.WARNING) {
                    android.util.Log.w("IslandFlight", "Scene line " + message.lineNumber() + " " + message.message());
                }
                return true;
            }
        });
        scene.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return true;
            }
            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                String path = uri.getPath();
                if (HOST.equals(uri.getHost()) && path != null &&
                    (path.equals("/index.html") || path.matches("/art/[a-z]+[.]jpg"))) {
                    boolean html = path.endsWith(".html");
                    try {
                        return new WebResourceResponse(html ? "text/html" : "image/jpeg", html ? "utf-8" : null,
                            getAssets().open(path.substring(1)));
                    } catch (IOException ignored) { }
                }
                return new WebResourceResponse("text/plain", "utf-8", null);
            }
        });
        setContentView(scene);
        scene.loadUrl("https://" + HOST + "/index.html");
    }
    @Override public void onWindowFocusChanged(boolean focused) {
        super.onWindowFocusChanged(focused);
        if (focused) getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY |
            View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION |
            View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN |
            View.SYSTEM_UI_FLAG_LAYOUT_STABLE);
    }
    @Override protected void onPause() {
        scene.evaluateJavascript("window.dispatchEvent(new Event('blur'))", null);
        scene.onPause();
        scene.pauseTimers();
        super.onPause();
    }
    @Override protected void onResume() {
        super.onResume();
        scene.onResume();
        scene.resumeTimers();
    }
    @Override protected void onDestroy() {
        scene.destroy();
        super.onDestroy();
    }
}
