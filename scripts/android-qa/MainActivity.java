package com.plainlist.app;

import android.os.Bundle;
import android.util.Log;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputConnection;
import android.webkit.WebView;
import com.getcapacitor.BridgeActivity;

// Compiled ONLY in the separate QA application. Never write to the production package.
public class MainActivity extends BridgeActivity {
    private WebView page;
    private int waits;
    @Override public void onCreate(Bundle state) {
        if (!getPackageName().equals("com.plainlist.app.qa")) throw new IllegalStateException();
        getSharedPreferences("CapacitorStorage", MODE_PRIVATE).edit().putString("pl_token", "qa-only").apply();
        super.onCreate(state);
        page = getBridge().getWebView();
        page.postDelayed(this::probe, 700);
    }

    private void probe() {
        if (isFinishing() || isDestroyed()) return;
        page.evaluateJavascript("!!window.qaDiary && window.qaDiary('ready')", value -> {
            if (!"true".equals(value) || !hasWindowFocus()) {
                if (++waits < 90) page.postDelayed(this::probe, 400);
                else Log.e("PlainListQA", "FAIL editor unavailable");
                return;
            }
            InputConnection input = page.onCreateInputConnection(new EditorInfo());
            if (input == null || !input.setComposingText("ni", 1)) {
                Log.e("PlainListQA", "FAIL input connection");
                return;
            }
            page.postDelayed(() -> check("candidate", () -> {
                input.commitText("你", 1);
                page.postDelayed(() -> check("committed", () ->
                    page.postDelayed(() -> check("conflict", () ->
                        page.postDelayed(() -> check("recovered", () ->
                            Log.i("PlainListQA", "PASS native composition, conflict and draft")), 600)), 900)), 850);
            }), 850);
        });
    }

    private void check(String stage, Runnable next) {
        page.evaluateJavascript("window.qaDiary('" + stage + "')", value -> {
            if ("true".equals(value)) next.run();
            else Log.e("PlainListQA", "FAIL " + stage);
        });
    }
}
