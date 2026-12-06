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

type VoiceManifest = { files: Record<string, string> };
const usVoiceManifest = require(
  "../assets/offline/sherpa-tts-kristin/manifest.json",
) as VoiceManifest;
const ukVoiceManifest = require(
  "../assets/offline/sherpa-tts-en-gb-male/manifest.json",
) as VoiceManifest;

let engine: TtsEngine | null = null;
let engineVoice: NeuralVoice | null = null;
let engineQueue: Promise<void> = Promise.resolve();
let playbackGeneration = 0;
let activePlayer: AudioPlayer | null = null;
let activeAudioFile: File | null = null;
let activePlayerSubscription: { remove: () => void } | null = null;

const MODEL_ASSET_VALIDATION: Record<
  NeuralVoice,
  {
    files: Record<string, string>;
  }
> = {
  us: {
    files: {
      "model.onnx": usVoiceManifest.files["en_US-kristin-medium.onnx"],
      "tokens.txt": usVoiceManifest.files["tokens.txt"],
      "lexicon.txt": usVoiceManifest.files["lexicon-en-us.txt"],
    },
  },
  uk: {
    files: {
      "model.onnx":
        ukVoiceManifest.files["en_GB-northern_english_male-medium.onnx"],
      "tokens.txt": ukVoiceManifest.files["tokens.txt"],
      "lexicon.txt": ukVoiceManifest.files["lexicon-en-gb.txt"],
    },
  },
};

const MODEL_READY_MARKER = ".vocabflow-model-ready";
const PLAYER_LOAD_TIMEOUT_MS = 15_000;

function releaseActivePlayer(): void {
  const player = activePlayer;
  const audioFile = activeAudioFile;
  const subscription = activePlayerSubscription;
  activePlayer = null;
  activeAudioFile = null;
  activePlayerSubscription = null;
  try {
    subscription?.remove();
  } catch {
    // A player may already have removed its event subscription.
  }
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

function asFileUri(path: string): string {
  if (path.startsWith("file://")) return path;
  if (path.startsWith("/")) return `file://${path}`;
  throw new Error("Sherpa trả về đường dẫn model không hợp lệ.");
}

async function validateExtractedVoiceDirectory(
  directory: Directory,
  voice: NeuralVoice,
): Promise<boolean> {
  const expected = MODEL_ASSET_VALIDATION[voice];
  const expectedMarker = JSON.stringify(expected.files);
  const marker = new File(directory, MODEL_READY_MARKER);
  if (marker.exists && (await marker.text()) === expectedMarker) {
    return true;
  }

  for (const [name, expectedFile] of Object.entries(expected.files)) {
    const file = new File(directory, name);
    if (
      !file.exists ||
      file.size === null ||
      file.size <= 0 ||
      (await file.digest("SHA-256")).toLowerCase() !== expectedFile
    ) {
      return false;
    }
  }

  if (!marker.exists) {
    marker.create({ intermediates: true, overwrite: true });
  }
  await marker.write(expectedMarker);
  return true;
}

async function resolveVerifiedVoiceDirectory(
  voice: NeuralVoice,
): Promise<void> {
  const { resolveModelPath } = await import("react-native-sherpa-onnx");
  const modelPath = { type: "asset" as const, path: VOICE_ASSET_PATH[voice] };
  let resolvedPath = await resolveModelPath(modelPath);
  let directory = new Directory(asFileUri(resolvedPath));

  if (await validateExtractedVoiceDirectory(directory, voice)) return;

  console.warn(
    `[VocabFlow][NeuralAudio] repairing incomplete extracted voice=${voice}`,
  );
  if (directory.exists) directory.delete();
  resolvedPath = await resolveModelPath(modelPath);
  directory = new Directory(asFileUri(resolvedPath));

  if (!(await validateExtractedVoiceDirectory(directory, voice))) {
    if (directory.exists) directory.delete();
    throw new Error(
      `Không thể khôi phục tệp model/lexicon của giọng ${voice.toUpperCase()} từ APK.`,
    );
  }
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
  await resolveVerifiedVoiceDirectory(voice);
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
  onPlaybackError?: (message: string) => void,
  onPlaybackDone?: () => void,
): Promise<boolean> {
  if (Platform.OS !== "android" || !text.trim()) return false;
  const request = ++playbackGeneration;
  releaseActivePlayer();

  return enqueue(async () => {
    if (request !== playbackGeneration) return false;
    let generatedFile: File | null = null;
    let errorReported = false;
    const reportError = (message: string) => {
      if (errorReported) return;
      errorReported = true;
      onPlaybackError?.(message);
    };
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
      let resolvePlayerReady: (() => void) | undefined;
      let rejectPlayerReady: ((error: Error) => void) | undefined;
      const playerReady = player.isLoaded
        ? Promise.resolve()
        : new Promise<void>((resolve, reject) => {
            resolvePlayerReady = resolve;
            rejectPlayerReady = reject;
          });
      activePlayerSubscription = player.addListener(
        "playbackStatusUpdate",
        (status) => {
          if (status.error) {
            rejectPlayerReady?.(new Error(status.error));
            rejectPlayerReady = undefined;
          } else if (status.isLoaded) {
            resolvePlayerReady?.();
            resolvePlayerReady = undefined;
          }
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
            reportError(status.error);
            releaseActivePlayer();
            return;
          }
          if (status.didJustFinish && activePlayer === player) {
            releaseActivePlayer();
            onPlaybackDone?.();
          }
        },
      );
      if (!player.isLoaded) {
        let timeout: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            playerReady,
            new Promise<never>((_, reject) => {
              timeout = setTimeout(
                () =>
                  reject(
                    new Error("Hết thời gian chờ bộ phát nạp tệp WAV."),
                  ),
                PLAYER_LOAD_TIMEOUT_MS,
              );
            }),
          ]);
        } finally {
          if (timeout) clearTimeout(timeout);
        }
      }
      if (request !== playbackGeneration) {
        releaseActivePlayer();
        return false;
      }
      player.play();
      console.info(
        `[VocabFlow][NeuralAudio] play requested loaded=${player.isLoaded} playing=${player.playing} volume=${player.volume}`,
      );
      return true;
    } catch (error) {
      const message =
        error instanceof Error ? error.message : String(error);
      console.error(
        `[VocabFlow][NeuralAudio] playback failed: ${message}`,
      );
      reportError(message);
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
