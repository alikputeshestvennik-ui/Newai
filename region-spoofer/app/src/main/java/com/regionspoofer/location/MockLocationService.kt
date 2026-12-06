package com.regionspoofer.location
import android.app.*
import android.content.Intent
import android.content.pm.ServiceInfo
import android.location.Location
import android.location.LocationManager
import android.location.provider.ProviderProperties
import android.os.*
import kotlinx.coroutines.*
class MockLocationService:Service() {
 companion object { const val ACTION_START="com.regionspoofer.START"; const val ACTION_STOP="com.regionspoofer.STOP"; const val EXTRA_LAT="latitude"; const val EXTRA_LON="longitude"; const val CHANNEL="mock_location" }
 private val scope=CoroutineScope(SupervisorJob()+Dispatchers.Default)
 private var job:Job?=null
 private val manager by lazy { getSystemService(LocationManager::class.java) }
 private val providers=listOf(LocationManager.GPS_PROVIDER,LocationManager.NETWORK_PROVIDER)
 private val owned=mutableSetOf<String>()
 override fun onBind(intent:Intent?):IBinder?=null
 override fun onCreate() { super.onCreate(); getSystemService(NotificationManager::class.java).createNotificationChannel(NotificationChannel(CHANNEL,"Mock location",NotificationManager.IMPORTANCE_LOW)) }
 override fun onStartCommand(intent:Intent?,flags:Int,startId:Int):Int {
  if(intent?.action==ACTION_STOP) { stopSelf(); return START_NOT_STICKY }
  if(intent?.action!=ACTION_START) return START_NOT_STICKY
  val lat=intent.getDoubleExtra(EXTRA_LAT,Double.NaN); val lon=intent.getDoubleExtra(EXTRA_LON,Double.NaN)
  if(!lat.isFinite() || !lon.isFinite() || lat !in -90.0..90.0 || lon !in -180.0..180.0) { stopSelf(); return START_NOT_STICKY }
  val notification=Notification.Builder(this,CHANNEL).setSmallIcon(android.R.drawable.ic_menu_mylocation).setContentTitle("Region Spoofer").setContentText("Test location active").setOngoing(true).build()
  try { if(Build.VERSION.SDK_INT>=29) startForeground(100,notification,ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION) else startForeground(100,notification) } catch (_:Exception) { stopSelf(); return START_NOT_STICKY }
  job?.cancel()
  job=scope.launch {
   try {
    val props=if(Build.VERSION.SDK_INT>=31) ProviderProperties.Builder().setAccuracy(ProviderProperties.ACCURACY_FINE).setPowerUsage(ProviderProperties.POWER_USAGE_LOW).build() else null
    providers.forEach { provider ->
     try {
      if(Build.VERSION.SDK_INT>=31) manager.addTestProvider(provider,props!!)
      else {
       @Suppress("DEPRECATION")
       manager.addTestProvider(
        provider, false, false, false, false, true, true, true,
        ProviderProperties.POWER_USAGE_LOW, ProviderProperties.ACCURACY_FINE
       )
      }
      owned.add(provider); manager.setTestProviderEnabled(provider,true)
     } catch (_:IllegalArgumentException) { }
    }
    while(isActive) {
     providers.forEach { provider ->
      val point=Location(provider).apply { latitude=lat; longitude=lon; accuracy=5f; time=System.currentTimeMillis(); elapsedRealtimeNanos=SystemClock.elapsedRealtimeNanos() }
      try { manager.setTestProviderLocation(provider,point) } catch (_:SecurityException) { stopSelf(); return@launch } catch (_:IllegalArgumentException) {}
     }
     delay(1000)
    }
   } catch (_:SecurityException) { stopSelf() }
  }
  return START_NOT_STICKY
 }
 override fun onDestroy() { job?.cancel(); owned.forEach { try { manager.removeTestProvider(it) } catch (_:Exception) {} }; owned.clear(); scope.cancel(); super.onDestroy() }
}