const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { spawnSync } = require("node:child_process");
const { join } = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const {
  loadDictionaryDomain,
  loadTs,
} = require("./test-support.cjs");

const root = join(__dirname, "..");
const index = require("../domain/course-dictionary-index.json");
const domain = loadDictionaryDomain();
const bundledCoursePackage = JSON.parse(
  readFileSync(
    join(root, "assets/offline/vocabflow-courses-v1.coursepack"),
    "utf8",
  ),
);
const courseIds = loadTs(join(root, "domain/course-ids.ts"));
const courseDataPackage = loadTs(join(root, "domain/course-data-package.ts"));
const courseLessonLinks = loadTs(
  join(root, "domain/course-lesson-links.ts"),
);
const courseIndexModule = loadTs(
  join(root, "data/dictionary-course-index.ts"),
  {
    "../domain/dictionary": domain,
    "../domain/course-ids": courseIds,
  },
);
const spelling = loadTs(join(root, "domain/dictionary-suggestions.ts"));
const inflections = loadTs(join(root, "domain/dictionary-inflections.ts"));
const queries = loadTs(join(root, "data/dictionary-queries.ts"), {
  "../domain/dictionary": domain,
  "../domain/dictionary-suggestions": spelling,
  "../domain/dictionary-inflections": inflections,
  "../domain/course-ids": courseIds,
  "./dictionary-course-index": courseIndexModule,
});

function adapter(handle) {
  return {
    execAsync: async (sql) => handle.exec(sql),
    getFirstAsync: async (sql, ...params) => handle.prepare(sql).get(...params),
    getAllAsync: async (sql, ...params) => handle.prepare(sql).all(...params),
    runAsync: async (sql, ...params) => {
      const result = handle.prepare(sql).run(...params);
      return {
        changes: Number(result.changes),
        lastInsertRowId: Number(result.lastInsertRowid),
      };
    },
    withTransactionAsync: async (operation) => {
      handle.exec("BEGIN");
      try {
        await operation();
        handle.exec("COMMIT");
      } catch (error) {
        handle.exec("ROLLBACK");
        throw error;
      }
    },
  };
}

function normalizeTerm(term) {
  return term.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
}

(async () => {
  assert.equal(index.sourceSha256, domain.DICTIONARY.sha256);
  assert.equal(
    courseDataPackage.COURSE_DICTIONARY_INDEX_REVISION,
    index.contentSha256,
    "The startup shortcut revision stays synchronized with the generated course index.",
  );
  assert.equal(
    courseIndexModule.isCourseDictionaryIndexCompatible({
      sourceSha256: domain.BASE_DICTIONARY_SOURCE.sha256,
    }),
    true,
    "The pinned course package targets the exact base source of the expanded dictionary.",
  );
  assert.equal(
    bundledCoursePackage.dictionaryIndex.sourceSha256,
    domain.BASE_DICTIONARY_SOURCE.sha256,
    "The embedded course package must retain its pinned base-source hash.",
  );
  assert.equal(
    courseIndexModule.isCourseDictionaryIndexCompatible(
      bundledCoursePackage.dictionaryIndex,
    ),
    true,
    "The exact embedded package is compatible with this expanded dictionary.",
  );
  assert.equal(
    courseIndexModule.isCourseDictionaryIndexCompatible({
      sourceSha256: "0".repeat(64),
    }),
    false,
    "Unrelated dictionary sources remain incompatible.",
  );
  assert.equal(index.courses.length, 8, "All current course groups are indexed.");
  assert.equal(index.terms.length, 13_417);
  assert.equal(
    index.terms.filter((term) => term.senses?.length).length,
    2_362,
    "Course meanings already available in the expanded dictionary are not duplicated.",
  );
  for (const term of index.terms) {
    for (const courseId of term.courseIds) {
      assert.ok(
        term.lessonIdsByCourse?.[courseId]?.length,
        `${term.term} must link to a lesson in ${courseId}.`,
      );
    }
  }

  const repeatedTermLessons = courseLessonLinks.findCourseLessonsForTerm(
    [
      { id: "lesson-one", questions: [{ term: "offline study" }] },
      { id: "lesson-two", questions: [{ term: "Offline   Study" }] },
      { id: "unrelated", questions: [{ term: "different term" }] },
    ],
    "offline study",
  );
  assert.deepEqual(
    repeatedTermLessons.map((lesson) => lesson.id),
    ["lesson-one", "lesson-two"],
    "Repeated terms offer every matching lesson.",
  );
  assert.deepEqual(
    courseLessonLinks
      .findCourseLessonsForTerm(
        [
          { id: "lesson-one", questions: [{ term: "offline study" }] },
          { id: "lesson-two", questions: [{ term: "offline study" }] },
        ],
        "offline study",
        ["lesson-two"],
      )
      .map((lesson) => lesson.id),
    ["lesson-two"],
    "A dictionary link can restrict matches to the selected course.",
  );

  const buildCheck = spawnSync(
    process.execPath,
    [join(__dirname, "build-course-dictionary-index.cjs"), "--check"],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(
    buildCheck.status,
    0,
    buildCheck.stderr || buildCheck.stdout,
  );

  const addedTerm = index.terms.find(
    (term) =>
      term.senses?.length &&
      !term.courseIds.includes(courseIds.TOEIC_TOPIC_COURSE_ID),
  );
  assert.ok(addedTerm, "The index contains course-only dictionary entries.");
  const handle = new DatabaseSync(":memory:");
  const db = adapter(handle);
  handle.exec(`
    CREATE TABLE words (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      word TEXT NOT NULL,
      lang_code TEXT NOT NULL
    );
    CREATE TABLE definitions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      definition TEXT NOT NULL,
      pos TEXT,
      sub_pos TEXT,
      definition_lang TEXT NOT NULL
    );
    CREATE TABLE word_definitions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      word_id INTEGER NOT NULL,
      definition_id INTEGER NOT NULL,
      example TEXT
    );
    CREATE TABLE pronunciations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      word_id INTEGER NOT NULL,
      ipa TEXT NOT NULL,
      region TEXT
    );
    CREATE TABLE vocabflow_dictionary_provenance (
      word_id INTEGER PRIMARY KEY,
      source_id INTEGER NOT NULL
    );
    CREATE TABLE vocabflow_dictionary_sources (
      source_id INTEGER PRIMARY KEY,
      term_source_id TEXT NOT NULL,
      meaning_source_id TEXT NOT NULL,
      meaning_license TEXT NOT NULL
    );
  `);

  const seededTerms = index.terms.filter(
    (term) => normalizeTerm(term.term) !== normalizeTerm(addedTerm.term),
  );
  for (let offset = 0; offset < seededTerms.length; offset += 250) {
    const chunk = seededTerms.slice(offset, offset + 250);
    handle
      .prepare(
        `INSERT INTO words (word, lang_code) VALUES ${chunk
          .map(() => "(?, 'en')")
          .join(", ")}`,
      )
      .run(...chunk.map((term) => term.term));
  }

  const toeicTerm = index.terms.find((term) =>
    term.courseIds.includes(courseIds.TOEIC_TOPIC_COURSE_ID),
  );
  assert.ok(toeicTerm, "The index includes a tagged TOEIC entry.");
  const toeicEntries = {
    [toeicTerm.term]: {
      definition: "A course-authored TOEIC phrase sense.",
      example: "The example remains part of the course package.",
    },
  };
  await courseIndexModule.applyCourseDictionaryIndex(db, index, toeicEntries);
  const addedWord = handle
    .prepare("SELECT id FROM words WHERE word = ? AND lang_code = 'en'")
    .get(addedTerm.term);
  assert.ok(addedWord, "Missing course words are added to the dictionary.");
  const courseTermQueryPlan = handle
    .prepare(
      `EXPLAIN QUERY PLAN
       SELECT id, word FROM words
       WHERE lang_code = 'en' AND LOWER(TRIM(word)) IN (?)`,
    )
    .all(normalizeTerm(addedTerm.term));
  assert.ok(
    courseTermQueryPlan.some((row) =>
      String(row.detail).includes("idx_vocabflow_words_course_term"),
    ),
    "Course word lookup must use the normalized-term index.",
  );
  assert.equal(
    handle.prepare(
      `SELECT COUNT(*) AS count FROM word_definitions wd
       JOIN definitions d ON d.id = wd.definition_id
       WHERE wd.word_id = ? AND d.definition_lang = 'vi'`,
    ).get(addedWord.id).count,
    addedTerm.senses.length,
    "New dictionary words retain the course meanings and examples.",
  );

  const multiCourseTerm = index.terms.find(
    (term) => term.courseIds.length > 1,
  );
  assert.ok(multiCourseTerm, "Shared words keep every matching course tag.");
  const multiCourseWord = handle
    .prepare("SELECT id FROM words WHERE word = ? AND lang_code = 'en'")
    .get(multiCourseTerm.term);
  assert.equal(
    handle.prepare(
      "SELECT COUNT(*) AS count FROM vocabflow_course_tags WHERE word_id = ?",
    ).get(multiCourseWord.id).count,
    multiCourseTerm.courseIds.length,
  );
  const multiCourseTitles = multiCourseTerm.courseIds.map(
    (id) => index.courses.find((course) => course.id === id).title,
  );
  const unfilteredSharedSearch = await queries.searchInDictionary(
    db,
    multiCourseTerm.term,
  );
  const unfilteredSharedWord = unfilteredSharedSearch.items.find(
    (item) => normalizeTerm(item.term) === normalizeTerm(multiCourseTerm.term),
  );
  assert.ok(unfilteredSharedWord, "Unfiltered search still finds shared course words.");
  assert.deepEqual(
    [...unfilteredSharedWord.courseTags].sort(),
    [...multiCourseTitles].sort(),
    "Filtering support does not remove any course labels from results.",
  );
  for (const courseId of multiCourseTerm.courseIds) {
    const filtered = await queries.searchInDictionary(
      db,
      multiCourseTerm.term,
      0,
      courseId,
    );
    const filteredSharedWord = filtered.items.find(
      (item) => normalizeTerm(item.term) === normalizeTerm(multiCourseTerm.term),
    );
    assert.ok(filteredSharedWord, `The shared word appears in ${courseId}.`);
  }
  const otherCourseId = index.courses.find(
    (course) => !multiCourseTerm.courseIds.includes(course.id),
  )?.id;
  if (otherCourseId) {
    const unrelatedFiltered = await queries.searchInDictionary(
      db,
      multiCourseTerm.term,
      0,
      otherCourseId,
    );
    assert.equal(
      unrelatedFiltered.items.some(
        (item) => normalizeTerm(item.term) === normalizeTerm(multiCourseTerm.term),
      ),
      false,
      "A course filter excludes words that are not tagged for that course.",
    );
  }

  const search = await queries.searchInDictionary(db, addedTerm.term);
  const match = search.items.find(
    (item) => normalizeTerm(item.term) === normalizeTerm(addedTerm.term),
  );
  assert.ok(match);
  assert.deepEqual(
    match.courseTags,
    addedTerm.courseIds.map(
      (id) => index.courses.find((course) => course.id === id).title,
    ),
  );
  const detail = await queries.entryInDictionary(db, match.id);
  assert.deepEqual(detail.courseTags, match.courseTags);
  assert.equal(detail.senses.length, addedTerm.senses.length);
  const toeicWord = handle
    .prepare("SELECT id FROM words WHERE word = ? AND lang_code = 'en'")
    .get(toeicTerm.term);
  assert.ok(toeicWord);
  assert.equal(
    handle.prepare(
      `SELECT COUNT(*) AS count FROM word_definitions wd
       JOIN definitions d ON d.id = wd.definition_id
       WHERE wd.word_id = ? AND d.definition = ?`,
    ).get(toeicWord.id, toeicEntries[toeicTerm.term].definition).count,
    1,
    "Existing dictionary words receive their TOEIC course sense.",
  );

  const firstTagCount = handle
    .prepare("SELECT COUNT(*) AS count FROM vocabflow_course_tags")
    .get().count;
  const firstWordCount = handle
    .prepare("SELECT COUNT(*) AS count FROM words")
    .get().count;
  await courseIndexModule.applyCourseDictionaryIndex(db, index, toeicEntries);
  assert.equal(
    handle.prepare("SELECT COUNT(*) AS count FROM vocabflow_course_tags").get()
      .count,
    firstTagCount,
    "Reapplying the index does not duplicate tags.",
  );
  assert.equal(
    handle.prepare("SELECT COUNT(*) AS count FROM words").get().count,
    firstWordCount,
    "Reapplying the index does not duplicate words.",
  );
  assert.equal(
    handle.prepare(
      `SELECT COUNT(*) AS count FROM word_definitions wd
       JOIN definitions d ON d.id = wd.definition_id
       WHERE wd.word_id = ? AND d.definition = ?`,
    ).get(toeicWord.id, toeicEntries[toeicTerm.term].definition).count,
    1,
    "Reapplying the index does not duplicate TOEIC course senses.",
  );
  handle.close();
  console.log("Course dictionary index checks passed.");
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
