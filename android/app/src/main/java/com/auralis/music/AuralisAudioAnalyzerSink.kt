package com.auralis.music

import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.audio.TeeAudioProcessor
import com.getcapacitor.JSObject
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.PI
import kotlin.math.exp
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt

/**
 * Ultra-lightweight, strictly read-only Media3 PCM tap for live beat & mood reactive lighting.
 * - Immediately returns in handleBuffer() when visualizerActive == false (0% extra CPU).
 * - Uses buffer.asReadOnlyBuffer() so original PCM samples, position, and limit are untouched.
 * - Runs O(N) sample-strided DSP (zero FFT / heap allocations inside the audio callback).
 * - Emits throttled ~30 FPS frames through an AtomicBoolean-gated callback.
 */
@OptIn(UnstableApi::class)
class AuralisAudioAnalyzerSink(
    private val frameListener: FrameListener,
) : TeeAudioProcessor.AudioBufferSink {

    interface FrameListener {
        fun onFrame(payload: JSObject)
    }

    @Volatile
    var visualizerActive: Boolean = false

    @Volatile
    private var sampleRateHz: Int = 44100

    @Volatile
    private var channelCount: Int = 2

    @Volatile
    private var encoding: Int = C.ENCODING_PCM_16BIT

    // 1-pole LPF (<160 Hz) for bass
    private var bassLpState = 0.0

    // Cascaded 1-pole HPF (300 Hz) -> LPF (2500 Hz) for vocal mid band
    private var midHpPrevIn = 0.0
    private var midHpPrevOut = 0.0
    private var midLpState = 0.0

    // Smoothed rolling trackers
    private var avgBass1200Ms = 0.05
    private var emaEnergy6s = 0.0
    private var emaBeatDensity6s = 0.0
    private var currentBeatSpike = 0.0
    private var lastOnsetMs = 0L
    private var lastEmitMs = 0L

    // Coalescing gate so the playback thread never queues unbounded runnables onto mainLooper
    private val emitPending = AtomicBoolean(false)

    // Latest snapshot values copied safely before posting
    @Volatile private var snapBass = 0.0
    @Volatile private var snapMid = 0.0
    @Volatile private var snapEnergy = 0.0
    @Volatile private var snapBeat = 0.0
    @Volatile private var snapCalmness = 0.6
    @Volatile private var snapTs = 0L

    fun resetState() {
        bassLpState = 0.0
        midHpPrevIn = 0.0
        midHpPrevOut = 0.0
        midLpState = 0.0
        avgBass1200Ms = 0.05
        emaEnergy6s = 0.0
        emaBeatDensity6s = 0.0
        currentBeatSpike = 0.0
        lastOnsetMs = 0L
        lastEmitMs = 0L
        emitPending.set(false)
    }

    fun dispatchPendingFrame() {
        try {
            if (!visualizerActive) return
            val payload = JSObject()
            payload.put("bass", snapBass)
            payload.put("mid", snapMid)
            payload.put("energy", snapEnergy)
            payload.put("beat", snapBeat)
            payload.put("calmness", snapCalmness)
            payload.put("timestampMs", snapTs)
            frameListener.onFrame(payload)
        } catch (_: Throwable) {
            // Never allow bridge errors to propagate
        } finally {
            emitPending.set(false)
        }
    }

    override fun flush(sampleRateHz: Int, channelCount: Int, encoding: Int) {
        this.sampleRateHz = if (sampleRateHz > 0) sampleRateHz else 44100
        this.channelCount = if (channelCount > 0) channelCount else 2
        this.encoding = encoding
        // Reset filter states on seek/track change without breaking active listening
        bassLpState = 0.0
        midHpPrevIn = 0.0
        midHpPrevOut = 0.0
        midLpState = 0.0
        currentBeatSpike = 0.0
        lastOnsetMs = 0L
    }

    override fun handleBuffer(buffer: ByteBuffer) {
        if (!visualizerActive) return

        try {
            val bytesPerSample = when (encoding) {
                C.ENCODING_PCM_16BIT -> 2
                C.ENCODING_PCM_FLOAT -> 4
                else -> return
            }
            val channels = channelCount
            if (channels <= 0) return

            val readBuf = buffer.asReadOnlyBuffer().order(ByteOrder.nativeOrder())
            val remainingBytes = readBuf.remaining()
            val frameSizeBytes = bytesPerSample * channels
            if (remainingBytes < frameSizeBytes) return

            val totalFrames = remainingBytes / frameSizeBytes
            val strideFrames = max(1, totalFrames / 256)
            val startPos = readBuf.position()

            val sr = max(8000, sampleRateHz).toDouble()
            val effSr = max(50.0, sr / strideFrames.toDouble())
            val dtSec = totalFrames.toDouble() / sr

            // 1-pole filter coefficients at effective strided sample rate
            val bassLpAlpha = 1.0 - exp((-2.0 * PI * 160.0) / effSr)
            val midHpRc = 1.0 / (2.0 * PI * 300.0)
            val midDt = 1.0 / effSr
            val midHpAlpha = midHpRc / (midHpRc + midDt)
            val midLpAlpha = 1.0 - exp((-2.0 * PI * 2500.0) / effSr)

            var sumEnergySq = 0.0
            var sumBassSq = 0.0
            var sumMidSq = 0.0
            var count = 0

            val isFloat = encoding == C.ENCODING_PCM_FLOAT
            var frameIdx = 0
            while (frameIdx < totalFrames) {
                val byteOffset = startPos + frameIdx * frameSizeBytes
                var mono = 0.0
                if (isFloat) {
                    val s0 = readBuf.getFloat(byteOffset).toDouble()
                    mono = if (channels >= 2) {
                        0.5 * (s0 + readBuf.getFloat(byteOffset + 4).toDouble())
                    } else {
                        s0
                    }
                } else {
                    val s0 = readBuf.getShort(byteOffset).toDouble() / 32768.0
                    mono = if (channels >= 2) {
                        0.5 * (s0 + readBuf.getShort(byteOffset + 2).toDouble() / 32768.0)
                    } else {
                        s0
                    }
                }

                // Guard against NaN / Inf in decoded float buffers
                if (mono.isNaN() || mono.isInfinite()) mono = 0.0

                // Raw RMS
                sumEnergySq += mono * mono

                // Bass 1-pole LPF (<160 Hz)
                bassLpState += bassLpAlpha * (mono - bassLpState)
                sumBassSq += bassLpState * bassLpState

                // Vocal mid band-pass (~300 Hz - 2.5 kHz)
                val hpOut = midHpAlpha * (midHpPrevOut + mono - midHpPrevIn)
                midHpPrevIn = mono
                midHpPrevOut = hpOut
                midLpState += midLpAlpha * (hpOut - midLpState)
                sumMidSq += midLpState * midLpState

                count += 1
                frameIdx += strideFrames
            }

            if (count == 0) return

            val rmsEnergy = sqrt(sumEnergySq / count)
            val rmsBass = sqrt(sumBassSq / count)
            val rmsMid = sqrt(sumMidSq / count)

            // Perceptually scaled 0..1 normalization
            val normEnergy = clamp01(rmsEnergy * 3.1)
            val normBass = clamp01(rmsBass * 3.6)
            val normMid = clamp01(rmsMid * 4.4)

            val nowMs = System.currentTimeMillis()

            // Rolling 1.2s average bass for onset detection
            val alpha1200 = clamp01(dtSec / 1.2)
            val prevAvgBass = avgBass1200Ms
            avgBass1200Ms += alpha1200 * (normBass - avgBass1200Ms)

            // Onset detector with 220ms cooldown
            var onsetImpulse = 0.0
            val threshold = prevAvgBass * 1.32 + 0.055
            if (normBass > threshold && normBass > 0.14 && (nowMs - lastOnsetMs) >= 220L) {
                lastOnsetMs = nowMs
                val strength = (normBass - prevAvgBass) * 3.2
                currentBeatSpike = max(currentBeatSpike, clamp01(max(0.36, strength)))
                onsetImpulse = 1.0
            } else {
                // Smooth exponential decay between buffers
                val decayFactor = exp(-dtSec / 0.14)
                currentBeatSpike *= decayFactor
            }

            // Rolling 6-second energy + beat-density calmness tracker
            val alpha6s = clamp01(dtSec / 6.0)
            emaEnergy6s += alpha6s * (normEnergy - emaEnergy6s)
            val instantBeatRate = if (dtSec > 0.001) min(6.0, onsetImpulse / dtSec) else 0.0
            // Exponential rate smoothing (~beats/sec over 6s)
            if (onsetImpulse > 0.0) {
                emaBeatDensity6s = min(6.0, emaBeatDensity6s + 0.18)
            } else {
                emaBeatDensity6s *= exp(-dtSec / 6.0)
            }
            if (instantBeatRate.isNaN()) emaBeatDensity6s = 0.0

            val normalizedBeatDensity = clamp01(emaBeatDensity6s / 3.0)
            val calmness = clamp01(1.0 - (emaEnergy6s * 0.65 + normalizedBeatDensity * 0.35))

            // Throttle emissions to ~30 FPS (~33ms)
            if (nowMs - lastEmitMs < 33L) return
            lastEmitMs = nowMs

            if (emitPending.compareAndSet(false, true)) {
                snapBass = normBass
                snapMid = normMid
                snapEnergy = normEnergy
                snapBeat = clamp01(currentBeatSpike)
                snapCalmness = calmness
                snapTs = nowMs
                // Caller triggers dispatchPendingFrame() on mainLooper
                dispatchRunnable?.run()
            }
        } catch (_: Throwable) {
            // Strictly non-blocking & never crash playback thread
        }
    }

    @Volatile
    var dispatchRunnable: Runnable? = null

    private fun clamp01(v: Double): Double = when {
        v.isNaN() || v <= 0.0 -> 0.0
        v >= 1.0 -> 1.0
        else -> v
    }
}
