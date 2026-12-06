package com.regionspoofer.data
import android.content.Context
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map
private val Context.store by preferencesDataStore("region_settings")
class SettingsRepository(private val context:Context) {
 private val selected=stringPreferencesKey("selected_country")
 val countryCode:Flow<String> = context.store.data.map { it[selected] ?: "DE" }
 suspend fun select(code:String) { require(Profiles.builtIn.any { it.code==code }); context.store.edit { it[selected]=code } }
}