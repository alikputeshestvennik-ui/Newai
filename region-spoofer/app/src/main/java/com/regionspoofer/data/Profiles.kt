package com.regionspoofer.data
data class RegionProfile(val code:String,val name:String,val locale:String,val zone:String,val latitude:Double,val longitude:Double,val mcc:String)
object Profiles {
 val builtIn=listOf(
 RegionProfile("US","United States","en-US","America/New_York",40.7128,-74.0060,"310"),
 RegionProfile("DE","Germany","de-DE","Europe/Berlin",52.52,13.405,"262"),
 RegionProfile("GB","United Kingdom","en-GB","Europe/London",51.5074,-0.1278,"234"),
 RegionProfile("FR","France","fr-FR","Europe/Paris",48.8566,2.3522,"208"),
 RegionProfile("NL","Netherlands","nl-NL","Europe/Amsterdam",52.3676,4.9041,"204"),
 RegionProfile("JP","Japan","ja-JP","Asia/Tokyo",35.6762,139.6503,"440"),
 RegionProfile("KZ","Kazakhstan","kk-KZ","Asia/Almaty",43.2389,76.8897,"401"),
 RegionProfile("TR","Türkiye","tr-TR","Europe/Istanbul",41.0082,28.9784,"286"),
 RegionProfile("SG","Singapore","en-SG","Asia/Singapore",1.3521,103.8198,"525"))
}