package com.auralis.music

import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.zemer.cipher.CipherDeobfuscator
import com.zemer.cipher.PlayerConfigStore
import com.zemer.cipher.PlayerJsFetcher
import com.zemer.cipher.ZemerCipher
import com.zemer.cipher.potoken.PoTokenGenerator
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import java.io.File

@CapacitorPlugin(name = "YouTubeCipher")
class YouTubeCipherPlugin : Plugin() {

    private val pluginScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    @Volatile
    private var initialized = false

    @Volatile
    private var initError: String? = null

    @Volatile
    private var poTokenGenerator: PoTokenGenerator? = null

    @Volatile
    private var poTokenReady = false

    @Volatile
    private var lastError: String? = null

    private val initLock = Any()
    private val poTokenLock = Any()

    override fun load() {
        super.load()
        try {
            ensureInitialized()
        } catch (e: Exception) {
            initError = e.message ?: e.javaClass.simpleName
            lastError = initError
        }
    }

    private fun ensureInitialized() {
        if (initialized) return
        synchronized(initLock) {
            if (initialized) return
            val appCtx = context.applicationContext
            ZemerCipher.initialize(
                context = appCtx,
                proxy = null,
                debugLogging = BuildConfig.DEBUG,
            )
            initialized = true
            initError = null
        }
    }

    private fun getOrCreatePoTokenGenerator(forceReset: Boolean): PoTokenGenerator {
        synchronized(poTokenLock) {
            if (forceReset || poTokenGenerator == null) {
                poTokenGenerator = PoTokenGenerator()
            }
            return poTokenGenerator!!
        }
    }

    private fun detectConfigSource(): String {
        return try {
            val remoteFile = File(context.applicationContext.filesDir, "cipher_cache/configs_remote.json")
            if (remoteFile.exists() && remoteFile.length() > 0L) "remote" else "bundled"
        } catch (_: Exception) {
            "bundled"
        }
    }

    @PluginMethod
    fun getStatus(call: PluginCall) {
        try {
            ensureInitialized()
            val configCount = try {
                PlayerConfigStore.knownHashes().size
            } catch (_: Exception) {
                0
            }
            val configEpoch = try {
                PlayerConfigStore.configEpoch
            } catch (_: Exception) {
                0
            }
            val data = JSObject().apply {
                put("initialized", initialized)
                put("configCount", configCount)
                put("configEpoch", configEpoch)
                put("configSource", detectConfigSource())
                put("poTokenReady", poTokenReady)
                CipherDeobfuscator.lastUsedPlayerHash?.let { put("playerHash", it) }
                PlayerJsFetcher.cachedSignatureTimestamp?.let { put("cachedSts", it) }
                (lastError ?: initError)?.let { put("lastError", it) }
            }
            call.resolve(data)
        } catch (e: Exception) {
            val msg = e.message ?: e.javaClass.simpleName
            lastError = msg
            call.resolve(
                JSObject().apply {
                    put("initialized", false)
                    put("configCount", 0)
                    put("configEpoch", 0)
                    put("configSource", "none")
                    put("poTokenReady", false)
                    put("lastError", msg)
                }
            )
        }
    }

    @PluginMethod
    fun getSignatureTimestamp(call: PluginCall) {
        pluginScope.launch {
            try {
                ensureInitialized()
                val sts = CipherDeobfuscator.signatureTimestamp()
                val res = JSObject().apply {
                    put("ok", sts != null)
                    if (sts != null) put("sts", sts)
                    CipherDeobfuscator.lastUsedPlayerHash?.let { put("playerHash", it) }
                }
                call.resolve(res)
            } catch (e: Exception) {
                val msg = e.message ?: e.javaClass.simpleName
                lastError = msg
                call.reject("Failed to fetch signatureTimestamp: $msg", e)
            }
        }
    }

    @PluginMethod
    fun getPoToken(call: PluginCall) {
        val visitorData = call.getString("visitorData", "")?.trim().orEmpty()
        val videoId = call.getString("videoId", "")?.trim().orEmpty()
        val forceRefresh = call.getBoolean("forceRefresh", false) ?: false

        if (visitorData.isEmpty()) {
            call.reject("visitorData is required for PoToken generation")
            return
        }

        val targetVideoId = if (videoId.isNotEmpty()) videoId else visitorData

        pluginScope.launch {
            try {
                ensureInitialized()
                var gen = getOrCreatePoTokenGenerator(forceReset = forceRefresh)
                var result = try {
                    gen.getWebClientPoToken(videoId = targetVideoId, sessionId = visitorData)
                } catch (firstErr: Exception) {
                    // Recover once from WebView renderer/state crash by recreating generator cleanly
                    lastError = firstErr.message ?: firstErr.javaClass.simpleName
                    gen = getOrCreatePoTokenGenerator(forceReset = true)
                    gen.getWebClientPoToken(videoId = targetVideoId, sessionId = visitorData)
                }

                if (result == null) {
                    poTokenReady = false
                    val msg = "PoTokenGenerator returned null (WebView unavailable or timed out)"
                    lastError = msg
                    call.resolve(
                        JSObject().apply {
                            put("ok", false)
                            put("error", msg)
                        }
                    )
                    return@launch
                }

                poTokenReady = true
                lastError = null
                call.resolve(
                    JSObject().apply {
                        put("ok", true)
                        put("playerRequestPoToken", result.playerRequestPoToken)
                        put("streamingDataPoToken", result.streamingDataPoToken)
                        put("videoId", targetVideoId)
                    }
                )
            } catch (e: Exception) {
                poTokenReady = false
                val msg = e.message ?: e.javaClass.simpleName
                lastError = msg
                // Drop generator so next attempt starts fresh after crash
                synchronized(poTokenLock) { poTokenGenerator = null }
                call.resolve(
                    JSObject().apply {
                        put("ok", false)
                        put("error", msg)
                    }
                )
            }
        }
    }

    @PluginMethod
    fun deobfuscateStream(call: PluginCall) {
        val rawUrl = call.getString("url", "")?.trim().orEmpty()
        val signatureCipher = call.getString("signatureCipher", "")?.trim().orEmpty()
        val videoId = call.getString("videoId", "")?.trim().orEmpty()

        if (rawUrl.isEmpty() && signatureCipher.isEmpty()) {
            call.reject("Either url or signatureCipher is required")
            return
        }

        pluginScope.launch {
            try {
                ensureInitialized()
                val sts = CipherDeobfuscator.signatureTimestamp()

                val basePlayableUrl: String = if (signatureCipher.isNotEmpty()) {
                    val deciphered = CipherDeobfuscator.deobfuscateStreamUrl(signatureCipher, videoId)
                    if (deciphered.isNullOrBlank()) {
                        val msg = "CipherDeobfuscator failed to deobfuscate signatureCipher"
                        lastError = msg
                        call.resolve(
                            JSObject().apply {
                                put("ok", false)
                                put("error", msg)
                                if (sts != null) put("sts", sts)
                                CipherDeobfuscator.lastUsedPlayerHash?.let { put("playerHash", it) }
                            }
                        )
                        return@launch
                    }
                    deciphered
                } else {
                    rawUrl
                }

                val transformedUrl = CipherDeobfuscator.transformNParamInUrl(basePlayableUrl)
                lastError = null

                call.resolve(
                    JSObject().apply {
                        put("ok", true)
                        put("url", transformedUrl)
                        put("ciphered", signatureCipher.isNotEmpty())
                        put("nTransformed", transformedUrl != basePlayableUrl)
                        if (sts != null) put("sts", sts)
                        CipherDeobfuscator.lastUsedPlayerHash?.let { put("playerHash", it) }
                    }
                )
            } catch (e: Exception) {
                val msg = e.message ?: e.javaClass.simpleName
                lastError = msg
                call.resolve(
                    JSObject().apply {
                        put("ok", false)
                        put("error", msg)
                    }
                )
            }
        }
    }

    @PluginMethod
    fun onStreamRejected(call: PluginCall) {
        pluginScope.launch {
            try {
                ensureInitialized()
                val changed = CipherDeobfuscator.onStreamRejected()
                call.resolve(
                    JSObject().apply {
                        put("configChanged", changed)
                        put("configEpoch", PlayerConfigStore.configEpoch)
                        put("configCount", PlayerConfigStore.knownHashes().size)
                        put("configSource", detectConfigSource())
                    }
                )
            } catch (e: Exception) {
                val msg = e.message ?: e.javaClass.simpleName
                lastError = msg
                call.resolve(
                    JSObject().apply {
                        put("configChanged", false)
                        put("error", msg)
                    }
                )
            }
        }
    }

    override fun handleOnDestroy() {
        pluginScope.cancel()
        synchronized(poTokenLock) {
            poTokenGenerator = null
        }
        super.handleOnDestroy()
    }
}
