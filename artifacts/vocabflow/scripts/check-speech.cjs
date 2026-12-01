const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { loadTs } = require("./test-support.cjs");

const values = new Map();
const storage = {
  async getItem(key) {
    return values.get(key) ?? null;
  },
  async setItem(key, value) {
    values.set(key, value);
  },
};
const preferences = loadTs(join(__dirname, "../data/speech-preferences.ts"), {
  "@react-native-async-storage/async-storage": { ...storage, default: storage },
});

const calls = [];
let platformOS = "android";
let offlineAudioResult = false;
let offlineAudioErrorCallback = null;
let voices = [{ language: "en-US", identifier: "english", name: "English" }];
const speechModule = {
  async stop() {
    calls.push(["stop"]);
  },
  async getAvailableVoicesAsync() {
    calls.push(["voices"]);
    return voices;
  },
  speak(text, options) {
    calls.push(["speak", text, options]);
  },
};
const alerts = [];
const intents = [];
const speech = loadTs(join(__dirname, "../domain/speech.ts"), {
  "expo-speech": speechModule,
  "@/data/offline-audio": {
    playOfflineDictionaryAudio: async (entryId, onPlaybackError) => {
      calls.push(["offline", entryId]);
      offlineAudioErrorCallback = onPlaybackError ?? null;
      return offlineAudioResult;
    },
    stopOfflineAudioPlayback: () => {},
  },
  "react-native": {
    Alert: { alert: (...args) => alerts.push(args) },
    Linking: {
      async sendIntent(action) {
        intents.push(action);
      },
      async openSettings() {
        intents.push("openSettings");
      },
    },
    Platform: { get OS() { return platformOS; } },
  },
});

const source = (file) => readFileSync(join(__dirname, "..", file), "utf8");

(async () => {
  assert.deepEqual(await preferences.readSpeechPreferences(), {
    autoRead: true,
    slowRead: false,
  });
  const next = { autoRead: false, slowRead: true };
  await preferences.writeSpeechPreferences(next);
  assert.deepEqual(
    await preferences.readSpeechPreferences(),
    next,
    "Preferences persist across launches",
  );
  await assert.rejects(
    preferences.writeSpeechPreferences({ autoRead: "yes", slowRead: false }),
    /không hợp lệ/,
  );
  values.set(preferences.SPEECH_PREFERENCES_KEY, "{broken");
  await assert.rejects(preferences.readSpeechPreferences(), SyntaxError);
  values.clear();

  await speech.speakWord("  hello  ", false, 123);
  assert.deepEqual(
    calls.slice(0, 2).map((call) => call[0]),
    ["stop", "offline"],
  );
  assert.equal(
    alerts.length,
    1,
    "Missing offline audio is reported instead of falling back to Android TTS",
  );
  assert.match(alerts[0][0], /audio offline/);
  assert.equal(calls.some((call) => call[0] === "speak"), false);

  offlineAudioResult = true;
  await speech.speakWord("bow", false, 124);
  assert.equal(calls.at(-1)[0], "offline");
  assert.equal(
    alerts.length,
    1,
    "Successful offline playback has no error alert",
  );
  offlineAudioErrorCallback();
  assert.equal(alerts.length, 2, "Late offline playback errors are reported");
  assert.match(alerts[1][0], /audio offline/);

  offlineAudioResult = false;
  await speech.speakWord("slow", true);
  assert.equal(calls.at(-1)[0], "speak");
  assert.equal(calls.at(-1)[1], "slow");
  assert.equal(calls.at(-1)[2].rate, 0.75);
  assert.equal(calls.at(-1)[2].language, "en-US");
  calls.at(-1)[2].onError(new Error("engine error"));
  assert.equal(alerts.length, 3, "Explicit slow-read TTS errors are reported");
  const errorAlert = alerts[2];
  assert.match(errorAlert[0], /Không đọc được từ/);
  const settingsButton = errorAlert[2].find(
    (button) => button.text === "Cài đặt giọng nói",
  );
  settingsButton.onPress();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(intents, ["com.android.settings.TTS_SETTINGS"]);

  voices = [
    { language: "vi-VN", identifier: "vietnamese", name: "Vietnamese" },
  ];
  platformOS = "ios";
  const countBeforeMissingVoice = calls.length;
  await speech.speakWord("word", false, 125);
  assert.equal(
    calls.length,
    countBeforeMissingVoice + 3,
    "Missing English voice does not enqueue speech",
  );
  assert.equal(alerts.length, 4);
  assert.match(alerts[3][1], /giọng tiếng Anh/);

  await speech.stopSpeaking();
  assert.equal(
    calls.at(-1)[0],
    "stop",
    "Leaving a screen stops any active utterance",
  );

  const settings = source("app/settings.tsx");
  assert.match(settings, /Tự phát âm khi hiện từ mới/);
  assert.match(settings, /Đọc chậm/);
  assert.match(settings, /testID="speech-auto-read"/);
  assert.match(settings, /testID="speech-slow-read"/);
  const review = source("app/(tabs)/review.tsx");
  const reviewCard = source("components/ReviewCard.tsx");
  const dictionary = source("components/DictionaryEntryView.tsx");
  assert.match(reviewCard, /testID="review-speak-word"/);
  assert.match(dictionary, /testID="dictionary-speak-word"/);
  for (const screen of [review, dictionary]) {
    assert.match(
      screen,
      /stopSpeaking\(\)/,
      "Screen cleanup stops speech on navigation",
    );
  }
  assert.match(review, /speech\.autoRead/);
  assert.match(dictionary, /speech\.autoRead/);
  console.log(
    "Speech checks passed: Android avoids TTS fallback, reports offline playback errors, and keeps explicit slow-read TTS.",
  );
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
