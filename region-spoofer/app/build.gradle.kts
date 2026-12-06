plugins { id("com.android.application"); id("org.jetbrains.kotlin.android"); id("org.jetbrains.kotlin.plugin.compose") }
android {
 signingConfigs {
  create("releaseFromEnvironment") {
   val path = System.getenv("ANDROID_KEYSTORE_PATH")
   val storePwd = System.getenv("ANDROID_STORE_PASSWORD")
   val alias = System.getenv("ANDROID_KEY_ALIAS")
   val keyPwd = System.getenv("ANDROID_KEY_PASSWORD")
   if (!path.isNullOrBlank() && !storePwd.isNullOrBlank() && !alias.isNullOrBlank() && !keyPwd.isNullOrBlank()) {
    storeFile = file(path)
    storePassword = storePwd
    keyAlias = alias
    keyPassword = keyPwd
   }
  }
 }
 buildTypes {
  getByName("release") {
   if (listOf("ANDROID_KEYSTORE_PATH","ANDROID_STORE_PASSWORD","ANDROID_KEY_ALIAS","ANDROID_KEY_PASSWORD").all { !System.getenv(it).isNullOrBlank() }) {
    signingConfig = signingConfigs.getByName("releaseFromEnvironment")
   }
  }
 }

 namespace = "com.regionspoofer"
 compileSdk = 35
 defaultConfig { applicationId = "com.regionspoofer"; minSdk = 29; targetSdk = 35; versionCode = 1; versionName = "0.1.0" }
 buildFeatures { compose = true }
 compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
 kotlinOptions { jvmTarget = "17" }
}
dependencies {
 implementation(platform("androidx.compose:compose-bom:2025.04.01"))
 implementation("androidx.activity:activity-compose:1.10.1")
 implementation("androidx.compose.ui:ui")
 implementation("androidx.compose.material3:material3")
 implementation("androidx.compose.foundation:foundation")
 implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.9.0")
 implementation("androidx.datastore:datastore-preferences:1.1.4")
 implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.10.2")
}