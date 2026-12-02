const assert = require("node:assert/strict");
const { DatabaseSync } = require("node:sqlite");
const { join } = require("node:path");
const { loadTs } = require("./test-support.cjs");

const domain = loadTs(
  join(__dirname, "../domain/dictionary-pronunciation-corrections.ts"),
);
const { applyDictionaryPronunciationCorrections } = loadTs(
  join(__dirname, "../data/dictionary-pronunciation-corrections.ts"),
  { "../domain/dictionary-pronunciation-corrections": domain },
);
const dictionarySource = require("node:fs").readFileSync(
  join(__dirname, "../data/dictionary.ts"),
  "utf8",
);

assert.match(
  dictionarySource,
  /DICTIONARY_PRONUNCIATION_CORRECTION_REVISION/,
  "Dictionary content revisions must trigger stored-data hotfixes.",
);
assert.equal(
  (dictionarySource.match(/applyDictionaryPronunciationCorrections\(/g) ?? [])
    .length,
  3,
  "New Android imports, downloaded imports, and existing local copies must all receive the correction.",
);

const database = new DatabaseSync(":memory:");
database.exec(`
  CREATE TABLE words (
    id INTEGER PRIMARY KEY,
    word TEXT NOT NULL,
    lang_code TEXT NOT NULL
  );
  CREATE TABLE pronunciations (
    id INTEGER PRIMARY KEY,
    word_id INTEGER NOT NULL,
    ipa TEXT NOT NULL,
    region TEXT
  );
  INSERT INTO words VALUES (1, 'race', 'en'), (2, 'grace', 'en');
  INSERT INTO pronunciations VALUES
    (1, 1, '/reɪs/', 'UK'),
    (2, 1, '/ɹˈeɪs/', 'UK'),
    (3, 1, '/ˈɹeɪs/', 'US'),
    (4, 2, '/ɹˈeɪs/', 'UK');
`);
const db = {
  withTransactionAsync: async (callback) => {
    database.exec("BEGIN");
    try {
      await callback();
      database.exec("COMMIT");
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
  },
  getFirstAsync: async (sql, ...parameters) =>
    database.prepare(sql).get(...parameters),
  runAsync: async (sql, ...parameters) =>
    database.prepare(sql).run(...parameters),
};

(async () => {
  await applyDictionaryPronunciationCorrections(db);
  await applyDictionaryPronunciationCorrections(db);

  const raceRows = database
    .prepare(
      `SELECT ipa, region FROM pronunciations
       WHERE word_id = 1 ORDER BY id`,
    )
    .all()
    .map((row) => ({ ipa: row.ipa, region: row.region }));
  assert.deepEqual(raceRows, [
    { ipa: "/reɪs/", region: "UK" },
    { ipa: "/ˈɹeɪs/", region: "US" },
  ]);
  assert.equal(
    database
      .prepare("SELECT COUNT(*) AS count FROM pronunciations WHERE word_id = 2")
      .get().count,
    1,
    "The matching IPA on another headword must not be removed.",
  );
  assert.equal(
    domain.DICTIONARY_PRONUNCIATION_CORRECTIONS[0].keepIpa,
    "/reɪs/",
  );
  console.log(
    "PASS: duplicate UK IPA is removed once, while the verified UK and US pronunciations remain.",
  );
})().finally(() => database.close());
