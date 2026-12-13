# Keep Glance ActionCallback classes instantiated via reflection by Jetpack Glance
-keep class * implements androidx.glance.appwidget.action.ActionCallback {
    public <init>();
}
-keep class io.agentquota.widget.widget.** { *; }
-keep class io.agentquota.widget.worker.** { *; }
