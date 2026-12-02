const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

const root = join(__dirname, "..");
const read = (path) => readFileSync(join(root, path), "utf8");
const app = JSON.parse(read("app.json")).expo;
const pkg = JSON.parse(read("package.json"));
const neuralTts = read("domain/neural-tts.ts");
const speech = read("domain/speech.ts");

assert.equal(pkg.dependencies["react-native-sherpa-onnx"], undefined);
assert.ok(!app.plugins.includes("./plugins/with-android-neural-voices"));
assert.ok(app.autolinking.exclude.includes("react-native-sherpa-onnx"));
assert.doesNotMatch(neuralTts, /react-native-sherpa-onnx/);
assert.match(neuralTts, /Neural TTS is disabled in this diagnostic APK/);
assert.match(speech, /không dùng Android TTS làm dự phòng/);
assert.equal(app.version, "1.15");
assert.equal(app.android.versionCode, 23);

console.log("Diagnostic build excludes Sherpa native TTS and keeps Android TTS fallback disabled.");
