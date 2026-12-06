import { Alert, Linking, Platform } from "react-native";
import {
  playOfflineDictionaryAudio,
  stopOfflineAudioPlayback,
} from "@/data/offline-audio";
import {
  speakNeuralWord,
  stopNeuralSpeech,
  type NeuralVoice,
} from "@/domain/neural-tts";

let activeRequest = 0;

async function stopSystemSpeech(): Promise<void> {
  // Android pronunciation always uses Sherpa; expo-speech.stop() initializes
  // Android's TextToSpeech service and can fail before Sherpa starts.
  if (Platform.OS === "android") return;
  const Speech = await import("expo-speech");
  try {
    await Speech.stop();
  } catch {
    // Stop failures must not block the selected speech engine.
  }
}

async function openVoiceSettings() {
  try {
    if (Platform.OS === "android") {
      await Linking.sendIntent("com.android.settings.TTS_SETTINGS");
      return;
    }
    await Linking.openSettings();
  } catch {
    try {
      await Linking.openSettings();
    } catch {
      Alert.alert(
        "Chưa mở được cài đặt",
        "Bạn hãy mở phần cài đặt giọng nói của điện thoại thủ công.",
      );
    }
  }
}

function showSpeechError() {
  Alert.alert(
    "Không đọc được từ",
    "Điện thoại chưa có giọng tiếng Anh hoặc bộ đọc gặp lỗi.",
    [
      { text: "Để sau", style: "cancel" },
      {
        text: "Cài đặt giọng nói",
        onPress: () => {
          void openVoiceSettings();
        },
      },
    ],
  );
}

function showOfflineAudioError(detail?: string) {
  const diagnostic = detail?.trim();
  Alert.alert(
    "Không phát được âm thanh ngoại tuyến",
    [
      "Giọng neural không phát được từ này. App không dùng Android TTS làm dự phòng.",
      diagnostic ? `Chi tiết: ${diagnostic.slice(0, 300)}` : null,
    ]
      .filter(Boolean)
      .join("\n\n"),
  );
}

export type SpeechTextCallbacks = {
  onDone?: () => void;
  onError?: (message?: string) => void;
};

export async function stopSpeaking(): Promise<void> {
  activeRequest += 1;
  stopOfflineAudioPlayback();
  stopNeuralSpeech();
  await stopSystemSpeech();
}

export async function speakText(
  text: string,
  voice: NeuralVoice = "us",
  slowRead = false,
  callbacks: SpeechTextCallbacks = {},
): Promise<void> {
  const normalizedText = text.trim();
  if (!normalizedText) {
    callbacks.onError?.();
    return;
  }
  const request = ++activeRequest;

  try {
    stopOfflineAudioPlayback();
    stopNeuralSpeech();
    await stopSystemSpeech();
    if (request !== activeRequest) return;

    if (Platform.OS === "android") {
      let neuralStarted = false;
      let immediateError: string | undefined;
      neuralStarted = await speakNeuralWord(
        normalizedText,
        voice,
        slowRead ? 0.75 : 1,
        (message) => {
          if (request !== activeRequest) return;
          if (neuralStarted) callbacks.onError?.(message);
          else immediateError = message;
        },
        () => {
          if (request === activeRequest) callbacks.onDone?.();
        },
      );
      if (!neuralStarted && request === activeRequest) {
        callbacks.onError?.(immediateError);
      }
      return;
    }

    const Speech = await import("expo-speech");
    const voices = await Speech.getAvailableVoicesAsync();
    if (request !== activeRequest) return;
    const language = voice === "uk" ? "en-GB" : "en-US";
    if (
      !voices.some((available) =>
        available.language.toLowerCase().startsWith("en"),
      )
    ) {
      callbacks.onError?.();
      return;
    }

    Speech.speak(normalizedText, {
      language,
      rate: slowRead ? 0.75 : 0.9,
      onDone: () => {
        if (request === activeRequest) callbacks.onDone?.();
      },
      onStopped: () => {
        if (request === activeRequest) callbacks.onDone?.();
      },
      onError: () => {
        if (request === activeRequest) callbacks.onError?.();
      },
    });
  } catch {
    if (request === activeRequest) callbacks.onError?.();
  }
}

export async function speakWord(
  word: string,
  slowRead = false,
  dictionaryEntryId?: number | null,
  voice: NeuralVoice = "us",
): Promise<void> {
  const text = word.trim();
  if (!text) return;
  const request = ++activeRequest;

  try {
    stopOfflineAudioPlayback();
    stopNeuralSpeech();
    await stopSystemSpeech();
    if (request !== activeRequest) return;

    if (Platform.OS === "android") {
      let neuralStarted = false;
      let immediateError: string | undefined;
      const played = await speakNeuralWord(
        text,
        voice,
        slowRead ? 0.75 : 1,
        (message) => {
          if (request !== activeRequest) return;
          if (neuralStarted) showOfflineAudioError(message);
          else immediateError = message;
        },
      );
      neuralStarted = played;
      if (request !== activeRequest || played) return;

      if (
        !slowRead &&
        dictionaryEntryId != null &&
        (await playOfflineDictionaryAudio(dictionaryEntryId, () => {
          if (request === activeRequest) showOfflineAudioError();
        }))
      ) {
        return;
      }
      if (request !== activeRequest) return;
      showOfflineAudioError(immediateError);
      return;
    }

    if (
      dictionaryEntryId &&
      !slowRead &&
      (await playOfflineDictionaryAudio(dictionaryEntryId))
    ) {
      return;
    }
    if (request !== activeRequest) return;

    const Speech = await import("expo-speech");
    const voices = await Speech.getAvailableVoicesAsync();
    if (request !== activeRequest) return;
    if (
      !voices.some((voice) => voice.language.toLowerCase().startsWith("en"))
    ) {
      showSpeechError();
      return;
    }

    Speech.speak(text, {
      language: voice === "uk" ? "en-GB" : "en-US",
      rate: slowRead ? 0.75 : 0.9,
      onError: () => {
        if (request === activeRequest) showSpeechError();
      },
    });
  } catch {
    if (request === activeRequest) showSpeechError();
  }
}
