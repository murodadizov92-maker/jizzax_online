package uz.meatcity.zakas;

import android.Manifest;
import android.annotation.SuppressLint;
import android.content.Context;
import android.content.pm.PackageManager;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.media.AudioAttributes;
import android.media.AudioDeviceInfo;
import android.media.AudioManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.speech.tts.TextToSpeech;
import android.view.View;
import android.webkit.CookieManager;
import android.webkit.GeolocationPermissions;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import androidx.activity.OnBackPressedCallback;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.appcompat.app.AppCompatActivity;
import androidx.biometric.BiometricManager;
import androidx.biometric.BiometricPrompt;
import androidx.core.content.ContextCompat;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/**
 * MeatCity Online zakas — sayt (Render) ni ochadigan oyna + barmoq izi ko'prigi.
 * JS tomonda: window.AndroidApp.canBiometric(), window.AndroidApp.biometric(reason) -> window.__bioResult(true|false)
 */
public class MainActivity extends AppCompatActivity {

    private WebView web;
    private ValueCallback<Uri[]> fileCallback;
    private ActivityResultLauncher<Intent> filePicker;
    private ActivityResultLauncher<String[]> mediaPerm;
    private ActivityResultLauncher<String> notifPerm;
    private TextToSpeech tts;
    private volatile boolean ttsOk = false, listening = false, routed = false;
    private PermissionRequest pendingPerm;
    private ActivityResultLauncher<String[]> geoPerm;
    private GeolocationPermissions.Callback geoCb;
    private String geoOrigin;

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        web = new WebView(this);
        web.setBackgroundColor(0xFFF4F5F9);
        setContentView(web);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setGeolocationEnabled(true);                    // agent vizitida GPS (soxta vizitdan himoya)
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setUserAgentString(s.getUserAgentString() + " MeatCityApp/1.0");
        CookieManager.getInstance().setAcceptCookie(true);

        web.addJavascriptInterface(new Bridge(), "AndroidApp");

        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri u = request.getUrl();
                Uri home = Uri.parse(BuildConfig.APP_URL);
                if (u.getHost() != null && u.getHost().equals(home.getHost())) return false;   // o'z saytimiz — ichida
                openExternal(u);                                                             // t.me, tel: va boshqalar — tashqarida
                return true;
            }
        });

        filePicker = registerForActivityResult(new ActivityResultContracts.StartActivityForResult(), result -> {
            if (fileCallback == null) return;
            Uri[] res = pickedFiles(result.getResultCode(), result.getData());
            fileCallback.onReceiveValue(res);
            fileCallback = null;
        });
        mediaPerm = registerForActivityResult(new ActivityResultContracts.RequestMultiplePermissions(), res -> {
            PermissionRequest p = pendingPerm;
            pendingPerm = null;
            if (p != null) answerMedia(p);
        });
        notifPerm = registerForActivityResult(new ActivityResultContracts.RequestPermission(), granted -> { });
        geoPerm = registerForActivityResult(new ActivityResultContracts.RequestMultiplePermissions(), res -> {
            if (geoCb == null) return;
            boolean ok = Boolean.TRUE.equals(res.get(Manifest.permission.ACCESS_FINE_LOCATION)) || Boolean.TRUE.equals(res.get(Manifest.permission.ACCESS_COARSE_LOCATION));
            geoCb.invoke(geoOrigin, ok, false);
            geoCb = null;
        });
        web.setWebChromeClient(new WebChromeClient() {
            // agent vizitida joylashuv: faqat o'z saytimizga, telefon ruxsati bilan
            @Override
            public void onGeolocationPermissionsShowPrompt(String origin, GeolocationPermissions.Callback callback) {
                String host = Uri.parse(BuildConfig.APP_URL).getHost();
                if (host == null || origin == null || !host.equals(Uri.parse(origin).getHost())) { callback.invoke(origin, false, false); return; }
                if (ContextCompat.checkSelfPermission(MainActivity.this, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED
                        || ContextCompat.checkSelfPermission(MainActivity.this, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED) {
                    callback.invoke(origin, true, false);
                } else {
                    if (geoCb != null) geoCb.invoke(geoOrigin, false, false);
                    geoCb = callback; geoOrigin = origin;
                    geoPerm.launch(new String[]{Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION});
                }
            }

            // sahifa ichidagi kamera (vozvrat) va mikrofon (yuk qabul): faqat o'z saytimizga ruxsat
            @Override
            public void onPermissionRequest(final PermissionRequest req) {
                runOnUiThread(() -> {
                    String host = Uri.parse(BuildConfig.APP_URL).getHost();
                    if (host == null || !host.equals(req.getOrigin().getHost())) { req.deny(); return; }
                    List<String> ask = new ArrayList<>();
                    for (String r : req.getResources()) {
                        String p = androidPerm(r);
                        if (p != null && !has(p)) ask.add(p);
                    }
                    if (ask.isEmpty()) { answerMedia(req); return; }
                    if (pendingPerm != null) pendingPerm.deny();
                    pendingPerm = req;
                    mediaPerm.launch(ask.toArray(new String[0]));
                });
            }

            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (fileCallback != null) fileCallback.onReceiveValue(null);
                fileCallback = callback;
                try {
                    Intent i = params.createIntent();
                    boolean images = false;
                    for (String t : params.getAcceptTypes()) if (t != null && t.startsWith("image/")) images = true;
                    if (images) i.setType("image/*");
                    if (params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE) i.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                    filePicker.launch(i);
                } catch (ActivityNotFoundException e) {
                    fileCallback = null;
                    return false;
                }
                return true;
            }
        });

        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                web.evaluateJavascript("(window.onAndroidBack && window.onAndroidBack()) ? 'y' : 'n'", value -> {
                    if (value != null && value.contains("y")) return;
                    if (web.canGoBack()) web.goBack();
                    else finish();
                });
            }
        });

        tts = new TextToSpeech(this, status -> {
            if (status != TextToSpeech.SUCCESS || tts == null) return;
            int l = tts.setLanguage(new Locale("ru", "RU"));
            ttsOk = l != TextToSpeech.LANG_MISSING_DATA && l != TextToSpeech.LANG_NOT_SUPPORTED;
            tts.setSpeechRate(1.1f);
        });

        if (savedInstanceState != null) web.restoreState(savedInstanceState);
        else web.loadUrl(BuildConfig.APP_URL);
    }

    /** Tanlangan rasmlar: bir nechta bo'lsa ClipData ichida keladi (parseResult ularni tashlab yuboradi). */
    private static Uri[] pickedFiles(int code, Intent data) {
        if (code != RESULT_OK || data == null) return null;
        if (data.getClipData() != null && data.getClipData().getItemCount() > 0) {
            Uri[] out = new Uri[data.getClipData().getItemCount()];
            for (int i = 0; i < out.length; i++) out[i] = data.getClipData().getItemAt(i).getUri();
            return out;
        }
        return data.getData() == null ? null : new Uri[]{data.getData()};
    }

    private boolean has(String perm) {
        return ContextCompat.checkSelfPermission(this, perm) == PackageManager.PERMISSION_GRANTED;
    }

    private static String androidPerm(String resource) {
        if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(resource)) return Manifest.permission.CAMERA;
        if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource)) return Manifest.permission.RECORD_AUDIO;
        return null;
    }

    /** Telefon ruxsati bor narsalargagina (kamera / mikrofon) ruxsat beradi. */
    private void answerMedia(PermissionRequest req) {
        List<String> ok = new ArrayList<>();
        for (String r : req.getResources()) {
            String p = androidPerm(r);
            if (p != null && has(p)) ok.add(r);
        }
        if (ok.isEmpty()) req.deny();
        else req.grant(ok.toArray(new String[0]));
    }

    // ---------------------------------------------------------------- yuk qabul: tinglash
    /** Bluetooth yoki simli quloqchin mikrofonini tanlaydi. Quloqchin bo'lmasa hech narsa o'zgarmaydi. */
    private void routeHeadset(boolean on) {
        AudioManager am = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
        if (am == null || on == routed) return;
        try {
            if (Build.VERSION.SDK_INT >= 31) {
                if (!on) {
                    am.clearCommunicationDevice();
                    am.setMode(AudioManager.MODE_NORMAL);
                    routed = false;
                    return;
                }
                for (AudioDeviceInfo d : am.getAvailableCommunicationDevices()) {
                    int t = d.getType();
                    if (t == AudioDeviceInfo.TYPE_BLUETOOTH_SCO || t == AudioDeviceInfo.TYPE_BLE_HEADSET) {
                        am.setMode(AudioManager.MODE_IN_COMMUNICATION);
                        routed = am.setCommunicationDevice(d);
                        if (!routed) am.setMode(AudioManager.MODE_NORMAL);
                        return;
                    }
                }
            } else if (on) {
                for (AudioDeviceInfo d : am.getDevices(AudioManager.GET_DEVICES_INPUTS)) {
                    if (d.getType() == AudioDeviceInfo.TYPE_BLUETOOTH_SCO) {
                        am.setMode(AudioManager.MODE_IN_COMMUNICATION);
                        am.startBluetoothSco();
                        am.setBluetoothScoOn(true);
                        routed = true;
                        return;
                    }
                }
            } else {
                am.setBluetoothScoOn(false);
                am.stopBluetoothSco();
                am.setMode(AudioManager.MODE_NORMAL);
                routed = false;
            }
        } catch (RuntimeException e) {
            routed = false;                               // quloqchin ulanmasa telefon mikrofoni ishlayveradi
        }
    }

    private void setListening(boolean on) {
        listening = on;
        Intent i = new Intent(this, ListenService.class);
        try {
            if (on) {
                if (Build.VERSION.SDK_INT >= 33 && !has(Manifest.permission.POST_NOTIFICATIONS)) notifPerm.launch(Manifest.permission.POST_NOTIFICATIONS);
                ContextCompat.startForegroundService(this, i);
            } else {
                stopService(i);
                routeHeadset(false);
            }
        } catch (RuntimeException e) {
            Toast.makeText(this, "Ekran o'chganda tinglash ishlamaydi, ekranni yoqiq qoldiring", Toast.LENGTH_LONG).show();
        }
    }

    private void openExternal(Uri u) {
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, u));
        } catch (ActivityNotFoundException e) {
            Toast.makeText(this, "Ochib bo'lmadi: " + u, Toast.LENGTH_SHORT).show();
        }
    }

    private void bioResult(boolean ok) {
        runOnUiThread(() -> web.evaluateJavascript("window.__bioResult && window.__bioResult(" + ok + ")", null));
    }

    private class Bridge {
        /** Sahifa shu metod borligidan bir nechta rasm tanlash ishlashini biladi. */
        @JavascriptInterface
        public boolean multiPick() { return true; }

        /** Quloqchin mikrofoniga o'tish (tinglashdan oldin). */
        @JavascriptInterface
        public void audioRoute() { runOnUiThread(() -> routeHeadset(true)); }

        /** Mikrofon ochilgach: ekran o'chsa ham ishlab turishi uchun xizmat yoqiladi. */
        @JavascriptInterface
        public void listenStart() { runOnUiThread(() -> setListening(true)); }

        @JavascriptInterface
        public void listenStop() { runOnUiThread(() -> setListening(false)); }

        @JavascriptInterface
        public boolean speak(String text) {
            TextToSpeech t = tts;
            if (!ttsOk || t == null || text == null) return false;
            t.setAudioAttributes(new AudioAttributes.Builder()
                    .setUsage(routed ? AudioAttributes.USAGE_VOICE_COMMUNICATION : AudioAttributes.USAGE_ASSISTANT)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build());
            return t.speak(text.length() > 300 ? text.substring(0, 300) : text, TextToSpeech.QUEUE_FLUSH, null, "yq") == TextToSpeech.SUCCESS;
        }

        @JavascriptInterface
        public boolean speaking() {
            TextToSpeech t = tts;
            return t != null && t.isSpeaking();
        }

        @JavascriptInterface
        public boolean canBiometric() {
            int r = BiometricManager.from(MainActivity.this).canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_WEAK);
            return r == BiometricManager.BIOMETRIC_SUCCESS;
        }

        @JavascriptInterface
        public void biometric(final String reason) {
            runOnUiThread(() -> {
                BiometricPrompt prompt = new BiometricPrompt(MainActivity.this, ContextCompat.getMainExecutor(MainActivity.this),
                        new BiometricPrompt.AuthenticationCallback() {
                            @Override
                            public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult result) { bioResult(true); }

                            @Override
                            public void onAuthenticationError(int code, CharSequence msg) { bioResult(false); }
                        });
                BiometricPrompt.PromptInfo info = new BiometricPrompt.PromptInfo.Builder()
                        .setTitle("MC Hodim")
                        .setSubtitle(reason == null || reason.isEmpty() ? "Barmoq izini qo'ying" : reason)
                        .setNegativeButtonText("PIN kod bilan")
                        .setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_WEAK)
                        .build();
                prompt.authenticate(info);
            });
        }
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        web.saveState(out);
    }

    @Override
    protected void onResume() {
        super.onResume();
        web.onResume();
        web.setVisibility(View.VISIBLE);
    }

    @Override
    protected void onPause() {
        if (!listening) web.onPause();                    // tinglash paytida sahifa ekran o'chganda ham ishlab turadi
        CookieManager.getInstance().flush();
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        if (listening) setListening(false);
        if (tts != null) { tts.shutdown(); tts = null; }
        super.onDestroy();
    }
}
