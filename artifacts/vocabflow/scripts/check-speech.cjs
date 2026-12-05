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
let neuralAudioResult = false;
let neuralAudioErrorCallback = null;
let neuralAudioDoneCallback = null;
const neuralCalls = [];
let voices = [{ language: "en-US", identifier: "english", name: "English" }];
let systemSpeechPropertyReads = 0;
const speechModule = new Proxy({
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
}, {
  get(target, key, receiver) {
    systemSpeechPropertyReads += 1;
    return Reflect.get(target, key, receiver);
  },
});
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
  "@/domain/neural-tts": {
    speakNeuralWord: async (
      text,
      voice,
      speed,
      onPlaybackError,
      onPlaybackDone,
    ) => {
      neuralCalls.push(["speak", text, voice, speed]);
      neuralAudioErrorCallback = onPlaybackError ?? null;
      neuralAudioDoneCallback = onPlaybackDone ?? null;
      return neuralAudioResult;
    },
    stopNeuralSpeech: () => neuralCalls.push(["stop"]),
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
    voice: "us",
  });
  values.set(
    preferences.SPEECH_PREFERENCES_KEY,
    JSON.stringify({ autoRead: true, slowRead: false }),
  );
  assert.equal(
    (await preferences.readSpeechPreferences()).voice,
    "us",
    "Existing installs without a voice preference migrate to US.",
  );
  const next = { autoRead: false, slowRead: true, voice: "uk" };
  await preferences.writeSpeechPreferences(next);
  assert.deepEqual(
    await preferences.readSpeechPreferences(),
    next,
    "Preferences persist across launches",
  );
  await assert.rejects(
    preferences.writeSpeechPreferences({
      autoRead: "yes",
      slowRead: false,
      voice: "uk",
    }),
    /không hợp lệ/,
  );
  values.set(preferences.SPEECH_PREFERENCES_KEY, "{broken");
  await assert.rejects(preferences.readSpeechPreferences(), SyntaxError);
  values.clear();

  await speech.speakWord("  hello  ", false, 123, "uk");
  assert.deepEqual(neuralCalls.at(-1), ["speak", "hello", "uk", 1]);
  assert.equal(
    calls.some((call) => call[0] === "stop"),
    false,
    "Android must not initialize system TTS before starting neural playback.",
  );
  assert.equal(calls.some((call) => call[0] === "offline"), true);
  assert.equal(
    alerts.length,
    1,
    "Missing neural and offline audio are reported instead of using Android TTS",
  );
  assert.match(alerts[0][1], /không dùng Android TTS làm dự phòng/);
  assert.equal(calls.some((call) => call[0] === "voices"), false);
  assert.equal(calls.some((call) => call[0] === "speak"), false);
  assert.equal(
    systemSpeechPropertyReads,
    0,
    "Android must not load expo-speech or bind the system TTS engine.",
  );

  offlineAudioResult = true;
  await speech.speakWord("bow", false, 124, "uk");
  assert.equal(calls.at(-1)[0], "offline");
  assert.equal(
    alerts.length,
    1,
    "Successful offline playback has no error alert",
  );
  offlineAudioErrorCallback();
  assert.equal(alerts.length, 2, "Late offline playback errors are reported");
  assert.match(alerts[1][0], /âm thanh ngoại tuyến/);

  neuralAudioResult = true;
  offlineAudioResult = false;
  const offlineCallsBeforeNeural = calls.filter(
    (call) => call[0] === "offline",
  ).length;
  await speech.speakWord("dictionary", false, 126, "us");
  assert.deepEqual(neuralCalls.at(-1), ["speak", "dictionary", "us", 1]);
  assert.equal(
    calls.filter((call) => call[0] === "offline").length,
    offlineCallsBeforeNeural,
    "Neural audio is primary and does not require the optional audio pack.",
  );

  await speech.speakWord("slow", true, undefined, "uk");
  assert.deepEqual(neuralCalls.at(-1), ["speak", "slow", "uk", 0.75]);
  assert.equal(
    calls.some((call) => call[0] === "speak"),
    false,
    "Slow reading also stays on the selected neural voice on Android.",
  );
  neuralAudioErrorCallback();
  assert.equal(alerts.length, 3, "Neural playback errors are reported.");
  const errorAlert = alerts[2];
  assert.match(errorAlert[0], /âm thanh ngoại tuyến/);

  neuralAudioResult = true;
  let exampleDone = 0;
  let exampleError = 0;
  await speech.speakText("An example sentence.", "uk", false, {
    onDone: () => {
      exampleDone += 1;
    },
    onError: () => {
      exampleError += 1;
    },
  });
  assert.deepEqual(neuralCalls.at(-1), [
    "speak",
    "An example sentence.",
    "uk",
    1,
  ]);
  neuralAudioDoneCallback();
  assert.equal(exampleDone, 1);
  assert.equal(exampleError, 0);
  assert.equal(
    calls.some((call) => call[0] === "stop"),
    false,
    "Android example playback must not start the system TTS service.",
  );

  neuralAudioResult = false;
  const offlineBeforeExampleError = calls.filter(
    (call) => call[0] === "offline",
  ).length;
  await speech.speakText("Example without audio.", "us", false, {
    onError: () => {
      exampleError += 1;
    },
  });
  assert.equal(exampleError, 1);
  assert.equal(
    calls.filter((call) => call[0] === "offline").length,
    offlineBeforeExampleError,
    "Example playback reports neural errors without system-TTS fallback.",
  );
  assert.equal(calls.some((call) => call[0] === "speak"), false);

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
  const settingsButton = alerts[3][2].find(
    (button) => button.text === "Cài đặt giọng nói",
  );
  settingsButton.onPress();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(intents, ["openSettings"]);

  voices = [{ language: "en-GB", identifier: "british", name: "British English" }];
  const countBeforeBritishVoice = calls.length;
  await speech.speakWord("water", false, undefined, "uk");
  assert.ok(systemSpeechPropertyReads > 0,
    "Non-Android speech loads expo-speech only when it is needed.");
  const britishSpeechCall = calls
    .slice(countBeforeBritishVoice)
    .find((call) => call[0] === "speak");
  assert.equal(
    britishSpeechCall?.[2].language,
    "en-GB",
    "The UK pronunciation control selects a British system voice off Android.",
  );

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
  assert.match(settings, /testID=\{`speech-voice-\$\{option\.id\}`\}/);
  const review = source("app/(tabs)/review.tsx");
  const reviewCard = source("components/ReviewCard.tsx");
  const dictionary = source("components/DictionaryEntryView.tsx");
  const dictionaryTest = source("app/dictionary-test.tsx");
  assert.match(reviewCard, /testID="review-speak-word"/);
  assert.doesNotMatch(dictionary, /testID="dictionary-speak-word"/,
    "Dictionary entries expose only the two selected neural voices.");
  assert.match(dictionary, /entry-pronunciation-play-\$\{accent\}/);
  assert.match(dictionary, /width: 44,\s+height: 44/,
    "Both regional voice buttons have a reliable mobile touch target.");
  assert.match(dictionaryTest, /speech\.speakText/);
  assert.doesNotMatch(dictionaryTest, /Speech\.speak|expo-speech/);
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
    "Speech checks passed: Android uses the selected neural voice for words and examples, supports slow playback, and never falls back to Android TTS.",
  );
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
