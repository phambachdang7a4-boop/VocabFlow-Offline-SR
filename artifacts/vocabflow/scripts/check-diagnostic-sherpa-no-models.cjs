const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

const root = join(__dirname, "..");
const read = (path) => readFileSync(join(root, path), "utf8");
const app = JSON.parse(read("app.json")).expo;
const pkg = JSON.parse(read("package.json"));
const neuralTts = read("domain/neural-tts.ts");
const speech = read("domain/speech.ts");
const neuralPlugin = app.plugins.find(
  (plugin) =>
    Array.isArray(plugin) &&
    plugin[0] === "./plugins/with-android-neural-voices",
);

assert.equal(pkg.dependencies["react-native-sherpa-onnx"], "0.4.4");
assert.equal(neuralPlugin?.[1]?.bundleModels, false);
assert.ok(!app.autolinking?.exclude?.includes("react-native-sherpa-onnx"));
assert.match(neuralTts, /await import\("react-native-sherpa-onnx\/tts"\)/);
assert.match(read("plugins/with-android-neural-voices.js"), /if \(!bundleModels\) return config/);
assert.match(speech, /không dùng Android TTS làm dự phòng/);
assert.equal(app.version, "1.16");
assert.equal(app.android.versionCode, 24);

console.log("Diagnostic build keeps Sherpa native code, skips model copying, and keeps Android TTS fallback disabled.");
