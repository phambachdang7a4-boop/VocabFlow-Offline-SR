package com.vocabflow.speech

import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioTrack
import com.k2fsa.sherpa.onnx.GenerationConfig
import com.k2fsa.sherpa.onnx.OfflineTts
import com.k2fsa.sherpa.onnx.getOfflineTtsConfig
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicLong
import kotlin.math.max

class VocabFlowNativeSpeechModule : Module() {
  private val executor = Executors.newSingleThreadExecutor()
  private val requestSequence = AtomicLong(0)

  @Volatile
  private var speechEngine: OfflineTts? = null

  @Volatile
  private var activeTrack: AudioTrack? = null

  override fun definition() = ModuleDefinition {
    Name("VocabFlowNativeSpeech")

    AsyncFunction("speak") { text: String, speed: Double, promise: Promise ->
      val normalizedText = text.trim()
      if (normalizedText.isEmpty()) {
        promise.resolve(false)
        return@AsyncFunction
      }

      val requestId = requestSequence.incrementAndGet()
      executor.execute {
        var track: AudioTrack? = null
        try {
          val engine = getOrCreateSpeechEngine()
          if (requestId != requestSequence.get()) {
            promise.resolve(false)
            return@execute
          }

          val sampleRate = engine.sampleRate()
          val minimumBufferSize = AudioTrack.getMinBufferSize(
            sampleRate,
            AudioFormat.CHANNEL_OUT_MONO,
            AudioFormat.ENCODING_PCM_FLOAT,
          )
          if (minimumBufferSize <= 0) {
            throw IllegalStateException("Android không hỗ trợ định dạng âm thanh TTS.")
          }

          val attributes = AudioAttributes.Builder()
            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
            .setUsage(AudioAttributes.USAGE_MEDIA)
            .build()
          val format = AudioFormat.Builder()
            .setEncoding(AudioFormat.ENCODING_PCM_FLOAT)
            .setSampleRate(sampleRate)
            .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
            .build()

          val audioTrack = AudioTrack(
            attributes,
            format,
            max(minimumBufferSize, sampleRate * 2 * Float.SIZE_BYTES),
            AudioTrack.MODE_STREAM,
            AudioManager.AUDIO_SESSION_ID_GENERATE,
          )
          track = audioTrack
          if (audioTrack.state != AudioTrack.STATE_INITIALIZED) {
            throw IllegalStateException("Không khởi tạo được trình phát âm thanh.")
          }

          activeTrack = audioTrack
          if (requestId != requestSequence.get()) {
            promise.resolve(false)
            return@execute
          }
          audioTrack.play()

          val audio = engine.generateWithConfigAndCallback(
            text = normalizedText,
            config = GenerationConfig(
              sid = 0,
              speed = speed.toFloat().coerceIn(0.5f, 1.25f),
            ),
            callback = { samples ->
              writeSamples(audioTrack, samples, requestId)
            },
          )

          promise.resolve(
            requestId == requestSequence.get() && audio.samples.isNotEmpty(),
          )
        } catch (error: Throwable) {
          if (requestId == requestSequence.get()) {
            promise.reject(
              "NATIVE_TTS_FAILED",
              error.message ?: "Không tạo được giọng đọc ngoại tuyến.",
              error,
            )
          } else {
            promise.resolve(false)
          }
        } finally {
          if (activeTrack === track) {
            activeTrack = null
          }
          try {
            track?.release()
          } catch (_: Exception) {
            // Release is best effort after cancellation or device audio errors.
          }
        }
      }
    }

    AsyncFunction("stop") {
      cancelCurrentSpeech()
    }

    OnDestroy {
      cancelCurrentSpeech()
      try {
        executor.execute {
          speechEngine?.release()
          speechEngine = null
        }
        executor.shutdown()
      } catch (_: Exception) {
        speechEngine?.release()
        speechEngine = null
      }
    }
  }

  private fun getOrCreateSpeechEngine(): OfflineTts {
    speechEngine?.let { return it }
    synchronized(this) {
      speechEngine?.let { return it }
      val context = requireNotNull(appContext.reactContext) {
        "Không truy cập được dữ liệu giọng đọc trong APK."
      }
      return OfflineTts(
        assetManager = context.assets,
        config = getOfflineTtsConfig(
          modelDir = "tts/ljspeech",
          modelName = "en_US-ljspeech-medium.onnx",
          lexicon = "lexicon-en-us.txt",
          numThreads = 2,
        ),
      ).also { speechEngine = it }
    }
  }

  private fun writeSamples(
    track: AudioTrack,
    samples: FloatArray,
    requestId: Long,
  ): Int {
    var offset = 0
    while (offset < samples.size && requestId == requestSequence.get()) {
      val written = track.write(
        samples,
        offset,
        samples.size - offset,
        AudioTrack.WRITE_BLOCKING,
      )
      if (written <= 0) {
        return 0
      }
      offset += written
    }
    return if (requestId == requestSequence.get()) 1 else 0
  }

  private fun cancelCurrentSpeech() {
    requestSequence.incrementAndGet()
    val track = activeTrack ?: return
    try {
      if (track.state == AudioTrack.STATE_INITIALIZED) {
        if (track.playState == AudioTrack.PLAYSTATE_PLAYING) {
          track.pause()
        }
        track.flush()
        track.stop()
      }
    } catch (_: IllegalStateException) {
      // The request may finish between cancellation and stopping the track.
    }
  }
}
