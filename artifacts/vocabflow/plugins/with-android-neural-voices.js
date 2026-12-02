const {
  withAppBuildGradle,
  withGradleProperties,
} = require("expo/config-plugins");

const GRADLE_MARKER = "// VocabFlow: bundled offline neural voices";
const GRADLE_SNIPPET = `
${GRADLE_MARKER}
def generatedNeuralVoiceAssets = new File(buildDir, "generated/neuralVoiceAssets")
tasks.register("prepareNeuralVoiceAssets", Copy) {
    doFirst {
        [
            "assets/offline/sherpa-tts-kristin/en_US-kristin-medium.onnx",
            "assets/offline/sherpa-tts-kristin/tokens.txt",
            "assets/offline/sherpa-tts-kristin/lexicon-en-us.txt",
            "assets/offline/sherpa-tts-en-gb-male/en_GB-northern_english_male-medium.onnx",
            "assets/offline/sherpa-tts-en-gb-male/tokens.txt",
            "assets/offline/sherpa-tts-en-gb-male/lexicon-en-gb.txt",
            "assets/offline/sherpa-tts-kristin/manifest.json",
            "assets/offline/sherpa-tts-en-gb-male/manifest.json",
            "assets/offline/dictionary-source-manifest.json",
        ].each { relativePath ->
            def sourceFile = new File(projectRoot, relativePath)
            if (!sourceFile.isFile()) {
                throw new GradleException("Required offline neural voice asset is missing: " + sourceFile)
            }
        }
    }
    from(new File(projectRoot, "assets/offline/sherpa-tts-kristin")) {
        include "en_US-kristin-medium.onnx", "tokens.txt", "lexicon-en-us.txt", "manifest.json"
        into "models/vits-piper-en-us-kristin"
        rename { filename ->
            filename == "en_US-kristin-medium.onnx" || filename == "lexicon-en-us.txt"
                ? (filename.endsWith(".onnx") ? "model.onnx" : "lexicon.txt")
                : filename
        }
    }
    from(new File(projectRoot, "assets/offline/sherpa-tts-en-gb-male")) {
        include "en_GB-northern_english_male-medium.onnx", "tokens.txt", "lexicon-en-gb.txt", "manifest.json"
        into "models/vits-piper-en-gb-northern-male"
        rename { filename ->
            filename == "en_GB-northern_english_male-medium.onnx" || filename == "lexicon-en-gb.txt"
                ? (filename.endsWith(".onnx") ? "model.onnx" : "lexicon.txt")
                : filename
        }
    }
    from(new File(projectRoot, "assets/offline/dictionary-source-manifest.json")) {
        into "models"
    }
    into generatedNeuralVoiceAssets
}

android {
    defaultConfig {
        ndk {
            abiFilters "armeabi-v7a", "arm64-v8a"
        }
    }
    androidResources {
        noCompress += ["onnx"]
    }
    sourceSets {
        main {
            assets.srcDir(generatedNeuralVoiceAssets)
        }
    }
}

tasks.named("preBuild").configure {
    dependsOn("prepareNeuralVoiceAssets")
}
`;

module.exports = function withAndroidNeuralVoices(config, options = {}) {
  const { bundleModels = true } = options;

  config = withGradleProperties(config, (mod) => {
    const properties = new Map(
      mod.modResults
        .filter((item) => item.type === "property")
        .map((item) => [item.key, item]),
    );

    for (const [key, value] of [
      ["sherpaOnnxDisableFfmpeg", "true"],
      ["sherpaOnnxDisableLibarchive", "true"],
    ]) {
      const existing = properties.get(key);
      if (existing) existing.value = value;
      else mod.modResults.push({ type: "property", key, value });
    }
    return mod;
  });

  if (!bundleModels) return config;

  return withAppBuildGradle(config, (mod) => {
    if (!mod.modResults.contents.includes(GRADLE_MARKER)) {
      mod.modResults.contents += `\n${GRADLE_SNIPPET}\n`;
    }
    return mod;
  });
};
