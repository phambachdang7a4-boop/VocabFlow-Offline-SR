const assert = require("node:assert/strict");
const { join } = require("node:path");
const { loadTs } = require("./test-support.cjs");

const files = new Map();
const directories = new Set();
const operations = [];
const engineOptions = [];
const engineInstances = [];
const players = [];
let platformOS = "android";
let generateSpeech = async () => ({
  samples: [0, -0.5, 0.5, 1],
  sampleRate: 22_050,
});

class Directory {
  constructor(parent, name) {
    this.uri = `${parent}/${name}`;
  }

  get exists() {
    return directories.has(this.uri);
  }

  create() {
    directories.add(this.uri);
  }
}

class File {
  constructor(directory, name) {
    this.uri = `${directory.uri}/${name}`;
  }

  get exists() {
    return files.has(this.uri);
  }

  create() {
    files.set(this.uri, new Uint8Array());
  }

  async write(bytes) {
    files.set(this.uri, Uint8Array.from(bytes));
  }

  delete() {
    files.delete(this.uri);
  }
}

class FakePlayer {
  constructor(source, options) {
    this.source = source;
    this.options = options;
    this.volume = 0.4;
    this.isLoaded = true;
    this.playing = false;
    this.listeners = [];
    this.playCalls = 0;
    this.pauseCalls = 0;
    this.removeCalls = 0;
  }

  addListener(event, callback) {
    assert.equal(event, "playbackStatusUpdate");
    this.listeners.push(callback);
    return { remove: () => {} };
  }

  play() {
    this.playCalls += 1;
    this.playing = true;
  }

  pause() {
    this.pauseCalls += 1;
    this.playing = false;
  }

  remove() {
    this.removeCalls += 1;
  }

  emit(status) {
    for (const listener of this.listeners) listener(status);
  }
}

const audio = {
  async setAudioModeAsync(mode) {
    operations.push(["mode", mode]);
  },
  createAudioPlayer(source, options) {
    operations.push(["createPlayer", source]);
    assert.ok(files.has(source.uri), "The WAV file exists before playback starts.");
    const player = new FakePlayer(source, options);
    players.push(player);
    return player;
  },
};

const tts = loadTs(join(__dirname, "../domain/neural-tts.ts"), {
  "expo-audio": audio,
  "expo-file-system": {
    Directory,
    File,
    Paths: { cache: "file:///cache" },
  },
  "react-native": { Platform: { get OS() { return platformOS; } } },
  "react-native-sherpa-onnx/tts": {
    createTTS: async (options) => {
      engineOptions.push(options);
      const instance = {
        async generateSpeech(text, options) {
          operations.push(["generate", text, options]);
          return generateSpeech(text, options);
        },
        async destroy() {
          instance.destroyed = true;
        },
        destroyed: false,
      };
      engineInstances.push(instance);
      return instance;
    },
  },
});

function fileBytes(uri) {
  const bytes = files.get(uri);
  assert.ok(bytes, `Expected audio file ${uri} to exist.`);
  return Buffer.from(bytes);
}

(async () => {
  assert.equal(await tts.speakNeuralWord("   ", "us", 1), false);
  platformOS = "ios";
  assert.equal(await tts.speakNeuralWord("word", "us", 1), false);
  assert.equal(engineOptions.length, 0, "Unsupported platforms never load native TTS.");
  platformOS = "android";

  let completed = 0;
  const startedUS = await tts.speakNeuralWord(
    "  amend  ",
    "us",
    1,
    undefined,
    () => {
      completed += 1;
    },
  );
  assert.equal(startedUS, true);
  assert.deepEqual(engineOptions[0], {
    modelPath: {
      type: "asset",
      path: "models/vits-piper-en-us-kristin",
    },
    modelType: "vits",
    provider: "cpu",
    numThreads: 2,
  });
  assert.deepEqual(
    operations.filter(([kind]) => ["mode", "createPlayer"].includes(kind))
      .map(([kind]) => kind),
    ["mode", "createPlayer"],
    "Audio routing is set before the player is created.",
  );
  const audioMode = operations.find(([kind]) => kind === "mode")[1];
  assert.equal(audioMode.shouldRouteThroughEarpiece, false);
  assert.equal(audioMode.playsInSilentMode, true);
  assert.equal(players[0].volume, 1);
  assert.equal(players[0].playCalls, 1);
  assert.deepEqual(operations.find(([kind]) => kind === "generate"), [
    "generate",
    "amend",
    { speed: 1 },
  ]);

  const wav = fileBytes(players[0].source.uri);
  assert.equal(wav.toString("ascii", 0, 4), "RIFF");
  assert.equal(wav.toString("ascii", 8, 12), "WAVE");
  assert.equal(wav.readUInt16LE(20), 1, "Neural samples are written as mono PCM.");
  assert.equal(wav.readUInt16LE(22), 1);
  assert.equal(wav.readUInt32LE(24), 22_050);
  assert.equal(wav.readUInt16LE(34), 16);
  assert.equal(wav.readUInt32LE(40), 8);
  assert.deepEqual(
    [0, 1, 2, 3].map((index) => wav.readInt16LE(44 + index * 2)),
    [0, -16_384, 16_384, 32_767],
    "Float samples are preserved when encoding the playable WAV.",
  );
  players[0].emit({ isLoaded: true, playing: true, isMuted: false });
  players[0].emit({ didJustFinish: true });
  assert.equal(completed, 1);
  assert.equal(players[0].pauseCalls, 1);
  assert.equal(players[0].removeCalls, 1);
  assert.equal(files.has(players[0].source.uri), false);

  let playbackError = 0;
  const startedUK = await tts.speakNeuralWord("water", "uk", 0.75, () => {
    playbackError += 1;
  });
  assert.equal(startedUK, true);
  assert.deepEqual(engineOptions[1], {
    modelPath: {
      type: "asset",
      path: "models/vits-piper-en-gb-northern-male",
    },
    modelType: "vits",
    provider: "cpu",
    numThreads: 2,
  });
  assert.equal(engineInstances[0].destroyed, true);
  assert.deepEqual(operations.filter(([kind]) => kind === "generate").at(-1), [
    "generate",
    "water",
    { speed: 0.75 },
  ]);
  players[1].emit({ isLoaded: true, error: "decoder failed" });
  assert.equal(playbackError, 1);
  assert.equal(players[1].removeCalls, 1);
  assert.equal(files.has(players[1].source.uri), false);

  generateSpeech = async () => {
    throw new Error("mock generation failure");
  };
  assert.equal(
    await tts.speakNeuralWord("failure", "uk", 1),
    false,
    "Native generation errors are reported to the caller.",
  );
  assert.equal(players.length, 2, "A failed generation never starts a player.");

  generateSpeech = async () => ({
    samples: [0, 0, 0],
    sampleRate: 22_050,
  });
  assert.equal(
    await tts.speakNeuralWord("silent", "uk", 1),
    false,
    "All-zero model output is rejected instead of reporting silent playback as success.",
  );
  assert.equal(players.length, 2, "Silent model output never starts a player.");

  generateSpeech = async () => ({
    samples: [0, Number.NaN, 0.5],
    sampleRate: 22_050,
  });
  assert.equal(
    await tts.speakNeuralWord("invalid samples", "uk", 1),
    false,
    "Invalid samples are rejected instead of being silently encoded as PCM.",
  );
  assert.equal(players.length, 2, "Invalid samples never start a player.");

  let releaseGeneration;
  generateSpeech = () =>
    new Promise((resolve) => {
      releaseGeneration = resolve;
    });
  const lateRequest = tts.speakNeuralWord("late", "uk", 1);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(typeof releaseGeneration, "function");
  tts.stopNeuralSpeech();
  releaseGeneration({ samples: [0.25], sampleRate: 22_050 });
  assert.equal(await lateRequest, false);
  assert.equal(players.length, 2, "A cancelled request cannot start stale audio.");

  console.log(
    "Neural audio runtime checks passed: US/UK model routing, WAV PCM, speaker output mode, playback callbacks, errors, and cancellation.",
  );
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
