const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const ts = require("typescript");

require.extensions[".ts"] = (module, filename) => {
  const source = fs.readFileSync(filename, "utf8");
  const output = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  }).outputText;
  module._compile(output, filename);
};

const {
  randomDictionaryTestTermInDictionary,
  searchEnglishDictionaryTestTerms,
  updateDictionaryTestSenseInDictionary,
} = require("../data/dictionary-queries.ts");
const testScreen = fs.readFileSync(
  path.join(__dirname, "../app/dictionary-test.tsx"),
  "utf8",
);
const settingsScreen = fs.readFileSync(
  path.join(__dirname, "../app/settings.tsx"),
  "utf8",
);
for (const testId of [
  "dictionary-test-search",
  "dictionary-test-next",
  "dictionary-test-play-word",
  "dictionary-test-play-example",
  "dictionary-test-meaning",
  "dictionary-test-example",
  "dictionary-test-save",
  "dictionary-test-report-audio",
  "dictionary-test-share-corrections",
  "dictionary-test-batch-complete",
  "dictionary-test-start-next-batch",
]) {
  assert.ok(testScreen.includes(testId), `Missing test UI control ${testId}.`);
}
assert.ok(
  settingsScreen.includes('router.push("/dictionary-test")'),
  "Settings must provide a path to the dictionary test screen.",
);
assert.ok(
  testScreen.includes("DICTIONARY_TEST_BATCH_SIZE = 100") ||
    testScreen.includes("DICTIONARY_TEST_BATCH_SIZE"),
  "The checker must visibly use the 100-word batch size.",
);
assert.ok(
  testScreen.includes("Trích xuất sửa lỗi"),
  "The checker must provide the requested hotfix export action.",
);

const localStorage = new Map();
global.window = {
  localStorage: {
    getItem: (key) => localStorage.get(key) ?? null,
    setItem: (key, value) => localStorage.set(key, value),
  },
  setTimeout,
};
const originalModuleLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === "react-native") return { Platform: { OS: "web" } };
  if (request === "expo-file-system/legacy") return {};
  if (request === "expo-sharing") return {};
  return originalModuleLoad.call(this, request, parent, isMain);
};
const correctionStore = require("../data/dictionary-test-corrections.ts");
Module._load = originalModuleLoad;

const sqlite = new DatabaseSync(":memory:");
sqlite.exec(`
  CREATE TABLE words (
    id INTEGER PRIMARY KEY,
    word TEXT NOT NULL,
    lang_code TEXT NOT NULL
  );
  CREATE TABLE definitions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    definition TEXT NOT NULL,
    pos TEXT,
    sub_pos TEXT,
    definition_lang TEXT DEFAULT 'vi',
    UNIQUE(definition, pos, sub_pos)
  );
  CREATE TABLE word_definitions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    word_id INTEGER NOT NULL,
    definition_id INTEGER NOT NULL,
    example TEXT
  );
  INSERT INTO words (id, word, lang_code) VALUES
    (1, 'apple', 'en'),
    (2, 'apply', 'en'),
    (3, 'banana', 'en'),
    (4, 'táo', 'vi'),
    (5, 'Apple', 'en');
  INSERT INTO definitions (id, definition, pos, definition_lang)
    VALUES (1, 'quả táo', 'n', 'vi');
  INSERT INTO word_definitions (id, word_id, definition_id, example) VALUES
    (10, 1, 1, 'An apple.'),
    (11, 2, 1, 'They apply.'),
    (12, 3, 1, 'A banana.'),
    (13, 5, 1, 'Apple, another spelling.');
`);

const db = {
  execAsync: async (sql) => sqlite.exec(sql),
  getFirstAsync: async (sql, ...params) =>
    sqlite.prepare(sql).get(...params) ?? null,
  getAllAsync: async (sql, ...params) => sqlite.prepare(sql).all(...params),
  runAsync: async (sql, ...params) => {
    const result = sqlite.prepare(sql).run(...params);
    return {
      changes: Number(result.changes),
      lastInsertRowId: Number(result.lastInsertRowid),
    };
  },
  withTransactionAsync: async (callback) => {
    sqlite.exec("BEGIN IMMEDIATE");
    try {
      await callback();
      sqlite.exec("COMMIT");
    } catch (error) {
      sqlite.exec("ROLLBACK");
      throw error;
    }
  },
};

(async () => {
  const storageKey = "vocabflow.dictionaryTestCorrections.v1";
  localStorage.set(
    storageKey,
    JSON.stringify({
      schemaVersion: 1,
      corrections: [
        {
          wordId: 1,
          term: "apple",
          senseId: 10,
          originalMeaning: "quả táo",
          correctedMeaning: "quả táo",
          originalExample: "An apple.",
          correctedExample: "An apple.",
          firstReviewedAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
          audioIssueCount: 0,
        },
      ],
    }),
  );
  assert.equal(await correctionStore.getDictionaryTestCorrectionCount(), 1);
  assert.equal(
    (await correctionStore.getDictionaryTestBatchProgress()).batch,
    null,
    "Legacy correction data should migrate without losing the old correction.",
  );
  let batchProgress = await correctionStore.startDictionaryTestBatch();
  assert.equal(batchProgress.selectedCount, 0);
  for (let index = 1; index <= 100; index += 1) {
    const update = await correctionStore.addDictionaryTestBatchTerm({
      wordId: 1000 + index,
      term: `batch word ${index}`,
    });
    assert.equal(update.added, true);
    batchProgress = update.progress;
  }
  assert.equal(batchProgress.selectedCount, 100);
  const duplicate = await correctionStore.addDictionaryTestBatchTerm({
    wordId: 9999,
    term: " BATCH   WORD 1 ",
  });
  assert.equal(duplicate.added, false);
  assert.equal(duplicate.progress.selectedCount, 100);
  const overflow = await correctionStore.addDictionaryTestBatchTerm({
    wordId: 9998,
    term: "batch word 101",
  });
  assert.equal(overflow.capacityReached, true);
  for (let index = 1; index <= 100; index += 1) {
    batchProgress = await correctionStore.markDictionaryTestBatchTermReviewed(
      1000 + index,
    );
    assert.equal(batchProgress.isComplete, index === 100);
  }
  assert.equal(batchProgress.reviewedCount, 100);
  assert.equal(batchProgress.batch.terms.length, 100);
  assert.equal(
    await correctionStore.getDictionaryTestCorrectionCount(),
    1,
    "Batch tracking must preserve accumulated corrections.",
  );
  await correctionStore.saveDictionaryTestCorrection({
    wordId: 1,
    term: "apple",
    senseId: 10,
    originalMeaning: "quả táo",
    correctedMeaning: "quả táo ăn được",
    originalExample: "An apple.",
    correctedExample: "She ate an apple.",
  });
  await correctionStore.recordDictionaryTestAudioIssue({
    wordId: 1,
    term: "apple",
    senseId: 10,
    meaning: "quả táo ăn được",
    example: "She ate an apple.",
  });
  await correctionStore.startDictionaryTestBatch();
  await correctionStore.addDictionaryTestBatchTerm({
    wordId: 5001,
    term: "second batch term",
  });
  let exportedBlob;
  let exportedFilename;
  const originalCreateObjectURL = URL.createObjectURL;
  const originalRevokeObjectURL = URL.revokeObjectURL;
  URL.createObjectURL = (blob) => {
    exportedBlob = blob;
    return "blob:test";
  };
  URL.revokeObjectURL = () => {};
  global.document = {
    body: { appendChild: () => {} },
    createElement: () => ({
      click: () => {},
      remove: () => {},
      set download(value) {
        exportedFilename = value;
      },
    }),
  };
  await correctionStore.shareDictionaryTestCorrections();
  const hotfix = JSON.parse(await exportedBlob.text());
  assert.equal(exportedFilename, "vocabflow-dictionary-hotfix.json");
  assert.equal(hotfix.schemaVersion, 2);
  assert.equal(hotfix.correctionCount, 1);
  assert.equal(hotfix.batches.length, 2);
  assert.equal(hotfix.batches[0].terms.length, 100);
  assert.equal(hotfix.batches[1].terms[0].term, "second batch term");
  assert.equal(hotfix.batches[1].completedAt, undefined);
  assert.equal(hotfix.corrections[0].correctedMeaning, "quả táo ăn được");
  assert.equal(hotfix.corrections[0].audioIssueCount, 1);
  URL.createObjectURL = originalCreateObjectURL;
  URL.revokeObjectURL = originalRevokeObjectURL;

  const searchMatches = await searchEnglishDictionaryTestTerms(db, "ap");
  assert.deepEqual(
    searchMatches.map((match) => match.term),
    ["apple", "Apple", "apply"],
  );
  assert.deepEqual(await searchEnglishDictionaryTestTerms(db, "tá"), []);

  const first = await randomDictionaryTestTermInDictionary(db, new Set());
  assert.ok(first && ["apple", "Apple", "apply", "banana"].includes(first.term));
  const excluded = new Set([
    first.term.normalize("NFKC").trim().toLocaleLowerCase("en"),
  ]);
  const second = await randomDictionaryTestTermInDictionary(db, excluded);
  assert.ok(second && !excluded.has(second.term.toLocaleLowerCase("en")));
  excluded.add(second.term.toLocaleLowerCase("en"));
  const third = await randomDictionaryTestTermInDictionary(db, excluded);
  assert.ok(third && !excluded.has(third.term.toLocaleLowerCase("en")));
  excluded.add(third.term.toLocaleLowerCase("en"));
  assert.equal(await randomDictionaryTestTermInDictionary(db, excluded), null);

  await updateDictionaryTestSenseInDictionary(db, 1, 10, {
    definition: "quả mọng màu đỏ hoặc xanh",
    example: "She picked an apple.",
  });
  const updated = sqlite
    .prepare(
      `SELECT d.definition, wd.example
       FROM word_definitions wd JOIN definitions d ON d.id = wd.definition_id
       WHERE wd.id = 10 AND wd.word_id = 1`,
    )
    .get();
  const untouched = sqlite
    .prepare(
      `SELECT d.definition, wd.example
       FROM word_definitions wd JOIN definitions d ON d.id = wd.definition_id
       WHERE wd.id = 11 AND wd.word_id = 2`,
    )
    .get();
  assert.equal(updated.definition, "quả mọng màu đỏ hoặc xanh");
  assert.equal(updated.example, "She picked an apple.");
  assert.equal(untouched.definition, "quả táo");
  assert.equal(untouched.example, "They apply.");

  sqlite.close();
  console.log("PASS: 100-term batches persist, deduplicate, complete, and preserve corrections.");
  console.log("PASS: random test words do not repeat; corrections affect only the selected sense.");
})().catch((error) => {
  sqlite.close();
  throw error;
});
