# Region Spoofer (prototype)
Standalone Android app in Newai, isolated under `region-spoofer/`.
Kotlin, Compose Material 3, DataStore, mock location foreground service, regional diagnostics.
**Not a production build.** No APK has been compiled or tested. No Gradle wrapper is included yet.
Mock GPS requires selecting Region Spoofer as the mock location app in Android Developer Options and granting location permission.
Selecting a region changes the stored profile and test GPS coordinates only. It does not change SIM country, Google Play country, device timezone, IP address, or Play Integrity.
The app does not use VPNService and does not configure or interfere with a third-party VPN.
Build from the `region-spoofer` directory with an Android SDK and Gradle installed. Validate Gradle/AGP compatibility before building.
See `docs/IMPLEMENTATION_PLAN.md`.