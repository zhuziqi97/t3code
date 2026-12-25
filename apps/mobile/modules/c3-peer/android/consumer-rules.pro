# WebRTC constructs its factory and invokes observers through JNI, outside R8's Java call graph.
-keepclasseswithmembers,includedescriptorclasses class org.webrtc.** {
    @org.webrtc.CalledByNative <methods>;
}
