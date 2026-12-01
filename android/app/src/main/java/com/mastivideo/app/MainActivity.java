package com.mastivideo.app;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.graphics.Color;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.provider.Settings;
import android.view.View;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.widget.Toast;
import androidx.activity.OnBackPressedCallback;
import androidx.activity.result.ActivityResult;
import androidx.activity.result.ActivityResultCallback;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.PickVisualMediaRequest;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.annotation.NonNull;
import androidx.core.app.ActivityCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebChromeClient;
import com.getcapacitor.WebViewListener;
import com.google.android.gms.auth.api.signin.GoogleSignIn;
import com.google.android.gms.auth.api.signin.GoogleSignInAccount;
import com.google.android.gms.auth.api.signin.GoogleSignInClient;
import com.google.android.gms.auth.api.signin.GoogleSignInOptions;
import com.google.android.gms.auth.api.signin.GoogleSignInStatusCodes;
import com.google.android.gms.common.api.ApiException;
import com.google.android.gms.common.api.CommonStatusCodes;
import com.google.android.gms.tasks.OnCompleteListener;
import com.google.android.gms.tasks.Task;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {
    private static final int PERMISSION_REQUEST_CODE = 123;
    private static final int REQ_PERM_MEDIA = 1001;
    private static final int REQ_PERM_CAMERA = 1002;
    private static final int REQ_PERM_MIC = 1003;
    private static final int REQ_PERM_NOTIF = 1004;
    private static final String DEFAULT_WEB_CLIENT_ID = "752630587269-ngjvrtso3v36ginm9jgoel9j0m67obnq.apps.googleusercontent.com";
    private static final String AUTH_PREFS_NAME = "masti_auth_prefs";
    private static final String AUTH_SESSION_KEY = "persisted_auth_user";
    private static final String AUTH_EXPLICIT_LOGOUT_KEY = "explicit_logout";
    private int lastTopInsetDp = 0;
    private ValueCallback<Uri[]> pendingFilePathCallback = null;
    private ActivityResultLauncher<Intent> fileChooserLauncher = null;
    private ActivityResultLauncher<PickVisualMediaRequest> pickSingleMediaLauncher = null;
    private ActivityResultLauncher<PickVisualMediaRequest> pickMultipleMediaLauncher = null;
    private ActivityResultLauncher<Intent> googleSignInLauncher = null;
    private volatile boolean googleSignInInFlight = false;

    public class WebAppInterface {
        @JavascriptInterface
        public void exitApp() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    finishAffinity();
                }
            });
        }

        @JavascriptInterface
        public void showToast(final String message) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    Toast.makeText(MainActivity.this, message, Toast.LENGTH_SHORT).show();
                }
            });
        }

        @JavascriptInterface
        public boolean copyText(final String text) {
            try {
                ClipboardManager clipboard = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
                if (clipboard != null) {
                    ClipData clip = ClipData.newPlainText("Masti Video", text != null ? text : "");
                    clipboard.setPrimaryClip(clip);
                    return true;
                }
            } catch (Exception ignored) {}
            return false;
        }

        @JavascriptInterface
        public boolean openExternalUrl(final String rawUrl) {
            try {
                if (rawUrl == null || rawUrl.trim().isEmpty()) return false;
                final Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(rawUrl.trim()));
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                startActivity(intent);
                return true;
            } catch (Exception ignored) {
                return false;
            }
        }

        @JavascriptInterface
        public void downloadVideo(final String videoUrl, final String fileName, final String requestId) {
            new Thread(new Runnable() {
                @Override
                public void run() {
                    boolean success = false;
                    String resultMessage = "Download failed";
                    HttpURLConnection conn = null;
                    InputStream input = null;
                    OutputStream output = null;
                    Uri insertedUri = null;
                    try {
                        if (videoUrl == null || (!videoUrl.startsWith("http://") && !videoUrl.startsWith("https://"))) {
                            throw new IllegalArgumentException("Invalid video URL");
                        }
                        String safeName = (fileName != null && !fileName.trim().isEmpty())
                            ? fileName.trim().replaceAll("[^a-zA-Z0-9._-]", "_")
                            : ("masti_" + System.currentTimeMillis() + ".mp4");
                        if (!safeName.toLowerCase(Locale.US).endsWith(".mp4")) {
                            safeName = safeName + ".mp4";
                        }

                        URL url = new URL(videoUrl);
                        conn = (HttpURLConnection) url.openConnection();
                        conn.setInstanceFollowRedirects(true);
                        conn.setConnectTimeout(20000);
                        conn.setReadTimeout(60000);
                        conn.setRequestProperty("User-Agent", "Mozilla/5.0");
                        conn.connect();

                        int code = conn.getResponseCode();
                        if (code < 200 || code >= 300) {
                            throw new IllegalStateException("HTTP " + code);
                        }

                        input = conn.getInputStream();

                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                            ContentResolver resolver = getContentResolver();
                            ContentValues values = new ContentValues();
                            values.put(MediaStore.Video.Media.DISPLAY_NAME, safeName);
                            values.put(MediaStore.Video.Media.MIME_TYPE, "video/mp4");
                            values.put(MediaStore.Video.Media.RELATIVE_PATH, Environment.DIRECTORY_MOVIES + "/MastiVideo");
                            values.put(MediaStore.Video.Media.IS_PENDING, 1);

                            insertedUri = resolver.insert(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, values);
                            if (insertedUri == null) {
                                throw new IllegalStateException("Could not create MediaStore entry");
                            }
                            output = resolver.openOutputStream(insertedUri);
                            if (output == null) {
                                throw new IllegalStateException("Could not open MediaStore stream");
                            }

                            byte[] buffer = new byte[16384];
                            int bytesRead;
                            while ((bytesRead = input.read(buffer)) != -1) {
                                output.write(buffer, 0, bytesRead);
                            }
                            output.flush();
                            output.close();
                            output = null;

                            ContentValues doneValues = new ContentValues();
                            doneValues.put(MediaStore.Video.Media.IS_PENDING, 0);
                            resolver.update(insertedUri, doneValues, null, null);
                            success = true;
                            resultMessage = "Video gallery mein save ho gayi!";
                        } else {
                            File downloadsDir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
                            if (downloadsDir != null && !downloadsDir.exists()) {
                                downloadsDir.mkdirs();
                            }
                            File outFile = new File(downloadsDir, safeName);
                            output = new FileOutputStream(outFile);
                            byte[] buffer = new byte[16384];
                            int bytesRead;
                            while ((bytesRead = input.read(buffer)) != -1) {
                                output.write(buffer, 0, bytesRead);
                            }
                            output.flush();
                            output.close();
                            output = null;

                            MediaScannerConnection.scanFile(
                                MainActivity.this,
                                new String[]{outFile.getAbsolutePath()},
                                new String[]{"video/mp4"},
                                null
                            );
                            success = true;
                            resultMessage = "Video Downloads mein save ho gayi!";
                        }
                    } catch (Exception e) {
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && insertedUri != null) {
                            try {
                                getContentResolver().delete(insertedUri, null, null);
                            } catch (Exception ignored) {}
                        }
                        resultMessage = e.getMessage() != null ? e.getMessage() : "Video download failed";
                    } finally {
                        try { if (input != null) input.close(); } catch (Exception ignored) {}
                        try { if (output != null) output.close(); } catch (Exception ignored) {}
                        try { if (conn != null) conn.disconnect(); } catch (Exception ignored) {}
                    }

                    final boolean finalSuccess = success;
                    final String finalMsg = resultMessage;
                    runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            if (bridge != null && bridge.getWebView() != null) {
                                String js = "try{window.__onNativeVideoDownloadResult&&window.__onNativeVideoDownloadResult("
                                    + JSONObject.quote(requestId != null ? requestId : "") + ","
                                    + (finalSuccess ? "true" : "false") + ","
                                    + JSONObject.quote(finalMsg)
                                    + ");}catch(e){}";
                                bridge.getWebView().evaluateJavascript(js, null);
                            }
                        }
                    });
                }
            }).start();
        }

        @JavascriptInterface
        public String getPermissionStatesJson() {
            try {
                JSONObject obj = new JSONObject();
                obj.put("media", isPermissionKeyGranted("media"));
                obj.put("camera", isPermissionKeyGranted("camera"));
                obj.put("microphone", isPermissionKeyGranted("microphone"));
                obj.put("notifications", isPermissionKeyGranted("notifications"));
                return obj.toString();
            } catch (Exception e) {
                return "{}";
            }
        }

        @JavascriptInterface
        public void requestSinglePermission(final String permissionKey) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    requestSingleRuntimePermission(permissionKey);
                }
            });
        }

        @JavascriptInterface
        public boolean openAppPermissionSettings() {
            try {
                Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
                Uri uri = Uri.fromParts("package", getPackageName(), null);
                intent.setData(uri);
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                startActivity(intent);
                return true;
            } catch (Exception e) {
                return false;
            }
        }

        @JavascriptInterface
        public boolean hasNativeGoogleSignIn() {
            return true;
        }

        @JavascriptInterface
        public boolean startGoogleSignIn() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    launchNativeGoogleSignIn();
                }
            });
            return true;
        }

        @JavascriptInterface
        public void signOutGoogle() {
            try {
                GoogleSignInClient client = buildGoogleSignInClient();
                if (client != null) {
                    client.signOut();
                }
            } catch (Exception ignored) {}
        }

        @JavascriptInterface
        public boolean silentGoogleSignIn() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        GoogleSignInClient client = buildGoogleSignInClient();
                        if (client == null) {
                            dispatchSilentGoogleResultToWeb(false, "", "", "", "");
                            return;
                        }
                        client.silentSignIn().addOnCompleteListener(MainActivity.this, new OnCompleteListener<GoogleSignInAccount>() {
                            @Override
                            public void onComplete(@NonNull Task<GoogleSignInAccount> task) {
                                try {
                                    GoogleSignInAccount account = task.getResult(ApiException.class);
                                    String idToken = account != null ? account.getIdToken() : null;
                                    if (account != null && idToken != null && !idToken.trim().isEmpty()) {
                                        dispatchSilentGoogleResultToWeb(
                                            true,
                                            idToken,
                                            account.getEmail() != null ? account.getEmail() : "",
                                            account.getDisplayName() != null ? account.getDisplayName() : "",
                                            account.getPhotoUrl() != null ? account.getPhotoUrl().toString() : ""
                                        );
                                        return;
                                    }
                                } catch (Exception ignored) {}
                                dispatchSilentGoogleResultToWeb(false, "", "", "", "");
                            }
                        });
                    } catch (Exception ignored) {
                        dispatchSilentGoogleResultToWeb(false, "", "", "", "");
                    }
                }
            });
            return true;
        }

        @JavascriptInterface
        public void saveAuthSession(final String userJson) {
            try {
                if (userJson == null || userJson.trim().isEmpty()) return;
                SharedPreferences prefs = getSharedPreferences(AUTH_PREFS_NAME, Context.MODE_PRIVATE);
                prefs.edit()
                    .putString(AUTH_SESSION_KEY, userJson)
                    .putBoolean(AUTH_EXPLICIT_LOGOUT_KEY, false)
                    .commit();
            } catch (Exception ignored) {}
        }

        @JavascriptInterface
        public String getAuthSession() {
            return readStoredAuthSessionJson();
        }

        @JavascriptInterface
        public void clearAuthSession() {
            try {
                SharedPreferences prefs = getSharedPreferences(AUTH_PREFS_NAME, Context.MODE_PRIVATE);
                prefs.edit()
                    .remove(AUTH_SESSION_KEY)
                    .putBoolean(AUTH_EXPLICIT_LOGOUT_KEY, true)
                    .commit();
            } catch (Exception ignored) {}
        }
    }

    private String readStoredAuthSessionJson() {
        try {
            SharedPreferences prefs = getSharedPreferences(AUTH_PREFS_NAME, Context.MODE_PRIVATE);
            if (prefs.getBoolean(AUTH_EXPLICIT_LOGOUT_KEY, false)) {
                return "";
            }
            String stored = prefs.getString(AUTH_SESSION_KEY, "");
            return stored != null ? stored : "";
        } catch (Exception ignored) {
            return "";
        }
    }

    private void pushStoredAuthSessionToWebView() {
        final String stored = readStoredAuthSessionJson();
        if (stored == null || stored.trim().isEmpty()) return;
        if (this.bridge == null || this.bridge.getWebView() == null) return;
        final String script = "try{window.__MASTI_NATIVE_AUTH_SESSION__="
            + JSONObject.quote(stored)
            + ";window.__onNativeAuthSessionRestored&&window.__onNativeAuthSessionRestored(window.__MASTI_NATIVE_AUTH_SESSION__);}catch(e){}";
        this.bridge.getWebView().post(() -> {
            if (this.bridge != null && this.bridge.getWebView() != null) {
                this.bridge.getWebView().evaluateJavascript(script, null);
            }
        });
    }

    private void dispatchSilentGoogleResultToWeb(
        final boolean success,
        final String idToken,
        final String email,
        final String displayName,
        final String photoUrl
    ) {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                try {
                    JSONObject payload = new JSONObject();
                    payload.put("success", success);
                    payload.put("idToken", idToken != null ? idToken : "");
                    payload.put("email", email != null ? email : "");
                    payload.put("displayName", displayName != null ? displayName : "");
                    payload.put("photoUrl", photoUrl != null ? photoUrl : "");
                    if (bridge != null && bridge.getWebView() != null) {
                        String js = "try{window.__onNativeSilentGoogleSignInResult&&window.__onNativeSilentGoogleSignInResult("
                            + payload.toString()
                            + ");}catch(e){}";
                        bridge.getWebView().evaluateJavascript(js, null);
                    }
                } catch (Exception ignored) {}
            }
        });
    }

    private String resolveGoogleWebClientId() {
        try {
            int resId = getResources().getIdentifier("default_web_client_id", "string", getPackageName());
            if (resId != 0) {
                String value = getString(resId);
                if (value != null && !value.trim().isEmpty()) {
                    return value.trim();
                }
            }
        } catch (Exception ignored) {}
        return DEFAULT_WEB_CLIENT_ID;
    }

    private GoogleSignInClient buildGoogleSignInClient() {
        String webClientId = resolveGoogleWebClientId();
        GoogleSignInOptions gso = new GoogleSignInOptions.Builder(GoogleSignInOptions.DEFAULT_SIGN_IN)
            .requestIdToken(webClientId)
            .requestEmail()
            .requestProfile()
            .build();
        return GoogleSignIn.getClient(MainActivity.this, gso);
    }

    private void dispatchGoogleSignInResultToWeb(
        final boolean success,
        final boolean cancelled,
        final String idToken,
        final String email,
        final String displayName,
        final String photoUrl,
        final int statusCode,
        final String errorMessage
    ) {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                try {
                    JSONObject payload = new JSONObject();
                    payload.put("success", success);
                    payload.put("cancelled", cancelled);
                    payload.put("idToken", idToken != null ? idToken : "");
                    payload.put("email", email != null ? email : "");
                    payload.put("displayName", displayName != null ? displayName : "");
                    payload.put("photoUrl", photoUrl != null ? photoUrl : "");
                    payload.put("statusCode", statusCode);
                    payload.put("error", errorMessage != null ? errorMessage : "");
                    if (bridge != null && bridge.getWebView() != null) {
                        String js = "try{window.__onNativeGoogleSignInResult&&window.__onNativeGoogleSignInResult("
                            + payload.toString()
                            + ");}catch(e){}";
                        bridge.getWebView().evaluateJavascript(js, null);
                    }
                } catch (Exception ignored) {}
            }
        });
    }

    private void launchNativeGoogleSignIn() {
        if (googleSignInLauncher == null) {
            dispatchGoogleSignInResultToWeb(false, false, "", "", "", "", -1, "Google Sign-In launcher unavailable.");
            return;
        }
        if (googleSignInInFlight) {
            return;
        }
        googleSignInInFlight = true;
        try {
            final GoogleSignInClient client = buildGoogleSignInClient();
            client.signOut().addOnCompleteListener(this, new OnCompleteListener<Void>() {
                @Override
                public void onComplete(@NonNull Task<Void> task) {
                    try {
                        Intent signInIntent = client.getSignInIntent();
                        googleSignInLauncher.launch(signInIntent);
                    } catch (Exception launchErr) {
                        googleSignInInFlight = false;
                        dispatchGoogleSignInResultToWeb(
                            false,
                            false,
                            "",
                            "",
                            "",
                            "",
                            -1,
                            launchErr.getMessage() != null ? launchErr.getMessage() : "Could not open Google Sign-In picker."
                        );
                    }
                }
            });
        } catch (Exception err) {
            googleSignInInFlight = false;
            dispatchGoogleSignInResultToWeb(
                false,
                false,
                "",
                "",
                "",
                "",
                -1,
                err.getMessage() != null ? err.getMessage() : "Google Sign-In failed to initialize."
            );
        }
    }

    private boolean isPermissionKeyGranted(String key) {
        if ("camera".equals(key)) {
            return ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED;
        }
        if ("microphone".equals(key)) {
            return ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED;
        }
        if ("notifications".equals(key)) {
            if (Build.VERSION.SDK_INT >= 33) {
                return ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED;
            }
            return NotificationManagerCompat.from(this).areNotificationsEnabled();
        }
        if ("media".equals(key)) {
            if (Build.VERSION.SDK_INT >= 33) {
                return true;
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                return ContextCompat.checkSelfPermission(this, Manifest.permission.READ_EXTERNAL_STORAGE) == PackageManager.PERMISSION_GRANTED;
            }
            return true;
        }
        return false;
    }

    private void dispatchPermissionResultToWeb(final String permissionKey, final boolean granted) {
        runOnUiThread(new Runnable() {
            @Override
            public void run() {
                if (bridge != null && bridge.getWebView() != null) {
                    String js = "try{window.__onNativePermissionResult&&window.__onNativePermissionResult("
                        + JSONObject.quote(permissionKey != null ? permissionKey : "") + ","
                        + (granted ? "true" : "false")
                        + ");}catch(e){}";
                    bridge.getWebView().evaluateJavascript(js, null);
                }
            }
        });
    }

    private void requestSingleRuntimePermission(String permissionKey) {
        if (permissionKey == null) return;
        if (isPermissionKeyGranted(permissionKey)) {
            dispatchPermissionResultToWeb(permissionKey, true);
            return;
        }

        if ("camera".equals(permissionKey)) {
            ActivityCompat.requestPermissions(this, new String[]{ Manifest.permission.CAMERA }, REQ_PERM_CAMERA);
            return;
        }
        if ("microphone".equals(permissionKey)) {
            ActivityCompat.requestPermissions(this, new String[]{ Manifest.permission.RECORD_AUDIO }, REQ_PERM_MIC);
            return;
        }
        if ("notifications".equals(permissionKey)) {
            if (Build.VERSION.SDK_INT >= 33) {
                ActivityCompat.requestPermissions(this, new String[]{ Manifest.permission.POST_NOTIFICATIONS }, REQ_PERM_NOTIF);
            } else {
                dispatchPermissionResultToWeb("notifications", NotificationManagerCompat.from(this).areNotificationsEnabled());
            }
            return;
        }
        if ("media".equals(permissionKey)) {
            if (Build.VERSION.SDK_INT >= 33) {
                dispatchPermissionResultToWeb("media", true);
                return;
            }
            List<String> perms = new ArrayList<>();
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                perms.add(Manifest.permission.READ_EXTERNAL_STORAGE);
                if (Build.VERSION.SDK_INT <= Build.VERSION_CODES.Q) {
                    perms.add(Manifest.permission.WRITE_EXTERNAL_STORAGE);
                }
            }
            if (perms.isEmpty()) {
                dispatchPermissionResultToWeb("media", true);
            } else {
                ActivityCompat.requestPermissions(this, perms.toArray(new String[0]), REQ_PERM_MEDIA);
            }
        }
    }

    private void triggerJsBackPress() {
        if (this.bridge != null && this.bridge.getWebView() != null) {
            final String script = "if (window.__handleAndroidBackPress) { window.__handleAndroidBackPress(); } else { window.dispatchEvent(new CustomEvent('hardwareBackPress')); }";
            this.bridge.getWebView().post(new Runnable() {
                @Override
                public void run() {
                    if (bridge != null && bridge.getWebView() != null) {
                        bridge.getWebView().evaluateJavascript(script, null);
                    }
                }
            });
        } else {
            finishAffinity();
        }
    }

    private void applyEdgeToEdgeCutoutMode() {
        getWindow().clearFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS);
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        getWindow().getDecorView().setBackgroundColor(Color.BLACK);
        getWindow().setStatusBarColor(Color.BLACK);
        getWindow().setNavigationBarColor(Color.BLACK);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            WindowManager.LayoutParams lp = getWindow().getAttributes();
            lp.layoutInDisplayCutoutMode = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R
                ? WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
                : WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
            getWindow().setAttributes(lp);
        }

        WindowInsetsControllerCompat insetsController = WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        if (insetsController != null) {
            insetsController.show(WindowInsetsCompat.Type.statusBars());
            insetsController.show(WindowInsetsCompat.Type.navigationBars());
            insetsController.setAppearanceLightStatusBars(false);
            insetsController.setAppearanceLightNavigationBars(false);
        }
    }

    private void pushSafeAreaTopToWebView(int topDp) {
        lastTopInsetDp = Math.max(0, topDp);
        if (this.bridge == null || this.bridge.getWebView() == null) {
            return;
        }
        final String script = String.format(
            Locale.US,
            "try{document.documentElement.style.setProperty('--safe-area-inset-top','%dpx');document.documentElement.style.setProperty('--sat','%dpx');document.documentElement.style.setProperty('--safe-area-inset-bottom','0px');document.documentElement.style.setProperty('--sab','0px');}catch(e){}",
            lastTopInsetDp,
            lastTopInsetDp
        );
        this.bridge.getWebView().post(() -> {
            if (this.bridge != null && this.bridge.getWebView() != null) {
                this.bridge.getWebView().evaluateJavascript(script, null);
            }
        });
    }

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(ReelsNativeAdPlugin.class);
        super.onCreate(savedInstanceState);

        applyEdgeToEdgeCutoutMode();

        View decorView = getWindow().getDecorView();
        ViewCompat.setOnApplyWindowInsetsListener(decorView, (v, insets) -> {
            Insets systemBars = insets.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
            Insets ime = insets.getInsets(WindowInsetsCompat.Type.ime());
            boolean imeVisible = insets.isVisible(WindowInsetsCompat.Type.ime());

            // Always reserve the top status bar / front camera strip in solid black
            // across Auto fit, Display front camera, and Hide front camera modes,
            // so the status bar never disappears or gets covered by video content.
            v.setBackgroundColor(Color.BLACK);
            v.setPadding(systemBars.left, systemBars.top, systemBars.right, imeVisible ? ime.bottom : systemBars.bottom);

            pushSafeAreaTopToWebView(0);

            return new WindowInsetsCompat.Builder(insets)
                .setInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout(), Insets.of(0, 0, 0, 0))
                .build();
        });
        ViewCompat.requestApplyInsets(decorView);

        // Register reliable ActivityResultLaunchers for WebView <input type="file"> (Direct Gallery & Media Pickers)
        pickSingleMediaLauncher = registerForActivityResult(
            new ActivityResultContracts.PickVisualMedia(),
            new ActivityResultCallback<Uri>() {
                @Override
                public void onActivityResult(Uri uri) {
                    ValueCallback<Uri[]> callback = pendingFilePathCallback;
                    pendingFilePathCallback = null;
                    if (callback == null) return;
                    if (uri != null) {
                        callback.onReceiveValue(new Uri[]{ uri });
                    } else {
                        callback.onReceiveValue(null);
                    }
                }
            }
        );

        pickMultipleMediaLauncher = registerForActivityResult(
            new ActivityResultContracts.PickMultipleVisualMedia(),
            new ActivityResultCallback<List<Uri>>() {
                @Override
                public void onActivityResult(List<Uri> uris) {
                    ValueCallback<Uri[]> callback = pendingFilePathCallback;
                    pendingFilePathCallback = null;
                    if (callback == null) return;
                    if (uris != null && !uris.isEmpty()) {
                        callback.onReceiveValue(uris.toArray(new Uri[0]));
                    } else {
                        callback.onReceiveValue(null);
                    }
                }
            }
        );

        fileChooserLauncher = registerForActivityResult(
            new ActivityResultContracts.StartActivityForResult(),
            new ActivityResultCallback<ActivityResult>() {
                @Override
                public void onActivityResult(ActivityResult result) {
                    ValueCallback<Uri[]> callback = pendingFilePathCallback;
                    pendingFilePathCallback = null;
                    if (callback == null) return;

                    Uri[] uris = null;
                    try {
                        if (result != null && result.getResultCode() == Activity.RESULT_OK && result.getData() != null) {
                            Intent data = result.getData();
                            if (data.getClipData() != null) {
                                int count = data.getClipData().getItemCount();
                                uris = new Uri[count];
                                for (int i = 0; i < count; i++) {
                                    uris[i] = data.getClipData().getItemAt(i).getUri();
                                }
                            } else if (data.getData() != null) {
                                uris = new Uri[]{ data.getData() };
                            } else {
                                uris = WebChromeClient.FileChooserParams.parseResult(result.getResultCode(), data);
                            }
                        }
                    } catch (Exception ignored) {
                        uris = null;
                    }
                    callback.onReceiveValue(uris);
                }
            }
        );

        googleSignInLauncher = registerForActivityResult(
            new ActivityResultContracts.StartActivityForResult(),
            new ActivityResultCallback<ActivityResult>() {
                @Override
                public void onActivityResult(ActivityResult result) {
                    googleSignInInFlight = false;
                    Intent data = result != null ? result.getData() : null;
                    if (result != null && result.getResultCode() == Activity.RESULT_CANCELED && data == null) {
                        dispatchGoogleSignInResultToWeb(false, true, "", "", "", "", GoogleSignInStatusCodes.SIGN_IN_CANCELLED, "auth/popup-closed-by-user");
                        return;
                    }
                    try {
                        Task<GoogleSignInAccount> task = GoogleSignIn.getSignedInAccountFromIntent(data);
                        GoogleSignInAccount account = task.getResult(ApiException.class);
                        String idToken = account != null ? account.getIdToken() : null;
                        if (account == null || idToken == null || idToken.trim().isEmpty()) {
                            dispatchGoogleSignInResultToWeb(
                                false,
                                false,
                                "",
                                "",
                                "",
                                "",
                                -1,
                                "Google account token was empty. Verify Firebase Web Client ID and SHA-1 setup."
                            );
                            return;
                        }
                        String email = account.getEmail() != null ? account.getEmail() : "";
                        String displayName = account.getDisplayName() != null ? account.getDisplayName() : "";
                        String photoUrl = account.getPhotoUrl() != null ? account.getPhotoUrl().toString() : "";
                        dispatchGoogleSignInResultToWeb(true, false, idToken, email, displayName, photoUrl, 0, "");
                    } catch (ApiException apiErr) {
                        int code = apiErr.getStatusCode();
                        if (code == GoogleSignInStatusCodes.SIGN_IN_CANCELLED || code == CommonStatusCodes.CANCELED) {
                            dispatchGoogleSignInResultToWeb(false, true, "", "", "", "", code, "auth/popup-closed-by-user");
                            return;
                        }
                        String msg;
                        if (code == CommonStatusCodes.DEVELOPER_ERROR) {
                            msg = "Google Sign-In SHA-1 mismatch (code 10). Add this APK keystore SHA-1 in Firebase Console for com.mastivideo.app2.";
                        } else if (code == CommonStatusCodes.NETWORK_ERROR) {
                            msg = "Network error during Google Sign-In. Internet connection check karein.";
                        } else if (code == GoogleSignInStatusCodes.SIGN_IN_CURRENTLY_IN_PROGRESS) {
                            msg = "Google Sign-In already in progress.";
                        } else if (code == GoogleSignInStatusCodes.SIGN_IN_FAILED) {
                            msg = "Google Sign-In failed on this device (code 12500). Ensure Google Play Services and Firebase SHA-1 are configured.";
                        } else {
                            msg = "Google Sign-In failed (code " + code + ").";
                        }
                        dispatchGoogleSignInResultToWeb(false, false, "", "", "", "", code, msg);
                    } catch (Exception err) {
                        dispatchGoogleSignInResultToWeb(
                            false,
                            false,
                            "",
                            "",
                            "",
                            "",
                            -1,
                            err.getMessage() != null ? err.getMessage() : "Google Sign-In failed."
                        );
                    }
                }
            }
        );

        if (this.bridge != null) {
            this.bridge.addWebViewListener(new WebViewListener() {
                @Override
                public void onPageCommitVisible(WebView view, String url) {
                    super.onPageCommitVisible(view, url);
                    pushSafeAreaTopToWebView(lastTopInsetDp);
                    pushStoredAuthSessionToWebView();
                }

                @Override
                public void onPageLoaded(WebView webView) {
                    super.onPageLoaded(webView);
                    pushSafeAreaTopToWebView(lastTopInsetDp);
                    pushStoredAuthSessionToWebView();
                }
            });
        }

        if (this.bridge != null && this.bridge.getWebView() != null) {
            WebView webView = this.bridge.getWebView();
            webView.addJavascriptInterface(new WebAppInterface(), "AndroidBridge");

            CookieManager cookieManager = CookieManager.getInstance();
            cookieManager.setAcceptCookie(true);
            cookieManager.setAcceptThirdPartyCookies(webView, true);

            WebSettings settings = webView.getSettings();
            settings.setMediaPlaybackRequiresUserGesture(false);
            settings.setJavaScriptEnabled(true);
            settings.setDomStorageEnabled(true);
            settings.setDatabaseEnabled(true);
            settings.setAllowFileAccess(true);
            settings.setAllowContentAccess(true);

            this.bridge.getWebView().setWebChromeClient(new BridgeWebChromeClient(this.bridge) {
                @Override
                public boolean onShowFileChooser(
                    WebView webView,
                    ValueCallback<Uri[]> filePathCallback,
                    FileChooserParams fileChooserParams
                ) {
                    if (fileChooserParams != null && fileChooserParams.isCaptureEnabled()) {
                        return super.onShowFileChooser(webView, filePathCallback, fileChooserParams);
                    }

                    if (pendingFilePathCallback != null) {
                        try {
                            pendingFilePathCallback.onReceiveValue(null);
                        } catch (Exception ignored) {}
                        pendingFilePathCallback = null;
                    }
                    pendingFilePathCallback = filePathCallback;

                    StringBuilder joinedAccept = new StringBuilder();
                    if (fileChooserParams != null && fileChooserParams.getAcceptTypes() != null) {
                        for (String t : fileChooserParams.getAcceptTypes()) {
                            if (t != null) {
                                joinedAccept.append(t.toLowerCase(Locale.US)).append(",");
                            }
                        }
                    }
                    String accept = joinedAccept.toString();
                    boolean wantsVideo = accept.contains("video");
                    boolean wantsImage = accept.contains("image");
                    boolean allowMultiple = fileChooserParams != null
                        && fileChooserParams.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE;

                    try {
                        if ((wantsVideo || wantsImage)
                            && ActivityResultContracts.PickVisualMedia.isPhotoPickerAvailable(MainActivity.this)) {
                            ActivityResultContracts.PickVisualMedia.VisualMediaType mediaType;
                            if (wantsVideo && !wantsImage) {
                                mediaType = ActivityResultContracts.PickVisualMedia.VideoOnly.INSTANCE;
                            } else if (wantsImage && !wantsVideo) {
                                mediaType = ActivityResultContracts.PickVisualMedia.ImageOnly.INSTANCE;
                            } else {
                                mediaType = ActivityResultContracts.PickVisualMedia.ImageAndVideo.INSTANCE;
                            }
                            PickVisualMediaRequest request = new PickVisualMediaRequest.Builder()
                                .setMediaType(mediaType)
                                .build();
                            if (allowMultiple) {
                                pickMultipleMediaLauncher.launch(request);
                            } else {
                                pickSingleMediaLauncher.launch(request);
                            }
                            return true;
                        }

                        if (wantsVideo || wantsImage) {
                            Intent pickIntent = new Intent(Intent.ACTION_PICK);
                            if (wantsVideo && !wantsImage) {
                                pickIntent.setDataAndType(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, "video/*");
                            } else if (wantsImage && !wantsVideo) {
                                pickIntent.setDataAndType(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, "image/*");
                            } else {
                                pickIntent.setDataAndType(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, "image/*");
                                pickIntent.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{"image/*", "video/*"});
                            }
                            pickIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                            if (allowMultiple) {
                                pickIntent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                            }

                            String galleryPkg = resolvePreferredGalleryPackage(pickIntent);
                            if (galleryPkg != null) {
                                pickIntent.setPackage(galleryPkg);
                            }
                            if (pickIntent.resolveActivity(getPackageManager()) != null) {
                                fileChooserLauncher.launch(pickIntent);
                                return true;
                            }
                        }

                        Intent getContentIntent = new Intent(Intent.ACTION_GET_CONTENT);
                        getContentIntent.addCategory(Intent.CATEGORY_OPENABLE);
                        getContentIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                        if (allowMultiple) {
                            getContentIntent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                        }
                        if (wantsVideo && !wantsImage) {
                            getContentIntent.setType("video/*");
                        } else if (wantsImage && !wantsVideo) {
                            getContentIntent.setType("image/*");
                        } else {
                            getContentIntent.setType("*/*");
                        }
                        fileChooserLauncher.launch(getContentIntent);
                        return true;
                    } catch (ActivityNotFoundException e) {
                        pendingFilePathCallback = null;
                        return super.onShowFileChooser(webView, filePathCallback, fileChooserParams);
                    } catch (Exception e) {
                        pendingFilePathCallback = null;
                        return super.onShowFileChooser(webView, filePathCallback, fileChooserParams);
                    }
                }

                @Override
                public void onPermissionRequest(final PermissionRequest request) {
                    if (request == null) return;
                    final String[] resources = request.getResources();
                    boolean needsCamera = false;
                    boolean needsAudio = false;
                    if (resources != null) {
                        for (String r : resources) {
                            if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(r)) needsCamera = true;
                            if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(r)) needsAudio = true;
                        }
                    }
                    final boolean cameraGranted = !needsCamera || ContextCompat.checkSelfPermission(MainActivity.this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED;
                    final boolean audioGranted = !needsAudio || ContextCompat.checkSelfPermission(MainActivity.this, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED;

                    if (cameraGranted && audioGranted) {
                        runOnUiThread(new Runnable() {
                            @Override
                            public void run() {
                                request.grant(resources);
                            }
                        });
                    } else {
                        super.onPermissionRequest(request);
                    }
                }
            });
        }

        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                triggerJsBackPress();
            }
        });
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, @NonNull String[] permissions, @NonNull int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_PERM_MEDIA) {
            dispatchPermissionResultToWeb("media", isPermissionKeyGranted("media"));
        } else if (requestCode == REQ_PERM_CAMERA) {
            dispatchPermissionResultToWeb("camera", isPermissionKeyGranted("camera"));
        } else if (requestCode == REQ_PERM_MIC) {
            dispatchPermissionResultToWeb("microphone", isPermissionKeyGranted("microphone"));
        } else if (requestCode == REQ_PERM_NOTIF) {
            dispatchPermissionResultToWeb("notifications", isPermissionKeyGranted("notifications"));
        }
    }

    private String resolvePreferredGalleryPackage(Intent pickIntent) {
        try {
            PackageManager pm = getPackageManager();
            List<ResolveInfo> resolved = pm.queryIntentActivities(pickIntent, 0);
            if (resolved == null || resolved.isEmpty()) return null;

            String[] preferredPackages = new String[]{
                "com.miui.gallery",
                "com.sec.android.gallery3d",
                "com.google.android.apps.photos",
                "com.coloros.gallery3d",
                "com.oplus.gallery3d",
                "com.vivo.gallery",
                "com.oneplus.gallery",
                "com.android.gallery3d",
                "com.htc.album",
                "com.sonyericsson.album"
            };
            for (String preferred : preferredPackages) {
                for (ResolveInfo info : resolved) {
                    if (info != null && info.activityInfo != null
                        && preferred.equals(info.activityInfo.packageName)) {
                        return preferred;
                    }
                }
            }
            for (ResolveInfo info : resolved) {
                if (info == null || info.activityInfo == null) continue;
                String pkg = info.activityInfo.packageName;
                if (pkg == null) continue;
                String lower = pkg.toLowerCase(Locale.US);
                if (lower.contains("share") || lower.contains("file") || lower.contains("documentsui")) {
                    continue;
                }
                if (!"android".equals(pkg)) {
                    return pkg;
                }
            }
        } catch (Exception ignored) {}
        return null;
    }

    @Override
    public void onBackPressed() {
        triggerJsBackPress();
    }

    @Override
    public void onResume() {
        super.onResume();
        applyEdgeToEdgeCutoutMode();
        ViewCompat.requestApplyInsets(getWindow().getDecorView());
        pushStoredAuthSessionToWebView();
    }

    @Override
    public void onPause() {
        try {
            CookieManager.getInstance().flush();
        } catch (Exception ignored) {}
        super.onPause();
    }

    @Override
    public void onStop() {
        try {
            CookieManager.getInstance().flush();
        } catch (Exception ignored) {}
        super.onStop();
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) {
            applyEdgeToEdgeCutoutMode();
            ViewCompat.requestApplyInsets(getWindow().getDecorView());
        }
    }
}
