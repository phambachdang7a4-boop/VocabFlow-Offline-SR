const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { join, resolve } = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const ts = require("typescript");
const { loadLocalDictionaryAdditions } = require("./test-support.cjs");

function loadDictionaryConfig() {
  const source = readFileSync(join(__dirname, "../domain/dictionary.ts"), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  }).outputText;
  const module = { exports: {} };
  new Function("exports", "module", "require", compiled)(
    module.exports,
    module,
    (name) => {
      if (name === "./dictionary-local-additions")
        return loadLocalDictionaryAdditions();
      throw new Error(`Unexpected dictionary config dependency: ${name}`);
    },
  );
  return module.exports;
}

const root = resolve(__dirname, "../../..");
const assetPath = join(
  __dirname,
  "../assets/offline/vocabflow-dictionary.db",
);
const sourceManifestPath = join(
  __dirname,
  "../assets/offline/dictionary-source-manifest.json",
);
const bundleManifestPath = join(
  __dirname,
  "../assets/offline/bundle-manifest.json",
);
const { DICTIONARY } = loadDictionaryConfig();
const bytes = readFileSync(assetPath);
const sha256 = createHash("sha256").update(bytes).digest("hex");
const sourceManifestBytes = readFileSync(sourceManifestPath);
const sourceManifest = JSON.parse(sourceManifestBytes);
const bundleManifest = JSON.parse(readFileSync(bundleManifestPath, "utf8"));

assert.equal(bytes.length, DICTIONARY.bytes, "Bundled dictionary size differs.");
assert.equal(sha256, DICTIONARY.sha256, "Bundled dictionary hash differs.");
assert.equal(sourceManifest.sha256, DICTIONARY.sha256);
assert.equal(sourceManifest.distribution?.includedInApk, true);
assert.equal(
  sourceManifest.distribution?.assetPath,
  "artifacts/vocabflow/assets/offline/vocabflow-dictionary.db",
);
assert.equal(sourceManifest.distribution?.requiresNetworkForInitialInstall, false);
assert.equal(bundleManifest.dictionary?.embeddedInApk, true);
assert.equal(
  bundleManifest.dictionary?.assetPath,
  "artifacts/vocabflow/assets/offline/vocabflow-dictionary.db",
);
assert.equal(bundleManifest.dictionary?.bytes, DICTIONARY.bytes);
assert.equal(bundleManifest.dictionary?.sha256, DICTIONARY.sha256);
assert.equal(
  bundleManifest.dictionary?.manifestSha256,
  createHash("sha256").update(sourceManifestBytes).digest("hex"),
);

const database = new DatabaseSync(assetPath, { readOnly: true });
try {
  assert.equal(database.prepare("PRAGMA quick_check").get().quick_check, "ok");
  assert.equal(
    database
      .prepare("SELECT COUNT(*) AS count FROM words WHERE lang_code = 'en'")
      .get().count,
    DICTIONARY.wordCount,
  );
  assert.equal(
    database
      .prepare("SELECT COUNT(*) AS count FROM vocabflow_dictionary_sources")
      .get().count,
    2,
  );
  assert.equal(
    database
      .prepare(
        `SELECT COUNT(*) AS count
         FROM vocabflow_dictionary_provenance AS p
         JOIN vocabflow_dictionary_sources AS s ON s.source_id = p.source_id`,
      )
      .get().count,
    DICTIONARY.wordCount,
  );
  for (const region of ["US", "UK"]) {
    assert.equal(
      database
        .prepare(
          "SELECT COUNT(DISTINCT word_id) AS count FROM pronunciations WHERE region = ?",
        )
        .get(region).count,
      DICTIONARY.wordCount,
      `The bundled ${region} pronunciation coverage is incomplete.`,
    );
  }
} finally {
  database.close();
}

console.log(
  `Verified Android APK dictionary: ${DICTIONARY.uniqueTermCount.toLocaleString()} unique terms, ${(bytes.length / 1_048_576).toFixed(1)} MiB, US/UK IPA.`,
);
