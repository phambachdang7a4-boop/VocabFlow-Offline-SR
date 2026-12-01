const assert = require("node:assert/strict");
const fs = require("node:fs");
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
]) {
  assert.ok(testScreen.includes(testId), `Missing test UI control ${testId}.`);
}
assert.ok(
  settingsScreen.includes('router.push("/dictionary-test")'),
  "Settings must provide a path to the dictionary test screen.",
);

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
  console.log("PASS: random test words do not repeat; corrections affect only the selected sense.");
})().catch((error) => {
  sqlite.close();
  throw error;
});
