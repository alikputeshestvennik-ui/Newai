package ru.alim.newai

import android.content.Context
import android.net.Uri
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.FormBody
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import java.io.OutputStream
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.SocketTimeoutException
import java.net.URLEncoder
import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import java.util.concurrent.TimeUnit

/** OAuth helpers kept separate from Android state so the PKCE flow can be unit tested. */
internal object GoogleOAuth {
    val CLIENT_ID: String = BuildConfig.GOOGLE_OAUTH_CLIENT_ID.trim()
    val CLIENT_SECRET: String = BuildConfig.GOOGLE_OAUTH_CLIENT_SECRET.trim()
    const val AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth"
    const val TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token"
    const val USERINFO_ENDPOINT = "https://www.googleapis.com/oauth2/v2/userinfo"
    val scopes = listOf(
        "https://www.googleapis.com/auth/cloud-platform",
        "https://www.googleapis.com/auth/userinfo.email",
        "https://www.googleapis.com/auth/userinfo.profile",
    )

    fun randomToken(bytes: Int = 32): String {
        val data = ByteArray(bytes)
        SecureRandom().nextBytes(data)
        return Base64.getUrlEncoder().withoutPadding().encodeToString(data)
    }

    fun codeChallenge(verifier: String): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray(StandardCharsets.US_ASCII))
        return Base64.getUrlEncoder().withoutPadding().encodeToString(digest)
    }

    fun authorizationUrl(redirectUri: String, state: String, challenge: String): String {
        val params = linkedMapOf(
            "client_id" to CLIENT_ID,
            "redirect_uri" to redirectUri,
            "response_type" to "code",
            "scope" to scopes.joinToString(" "),
            "access_type" to "offline",
            "prompt" to "consent",
            "state" to state,
            "code_challenge" to challenge,
            "code_challenge_method" to "S256",
        )
        val query = params.entries.joinToString("&") { (key, value) ->
            encode(key) + "=" + encode(value)
        }
        return AUTH_ENDPOINT + "?" + query
    }

    private fun encode(value: String): String =
        URLEncoder.encode(value, StandardCharsets.UTF_8.name()).replace("+", "%20")
}

/**
 * Google AI Pro access through the same Gemini Code Assist OAuth application as
 * the official Gemini CLI. Only the offline refresh token is stored on device.
 */
internal object GoogleAccount {
    data class Account(val email: String)

    val models = listOf(
        "gemini-3.1-pro-preview",
        "gemini-3-pro-preview",
        "gemini-3.5-flash",
        "gemini-3.5-flash-lite",
        "gemini-3.1-flash-lite",
    )

    var account by mutableStateOf<Account?>(null)
        private set

    private val http = OkHttpClient.Builder().connectTimeout(20, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS).callTimeout(45, TimeUnit.SECONDS).build()

    fun load(ctx: Context) {
        account = if (refreshToken(ctx).isBlank()) null else Account(CodexGateway.googleEmail(ctx))
    }

    fun connected(ctx: Context): Boolean = refreshToken(ctx).isNotBlank()
    fun email(ctx: Context): String = CodexGateway.googleEmail(ctx)
    fun refreshToken(ctx: Context): String = CodexGateway.providerToken(ctx, Providers.GOOGLE).trim()

    suspend fun signIn(ctx: Context, openBrowser: (String) -> Unit): Account = withContext(Dispatchers.IO) {
        check(GoogleOAuth.CLIENT_ID.isNotBlank() && GoogleOAuth.CLIENT_SECRET.isNotBlank()) {
            "В этой сборке не настроен вход Google. Пересобери APK через CI."
        }
        ServerSocket().use { server ->
            server.reuseAddress = true
            server.bind(InetSocketAddress(InetAddress.getByName("127.0.0.1"), 0))
            server.soTimeout = 5 * 60 * 1000
            val redirectUri = "http://127.0.0.1:${server.localPort}/oauth2callback"
            val verifier = GoogleOAuth.randomToken(48)
            val state = GoogleOAuth.randomToken()
            val url = GoogleOAuth.authorizationUrl(redirectUri, state, GoogleOAuth.codeChallenge(verifier))
            withContext(Dispatchers.Main.immediate) { openBrowser(url) }
            val code = awaitCode(server, state)
            val tokens = exchange(redirectUri, code, verifier)
            val refresh = tokens.optString("refresh_token").trim()
            check(refresh.isNotBlank()) { "Google не выдала постоянный доступ. Попробуй войти ещё раз." }
            val email = userEmail(tokens.optString("access_token"))
            CodexGateway.saveProviderToken(ctx, Providers.GOOGLE, refresh)
            CodexGateway.saveGoogleEmail(ctx, email)
            Account(email).also { account = it }
        }
    }

    fun signOut(ctx: Context) {
        CodexGateway.clearGoogleSession(ctx)
        account = null
    }

    private fun awaitCode(server: ServerSocket, expectedState: String): String {
        val socket = try {
            server.accept()
        } catch (_: SocketTimeoutException) {
            error("Google не подтвердила вход за 5 минут. Попробуй ещё раз.")
        }
        socket.use {
            it.soTimeout = 15_000
            val reader = it.getInputStream().bufferedReader(StandardCharsets.UTF_8)
            val requestLine = reader.readLine().orEmpty()
            while (true) {
                val line = reader.readLine() ?: break
                if (line.isBlank()) break
            }
            val path = requestLine.split(' ').getOrNull(1).orEmpty()
            val uri = Uri.parse("http://127.0.0.1$path")
            val errorCode = uri.getQueryParameter("error")
            val errorText = uri.getQueryParameter("error_description")
            val state = uri.getQueryParameter("state")
            val code = uri.getQueryParameter("code").orEmpty()
            val failure = when {
                !errorCode.isNullOrBlank() -> errorText?.takeIf { it.isNotBlank() } ?: errorCode
                state != expectedState -> "Google вернула неверный параметр защиты. Попробуй ещё раз."
                code.isBlank() -> "Google не вернула код подтверждения."
                else -> ""
            }
            writePage(it.getOutputStream(), failure.isBlank(), failure)
            check(failure.isBlank()) { failure }
            return code
        }
    }

    private fun writePage(output: OutputStream, success: Boolean, details: String) {
        val title = if (success) "Google AI Pro подключён" else "Не удалось войти"
        val text = if (success) "Можно закрыть вкладку и вернуться в Вайбкодер."
        else details.take(240).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
        val html = """
            <!doctype html><html lang="ru"><meta charset="utf-8">
            <meta name="viewport" content="width=device-width,initial-scale=1">
            <title>$title</title>
            <body style="font:17px system-ui,sans-serif;padding:32px;background:#f6f7fb;color:#17202a">
            <h2>$title</h2><p>$text</p></body></html>
        """.trimIndent().toByteArray(StandardCharsets.UTF_8)
        output.write(
            ("HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\n" +
                "Cache-Control: no-store\r\nConnection: close\r\nContent-Length: ${html.size}\r\n\r\n")
                .toByteArray(StandardCharsets.US_ASCII)
        )
        output.write(html)
        output.flush()
    }

    private fun exchange(redirectUri: String, code: String, verifier: String): JSONObject {
        val form = FormBody.Builder()
            .add("code", code)
            .add("client_id", GoogleOAuth.CLIENT_ID)
            .add("client_secret", GoogleOAuth.CLIENT_SECRET)
            .add("redirect_uri", redirectUri)
            .add("grant_type", "authorization_code")
            .add("code_verifier", verifier)
            .build()
        val request = Request.Builder().url(GoogleOAuth.TOKEN_ENDPOINT).post(form).build()
        http.newCall(request).execute().use { response ->
            val body = JSONObject(response.body?.string().orEmpty().ifBlank { "{}" })
            if (!response.isSuccessful) {
                val reason = body.optString("error_description").ifBlank {
                    body.optString("error").ifBlank { "Google отклонила вход (${response.code})" }
                }
                error(reason)
            }
            return body
        }
    }

    private fun userEmail(accessToken: String): String {
        if (accessToken.isBlank()) return ""
        return runCatching {
            val request = Request.Builder().url(GoogleOAuth.USERINFO_ENDPOINT)
                .header("Authorization", "Bearer $accessToken").get().build()
            http.newCall(request).execute().use { response ->
                if (!response.isSuccessful) return ""
                JSONObject(response.body?.string().orEmpty()).optString("email").trim()
            }
        }.getOrDefault("")
    }
}
