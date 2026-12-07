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
const auditReport = JSON.parse(
  require("node:fs").readFileSync(
    join(__dirname, "../data/dictionary-audit-reports/session-002.json"),
    "utf8",
  ),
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
  CREATE UNIQUE INDEX idx_pronunciations_unique
    ON pronunciations (word_id, ipa, region);
  INSERT INTO words VALUES
    (1, 'race', 'en'),
    (2, 'grace', 'en'),
    (3, '-th', 'en'),
    (4, '-n''t', 'en'),
    (5, '-merous', 'en'),
    (6, '-trix', 'en'),
    (7, '-logy', 'en'),
    (8, '4x4', 'en'),
    (9, '''s', 'en'),
    (10, '8-bit', 'en'),
    (11, 'a fortiori', 'en'),
    (12, 'abandoner', 'en'),
    (13, '85th', 'en'),
    (14, '90th', 'en'),
    (15, '95th', 'en'),
    (16, '9th', 'en'),
    (17, 'A bad apple', 'en'),
    (18, 'a battery', 'en'),
    (19, 'A bit/A little bit', 'en');
  INSERT INTO pronunciations VALUES
    (1, 1, '/reɪs/', 'UK'),
    (2, 1, '/ɹˈeɪs/', 'UK'),
    (3, 1, '/ˈɹeɪs/', 'US'),
    (4, 2, '/ɹˈeɪs/', 'UK'),
    (5, 3, '/tˌiːˈeɪtʃ/', 'UK'),
    (6, 3, '/tˌiːˈeɪtʃ/', 'US'),
    (7, 4, '/ˈɛnt/', 'UK'),
    (8, 4, '/ˈɛnt/', 'US'),
    (9, 5, '/-mərəs/', 'UK'),
    (10, 5, '/mˈɛɹəs/', 'US'),
    (11, 6, '/-trɪks/', 'UK'),
    (12, 6, '/tɹˈɪks/', 'US'),
    (13, 7, '/lˈɒɡi/', 'UK'),
    (14, 7, '/lˈɔɡi/', 'US'),
    (15, 8, '/fˈɔːɹ ˈɛks fˈɔː/', 'UK'),
    (16, 8, '/fˈoːɹ ˈɛks fˈoːɹ/', 'US'),
    (17, 9, '/ˈɛs/', 'UK'),
    (18, 9, '/ˈɛs/', 'US'),
    (19, 10, '/ˈeɪtbˈɪt/', 'UK'),
    (20, 10, '/ˈeɪtbˈɪt/', 'US'),
    (21, 11, '/ɐ fˈɔːtiəɹi/', 'UK'),
    (22, 11, '/ɐ fˈɔːɹɾɪɹi/', 'US'),
    (23, 12, '/ɐbˈandəʊnə/', 'UK'),
    (24, 12, '/ɐbˈændoʊnɚ/', 'US'),
    (25, 13, '/ˈeɪti fˈɪfθ/', 'UK'),
    (26, 13, '/ˈeɪɾi fˈɪfθ/', 'US'),
    (27, 14, '/nˈaɪntiəθ/', 'UK'),
    (28, 14, '/nˈaɪntiəθ/', 'US'),
    (29, 15, '/nˈaɪnti fˈɪfθ/', 'UK'),
    (30, 15, '/nˈaɪnti fˈɪfθ/', 'US'),
    (31, 16, '/nˈaɪnθ/', 'UK'),
    (32, 16, '/nˈaɪnθ/', 'US'),
    (33, 17, '/ɐ bˈad ˈapəl/', 'UK'),
    (34, 17, '/ɐ bˈæd ˈæpəl/', 'US'),
    (35, 18, '/ɐ bˈatəɹi/', 'UK'),
    (36, 18, '/ɐ bˈæɾɚɹi/', 'US'),
    (37, 19, '/ɐ bˈɪt slˈaʃ ɐ lˈɪtəl bˈɪt/', 'UK'),
    (38, 19, '/ɐ bˈɪt slˈæʃ ɐ lˈɪɾəl bˈɪt/', 'US');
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
  const expectedIpa = new Map([
    ["-th", "/-θ/"],
    ["-n't", "/(ə)nt/"],
    ["-merous", "/-məɹəs/"],
    ["-trix", "/-tɹɪks/"],
    ["-logy", "/-lə.d͡ʒi/"],
    ["4x4", "/ˌfɔː(ɹ)baɪˈfɔː(ɹ)/"],
    ["8-bit", "/ˌeɪtˈbɪt/"],
  ]);
  for (const [wordId, term, ipa] of [
    [3, "-th", "/-θ/"],
    [4, "-n't", "/(ə)nt/"],
    [5, "-merous", "/-məɹəs/"],
    [6, "-trix", "/-tɹɪks/"],
    [7, "-logy", "/-lə.d͡ʒi/"],
    [8, "4x4", "/ˌfɔː(ɹ)baɪˈfɔː(ɹ)/"],
    [10, "8-bit", "/ˌeɪtˈbɪt/"],
  ]) {
    const rows = database
      .prepare(
        `SELECT ipa, region FROM pronunciations
         WHERE word_id = ? ORDER BY region`,
      )
      .all(wordId)
      .map((row) => ({ ipa: row.ipa, region: row.region }));
    assert.deepEqual(rows, [
      { ipa, region: "UK" },
      { ipa, region: "US" },
    ]);
    assert.equal(expectedIpa.get(term), ipa);
  }
  for (const [wordId, term, byRegion] of [
    [11, "a fortiori", { UK: "/ˌeɪ ˌfɔːtiˈɔːɹaɪ/", US: "/ˌeɪ ˌfoɹʃiˈoɹˌaɪ/" }],
    [12, "abandoner", { UK: "/əˈbændənə/", US: "/əˈbændənɚ/" }],
    [13, "85th", { UK: "/ˌeɪti ˈfɪfθ/", US: "/ˌeɪti ˈfɪfθ/" }],
    [14, "90th", { UK: "/ˈnaɪntiəθ/", US: "/ˈnaɪntiəθ/" }],
    [15, "95th", { UK: "/ˌnaɪnti ˈfɪfθ/", US: "/ˌnaɪnti ˈfɪfθ/" }],
    [16, "9th", { UK: "/ˈnaɪnθ/", US: "/ˈnaɪnθ/" }],
    [17, "A bad apple", { UK: "/ə ˌbæd ˈæp.əl/", US: "/ə ˌbæd ˈæp.əl/" }],
    [18, "a battery", { UK: "/ˈeɪ ˌbætəri/", US: "/ˈeɪ ˌbæt̬ɚi/" }],
    [19, "A bit/A little bit", {
      UK: "/ə ˈbɪt/; /ə ˌlɪt.əl ˈbɪt/",
      US: "/ə ˈbɪt/; /ə ˌlɪt̬.əl ˈbɪt/",
    }],
  ]) {
    const rows = database
      .prepare(
        `SELECT ipa, region FROM pronunciations
         WHERE word_id = ? ORDER BY region`,
      )
      .all(wordId);
    assert.deepEqual(
      Object.fromEntries(rows.map((row) => [row.region, row.ipa])),
      byRegion,
    );
    assert.equal(
      rows.length,
      2,
      `Exactly one IPA row per region must remain for ${term}.`,
    );
    assert.equal(
      domain.DICTIONARY_PRONUNCIATION_CORRECTIONS.filter(
        (entry) => entry.session === 2 && entry.term === term,
      ).length,
      2,
    );
  }
  const cliticIpa = database
    .prepare(
      `SELECT ipa, region FROM pronunciations
       WHERE word_id = 9 ORDER BY region, ipa`,
    )
    .all();
  assert.deepEqual(
    cliticIpa
      .filter((row) => row.region === "UK")
      .map((row) => row.ipa)
      .sort(),
    ["/s/", "/ɪz/", "/z/"].sort(),
  );
  assert.deepEqual(
    cliticIpa
      .filter((row) => row.region === "US")
      .map((row) => row.ipa)
      .sort(),
    ["/s/", "/ɪz/", "/əz/", "/z/"].sort(),
  );
  const ipaCorrectionRows =
    domain.DICTIONARY_PRONUNCIATION_CORRECTIONS.filter(
      (entry) => "addIpa" in entry,
    );
  assert.equal(
    ipaCorrectionRows.filter((entry) => entry.session !== 2).length,
    19,
  );
  assert.equal(
    ipaCorrectionRows.filter((entry) => entry.session === 2).length,
    20,
  );
  assert.equal(
    auditReport.fieldReview.pronunciations.correctedRecords,
    ipaCorrectionRows.filter((entry) => entry.session === 2).length,
    "The audit's corrected IPA count must match the source-guarded correction rows.",
  );
  assert.equal(
    auditReport.fieldReview.pronunciations.newPronunciationRows,
    ipaCorrectionRows.filter((entry) => entry.session === 2).length,
  );
  assert.ok(
    ipaCorrectionRows
      .every((entry) => entry.sourceUrl.startsWith("https://")),
  );
  console.log(
    "PASS: verified IPA replacements are added once, source-guarded pronunciations remain, and unrelated headwords are untouched.",
  );
})().finally(() => database.close());
