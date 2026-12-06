package com.regionspoofer
import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Bundle
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import com.regionspoofer.data.Profiles
import com.regionspoofer.data.SettingsRepository
import com.regionspoofer.diagnostics.RegionDiagnostics
import com.regionspoofer.location.MockLocationService
import kotlinx.coroutines.launch
class MainActivity:ComponentActivity() {
 private val requestLocation=registerForActivityResult(ActivityResultContracts.RequestPermission()) {}
 override fun onCreate(savedInstanceState:Bundle?) {
  super.onCreate(savedInstanceState)
  val repo=SettingsRepository(this)
  setContent {
   val scope=rememberCoroutineScope()
   val selected by repo.countryCode.collectAsState(initial="DE")
   val profile=Profiles.builtIn.firstOrNull { it.code==selected } ?: Profiles.builtIn.first()
   var tab by remember { mutableIntStateOf(0) }
   var status by remember { mutableStateOf("Inactive") }
   var diagnostic by remember { mutableStateOf(RegionDiagnostics.snapshot(this)) }
   MaterialTheme(colorScheme=darkColorScheme(primary=androidx.compose.ui.graphics.Color(0xFF87CEEB))) {
    Scaffold(
     topBar={ Column(Modifier.padding(16.dp)) { Text("Region Spoofer",style=MaterialTheme.typography.headlineMedium); Text("Local privacy controls · no root",style=MaterialTheme.typography.bodySmall) } },
     bottomBar={ NavigationBar { listOf("Home","Profiles","Diagnostics").forEachIndexed { index,name ->
      NavigationBarItem(selected=tab==index,onClick={tab=index; if(index==2) diagnostic=RegionDiagnostics.snapshot(this@MainActivity)},icon={Text(if(index==0)"⌂" else if(index==1)"◎" else "◉")},label={Text(name)})
     } } }
    ) { padding ->
     LazyColumn(Modifier.fillMaxSize().padding(padding).padding(horizontal=16.dp),verticalArrangement=Arrangement.spacedBy(12.dp)) {
      when(tab) {
       0 -> {
        item { Text("Selected region: ${profile.name}",style=MaterialTheme.typography.titleLarge) }
        item { Text("GPS test point: ${profile.latitude}, ${profile.longitude}") }
        item { Text("Mock location: $status") }
        item { Button(onClick={
         if(ContextCompat.checkSelfPermission(this@MainActivity,Manifest.permission.ACCESS_FINE_LOCATION)!=PackageManager.PERMISSION_GRANTED) {
          requestLocation.launch(Manifest.permission.ACCESS_FINE_LOCATION); status="Grant location permission, then retry"
         } else {
          try { val i=Intent(this@MainActivity,MockLocationService::class.java).apply { action=MockLocationService.ACTION_START; putExtra(MockLocationService.EXTRA_LAT,profile.latitude); putExtra(MockLocationService.EXTRA_LON,profile.longitude) }
           ContextCompat.startForegroundService(this@MainActivity,i); status="Start requested; verify in diagnostics"
          } catch(e:Exception) { status="Start failed: ${e.javaClass.simpleName}" }
         }
        }) { Text("Start test location") } }
        item { OutlinedButton(onClick={startService(Intent(this@MainActivity,MockLocationService::class.java).setAction(MockLocationService.ACTION_STOP)); status="Stopped"}) { Text("Stop") } }
        item { OutlinedButton(onClick={try { startActivity(Intent(Settings.ACTION_APPLICATION_DEVELOPMENT_SETTINGS)) } catch (_:Exception) { status="Developer settings unavailable" }}) { Text("Select mock location app in Developer Options") } }
        item { Text("This does not change SIM, Play country, IP, or device timezone.",style=MaterialTheme.typography.bodySmall) }
       }
       1 -> {
        item { Text("Region profiles",style=MaterialTheme.typography.titleLarge) }
        items(Profiles.builtIn) { region ->
         ElevatedCard(onClick={scope.launch { repo.select(region.code) }},modifier=Modifier.fillMaxWidth()) {
          Row(Modifier.padding(16.dp),horizontalArrangement=Arrangement.SpaceBetween) {
           Text("${region.name} (${region.code})",modifier=Modifier.weight(1f))
           if(region.code==selected) Text("✓")
          }
         }
        }
       }
       else -> {
        item { Text("Regional diagnostics",style=MaterialTheme.typography.titleLarge) }
        item { OutlinedButton(onClick={diagnostic=RegionDiagnostics.snapshot(this@MainActivity)}) { Text("Refresh") } }
        items(diagnostic) { (name,value) -> ListItem(headlineContent={Text(name)},supportingContent={Text(value)}) }
        item { Text("Google Play country and external IP are not inferred from these values.",style=MaterialTheme.typography.bodySmall) }
       }
      }
     }
    }
   }
  }
 }
 }
}