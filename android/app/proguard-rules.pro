# Add project specific ProGuard rules here.
# You can control the set of applied configuration files using the
# proguardFiles setting in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# If your project uses WebView with JS, uncomment the following
# and specify the fully qualified class name to the JavaScript interface
# class:
#-keepclassmembers class fqcn.of.javascript.interface.for.webview {
#   public *;
#}

# Uncomment this to preserve the line number information for
# debugging stack traces.
#-keepattributes SourceFile,LineNumberTable

# If you keep the line number information, uncomment this to
# hide the original source file name.
#-renamesourcefileattribute SourceFile

# zemer-cipher WebView JS interfaces & config/serialization classes
-keep class com.zemer.cipher.** { *; }
-keepclassmembers class com.zemer.cipher.CipherWebView {
    @android.webkit.JavascriptInterface <methods>;
}
-keepclassmembers class com.zemer.cipher.potoken.PoTokenWebView {
    @android.webkit.JavascriptInterface <methods>;
}

# Custom Capacitor native plugins
-keep class com.auralis.music.YouTubeCipherPlugin { *; }
-keep class com.auralis.music.NativeAudioPlugin { *; }
-keep class com.auralis.music.StemSplitterPlugin { *; }
-keep class com.auralis.music.SherpaOnnxLib** { *; }

# Android audio FX (Equalizer & BassBoost)
-keep class android.media.audiofx.** { *; }

# JNA / sherpa-onnx native C API bindings
-keep class com.sun.jna.** { *; }
-keepclassmembers class * extends com.sun.jna.Structure { *; }
-keepclassmembers class * implements com.sun.jna.Callback { *; }
-dontwarn com.sun.jna.**
-dontwarn java.awt.**
-dontwarn org.apache.commons.compress.**

# Suppress harmless warnings from optional/platform classes
-dontwarn timber.log.**
-dontwarn okhttp3.**
-dontwarn okio.**
-dontwarn kotlinx.serialization.**
