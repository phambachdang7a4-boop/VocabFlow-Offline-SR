const assert = require("node:assert/strict");
const { createReadStream, readFileSync, statSync } = require("node:fs");
const { createHash } = require("node:crypto");
const { join } = require("node:path");

const moduleRoot = join(
  __dirname,
  "../modules/vocabflow-native-speech",
);
const androidRoot = join(moduleRoot, "android");
const assetsRoot = join(
  androidRoot,
  "src/main/assets/tts/ljspeech",
);
const manifest = JSON.parse(
  readFileSync(join(assetsRoot, "manifest.json"), "utf8"),
);

function sha256(file) {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(file);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

async function main() {
  assert.equal(manifest.formatVersion, 1);
  assert.equal(manifest.runtime.name, "sherpa-onnx");
  assert.deepEqual(manifest.runtime.includedAbis, [
    "arm64-v8a",
    "armeabi-v7a",
  ]);
  assert.equal(manifest.voice.language, "en-US");
  assert.equal(manifest.voice.speaker, "female");
  assert.equal(manifest.voice.license, "Public domain");

  for (const [filename, expectedHash] of Object.entries(
    manifest.voice.files,
  )) {
    const file = join(assetsRoot, filename);
    assert.ok(statSync(file).size > 0, `${filename} must be bundled`);
    assert.equal(await sha256(file), expectedHash, `${filename} checksum`);
  }

  const aar = join(androidRoot, "libs/sherpa-onnx-arm-only.aar");
  assert.equal(await sha256(aar), manifest.runtime.armOnlyAarSha256);

  const lexicon = readFileSync(
    join(assetsRoot, "lexicon-en-us.txt"),
    "utf8",
  );
  assert.match(lexicon, /^bow \|\| bˈ a ʊ$/m);
  assert.doesNotMatch(lexicon, /^bow \|\| bˈ o ʊ$/m);

  const moduleConfig = JSON.parse(
    readFileSync(join(moduleRoot, "expo-module.config.json"), "utf8"),
  );
  assert.deepEqual(moduleConfig.platforms, ["android"]);
  assert.deepEqual(moduleConfig.android.modules, [
    "com.vocabflow.speech.VocabFlowNativeSpeechModule",
  ]);

  const kotlin = readFileSync(
    join(
      androidRoot,
      "src/main/java/com/vocabflow/speech/VocabFlowNativeSpeechModule.kt",
    ),
    "utf8",
  );
  assert.match(kotlin, /getOrCreateSpeechEngine/);
  assert.match(kotlin, /numThreads = 2/);
  assert.match(kotlin, /AudioTrack/);
  assert.match(kotlin, /requestSequence/);
  assert.match(kotlin, /OnDestroy/);
  assert.doesNotMatch(kotlin, /WebView/);

  console.log(
    "Native speech checks passed: bundled model hashes, ARM runtime, lazy engine, cancellation, and bow /baʊ/.",
  );
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
