package com.auralis.music

import android.content.ContentValues
import android.media.AudioFormat
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaScannerConnection
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.util.Base64
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.sun.jna.Callback
import com.sun.jna.Library
import com.sun.jna.Memory
import com.sun.jna.Native
import com.sun.jna.Pointer
import com.sun.jna.Structure
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import org.apache.commons.compress.archivers.tar.TarArchiveInputStream
import org.apache.commons.compress.compressors.bzip2.BZip2CompressorInputStream
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.DataOutputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.max
import kotlin.math.min

// =========================================================================
// JNA bindings matching k2-fsa/sherpa-onnx v2.0.4 c-api.h byte-for-byte
// =========================================================================

@Structure.FieldOrder("vocals", "accompaniment")
open class SherpaOnnxSpleeterModelConfig : Structure() {
    @JvmField var vocals: String? = null
    @JvmField var accompaniment: String? = null
}

@Structure.FieldOrder("model")
open class SherpaOnnxUvrModelConfig : Structure() {
    @JvmField var model: String? = null
}

@Structure.FieldOrder("spleeter", "uvr", "num_threads", "debug", "provider")
open class SherpaOnnxSourceSeparationModelConfig : Structure() {
    @JvmField var spleeter: SherpaOnnxSpleeterModelConfig = SherpaOnnxSpleeterModelConfig()
    @JvmField var uvr: SherpaOnnxUvrModelConfig = SherpaOnnxUvrModelConfig()
    @JvmField var num_threads: Int = 2
    @JvmField var debug: Int = 0
    @JvmField var provider: String? = "cpu"
}

@Structure.FieldOrder("model")
open class SherpaOnnxOfflineSourceSeparationConfig : Structure() {
    @JvmField var model: SherpaOnnxSourceSeparationModelConfig = SherpaOnnxSourceSeparationModelConfig()
}

@Structure.FieldOrder("samples", "num_channels", "n")
open class SherpaOnnxSourceSeparationStem(p: Pointer? = null) : Structure(p) {
    @JvmField var samples: Pointer? = null
    @JvmField var num_channels: Int = 0
    @JvmField var n: Int = 0
}

@Structure.FieldOrder("stems", "num_stems", "sample_rate")
open class SherpaOnnxSourceSeparationOutput(p: Pointer? = null) : Structure(p) {
    @JvmField var stems: Pointer? = null
    @JvmField var num_stems: Int = 0
    @JvmField var sample_rate: Int = 0
}

interface SherpaOnnxProgressCallback : Callback {
    fun invoke(numProcessedChunks: Int, numTotalChunks: Int, arg: Pointer?): Int
}

interface SherpaOnnxLib : Library {
    fun SherpaOnnxCreateOfflineSourceSeparation(
        config: SherpaOnnxOfflineSourceSeparationConfig,
    ): Pointer?

    fun SherpaOnnxDestroyOfflineSourceSeparation(ss: Pointer?)

    fun SherpaOnnxOfflineSourceSeparationProcessWithCallback(
        ss: Pointer?,
        samples: Array<Pointer>,
        numChannels: Int,
        numSamples: Int,
        sampleRate: Int,
        callback: SherpaOnnxProgressCallback?,
        arg: Pointer?,
    ): Pointer?

    fun SherpaOnnxDestroySourceSeparationOutput(output: Pointer?)
}

@CapacitorPlugin(name = "StemSplitter")
class StemSplitterPlugin : Plugin() {

    private companion object {
        const val TARGET_SAMPLE_RATE = 44100
        const val FAST_MODEL_URL =
            "https://github.com/k2-fsa/sherpa-onnx/releases/download/source-separation-models/sherpa-onnx-spleeter-2stems-fp16.tar.bz2"
        const val STUDIO_MODEL_URL =
            "https://github.com/k2-fsa/sherpa-onnx/releases/download/source-separation-models/UVR_MDXNET_9482.onnx"
        const val FAST_VOCALS_FILE = "vocals.fp16.onnx"
        const val FAST_MUSIC_FILE = "accompaniment.fp16.onnx"
        const val STUDIO_MODEL_FILE = "UVR_MDXNET_9482.onnx"
    }

    private val pluginScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val isBusy = AtomicBoolean(false)

    @Volatile
    private var sherpaLib: SherpaOnnxLib? = null

    @Volatile
    private var nativeLibError: String? = null

    private fun ensureNativeLib(): SherpaOnnxLib {
        sherpaLib?.let { return it }
        synchronized(this) {
            sherpaLib?.let { return it }
            try {
                System.loadLibrary("onnxruntime")
                System.loadLibrary("sherpa-onnx-c-api")
                val loaded = Native.load("sherpa-onnx-c-api", SherpaOnnxLib::class.java)
                sherpaLib = loaded
                nativeLibError = null
                return loaded
            } catch (t: Throwable) {
                val msg = t.message ?: t.javaClass.simpleName
                nativeLibError = msg
                throw RuntimeException("Failed to load sherpa-onnx native library: $msg", t)
            }
        }
    }

    private fun modelsRoot(): File = File(context.applicationContext.filesDir, "stem_models")
    private fun fastModelDir(): File = File(modelsRoot(), "fast")
    private fun studioModelDir(): File = File(modelsRoot(), "studio")
    private fun stemsCacheRoot(): File = File(context.applicationContext.filesDir, "stem_cache")

    private fun sanitizeId(raw: String): String {
        val cleaned = raw.replace(Regex("[^a-zA-Z0-9_-]"), "_")
        return if (cleaned.isNotEmpty()) cleaned.take(80) else "track"
    }

    private fun isFastReady(): Boolean {
        val dir = fastModelDir()
        val v = File(dir, FAST_VOCALS_FILE)
        val m = File(dir, FAST_MUSIC_FILE)
        return v.exists() && v.length() > 100_000L && m.exists() && m.length() > 100_000L
    }

    private fun isStudioReady(): Boolean {
        val f = File(studioModelDir(), STUDIO_MODEL_FILE)
        return f.exists() && f.length() > 1_000_000L
    }

    private fun dirSizeBytes(dir: File): Long {
        if (!dir.exists()) return 0L
        var total = 0L
        dir.walkTopDown().forEach { f ->
            if (f.isFile) total += f.length()
        }
        return total
    }

    private fun buildModelStatus(): JSObject {
        val fastBytes = dirSizeBytes(fastModelDir())
        val studioBytes = dirSizeBytes(studioModelDir())
        val cacheBytes = dirSizeBytes(stemsCacheRoot())
        val libReady = try {
            ensureNativeLib()
            true
        } catch (_: Throwable) {
            false
        }
        return JSObject().apply {
            put("fastReady", isFastReady())
            put("studioReady", isStudioReady())
            put("fastBytes", fastBytes)
            put("studioBytes", studioBytes)
            put("cacheBytes", cacheBytes)
            put("totalBytes", fastBytes + studioBytes + cacheBytes)
            put("nativeLibReady", libReady)
            nativeLibError?.let { put("nativeError", it) }
        }
    }

    @PluginMethod
    fun getModelStatus(call: PluginCall) {
        pluginScope.launch {
            call.resolve(buildModelStatus())
        }
    }

    @PluginMethod
    fun downloadModel(call: PluginCall) {
        val mode = call.getString("mode", "fast")?.lowercase() ?: "fast"
        if (mode != "fast" && mode != "studio") {
            call.reject("Invalid mode: expected 'fast' or 'studio'")
            return
        }
        if (!isBusy.compareAndSet(false, true)) {
            call.reject("Another AI stem operation is already running")
            return
        }

        pluginScope.launch {
            try {
                if (mode == "fast") {
                    downloadFastModel()
                } else {
                    downloadStudioModel()
                }
                val res = buildModelStatus()
                res.put("mode", mode)
                res.put("downloaded", true)
                call.resolve(res)
            } catch (ex: Exception) {
                call.reject("Model download failed: ${ex.message}", ex)
            } finally {
                isBusy.set(false)
            }
        }
    }

    private fun emitModelProgress(mode: String, percent: Int, stage: String, downloaded: Long, total: Long) {
        val data = JSObject().apply {
            put("mode", mode)
            put("percent", percent.coerceIn(0, 100))
            put("stage", stage)
            put("bytesDownloaded", downloaded)
            put("totalBytes", total)
        }
        notifyListeners("modelProgress", data)
    }

    private fun downloadFileWithProgress(urlStr: String, dest: File, mode: String, stageLabel: String) {
        dest.parentFile?.mkdirs()
        val tmp = File(dest.parentFile, "${dest.name}.part")
        if (tmp.exists()) tmp.delete()

        var conn: HttpURLConnection? = null
        try {
            var currentUrl = urlStr
            var redirects = 0
            while (redirects < 6) {
                conn = (URL(currentUrl).openConnection() as HttpURLConnection).apply {
                    instanceFollowRedirects = true
                    connectTimeout = 20_000
                    readTimeout = 90_000
                    setRequestProperty("User-Agent", "Auralis-Music-Android/1.0")
                }
                val code = conn.responseCode
                if (code in 300..399) {
                    val loc = conn.getHeaderField("Location")
                    conn.disconnect()
                    if (loc.isNullOrBlank()) throw IOException("Redirect without Location header")
                    currentUrl = loc
                    redirects++
                    continue
                }
                if (code !in 200..299) {
                    throw IOException("HTTP $code downloading model")
                }
                break
            }

            val connection = conn ?: throw IOException("Failed to connect")
            val total = connection.contentLengthLong.coerceAtLeast(0L)
            var readTotal = 0L
            var lastEmitPct = -1

            emitModelProgress(mode, 0, stageLabel, 0L, total)

            BufferedInputStream(connection.inputStream, 32 * 1024).use { input ->
                BufferedOutputStream(FileOutputStream(tmp), 32 * 1024).use { output ->
                    val buf = ByteArray(32 * 1024)
                    while (true) {
                        val n = input.read(buf)
                        if (n <= 0) break
                        output.write(buf, 0, n)
                        readTotal += n
                        if (total > 0L) {
                            val pct = ((readTotal * 90L) / total).toInt().coerceIn(0, 90)
                            if (pct >= lastEmitPct + 2) {
                                lastEmitPct = pct
                                emitModelProgress(mode, pct, stageLabel, readTotal, total)
                            }
                        }
                    }
                    output.flush()
                }
            }

            if (dest.exists()) dest.delete()
            if (!tmp.renameTo(dest)) {
                tmp.copyTo(dest, overwrite = true)
                tmp.delete()
            }
        } catch (ex: Exception) {
            if (tmp.exists()) tmp.delete()
            throw ex
        } finally {
            conn?.disconnect()
        }
    }

    private fun downloadFastModel() {
        val dir = fastModelDir()
        dir.mkdirs()
        val archive = File(modelsRoot(), "spleeter-2stems-fp16.tar.bz2")
        try {
            downloadFileWithProgress(FAST_MODEL_URL, archive, "fast", "Downloading Fast Model (~33 MB)…")
            emitModelProgress("fast", 92, "Extracting Spleeter FP16 weights…", archive.length(), archive.length())

            TarArchiveInputStream(BZip2CompressorInputStream(BufferedInputStream(FileInputStream(archive)))).use { tis ->
                while (true) {
                    val entry = tis.nextEntry ?: break
                    if (entry.isDirectory) continue
                    val fileName = File(entry.name).name
                    if (fileName == FAST_VOCALS_FILE || fileName == FAST_MUSIC_FILE) {
                        val target = File(dir, fileName)
                        BufferedOutputStream(FileOutputStream(target), 32 * 1024).use { out ->
                            tis.copyTo(out)
                            out.flush()
                        }
                    }
                }
            }

            if (!isFastReady()) {
                throw IOException("Extracted archive did not contain $FAST_VOCALS_FILE and $FAST_MUSIC_FILE")
            }
            emitModelProgress("fast", 100, "Fast Model ready", 1L, 1L)
        } finally {
            if (archive.exists()) archive.delete()
        }
    }

    private fun downloadStudioModel() {
        val dir = studioModelDir()
        dir.mkdirs()
        val target = File(dir, STUDIO_MODEL_FILE)
        downloadFileWithProgress(STUDIO_MODEL_URL, target, "studio", "Downloading Studio Model (~28 MB)…")
        if (!isStudioReady()) {
            throw IOException("Downloaded UVR model file was incomplete")
        }
        emitModelProgress("studio", 100, "Studio Model ready", target.length(), target.length())
    }

    @PluginMethod
    fun deleteModels(call: PluginCall) {
        val clearCache = call.getBoolean("clearCache", true) ?: true
        pluginScope.launch {
            try {
                if (modelsRoot().exists()) modelsRoot().deleteRecursively()
                if (clearCache && stemsCacheRoot().exists()) stemsCacheRoot().deleteRecursively()
                val res = buildModelStatus()
                res.put("deleted", true)
                call.resolve(res)
            } catch (ex: Exception) {
                call.reject("Failed to delete models: ${ex.message}", ex)
            }
        }
    }

    @PluginMethod
    fun getCachedStems(call: PluginCall) {
        val trackId = call.getString("trackId", "")?.trim().orEmpty()
        if (trackId.isEmpty()) {
            call.resolve(JSObject().put("exists", false))
            return
        }
        val dir = File(stemsCacheRoot(), sanitizeId(trackId))
        val vocals = File(dir, "vocals.wav")
        val music = File(dir, "music.wav")
        if (vocals.exists() && vocals.length() > 1000L && music.exists() && music.length() > 1000L) {
            val durSec = estimateWavDurationSec(vocals)
            val res = JSObject().apply {
                put("exists", true)
                put("trackId", trackId)
                put("vocalsPath", vocals.absolutePath)
                put("musicPath", music.absolutePath)
                put("durationSec", durSec)
            }
            call.resolve(res)
        } else {
            call.resolve(JSObject().put("exists", false))
        }
    }

    private fun estimateWavDurationSec(wav: File): Double {
        val bytes = (wav.length() - 44L).coerceAtLeast(0L)
        val bytesPerSec = TARGET_SAMPLE_RATE * 2 * 2 // stereo 16-bit PCM
        return bytes.toDouble() / bytesPerSec.toDouble()
    }

    private fun emitSplitProgress(trackId: String, percent: Int, stage: String) {
        val data = JSObject().apply {
            put("trackId", trackId)
            put("percent", percent.coerceIn(0, 100))
            put("stage", stage)
        }
        notifyListeners("splitProgress", data)
    }

    @PluginMethod
    fun splitTrack(call: PluginCall) {
        val trackId = call.getString("trackId", "")?.trim().orEmpty()
        val mode = call.getString("mode", "fast")?.lowercase() ?: "fast"
        val filePath = call.getString("filePath", null)?.trim()
        val base64Data = call.getString("base64Data", null)
        val fileExt = call.getString("fileExt", "m4a")?.trim()?.lowercase() ?: "m4a"

        if (trackId.isEmpty()) {
            call.reject("trackId is required")
            return
        }
        if ((filePath.isNullOrEmpty()) && (base64Data.isNullOrEmpty())) {
            call.reject("Either filePath or base64Data is required")
            return
        }
        if (!isBusy.compareAndSet(false, true)) {
            call.reject("Another AI stem task is already running — please wait")
            return
        }

        pluginScope.launch {
            var tempInput: File? = null
            var enginePtr: Pointer? = null
            var outputPtr: Pointer? = null

            try {
                val effectiveMode = if (mode == "studio") "studio" else "fast"
                if (effectiveMode == "fast" && !isFastReady()) {
                    throw IllegalStateException("Fast model not downloaded yet")
                }
                if (effectiveMode == "studio" && !isStudioReady()) {
                    throw IllegalStateException("Studio model not downloaded yet")
                }

                val lib = ensureNativeLib()

                val inputFile: File = if (!filePath.isNullOrEmpty()) {
                    File(filePath)
                } else {
                    emitSplitProgress(trackId, 4, "Preparing audio file…")
                    val cleanExt = fileExt.replace(Regex("[^a-z0-9]"), "").ifEmpty { "m4a" }
                    val f = File(context.applicationContext.cacheDir, "stem_in_${sanitizeId(trackId)}.$cleanExt")
                    val cleanedB64 = base64Data!!.substringAfter(',').replace(Regex("\\s+"), "")
                    val decoded = Base64.decode(cleanedB64, Base64.DEFAULT)
                    f.writeBytes(decoded)
                    tempInput = f
                    f
                }

                if (!inputFile.exists() || inputFile.length() == 0L) {
                    throw IOException("Input audio file is missing or empty")
                }

                // 1) Decode to stereo 44.1 kHz float PCM using Android MediaExtractor + MediaCodec
                emitSplitProgress(trackId, 10, "Decoding audio to stereo 44.1 kHz PCM…")
                val stereo = decodeAudioToStereoFloat44k(inputFile)
                val numSamples = stereo.left.size
                if (numSamples < TARGET_SAMPLE_RATE / 4) {
                    throw IllegalStateException("Decoded audio was too short to separate")
                }

                // 2) Initialize sherpa-onnx OfflineSourceSeparation
                emitSplitProgress(trackId, 24, "Loading AI model ($effectiveMode)…")
                val config = SherpaOnnxOfflineSourceSeparationConfig()
                val numThreads = max(1, min(4, Runtime.getRuntime().availableProcessors() / 2))
                config.model.num_threads = numThreads
                config.model.debug = 0
                config.model.provider = "cpu"

                if (effectiveMode == "studio") {
                    config.model.spleeter.vocals = ""
                    config.model.spleeter.accompaniment = ""
                    config.model.uvr.model = File(studioModelDir(), STUDIO_MODEL_FILE).absolutePath
                } else {
                    config.model.spleeter.vocals = File(fastModelDir(), FAST_VOCALS_FILE).absolutePath
                    config.model.spleeter.accompaniment = File(fastModelDir(), FAST_MUSIC_FILE).absolutePath
                    config.model.uvr.model = ""
                }
                config.write()

                enginePtr = lib.SherpaOnnxCreateOfflineSourceSeparation(config)
                    ?: throw IllegalStateException("SherpaOnnxCreateOfflineSourceSeparation returned null")

                // 3) Copy stereo float arrays into native JNA Memory buffers
                val byteLen = numSamples.toLong() * 4L
                val leftMem = Memory(byteLen)
                val rightMem = Memory(byteLen)
                leftMem.write(0, stereo.left, 0, numSamples)
                rightMem.write(0, stereo.right, 0, numSamples)
                val samplePtrs = arrayOf<Pointer>(leftMem, rightMem)

                emitSplitProgress(trackId, 28, "Separating vocals & music…")
                var lastPct = 28
                val callback = object : SherpaOnnxProgressCallback {
                    override fun invoke(numProcessedChunks: Int, numTotalChunks: Int, arg: Pointer?): Int {
                        if (numTotalChunks > 0) {
                            val pct = 28 + ((numProcessedChunks * 64L) / numTotalChunks).toInt().coerceIn(0, 64)
                            if (pct > lastPct) {
                                lastPct = pct
                                emitSplitProgress(
                                    trackId,
                                    pct,
                                    "Separating vocals & music… ($numProcessedChunks/$numTotalChunks)",
                                )
                            }
                        }
                        return 0
                    }
                }

                outputPtr = lib.SherpaOnnxOfflineSourceSeparationProcessWithCallback(
                    enginePtr,
                    samplePtrs,
                    2,
                    numSamples,
                    TARGET_SAMPLE_RATE,
                    callback,
                    null,
                ) ?: throw IllegalStateException("Source separation failed (returned null)")

                val output = SherpaOnnxSourceSeparationOutput(outputPtr)
                output.read()
                if (output.stems == null || output.num_stems < 2) {
                    throw IllegalStateException("Expected 2 stems, got ${output.num_stems}")
                }

                val outSampleRate = if (output.sample_rate > 0) output.sample_rate else TARGET_SAMPLE_RATE
                val stemStructSize = SherpaOnnxSourceSeparationStem().size().toLong()

                emitSplitProgress(trackId, 94, "Saving vocals & instrumental stems…")
                val cacheDir = File(stemsCacheRoot(), sanitizeId(trackId))
                cacheDir.mkdirs()

                val vocalsFile = File(cacheDir, "vocals.wav")
                val musicFile = File(cacheDir, "music.wav")

                // Stem 0 = vocals, Stem 1 = accompaniment / non-vocals
                writeStemFromNative(output.stems!!.share(0), stemStructSize, 0, outSampleRate, vocalsFile)
                writeStemFromNative(output.stems!!.share(stemStructSize), stemStructSize, 1, outSampleRate, musicFile)

                val durationSec = numSamples.toDouble() / TARGET_SAMPLE_RATE.toDouble()
                emitSplitProgress(trackId, 100, "Stems ready!")

                call.resolve(
                    JSObject().apply {
                        put("trackId", trackId)
                        put("vocalsPath", vocalsFile.absolutePath)
                        put("musicPath", musicFile.absolutePath)
                        put("sampleRate", outSampleRate)
                        put("durationSec", durationSec)
                        put("mode", effectiveMode)
                    }
                )
            } catch (ex: Throwable) {
                call.reject("Stem separation failed: ${ex.message ?: ex.javaClass.simpleName}")
            } finally {
                if (outputPtr != null) {
                    try {
                        sherpaLib?.SherpaOnnxDestroySourceSeparationOutput(outputPtr)
                    } catch (_: Throwable) {
                    }
                }
                if (enginePtr != null) {
                    try {
                        sherpaLib?.SherpaOnnxDestroyOfflineSourceSeparation(enginePtr)
                    } catch (_: Throwable) {
                    }
                }
                tempInput?.let {
                    try {
                        it.delete()
                    } catch (_: Throwable) {
                    }
                }
                isBusy.set(false)
            }
        }
    }

    private fun writeStemFromNative(
        stemPtr: Pointer,
        @Suppress("UNUSED_PARAMETER") stemSize: Long,
        @Suppress("UNUSED_PARAMETER") idx: Int,
        sampleRate: Int,
        outFile: File,
    ) {
        val stem = SherpaOnnxSourceSeparationStem(stemPtr)
        stem.read()
        val nc = stem.num_channels
        val n = stem.n
        val base = stem.samples ?: throw IllegalStateException("Stem sample buffer pointer was null")
        if (nc <= 0 || n <= 0) throw IllegalStateException("Stem had empty dimensions ($nc x $n)")

        val channelPtrs = base.getPointerArray(0, nc)
        val left = channelPtrs[0].getFloatArray(0, n)
        val right = if (nc >= 2) channelPtrs[1].getFloatArray(0, n) else left
        writeStereoWav16(outFile, left, right, sampleRate)
    }

    private data class StereoFloat(val left: FloatArray, val right: FloatArray)

    private fun decodeAudioToStereoFloat44k(inputFile: File): StereoFloat {
        val extractor = MediaExtractor()
        var codec: MediaCodec? = null
        try {
            extractor.setDataSource(inputFile.absolutePath)
            var audioTrackIndex = -1
            var format: MediaFormat? = null
            for (i in 0 until extractor.trackCount) {
                val tf = extractor.getTrackFormat(i)
                val mime = tf.getString(MediaFormat.KEY_MIME) ?: ""
                if (mime.startsWith("audio/")) {
                    audioTrackIndex = i
                    format = tf
                    break
                }
            }
            if (audioTrackIndex < 0 || format == null) {
                throw IllegalStateException("No audio track found in input file")
            }

            extractor.selectTrack(audioTrackIndex)
            val mime = format.getString(MediaFormat.KEY_MIME)!!
            var channels = if (format.containsKey(MediaFormat.KEY_CHANNEL_COUNT)) {
                format.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
            } else {
                2
            }
            var sampleRate = if (format.containsKey(MediaFormat.KEY_SAMPLE_RATE)) {
                format.getInteger(MediaFormat.KEY_SAMPLE_RATE)
            } else {
                TARGET_SAMPLE_RATE
            }
            var isFloatPcm = false
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && format.containsKey(MediaFormat.KEY_PCM_ENCODING)) {
                isFloatPcm = format.getInteger(MediaFormat.KEY_PCM_ENCODING) == AudioFormat.ENCODING_PCM_FLOAT
            }

            codec = MediaCodec.createDecoderByType(mime)
            codec.configure(format, null, null, 0)
            codec.start()

            val info = MediaCodec.BufferInfo()
            val leftChunks = ArrayList<FloatArray>()
            val rightChunks = ArrayList<FloatArray>()
            var sawInputEos = false
            var sawOutputEos = false

            while (!sawOutputEos) {
                if (!sawInputEos) {
                    val inIdx = codec.dequeueInputBuffer(10_000L)
                    if (inIdx >= 0) {
                        val inBuf = codec.getInputBuffer(inIdx)
                        if (inBuf != null) {
                            val sampleSize = extractor.readSampleData(inBuf, 0)
                            if (sampleSize < 0) {
                                codec.queueInputBuffer(inIdx, 0, 0, 0L, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
                                sawInputEos = true
                            } else {
                                codec.queueInputBuffer(inIdx, 0, sampleSize, extractor.sampleTime, 0)
                                extractor.advance()
                            }
                        }
                    }
                }

                val outIdx = codec.dequeueOutputBuffer(info, 10_000L)
                when {
                    outIdx == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> {
                        val outFmt = codec.outputFormat
                        if (outFmt.containsKey(MediaFormat.KEY_CHANNEL_COUNT)) {
                            channels = outFmt.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
                        }
                        if (outFmt.containsKey(MediaFormat.KEY_SAMPLE_RATE)) {
                            sampleRate = outFmt.getInteger(MediaFormat.KEY_SAMPLE_RATE)
                        }
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && outFmt.containsKey(MediaFormat.KEY_PCM_ENCODING)) {
                            isFloatPcm = outFmt.getInteger(MediaFormat.KEY_PCM_ENCODING) == AudioFormat.ENCODING_PCM_FLOAT
                        }
                    }
                    outIdx >= 0 -> {
                        if (info.size > 0) {
                            val outBuf = codec.getOutputBuffer(outIdx)
                            if (outBuf != null) {
                                outBuf.position(info.offset)
                                outBuf.limit(info.offset + info.size)
                                outBuf.order(ByteOrder.LITTLE_ENDIAN)

                                val bytesPerSample = if (isFloatPcm) 4 else 2
                                val totalSamples = info.size / bytesPerSample
                                val frames = if (channels > 0) totalSamples / channels else 0
                                if (frames > 0) {
                                    val l = FloatArray(frames)
                                    val r = FloatArray(frames)
                                    if (isFloatPcm) {
                                        val fb = outBuf.asFloatBuffer()
                                        for (f in 0 until frames) {
                                            val lv = fb.get(f * channels).coerceIn(-1f, 1f)
                                            val rv = if (channels >= 2) fb.get(f * channels + 1).coerceIn(-1f, 1f) else lv
                                            l[f] = lv
                                            r[f] = rv
                                        }
                                    } else {
                                        val sb = outBuf.asShortBuffer()
                                        for (f in 0 until frames) {
                                            val lv = (sb.get(f * channels).toFloat() / 32768f).coerceIn(-1f, 1f)
                                            val rv = if (channels >= 2) {
                                                (sb.get(f * channels + 1).toFloat() / 32768f).coerceIn(-1f, 1f)
                                            } else {
                                                lv
                                            }
                                            l[f] = lv
                                            r[f] = rv
                                        }
                                    }
                                    leftChunks.add(l)
                                    rightChunks.add(r)
                                }
                            }
                        }
                        codec.releaseOutputBuffer(outIdx, false)
                        if ((info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) {
                            sawOutputEos = true
                        }
                    }
                }
            }

            val totalFrames = leftChunks.sumOf { it.size }
            val mergedL = FloatArray(totalFrames)
            val mergedR = FloatArray(totalFrames)
            var pos = 0
            for (i in leftChunks.indices) {
                val lc = leftChunks[i]
                val rc = rightChunks[i]
                System.arraycopy(lc, 0, mergedL, pos, lc.size)
                System.arraycopy(rc, 0, mergedR, pos, rc.size)
                pos += lc.size
            }

            return if (sampleRate == TARGET_SAMPLE_RATE || totalFrames == 0) {
                StereoFloat(mergedL, mergedR)
            } else {
                StereoFloat(
                    resampleLinear(mergedL, sampleRate, TARGET_SAMPLE_RATE),
                    resampleLinear(mergedR, sampleRate, TARGET_SAMPLE_RATE),
                )
            }
        } finally {
            try {
                codec?.stop()
                codec?.release()
            } catch (_: Throwable) {
            }
            try {
                extractor.release()
            } catch (_: Throwable) {
            }
        }
    }

    private fun resampleLinear(input: FloatArray, srcRate: Int, dstRate: Int): FloatArray {
        if (srcRate <= 0 || srcRate == dstRate || input.isEmpty()) return input
        val outLen = ((input.size.toLong() * dstRate.toLong()) / srcRate.toLong()).toInt().coerceAtLeast(1)
        val out = FloatArray(outLen)
        val ratio = srcRate.toDouble() / dstRate.toDouble()
        for (i in 0 until outLen) {
            val srcPos = i * ratio
            val idx0 = srcPos.toInt().coerceIn(0, input.size - 1)
            val idx1 = (idx0 + 1).coerceAtMost(input.size - 1)
            val frac = (srcPos - idx0).toFloat()
            out[i] = input[idx0] * (1f - frac) + input[idx1] * frac
        }
        return out
    }

    private fun writeStereoWav16(file: File, left: FloatArray, right: FloatArray, sampleRate: Int) {
        val frames = min(left.size, right.size)
        val dataBytes = frames * 4
        val buf = ByteBuffer.allocate(44).order(ByteOrder.LITTLE_ENDIAN)
        buf.put("RIFF".toByteArray(Charsets.US_ASCII))
        buf.putInt(36 + dataBytes)
        buf.put("WAVE".toByteArray(Charsets.US_ASCII))
        buf.put("fmt ".toByteArray(Charsets.US_ASCII))
        buf.putInt(16) // PCM chunk size
        buf.putShort(1) // PCM format
        buf.putShort(2) // stereo
        buf.putInt(sampleRate)
        buf.putInt(sampleRate * 4) // byte rate
        buf.putShort(4) // block align
        buf.putShort(16) // bits per sample
        buf.put("data".toByteArray(Charsets.US_ASCII))
        buf.putInt(dataBytes)

        DataOutputStream(BufferedOutputStream(FileOutputStream(file), 64 * 1024)).use { out ->
            out.write(buf.array())
            val frameBuf = ByteBuffer.allocate(4096 * 4).order(ByteOrder.LITTLE_ENDIAN)
            var i = 0
            while (i < frames) {
                frameBuf.clear()
                val batchEnd = min(i + 4096, frames)
                for (f in i until batchEnd) {
                    val ls = (left[f].coerceIn(-1f, 1f) * 32767f).toInt().toShort()
                    val rs = (right[f].coerceIn(-1f, 1f) * 32767f).toInt().toShort()
                    frameBuf.putShort(ls)
                    frameBuf.putShort(rs)
                }
                out.write(frameBuf.array(), 0, frameBuf.position())
                i = batchEnd
            }
            out.flush()
        }
    }

    @PluginMethod
    fun saveStemToMusic(call: PluginCall) {
        val trackId = call.getString("trackId", "")?.trim().orEmpty()
        val stem = call.getString("stem", "music")?.lowercase() ?: "music"
        val title = call.getString("title", "Track")?.trim().orEmpty().ifEmpty { "Track" }
        val artist = call.getString("artist", "Unknown")?.trim().orEmpty().ifEmpty { "Unknown" }

        if (trackId.isEmpty()) {
            call.reject("trackId is required")
            return
        }

        pluginScope.launch {
            try {
                val stemFileName = if (stem == "vocals") "vocals.wav" else "music.wav"
                val srcFile = File(File(stemsCacheRoot(), sanitizeId(trackId)), stemFileName)
                if (!srcFile.exists() || srcFile.length() < 1000L) {
                    throw IOException("Cached $stem stem not found — split the track first")
                }

                val label = if (stem == "vocals") "Vocals" else "Instrumental"
                val safeTitle = title.replace(Regex("[\\\\/:*?\"<>|]+"), " ").replace(Regex("\\s+"), " ").trim().take(50)
                val safeArtist = artist.split(",")[0].replace(Regex("[\\\\/:*?\"<>|]+"), " ").replace(Regex("\\s+"), " ").trim().take(32)
                val outName = "$safeTitle - $safeArtist ($label).wav"

                val savedPath = saveWavToMediaStore(srcFile, outName, "$title ($label)", artist)
                call.resolve(
                    JSObject().apply {
                        put("saved", true)
                        put("fileName", outName)
                        put("path", savedPath)
                        put("bytesWritten", srcFile.length())
                    }
                )
            } catch (ex: Exception) {
                call.reject("Failed to save stem to Music/Auralis: ${ex.message}", ex)
            }
        }
    }

    private fun saveWavToMediaStore(src: File, fileName: String, title: String, artist: String): String {
        val resolver = context.contentResolver
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val values = ContentValues().apply {
                put(MediaStore.Audio.Media.DISPLAY_NAME, fileName)
                put(MediaStore.Audio.Media.MIME_TYPE, "audio/wav")
                put(MediaStore.Audio.Media.TITLE, title)
                put(MediaStore.Audio.Media.ARTIST, artist)
                put(MediaStore.Audio.Media.RELATIVE_PATH, Environment.DIRECTORY_MUSIC + "/Auralis")
                put(MediaStore.Audio.Media.IS_PENDING, 1)
            }
            val uri = resolver.insert(MediaStore.Audio.Media.EXTERNAL_CONTENT_URI, values)
                ?: throw IOException("MediaStore failed to create audio entry")
            try {
                resolver.openOutputStream(uri)?.use { out ->
                    FileInputStream(src).use { input ->
                        input.copyTo(out, 16 * 1024)
                    }
                    out.flush()
                } ?: throw IOException("MediaStore output stream unavailable")

                val ready = ContentValues().apply {
                    put(MediaStore.Audio.Media.IS_PENDING, 0)
                }
                resolver.update(uri, ready, null, null)
                return "Music/Auralis/$fileName"
            } catch (ex: Exception) {
                try {
                    resolver.delete(uri, null, null)
                } catch (_: Exception) {
                }
                throw ex
            }
        } else {
            @Suppress("DEPRECATION")
            val dir = File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MUSIC), "Auralis")
            if (!dir.exists() && !dir.mkdirs()) {
                throw IOException("Could not create Music/Auralis directory")
            }
            val outFile = File(dir, fileName)
            src.copyTo(outFile, overwrite = true)
            MediaScannerConnection.scanFile(context, arrayOf(outFile.absolutePath), arrayOf("audio/wav"), null)
            return "Music/Auralis/$fileName"
        }
    }

    override fun handleOnDestroy() {
        pluginScope.cancel()
        super.handleOnDestroy()
    }
}
