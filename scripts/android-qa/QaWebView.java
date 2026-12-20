package com.plainlist.app;

import android.content.Context;
import android.util.AttributeSet;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputConnection;
import com.getcapacitor.CapacitorWebView;

// Capture the connection Chromium creates for the focused control. Creating
// another one on the UI thread can return null on threaded WebViews.
public final class QaWebView extends CapacitorWebView {
    volatile InputConnection editor;

    public QaWebView(Context context, AttributeSet attrs) {
        super(context, attrs);
    }

    @Override
    public InputConnection onCreateInputConnection(EditorInfo info) {
        InputConnection connection = super.onCreateInputConnection(info);
        editor = info.inputType == 0 ? null : connection;
        return connection;
    }
}
