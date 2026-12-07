const fs = require("node:fs/promises");
const { createHash } = require("node:crypto");
const { dirname, relative, resolve } = require("node:path");

const BASE_DICTIONARY = {
  commit: "388adc0826300912e5b0311c089e0e70494b065f",
  sha256: "2b65bea9577c2a4149caa90940c806f321d1c6cfac503ed8bbd9f93e43a0033a",
  bytes: 44_212_224,
  repository: "skypediacode/english-vietnamese-dictionary",
};

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

async function main() {
  const workspaceRoot = resolve(__dirname, "../../..");
  const generatedDictionaryDir = resolve(
    workspaceRoot,
    "generated-artifacts/dictionary",
  );
  const baseDictionary = resolve(
    generatedDictionaryDir,
    "dictionary_en_vi.db",
  );
  const bundledDictionary = resolve(
    __dirname,
    "../assets/offline/vocabflow-dictionary.db",
  );
  const expandedDictionary = resolve(
    generatedDictionaryDir,
    "vocabflow-dictionary-200k.db",
  );

  await fs.mkdir(generatedDictionaryDir, { recursive: true });

  let baseBytes;
  try {
    baseBytes = await fs.readFile(baseDictionary);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  if (
    !baseBytes ||
    baseBytes.length !== BASE_DICTIONARY.bytes ||
    sha256(baseBytes) !== BASE_DICTIONARY.sha256
  ) {
    const url =
      `https://raw.githubusercontent.com/${BASE_DICTIONARY.repository}/` +
      `${BASE_DICTIONARY.commit}/dictionary_en_vi.db`;
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`Pinned base dictionary download failed (${response.status}).`);
    }
    baseBytes = Buffer.from(await response.arrayBuffer());
    if (
      baseBytes.length !== BASE_DICTIONARY.bytes ||
      sha256(baseBytes) !== BASE_DICTIONARY.sha256
    ) {
      throw new Error("Pinned base dictionary failed byte-count/SHA-256 verification.");
    }
    await fs.writeFile(baseDictionary, baseBytes);
  }

  await fs.access(bundledDictionary);
  try {
    await fs.lstat(expandedDictionary);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    await fs.symlink(
      relative(dirname(expandedDictionary), bundledDictionary),
      expandedDictionary,
    );
  }

  console.log(
    "Regression dictionary fixtures are ready; source and bundled hashes remain checked by the gate.",
  );
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
