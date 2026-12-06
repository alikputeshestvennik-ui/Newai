package com.regionspoofer.diagnostics
import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.Build
import android.telephony.TelephonyManager
import java.util.Locale
import java.util.TimeZone
object RegionDiagnostics {
 fun snapshot(context:Context):List<Pair<String,String>> {
  val tel=context.getSystemService(TelephonyManager::class.java)
  val conn=context.getSystemService(ConnectivityManager::class.java)
  val caps=conn?.getNetworkCapabilities(conn.activeNetwork)
  fun safe(f:()->String?):String=try { f()?.takeIf { it.isNotBlank() } ?: "Unavailable" } catch (_:SecurityException) { "Restricted" } catch (_:RuntimeException) { "Unavailable" }
  fun installed(pkg:String):String=try { @Suppress("DEPRECATION") val info=context.packageManager.getPackageInfo(pkg,0); info.versionName ?: "Installed" } catch (_:Exception) { "Absent or not visible" }
  return listOf("Android" to Build.VERSION.RELEASE,"SIM country" to safe { tel?.simCountryIso },"Network country" to safe { tel?.networkCountryIso },
   "SIM operator" to safe { tel?.simOperator },"Network operator" to safe { tel?.networkOperator },
   "Locale" to Locale.getDefault().toLanguageTag(),"Timezone" to TimeZone.getDefault().id,
   "VPN" to if(caps?.hasTransport(NetworkCapabilities.TRANSPORT_VPN)==true) "Detected" else "Not detected",
   "Google Play" to installed("com.android.vending"),"Play Services" to installed("com.google.android.gms"))
 }
}