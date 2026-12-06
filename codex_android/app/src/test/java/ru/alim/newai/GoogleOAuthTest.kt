package ru.alim.newai

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class GoogleOAuthTest {
    @Test
    fun pkceChallengeMatchesRfc7636Example() {
        val verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"
        assertEquals("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM", GoogleOAuth.codeChallenge(verifier))
    }

    @Test
    fun authorizationUrlUsesLoopbackStateAndOfflineAccess() {
        val redirect = "http://127.0.0.1:43210/oauth2callback"
        val url = GoogleOAuth.authorizationUrl(redirect, "state-value", "challenge-value")

        assertTrue(url.startsWith(GoogleOAuth.AUTH_ENDPOINT + "?"))
        assertTrue(url.contains("redirect_uri=http%3A%2F%2F127.0.0.1%3A43210%2Foauth2callback"))
        assertTrue(url.contains("access_type=offline"))
        assertTrue(url.contains("prompt=consent"))
        assertTrue(url.contains("state=state-value"))
        assertTrue(url.contains("code_challenge=challenge-value"))
        assertTrue(url.contains("code_challenge_method=S256"))
        assertTrue(url.contains("https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fcloud-platform"))
        assertFalse(url.contains("+"))
    }

    @Test
    fun randomTokenIsUrlSafe() {
        val token = GoogleOAuth.randomToken()
        assertTrue(token.length >= 40)
        assertTrue(token.matches(Regex("[A-Za-z0-9_-]+")))
    }
}
