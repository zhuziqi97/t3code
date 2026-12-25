# WebRTC constructs its factory and invokes observers through JNI, outside R8's Java call graph.
-keepclasseswithmembers,includedescriptorclasses class org.webrtc.** {
    @org.webrtc.CalledByNative <methods>;
}

# libjingle's JNI_OnLoad looks up JniZero.init before WebRTC can create the factory.
-keepclasseswithmembers,includedescriptorclasses class org.jni_zero.** {
    @org.jni_zero.CalledByNative <methods>;
}
