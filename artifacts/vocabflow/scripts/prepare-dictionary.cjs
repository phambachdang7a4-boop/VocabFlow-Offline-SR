// Verifies the expanded local SQLite; large bytes stay OUT of Git.
// Public App Storage upload requires the explicit --upload flag.
const fs = require('node:fs/promises');
const { readFileSync } = require('node:fs');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { join, resolve } = require('node:path');
const { createRequire } = require('node:module');
const { DatabaseSync } = require('node:sqlite');
const ts = require('typescript');
const { loadLocalDictionaryAdditions } = require('./test-support.cjs');

function configFromTs(path, dependencies = {}) {
  const code = ts.transpileModule(readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  const mod = { exports: {} };
  new Function('exports', 'module', 'require', 'process', code)(mod.exports, mod, name => {
    if (!(name in dependencies)) throw new Error(`Unexpected dependency: ${name}`);
    return dependencies[name];
  }, process);
  return mod.exports;
}

(async () => {
  const localDictionaryAdditions = loadLocalDictionaryAdditions();
  const { DICTIONARY, BASE_DICTIONARY_SOURCE } = configFromTs(
    join(__dirname, '../domain/dictionary.ts'),
    { './dictionary-local-additions': localDictionaryAdditions },
  );
  const root = resolve(__dirname, '../../..');
  const directory = join(root, 'generated-artifacts/dictionary');
  const filename = join(directory, 'vocabflow-dictionary-200k.db');
  const manifestPath = join(directory, 'vocabflow-dictionary-200k-manifest.json');
  const bytes = await fs.readFile(filename);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  if (bytes.length !== DICTIONARY.bytes || sha256 !== DICTIONARY.sha256) {
    throw new Error('Expanded dictionary failed pinned size/SHA-256 verification.');
  }
  const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
  if (
    typeof manifest.meanings?.outputFile !== 'string' ||
    typeof manifest.meanings?.usageFile !== 'string'
  ) {
    throw new Error('Expanded manifest is missing AI translation provenance files.');
  }
  const projectManifestPath = join(
    __dirname,
    '../assets/offline/dictionary-source-manifest.json',
  );
  const projectManifestBytes = await fs.readFile(projectManifestPath);
  const projectManifestSha256 = createHash('sha256')
    .update(projectManifestBytes)
    .digest('hex');
  const generatedManifestSha256 = createHash('sha256')
    .update(await fs.readFile(manifestPath))
    .digest('hex');
  const bundleManifest = JSON.parse(
    await fs.readFile(join(__dirname, '../assets/offline/bundle-manifest.json'), 'utf8'),
  );
  const meaningBytes = await fs.readFile(
    join(directory, manifest.meanings.outputFile),
  );
  const usageBytes = await fs.readFile(
    join(directory, manifest.meanings.usageFile),
  );
  const meaningSha256 = createHash('sha256').update(meaningBytes).digest('hex');
  const usageSha256 = createHash('sha256').update(usageBytes).digest('hex');
  const addedTerms = DICTIONARY.uniqueTermCount - BASE_DICTIONARY_SOURCE.uniqueTermCount;
  const requiredIpaSources = new Set([
    'skypedia-en-vi-db',
    'ipa-dict-us',
    'ipa-dict-uk',
    'espeak-ng',
  ]);
  const manifestIpaSources = new Set(
    (manifest.ipa?.sources ?? []).map((source) => source.id),
  );
  const ipaSourceById = new Map(
    (manifest.ipa?.sources ?? []).map((source) => [source.id, source]),
  );
  const sourceTermCounts = manifest.ipa?.sourceTermCounts ?? {};
  if (
    manifest.bytes !== bytes.length ||
    manifest.sha256 !== sha256 ||
    manifest.databaseSourceTable !== 'vocabflow_dictionary_sources' ||
    manifest.databaseProvenanceTable !== 'vocabflow_dictionary_provenance' ||
    manifest.storageOptimization?.provenance !==
      'normalized source catalog with integer references' ||
    manifest.storageOptimization?.unusedSourceIndex !== 'omitted' ||
    manifest.rawEnglishWordRows !== DICTIONARY.wordCount ||
    manifest.uniqueNormalizedTerms !== DICTIONARY.uniqueTermCount ||
    manifest.uniqueNormalizedTerms < 200001 ||
    manifest.definitions !== DICTIONARY.definitionCount ||
    manifest.wordDefinitionLinks !== DICTIONARY.linkCount ||
    manifest.vietnameseMeaningCoverage !== DICTIONARY.wordCount ||
    manifest.pronunciationCoverage?.us !== DICTIONARY.wordCount ||
    manifest.pronunciationCoverage?.uk !== DICTIONARY.wordCount ||
    JSON.stringify(manifest.pronunciationRegions) !== JSON.stringify(['US', 'UK']) ||
    manifest.examplesImportedFromWordNet !== 0 ||
    manifest.base?.repository !== BASE_DICTIONARY_SOURCE.repository ||
    manifest.base?.commit !== BASE_DICTIONARY_SOURCE.commit ||
    manifest.base?.sha256 !== BASE_DICTIONARY_SOURCE.sha256 ||
    manifest.base?.license !== BASE_DICTIONARY_SOURCE.license ||
    manifest.base?.uniqueTerms !== BASE_DICTIONARY_SOURCE.uniqueTermCount ||
    manifest.base?.rawEnglishWordRows !== BASE_DICTIONARY_SOURCE.wordCount ||
    manifest.base?.definitions !== BASE_DICTIONARY_SOURCE.definitionCount ||
    manifest.base?.wordDefinitionLinks !== BASE_DICTIONARY_SOURCE.linkCount ||
    manifest.wordNet?.license !== 'CC-BY-4.0' ||
    !manifest.wordNet?.sourceSha256 ||
    !Number.isSafeInteger(manifest.wordNet?.sourceWordRecords) ||
    !Number.isSafeInteger(manifest.wordNet?.normalizedSourceTerms) ||
    manifest.wordNet?.existingBaseTerms !== BASE_DICTIONARY_SOURCE.uniqueTermCount ||
    manifest.wordNet?.includedTranslatedTerms !== addedTerms ||
    manifest.wordNet?.excludedMissingTranslations !== manifest.meanings?.pendingTranslationCount ||
    manifest.wordNet?.includedTranslatedTerms + manifest.wordNet?.excludedMissingTranslations !==
      manifest.wordNet?.newGlossedTerms ||
    manifest.wordNet?.includedCombinedUniqueTerms !== DICTIONARY.uniqueTermCount ||
    manifest.wordNet?.combinedUniqueTerms < DICTIONARY.uniqueTermCount ||
    manifest.meanings?.termsTranslated !== addedTerms ||
    manifest.meanings?.method !==
      'AI translation of OEWN glosses; only translated terms included; no examples.' ||
    manifest.meanings?.outputBytes !== meaningBytes.length ||
    manifest.meanings?.outputSha256 !== meaningSha256 ||
    manifest.meanings?.usageBytes !== usageBytes.length ||
    manifest.meanings?.usageSha256 !== usageSha256 ||
    manifest.distribution?.includedInApk !== true ||
    manifest.distribution?.assetPath !==
      'artifacts/vocabflow/assets/offline/vocabflow-dictionary.db' ||
    manifest.distribution?.objectKey !== DICTIONARY.objectKey ||
    manifest.distribution?.requiresNetworkForInitialInstall !== false ||
    manifest.distribution?.cachedForOfflineUse !== true ||
    projectManifestSha256 !== generatedManifestSha256 ||
    bundleManifest.dictionary?.embeddedInApk !== true ||
    bundleManifest.dictionary?.assetPath !==
      'artifacts/vocabflow/assets/offline/vocabflow-dictionary.db' ||
    bundleManifest.dictionary?.bytes !== bytes.length ||
    bundleManifest.dictionary?.sha256 !== sha256 ||
    bundleManifest.dictionary?.uniqueTermCount !== DICTIONARY.uniqueTermCount ||
    bundleManifest.dictionary?.manifestSha256 !== projectManifestSha256 ||
    [...requiredIpaSources].some((source) => !manifestIpaSources.has(source)) ||
    ipaSourceById.get('ipa-dict-us')?.license !== 'MIT' ||
    ipaSourceById.get('ipa-dict-uk')?.license !== 'GPL-3.0' ||
    ipaSourceById.get('espeak-ng')?.license !== 'GPL-3.0-or-later' ||
    ![
      ['us', ['base', 'ipa-dict-us', 'espeak-ng']],
      ['uk', ['base', 'ipa-dict-uk', 'espeak-ng']],
    ].every(([region, sources]) =>
      sources.every((source) =>
        Number.isSafeInteger(sourceTermCounts[region]?.[source]),
      ),
    ) ||
    manifest.ipa?.examplesImported !== 0
  ) {
    throw new Error('Expanded dictionary manifest does not satisfy coverage checks.');
  }
  const inputCheck = spawnSync(
    process.execPath,
    [join(__dirname, 'check-expanded-dictionary-inputs.mjs')],
    { encoding: 'utf8' },
  );
  if (inputCheck.status !== 0) {
    throw new Error(
      `Expanded dictionary meaning validation failed: ${inputCheck.stderr || inputCheck.stdout}`,
    );
  }
  const database = new DatabaseSync(filename, { readOnly: true });
  try {
    const integrity = database.prepare('PRAGMA quick_check').get();
    const wordCount = database
      .prepare("SELECT COUNT(*) AS count FROM words WHERE lang_code = 'en'")
      .get().count;
    const untaggedIpa = database
      .prepare(
        "SELECT COUNT(*) AS count FROM pronunciations WHERE region IS NULL OR region NOT IN ('US', 'UK')",
      )
      .get().count;
    const provenanceCount = database
      .prepare(
        `SELECT COUNT(*) AS count
         FROM vocabflow_dictionary_provenance AS p
         JOIN vocabflow_dictionary_sources AS s ON s.source_id = p.source_id`,
      )
      .get().count;
    const provenanceSourceCount = database
      .prepare("SELECT COUNT(*) AS count FROM vocabflow_dictionary_sources")
      .get().count;
    const sourceIndexCount = database
      .prepare(
        `SELECT COUNT(*) AS count FROM sqlite_master
         WHERE type = 'index' AND name = 'idx_vocabflow_provenance_source'`,
      )
      .get().count;
    if (
      integrity.quick_check !== 'ok' ||
      wordCount !== DICTIONARY.wordCount ||
      untaggedIpa !== 0 ||
      provenanceCount !== DICTIONARY.wordCount ||
      provenanceSourceCount !== 2 ||
      sourceIndexCount !== 0
    ) {
      throw new Error('Expanded dictionary failed SQLite integrity or IPA-label checks.');
    }
  } finally {
    database.close();
  }
  console.log(
    `Verified expanded dictionary: ${DICTIONARY.uniqueTermCount.toLocaleString()} unique terms, ${bytes.length} bytes, US/UK IPA and Vietnamese meanings complete.`,
  );

  if (process.argv.includes('--upload')) {
    const serverRequire = createRequire(resolve(__dirname, '../../api-server/package.json'));
    const cloud = serverRequire('@google-cloud/storage');
    const { objectStorageClient, DICTIONARY_OBJECT_KEY } = configFromTs(
      resolve(__dirname, '../../api-server/src/lib/dictionary-storage.ts'), { '@google-cloud/storage': cloud },
    );
    const path = (process.env.PUBLIC_OBJECT_SEARCH_PATHS ?? '').split(',').map(value => value.trim()).find(Boolean);
    if (!path) throw new Error('App Storage must be provisioned before --upload');
    const [bucket, ...prefix] = path.replace(/^\/+/, '').split('/');
    const file = objectStorageClient.bucket(bucket).file([...prefix, DICTIONARY_OBJECT_KEY].join('/'));
    await file.save(bytes, {
      resumable: false,
      metadata: {
        contentType: 'application/octet-stream',
        cacheControl: 'public, max-age=86400',
        metadata: {
          sha256: DICTIONARY.sha256,
          uniqueTerms: String(DICTIONARY.uniqueTermCount),
          sourceManifestFile: 'dictionary-source-manifest.json',
          sourceManifestSha256: projectManifestSha256,
          sourceVersion: 'open-english-wordnet-2024-expanded',
        },
      },
    });
    const [uploaded] = await file.getMetadata();
    if (
      Number(uploaded.size) !== DICTIONARY.bytes ||
      uploaded.metadata?.sha256 !== DICTIONARY.sha256 ||
      uploaded.metadata?.uniqueTerms !== String(DICTIONARY.uniqueTermCount)
    ) {
      throw new Error('Uploaded dictionary metadata failed verification.');
    }
    console.log('Verified expanded dictionary uploaded to public App Storage.');
  }
})().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
