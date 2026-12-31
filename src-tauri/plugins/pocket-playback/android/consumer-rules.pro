# rustls-platform-verifier is reached from Rust over JNI; keep it intact.
-keep, includedescriptorclasses class org.rustls.platformverifier.** { *; }

# Rust exports its functions under these names (car_jni.rs).
-keep class com.pocketplayer.playback.CarCore { native <methods>; }
