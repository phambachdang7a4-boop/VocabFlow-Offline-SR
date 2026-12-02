const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { readFileSync, statSync } = require("node:fs");
const { join } = require("node:path");

const appRoot = join(__dirname, "..");
const read = (path) => readFileSync(join(appRoot, path), "utf8");
const sha256 = (path) =>
  createHash("sha256").update(readFileSync(join(appRoot, path))).digest("hex");
const usDir = "assets/offline/sherpa-tts-kristin";
const ukDir = "assets/offline/sherpa-tts-en-gb-male";
const usManifest = JSON.parse(read(`${usDir}/manifest.json`));
const ukManifest = JSON.parse(read(`${ukDir}/manifest.json`));
const ukLexicon = join(appRoot, ukDir, "lexicon-en-gb.txt");
const ukLexiconRows = readFileSync(ukLexicon, "utf8").trimEnd().split("\n");
const ukTokenRows = read(`${ukDir}/tokens.txt`).split(/\r?\n/);
const ukTokens = new Set(
  ukTokenRows
    .map((line) => line.match(/^(.*?)\s+\d+$/)?.[1])
    .filter((token) => token),
);

for (const [directory, manifest] of [
  [usDir, usManifest],
  [ukDir, ukManifest],
]) {
  for (const [filename, expectedHash] of Object.entries(manifest.files)) {
    assert.equal(
      sha256(`${directory}/${filename}`),
      expectedHash,
      `${filename} must match its voice manifest`,
    );
  }
}

assert.equal(ukManifest.files["lexicon-en-gb.txt"], ukManifest.lexicon.sha256);
assert.ok(ukManifest.lexicon.termCount >= 100_000);
assert.ok(ukManifest.lexicon.pronunciationCount >= ukManifest.lexicon.termCount);
assert.ok(ukLexiconRows.length >= 100_000);
for (const [index, line] of ukLexiconRows.entries()) {
  const [term, phones] = line.split(" || ");
  assert.ok(term && phones, `UK lexicon row ${index + 1} must be valid`);
  for (const phone of phones.split(" ")) {
    assert.ok(ukTokens.has(phone), `Unknown UK phoneme token: ${phone}`);
  }
}
assert.ok(ukLexiconRows.some((line) => line.startsWith("bow || ")));
assert.ok(ukLexiconRows.some((line) => line.startsWith("dictionary || ")));

const gradlePlugin = read("plugins/with-android-neural-voices.js");
assert.match(gradlePlugin, /prepareNeuralVoiceAssets/);
assert.match(gradlePlugin, /models\/vits-piper-en-us-kristin/);
assert.match(gradlePlugin, /models\/vits-piper-en-gb-northern-male/);
assert.match(gradlePlugin, /dependsOn\("prepareNeuralVoiceAssets"\)/);
assert.match(gradlePlugin, /noCompress \+= \["onnx"\]/);
assert.match(gradlePlugin, /abiFilters "armeabi-v7a", "arm64-v8a"/);
assert.match(gradlePlugin, /sherpaOnnxDisableFfmpeg/);
assert.match(gradlePlugin, /sherpaOnnxDisableLibarchive/);

const packageJson = JSON.parse(read("package.json"));
assert.equal(packageJson.dependencies["react-native-sherpa-onnx"], "0.4.4");
assert.ok(packageJson.dependencies["@dr.pogodin/react-native-fs"]);

const neuralTts = read("domain/neural-tts.ts");
assert.match(neuralTts, /await import\("react-native-sherpa-onnx\/tts"\)/);
assert.match(neuralTts, /generateSpeech\(text\.trim\(\), \{ speed \}\)/);
assert.match(neuralTts, /provider: "cpu"/);
assert.match(neuralTts, /createWav\(/);
assert.match(neuralTts, /Platform\.OS !== "android"/);
assert.match(neuralTts, /updateInterval: 250/);

const appJson = JSON.parse(read("app.json"));
assert.match(
  appJson.expo.version,
  /^\d+\.\d+(?:\.\d+)?$/,
  "The app version must use a numeric release format.",
);
assert.ok(
  Number.isSafeInteger(appJson.expo.android.versionCode) &&
    appJson.expo.android.versionCode > 0,
  "Android must have a valid positive version code.",
);
const neuralVoicePlugin = appJson.expo.plugins.find(
  (plugin) =>
    Array.isArray(plugin) &&
    plugin[0] === "./plugins/with-android-neural-voices",
);
assert.ok(neuralVoicePlugin, "The neural voice config plugin must be enabled.");
assert.equal(
  neuralVoicePlugin[1]?.bundleModels,
  true,
  "Both neural voice models must be explicitly bundled in the APK.",
);
const speech = read("domain/speech.ts");
const androidSpeech = speech.slice(
  speech.indexOf('if (Platform.OS === "android")'),
);
assert.ok(
  androidSpeech.indexOf("speakNeuralWord(") <
    androidSpeech.indexOf("playOfflineDictionaryAudio("),
);
assert.match(speech, /không dùng Android TTS làm dự phòng/);
const settings = read("app/settings.tsx");
assert.match(settings, /speech-voice-\$\{option\.id\}/);
assert.match(settings, /Nữ · Mỹ/);
assert.match(settings, /Nam · Anh/);
const dictionaryTest = read("app/dictionary-test.tsx");
assert.match(dictionaryTest, /speech\.speakText/);
assert.doesNotMatch(dictionaryTest, /Speech\.speak|expo-speech/);

const voiceBytes =
  statSync(join(appRoot, `${usDir}/en_US-kristin-medium.onnx`)).size +
  statSync(join(appRoot, `${usDir}/lexicon-en-us.txt`)).size +
  statSync(join(appRoot, `${ukDir}/en_GB-northern_english_male-medium.onnx`)).size +
  statSync(ukLexicon).size;
console.log(
  `Neural voice assets verified: ${ukLexiconRows.length.toLocaleString()} UK lexicon entries; ${(voiceBytes / 1024 / 1024).toFixed(1)} MiB of models and lexicons are bundled for Android.`,
);
