import {
  createAudioPlayer,
  setAudioModeAsync,
  type AudioPlayer,
} from "expo-audio";
import { Directory, File, Paths } from "expo-file-system";
import { Platform } from "react-native";
import type { TtsEngine } from "react-native-sherpa-onnx/tts";

export type NeuralVoice = "us" | "uk";

const VOICE_ASSET_PATH: Record<NeuralVoice, string> = {
  us: "models/vits-piper-en-us-kristin",
  uk: "models/vits-piper-en-gb-northern-male",
};

let engine: TtsEngine | null = null;
let engineVoice: NeuralVoice | null = null;
let engineQueue: Promise<void> = Promise.resolve();
let playbackGeneration = 0;
let activePlayer: AudioPlayer | null = null;
let activeAudioFile: File | null = null;

function releaseActivePlayer(): void {
  const player = activePlayer;
  const audioFile = activeAudioFile;
  activePlayer = null;
  activeAudioFile = null;
  if (player) {
    try {
      player.pause();
      player.remove();
    } catch {
      // The player may already have finished during navigation.
    }
  }
  if (audioFile?.exists) audioFile.delete();
}

function enqueue<T>(work: () => Promise<T>): Promise<T> {
  const task = engineQueue.then(work, work);
  engineQueue = task.then(
    () => undefined,
    () => undefined,
  );
  return task;
}

async function loadEngine(voice: NeuralVoice): Promise<TtsEngine> {
  if (engine && engineVoice === voice) return engine;

  if (engine) {
    await engine.destroy();
    engine = null;
    engineVoice = null;
  }

  // Keep the native module out of web runtime evaluation. The APK contains it;
  // browser preview never attempts to load an Android TurboModule.
  console.info(`[VocabFlow][NeuralAudio] initializing voice=${voice}`);
  const { createTTS } = await import("react-native-sherpa-onnx/tts");
  const loaded = await createTTS({
    modelPath: { type: "asset", path: VOICE_ASSET_PATH[voice] },
    modelType: "vits",
    provider: "cpu",
    numThreads: 2,
  });
  engine = loaded;
  engineVoice = voice;
  console.info(`[VocabFlow][NeuralAudio] initialized voice=${voice}`);
  return loaded;
}

function createWav(samples: number[], sampleRate: number): Uint8Array {
  if (!Number.isFinite(sampleRate) || sampleRate <= 0 || samples.length === 0) {
    throw new Error("Mô hình neural không trả dữ liệu âm thanh hợp lệ.");
  }

  const bytesPerSample = 2;
  const dataBytes = samples.length * bytesPerSample;
  const wav = new Uint8Array(44 + dataBytes);
  const view = new DataView(wav.buffer);
  const writeAscii = (offset: number, value: string) => {
    for (let index = 0; index < value.length; index += 1) {
      view.setUint8(offset + index, value.charCodeAt(index));
    }
  };

  writeAscii(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(8, "WAVE");
  writeAscii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * bytesPerSample, true);
  view.setUint16(32, bytesPerSample, true);
  view.setUint16(34, 16, true);
  writeAscii(36, "data");
  view.setUint32(40, dataBytes, true);

  for (let index = 0; index < samples.length; index += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[index]));
    const pcm = Math.round(clamped < 0 ? clamped * 32768 : clamped * 32767);
    view.setInt16(44 + index * bytesPerSample, pcm, true);
  }
  return wav;
}

function inspectAudioSamples(samples: number[]) {
  let peak = 0;
  let nonZeroSamples = 0;
  for (const sample of samples) {
    if (!Number.isFinite(sample)) {
      throw new Error("Mô hình neural trả mẫu âm thanh không hợp lệ.");
    }
    const magnitude = Math.abs(sample);
    peak = Math.max(peak, magnitude);
    if (magnitude > 0) nonZeroSamples += 1;
  }
  if (peak === 0) {
    throw new Error("Mô hình neural chỉ trả về mẫu âm thanh im lặng.");
  }
  return { peak, nonZeroSamples };
}

export function stopNeuralSpeech(): void {
  playbackGeneration += 1;
  releaseActivePlayer();
}

export async function speakNeuralWord(
  text: string,
  voice: NeuralVoice,
  speed: number,
  onPlaybackError?: () => void,
  onPlaybackDone?: () => void,
): Promise<boolean> {
  if (Platform.OS !== "android" || !text.trim()) return false;
  const request = ++playbackGeneration;
  releaseActivePlayer();

  return enqueue(async () => {
    if (request !== playbackGeneration) return false;
    let generatedFile: File | null = null;
    try {
      const tts = await loadEngine(voice);
      if (request !== playbackGeneration) return false;

      const generated = await tts.generateSpeech(text.trim(), { speed });
      if (request !== playbackGeneration) return false;
      const sampleStats = inspectAudioSamples(generated.samples);
      console.info(
        `[VocabFlow][NeuralAudio] generated samples=${generated.samples.length} sampleRate=${generated.sampleRate} peak=${sampleStats.peak.toFixed(5)} nonZero=${sampleStats.nonZeroSamples}`,
      );

      const directory = new Directory(Paths.cache, "vocabflow-neural-tts");
      if (!directory.exists) {
        directory.create({ intermediates: true, idempotent: true });
      }
      const audioFile = new File(directory, `speech-${request}.wav`);
      generatedFile = audioFile;
      if (audioFile.exists) audioFile.delete();
      audioFile.create({ intermediates: true, overwrite: true });
      await audioFile.write(createWav(generated.samples, generated.sampleRate));

      if (request !== playbackGeneration) {
        audioFile.delete();
        return false;
      }

      await setAudioModeAsync({
        playsInSilentMode: true,
        interruptionMode: "doNotMix",
        shouldPlayInBackground: false,
        shouldRouteThroughEarpiece: false,
      });
      const player = createAudioPlayer(
        { uri: audioFile.uri },
        { updateInterval: 250 },
      );
      player.volume = 1;
      activePlayer = player;
      activeAudioFile = audioFile;
      let loggedReadyState = false;
      player.addListener("playbackStatusUpdate", (status) => {
        if (!loggedReadyState && (status.isLoaded || status.error)) {
          loggedReadyState = true;
          console.info(
            `[VocabFlow][NeuralAudio] player status loaded=${status.isLoaded} playing=${status.playing} muted=${status.mute} error=${status.error ?? "none"}`,
          );
        }
        if (status.error && activePlayer === player) {
          console.error(
            `[VocabFlow][NeuralAudio] player error: ${status.error}`,
          );
          releaseActivePlayer();
          onPlaybackError?.();
          return;
        }
        if (status.didJustFinish && activePlayer === player) {
          releaseActivePlayer();
          onPlaybackDone?.();
        }
      });
      player.play();
      console.info(
        `[VocabFlow][NeuralAudio] play requested loaded=${player.isLoaded} playing=${player.playing} volume=${player.volume}`,
      );
      return true;
    } catch (error) {
      console.error(
        `[VocabFlow][NeuralAudio] playback failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      if (generatedFile?.exists && activeAudioFile !== generatedFile) {
        generatedFile.delete();
      }
      if (activePlayer && activeAudioFile === generatedFile) {
        releaseActivePlayer();
      }
      return false;
    }
  });
}
