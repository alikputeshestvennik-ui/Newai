package ru.alim.newai

import android.content.Context
import android.util.Base64
import androidx.core.content.FileProvider
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import kotlinx.coroutines.delay
import org.json.JSONObject
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.UUID
import java.util.concurrent.TimeUnit
import java.util.zip.ZipInputStream
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/** Authenticated loopback connection to Codex running on the phone. */
object CodexGateway {
    private val http = OkHttpClient.Builder().connectTimeout(20, TimeUnit.SECONDS)
        .readTimeout(21, TimeUnit.MINUTES).callTimeout(22, TimeUnit.MINUTES).build()
    private val control = OkHttpClient.Builder().connectTimeout(8, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS).callTimeout(40, TimeUnit.SECONDS).build()
    private fun store(ctx: Context): android.content.SharedPreferences {
        val key = MasterKey.Builder(ctx.applicationContext).setKeyScheme(MasterKey.KeyScheme.AES256_GCM).build()
        return EncryptedSharedPreferences.create(ctx.applicationContext, "codex_gateway", key,
            EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
            EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM)
    }
    /** ASR always uses DeepSeek credentials, regardless of the selected chat provider. */
    fun deepSeekAsrKey(ctx: Context): String = store(ctx).getString("provider_deepseek", "").orEmpty()
        .trim().ifBlank { BuildConfig.DEEPSEEK_API.trim() }

    fun saveGithubToken(ctx: Context, token: String) { store(ctx).edit().putString("github_token", token.trim()).apply() }
    fun githubTokenConfigured(ctx: Context): Boolean = BuildConfig.GH_TOKEN.isNotBlank() ||
        store(ctx).getString("github_token", "").orEmpty().isNotBlank()

    fun saveLocalToken(ctx: Context, token: String) {
        require(token.trim().length >= 32) { "Неверный ключ локального окружения" }
        store(ctx).edit().putString("local_token", token.trim()).apply()
    }
    fun saveProviderToken(ctx: Context, provider: String, token: String) {
        require(provider.isNotBlank())
        require(token.isNotBlank()) { "Введите ключ" }
        store(ctx).edit().putString("provider_" + provider, token.trim()).apply()
    }
    fun providerToken(ctx: Context, provider: String): String = store(ctx).getString("provider_" + provider, "").orEmpty()

    fun saveGoogleEmail(ctx: Context, email: String) {
        store(ctx).edit().putString("provider_google_email", email.trim()).apply()
    }
    fun googleEmail(ctx: Context): String = store(ctx).getString("provider_google_email", "").orEmpty()
    fun clearGoogleSession(ctx: Context) {
        store(ctx).edit().remove("provider_" + Providers.GOOGLE).remove("provider_google_email").apply()
    }

    /** Всё, что нужно локальному Codex для одного выбранного провайдера. */
    data class RunProvider(val kind: String, val baseUrl: String, val key: String)
    private fun token(ctx: Context): String {
        val automatic = EmbeddedRuntime.tokenOrEmpty(ctx)
        if (automatic.isNotBlank()) return automatic
        val manual = store(ctx).getString("local_token", "").orEmpty()
        if (manual.isNotBlank()) return manual
        return EmbeddedRuntime.awaitToken(ctx)
    }

    fun status(ctx: Context, taskId: String): JSONObject {
        val token = EmbeddedRuntime.tokenOrEmpty(ctx)
        if (token.isBlank()) return JSONObject().put("status", "preparing")
        val url = "http://127.0.0.1:18766/status?task_id=" + android.net.Uri.encode(taskId)
        val request = Request.Builder().url(url).header("Authorization", "Bearer $token").get().build()
        return control.newCall(request).execute().use { response ->
            val body = runCatching { JSONObject(response.body?.string().orEmpty()) }.getOrDefault(JSONObject())
            if (!response.isSuccessful) {
                val reason = body.optString("error").ifBlank { "Локальный Codex не отвечает (${response.code})" }
                throw java.io.IOException(reason)
            }
            if (!body.has("status")) throw java.io.IOException("Локальный Codex вернул пустой ответ")
            body
        }
    }

    fun cancel(ctx: Context, taskId: String = "default") {
        val token = token(ctx)
        val body = JSONObject().put("task_id", taskId)
        val request = Request.Builder().url("http://127.0.0.1:18766/cancel")
            .header("Authorization", "Bearer $token")
            .post(body.toString().toRequestBody("application/json".toMediaType())).build()
        control.newCall(request).execute().use { response ->
            check(response.isSuccessful) { "Не удалось остановить задачу" }
        }
    }
    fun answerClarification(ctx: Context, taskId: String, id: String, answers: Map<String, String>): Boolean {
        val body = JSONObject().put("task_id", taskId).put("clarification_id", id)
            .put("answers", JSONObject(answers))
        val request = Request.Builder().url("http://127.0.0.1:18766/answer")
            .header("Authorization", "Bearer " + token(ctx))
            .post(body.toString().toRequestBody("application/json".toMediaType())).build()
        return control.newCall(request).execute().use { response ->
            if (response.code == 409) return@use false
            check(response.isSuccessful) {
                runCatching { JSONObject(response.body?.string().orEmpty()).optString("error") }
                    .getOrNull().orEmpty().ifBlank { "Не удалось отправить ответ" }
            }
            true
        }
    }

    data class Result(val text: String, val files: List<Docs.FileRef>, val usage: TokenUsage?)

    private fun parseFiles(ctx: Context, array: org.json.JSONArray?): List<Docs.FileRef> {
        val roots = listOf(ctx.filesDir, EmbeddedRuntime.sharedWorkspacePath())
            .mapNotNull { runCatching { it.canonicalFile.toPath() }.getOrNull() }
        val files = ArrayList<Docs.FileRef>()
        if (array == null) return files
        for (i in 0 until array.length()) {
            val item = array.optJSONObject(i) ?: continue
            val file = runCatching { java.io.File(item.optString("path")).canonicalFile }.getOrNull() ?: continue
            if (!file.isFile || roots.none { file.toPath().startsWith(it) }) continue
            if (isGeneratedArtifact(file.name, file.path)) continue
            val uri = runCatching { FileProvider.getUriForFile(ctx, ctx.packageName + ".files", file) }.getOrNull() ?: continue
            files += Docs.FileRef(file.name, uri, item.optString("mime", "application/octet-stream"), file.path)
        }
        return files
    }

    fun answerFrom(ctx: Context, snapshot: JSONObject): Result {
        val answer = snapshot.optString("answer").ifBlank { snapshot.optString("result") }.trim()
        if (answer.isBlank()) error("Codex не вернул текстовый результат")
        return Result(answer, parseFiles(ctx, snapshot.optJSONArray("files")), TokenUsage.fromJson(snapshot.optJSONObject("usage")))
    }

    private fun begin(ctx: Context, token: String, body: JSONObject, taskId: String): JSONObject {
        var lastError: java.io.IOException? = null
        for (attempt in 0 until 3) {
            val request = Request.Builder().url("http://127.0.0.1:18766/start")
                .header("Authorization", "Bearer $token")
                .post(body.toString().toRequestBody("application/json; charset=utf-8".toMediaType())).build()
            try {
                return control.newCall(request).execute().use { response ->
                    val result = runCatching { JSONObject(response.body?.string().orEmpty()) }.getOrDefault(JSONObject())
                    if (!response.isSuccessful) error(result.optString("error", "Не удалось начать задачу"))
                    result
                }
            } catch (e: java.io.IOException) {
                lastError = e
                // The request may have reached the bridge before the stream was
                // interrupted.  In that case /status already knows the task.
                val existing = runCatching { status(ctx, taskId) }.getOrNull()
                if (existing != null && existing.optString("status") in setOf("queued", "running", "done", "failed", "cancelled", "timeout")) {
                    return JSONObject().put("task_id", taskId)
                }
                if (attempt < 2) Thread.sleep(800)
            }
        }
        throw lastError ?: java.io.IOException("Не удалось запустить локальный Codex")
    }

    suspend fun run(
        ctx: Context, goal: String, selected: String, taskId: String = "default",
        runProvider: RunProvider? = null, reasoningEffort: String = "medium",
        onActivity: suspend (CodexActivity) -> Unit = {},
    ): Result {
        require(goal.length <= 16000) { "Задача слишком длинная" }
        val routed = ModelRouting.codexModel(selected)
        EmbeddedRuntime.startAsync(ctx)
        val token = token(ctx)
        require(token.isNotBlank()) { "Локальное окружение ещё готовится" }
        EmbeddedRuntime.awaitServer(ctx)
        val kind = runProvider?.kind ?: when {
            ModelRouting.isDeepSeek(routed) -> Providers.DEEPSEEK
            ModelRouting.isAny(routed) -> Providers.ANY
            ModelRouting.isGoogle(routed) -> Providers.GOOGLE
            routed.startsWith("compatible:") -> Providers.CUSTOM
            routed.startsWith("chatgpt:") || ModelRouting.isChatGpt(routed) -> Providers.CHATGPT
            else -> ""
        }
        val providerToken = if (kind == Providers.CHATGPT) "" else runProvider?.key?.trim().orEmpty()
        require(!(kind == Providers.GOOGLE && providerToken.isBlank())) { "Сначала войди в Google AI Pro в настройках" }
        require(kind == Providers.CHATGPT || providerToken.isNotBlank()) { "Сначала сохрани API-ключ выбранного провайдера" }
        val body = JSONObject().put("goal", goal).put("selected", routed)
            .put("provider_token", providerToken).put("task_id", taskId)
            .put("reasoning_effort", reasoningEffort.takeIf { it in setOf("low", "medium", "high") } ?: "medium")
        if (kind == Providers.CUSTOM) {
            val base = runProvider?.baseUrl?.trim().orEmpty()
            require(base.startsWith("https://")) { "Сначала укажи HTTPS-адрес провайдера" }
            body.put("base_url", base)
        }
        val ghToken = store(ctx).getString("github_token", "").orEmpty().trim().ifBlank { BuildConfig.GH_TOKEN.trim() }
        if (ghToken.isNotBlank()) body.put("gh_token", ghToken)

        val started = begin(ctx, token, body, taskId)
        val jobId = started.optString("task_id").ifBlank { taskId }
        var failures = 0
        while (true) {
            try {
                val snapshot = status(ctx, jobId)
                val status = snapshot.optString("status")
                when (status) {
                    "done" -> return answerFrom(ctx, snapshot)
                    "failed", "timeout" -> {
                        val reason = snapshot.optString("error").ifBlank { "Локальный Codex завершился с ошибкой" }
                        if (kind == Providers.CHATGPT && (reason.contains("token_expired", ignoreCase = true) ||
                                reason.contains("authentication token is expired", ignoreCase = true))) {
                            error("Сессия ChatGPT истекла. Войди заново в настройках и повтори запрос.")
                        }
                        error(reason)
                    }
                    "cancelled" -> error("Задача остановлена")
                }
                onActivity(CodexActivity(
                    running = status == "queued" || status == "running",
                    progress = snapshot.optString("progress").trim(),
                    answer = snapshot.optString("answer").trim(),
                    clarification = CodexClarification.fromJson(snapshot.optJSONObject("clarification")),
                ))
                failures = 0
            } catch (e: java.io.IOException) {
                failures++
                if (failures >= 20) {
                    if (!EmbeddedRuntime.isReady(ctx)) EmbeddedRuntime.startAsync(ctx)
                    val log = EmbeddedRuntime.logTail().takeLast(500).trim()
                    val suffix = if (log.isBlank()) "" else ". Лог: $log"
                    val reason = when (e.message?.lowercase()) {
                        "stream closed", "closed", "connection closed" -> "соединение закрылось"
                        else -> e.message ?: "нет ответа"
                    }
                    error("Связь с локальным Codex прервалась: $reason$suffix")
                }
            } catch (e: org.json.JSONException) {
                failures++
                if (failures >= 20) error("Локальный Codex вернул некорректный ответ")
            }
            delay(if (failures == 0) 700 else 1500)
        }
    }
}
