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
    doLast {
        [
            [
                lexicon: "models/vits-piper-en-us-kristin/lexicon.txt",
                tokens: "models/vits-piper-en-us-kristin/tokens.txt",
                voice: "US",
            ],
            [
                lexicon: "models/vits-piper-en-gb-northern-male/lexicon.txt",
                tokens: "models/vits-piper-en-gb-northern-male/tokens.txt",
                voice: "UK",
            ],
        ].each { voiceConfig ->
            def lexiconFile = new File(generatedNeuralVoiceAssets, voiceConfig.lexicon)
            def tokensFile = new File(generatedNeuralVoiceAssets, voiceConfig.tokens)
            def tokens = tokensFile.getText("UTF-8").readLines().collect { line ->
                def matcher = line =~ /^(.*?)\\s+\\d+$/
                matcher.matches() && matcher.group(1) ? matcher.group(1) : null
            }.findAll { it } as Set
            def seenWords = new HashSet<String>()

            lexiconFile.getText("UTF-8").readLines().eachWithIndex { line, index ->
                def fields = line.split(" ", -1)
                if (
                    !line ||
                    line.startsWith("#") ||
                    line.contains("||") ||
                    line != line.trim() ||
                    fields.length < 2 ||
                    fields.any { !it }
                ) {
                    throw new GradleException(
                        "Invalid " + voiceConfig.voice + " Sherpa lexicon row at " +
                            (index + 1) + ": " + line
                    )
                }

                def word = fields[0]
                if (
                    word != word.toLowerCase(Locale.ROOT) ||
                    !seenWords.add(word)
                ) {
                    throw new GradleException(
                        "Invalid or duplicate " + voiceConfig.voice +
                            " lexicon word at " + (index + 1) + ": " + word
                    )
                }

                fields.drop(1).each { phone ->
                    if (
                        phone.codePointCount(0, phone.length()) != 1 ||
                        !tokens.contains(phone)
                    ) {
                        throw new GradleException(
                            "Unknown " + voiceConfig.voice +
                                " phoneme token at " + (index + 1) +
                                ": " + phone
                        )
                    }
                }
            }
        }
    }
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

module.exports = function withAndroidNeuralVoices(config) {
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

  return withAppBuildGradle(config, (mod) => {
    if (!mod.modResults.contents.includes(GRADLE_MARKER)) {
      mod.modResults.contents += `\n${GRADLE_SNIPPET}\n`;
    }
    return mod;
  });
};
