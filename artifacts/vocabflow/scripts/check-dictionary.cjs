const assert = require("node:assert/strict");
const { DatabaseSync, backup } = require("node:sqlite");
const {
  existsSync,
  readFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync,
} = require("node:fs");
const { join, resolve } = require("node:path");
const { tmpdir } = require("node:os");
const { createHash } = require("node:crypto");
const { createRepository, loadTs, loadDictionaryDomain, loadLocalDictionaryAdditions, srs } = require("./test-support.cjs");
const sqliteConnection = loadTs(
  join(__dirname, "../data/sqlite-connection.ts"),
);
const root = mkdtempSync(join(tmpdir(), "vocabflow-dictionary-"));
const source = resolve(
  __dirname,
  "../../../generated-artifacts/dictionary/vocabflow-dictionary-200k.db",
);
const handles = new Set();
const dictionaryWordCountQueries = [];
const dictionaryIntegrityChecks = [];
const dictionaryMaintenanceQueries = [];
let personal;
let embeddedRoot;
let failNextDictionaryRead = false;

function adapter(filename, readOnly = false) {
  const handle = new DatabaseSync(filename, { readOnly });
  handles.add(handle);
  return {
    handle,
    filename,
    execAsync: async (sql) => {
      if (/\b(?:VACUUM|ANALYZE)\b/i.test(sql)) {
        dictionaryMaintenanceQueries.push({ filename, sql });
      }
      handle.exec(sql);
    },
    getFirstAsync: async (sql, ...params) => {
      if (/SELECT COUNT\(\*\) AS count FROM words/i.test(sql)) {
        dictionaryWordCountQueries.push(filename);
      }
      if (/PRAGMA\s+quick_check/i.test(sql)) {
        dictionaryIntegrityChecks.push(filename);
      }
      if (
        failNextDictionaryRead &&
        filename.includes("vocabflow-dictionary-")
      ) {
        failNextDictionaryRead = false;
        throw new Error("temporary SQLite read failure");
      }
      return handle.prepare(sql).get(...params);
    },
    getAllAsync: async (sql, ...params) => handle.prepare(sql).all(...params),
    runAsync: async (sql, ...params) => {
      const result = handle.prepare(sql).run(...params);
      return {
        ...result,
        lastInsertRowId: Number(result.lastInsertRowid),
      };
    },
    closeAsync: async () => {
      handles.delete(handle);
      handle.close();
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

(async () => {
  const domain = loadDictionaryDomain();
  const download = loadTs(join(__dirname, "../domain/dictionary-download.ts"), {
    "./dictionary": domain,
  }, {
    process: { env: { EXPO_PUBLIC_DOMAIN: "vocabflow.test" } },
  });
  const importer = loadTs(join(__dirname, "../domain/dictionary-import.ts"));
  const familyExamples = require("../data/basic-family-example-overrides.json");
  const exampleUpdates = loadTs(
    join(__dirname, "../domain/dictionary-example-updates.ts"),
    {
      "../data/basic-family-example-overrides.json": familyExamples,
    },
  );
  const localAdditionData = loadLocalDictionaryAdditions();
  const localAdditions = loadTs(
    join(__dirname, "../data/dictionary-local-additions.ts"),
    { "../domain/dictionary-local-additions": localAdditionData },
  );
  const pronunciationCorrectionData = loadTs(
    join(__dirname, "../domain/dictionary-pronunciation-corrections.ts"),
  );
  const reviewedCorrectionData = loadTs(
    join(__dirname, "../domain/dictionary-reviewed-corrections.ts"),
  );
  const pronunciationCorrections = loadTs(
    join(__dirname, "../data/dictionary-pronunciation-corrections.ts"),
    {
      "../domain/dictionary-pronunciation-corrections":
        pronunciationCorrectionData,
    },
  );
  const reviewedCorrections = loadTs(
    join(__dirname, "../data/dictionary-reviewed-corrections.ts"),
    {
      "../domain/dictionary-reviewed-corrections": reviewedCorrectionData,
    },
  );
  const courseIndexData = require("../domain/course-dictionary-index.json");
  const courseDataPackage = loadTs(
    join(__dirname, "../domain/course-data-package.ts"),
  );
  const courseIds = loadTs(join(__dirname, "../domain/course-ids.ts"));
  const courseIndexModule = loadTs(
    join(__dirname, "../data/dictionary-course-index.ts"),
    {
      "../domain/dictionary": domain,
      "../domain/course-ids": courseIds,
    },
  );
  const spelling = loadTs(
    join(__dirname, "../domain/dictionary-suggestions.ts"),
  );
  assert.equal(spelling.spellingDistance("recieve", "receive"), 1);
  assert.equal(spelling.spellingDistance("sincth", "since"), 2);
  assert.equal(spelling.suggestionTerm("  HÉLLO  "), "hello");
  assert.ok(
    spelling.spellingVariants("a".repeat(32)).length <=
      spelling.SPELLING_VARIANT_LIMIT,
  );
  const { DICTIONARY, DICTIONARY_PAGE_SIZE } = domain;
  const auditSessionIndex = JSON.parse(
    readFileSync(
      join(__dirname, "../data/dictionary-audit-sessions.json"),
      "utf8",
    ),
  );
  const auditSessionOne = auditSessionIndex.sessions[0];
  const auditSessionTwo = auditSessionIndex.sessions[1];
  const auditSessionReport = JSON.parse(
    readFileSync(
      join(__dirname, "../data/dictionary-audit-reports/session-001.json"),
      "utf8",
    ),
  );
  const auditSessionTwoReport = JSON.parse(
    readFileSync(
      join(__dirname, "../data/dictionary-audit-reports/session-002.json"),
      "utf8",
    ),
  );
  assert.equal(auditSessionIndex.sessionCount, 1000);
  assert.equal(auditSessionIndex.sourceSha256, DICTIONARY.sha256);
  assert.equal(auditSessionOne.session, 1);
  assert.equal(auditSessionOne.termCount, 201);
  assert.equal(auditSessionReport.status, "in_progress");
  assert.equal(auditSessionReport.sourceSha256, DICTIONARY.sha256);
  assert.equal(auditSessionReport.termCount, auditSessionOne.termCount);
  assert.equal(auditSessionTwo.session, 2);
  assert.equal(auditSessionTwo.termCount, 201);
  assert.equal(auditSessionTwo.firstTerm, "8-bit");
  assert.equal(auditSessionTwo.lastTerm, "abase");
  assert.equal(auditSessionTwoReport.status, "in_progress");
  assert.equal(auditSessionTwoReport.sourceSha256, DICTIONARY.sha256);
  assert.equal(auditSessionTwoReport.termCount, auditSessionTwo.termCount);
  assert.equal(auditSessionTwoReport.fieldReview.definitions.correctedSenses, 40);
  assert.equal(
    auditSessionTwoReport.changedTerms.reduce(
      (count, entry) =>
        count +
        entry.changes.filter(
          (change) =>
            change.oldDefinition !== undefined &&
            change.newDefinition !== undefined &&
            change.oldDefinition !== change.newDefinition,
        ).length,
      0,
    ),
    auditSessionTwoReport.fieldReview.definitions.correctedSenses,
    "The report's corrected-sense total must match its per-sense change records.",
  );
  assert.equal(
    new Set(auditSessionTwoReport.changedTerms.map((entry) => entry.term)).size,
    24,
    "The report must count each changed headword once.",
  );
  assert.equal(auditSessionTwoReport.fieldReview.examples.correctedExamples, 26);
  assert.equal(auditSessionTwoReport.fieldReview.examples.addedExamples, 10);
  assert.equal(auditSessionTwoReport.fieldReview.examples.reviewedAndRetained, 13);
  assert.equal(auditSessionTwoReport.fieldReview.examples.examplesRemainingToReview, 174);
  assert.equal(auditSessionTwoReport.fieldReview.examples.totalExamplesAfterOverlay, 223);
  assert.equal(
    auditSessionTwoReport.fieldReview.pronunciations.correctedRecords,
    22,
  );
  assert.equal(
    auditSessionTwoReport.fieldReview.definitions
      .termsCrossCheckedWithWiktionaryDirect,
    22,
  );
  assert.equal(
    auditSessionTwoReport.fieldReview.definitions.termsCrossCheckedWithJPL,
    1,
  );
  assert.equal(
    auditSessionTwoReport.fieldReview.definitions
      .termsCrossCheckedWithOtherDictionaries,
    7,
  );
  assert.equal(
    auditSessionTwoReport.fieldReview.definitions
      .termsNotYetIndependentlyReviewed,
    171,
  );
  assert.equal(auditSessionReport.fieldReview.definitions.correctedSenses, 25);
  assert.equal(
    auditSessionReport.fieldReview.definitions.termsStillWithoutIndependentGloss,
    3,
  );
  assert.equal(auditSessionReport.fieldReview.examples.correctedExamples, 30);
  assert.equal(auditSessionReport.fieldReview.examples.remainingExamples, 9);
  assert.equal(auditSessionReport.fieldReview.pronunciations.correctedRecords, 14);
  assert.equal(
    auditSessionReport.fieldReview.pronunciations.newPronunciationRows,
    19,
  );
  assert.equal(auditSessionReport.pendingHeadwordIdentityReview.length, 3);
  assert.equal(auditSessionReport.pendingPronunciationReview.length, 2);
  assert.equal(
    auditSessionReport.remainingExampleReview.filter(
      (entry) => entry.status === "retained_after_sense_review",
    ).length,
    4,
  );
  assert.equal(
    auditSessionReport.remainingExampleReview.filter(
      (entry) => entry.status === "pending_headword_source",
    ).length,
    5,
  );
  assert.equal(auditSessionReport.pronunciationSourceReproduction.mismatches, 0);
  const reviewedCorrectionEntries =
    reviewedCorrectionData.DICTIONARY_REVIEWED_CORRECTIONS;
  assert.deepEqual(
    [...new Set(auditSessionReport.changedTerms.map((entry) => entry.term))].sort(),
    [
      ...new Set(
        reviewedCorrectionEntries
          .filter((entry) => entry.session !== 2)
          .map((entry) => entry.term),
      ),
    ].sort(),
    "The session report and app correction layer must list the same reviewed terms.",
  );
  assert.deepEqual(
    [...new Set(auditSessionTwoReport.changedTerms.map((entry) => entry.term))].sort(),
    [
      ...new Set(
        reviewedCorrectionEntries
          .filter((entry) => entry.session === 2)
          .map((entry) => entry.term),
      ),
    ].sort(),
    "The second-session report and app correction layer must list the same reviewed terms.",
  );
  const publicUrl =
    `https://vocabflow.test/api/dictionary/asset?v=${DICTIONARY.sha256}`;
  assert.equal(
    download.dictionaryDownloadUrl(),
    publicUrl,
    "The expanded dictionary is served from App Storage without routing through R2.",
  );
  const inflections = loadTs(
    join(__dirname, "../domain/dictionary-inflections.ts"),
  );
  const expectedDownloadChunks = Math.ceil(
    DICTIONARY.bytes / (4 * 1024 * 1024),
  );
  function rangeResponse(source, options, includeContentRange = true) {
    const match = /^bytes=(\d+)-(\d+)$/.exec(options?.headers?.Range ?? "");
    assert.ok(match, "Dictionary downloads request a single byte range");
    const start = Number(match[1]);
    const end = Number(match[2]);
    const headers = {
      "content-length": String(end - start + 1),
    };
    if (includeContentRange) {
      headers["content-range"] =
        `bytes ${start}-${end}/${source.byteLength}`;
    }
    return new Response(source.subarray(start, end + 1), {
      status: 206,
      headers,
    });
  }
  for (const [tag, expected] of [
    ["N", "noun"],
    ["noun", "noun"],
    ["V", "verb"],
    ["A", "adjective"],
    ["D", "adverb"],
    ["adv", "adverb"],
    ["E", "preposition"],
    ["prep", "preposition"],
    ["M", "determiner"],
    ["det", "determiner"],
    ["C", "conjunction"],
    ["idiom", "idiom"],
    ["name", "noun"],
    ["pron", "other"],
    [null, "other"],
    ["", "other"],
    ["unknown", "other"],
  ]) {
    assert.equal(domain.dictionaryPartOfSpeech(tag), expected);
  }
  assert.equal(domain.dictionaryPartOfSpeechLabel("E"), "Preposition");
  assert.equal(domain.dictionaryPartOfSpeechLabel("M", "vi"), "Từ hạn định");
  assert.equal(domain.dictionaryPartOfSpeechLabel(null), "Others");
  assert.equal(
    domain.dictionaryDraft(
      { id: 1, term: "unknown-entry", pronunciations: [] },
      { id: 1, definition: "nghĩa thử", pos: null, subPos: null, example: null },
    ).meaning,
    "(Others) nghĩa thử",
    "Empty source labels remain visible as Others rather than dropping a sense label.",
  );
  const bytes = readFileSync(source);
  assert.equal(bytes.length, DICTIONARY.bytes);
  assert.equal(
    createHash("sha256").update(bytes).digest("hex"),
    DICTIONARY.sha256,
  );
  const queries = loadTs(join(__dirname, "../data/dictionary-queries.ts"), {
    "../domain/dictionary": domain,
    "../domain/dictionary-suggestions": spelling,
    "../domain/dictionary-inflections": inflections,
    "../domain/course-ids": courseIds,
    "./dictionary-course-index": courseIndexModule,
  });
  const reference = adapter(source, true);
  assert.equal(
    reference.handle.prepare("SELECT count(*) AS n FROM words").get().n,
    DICTIONARY.wordCount,
  );
  assert.equal(
    reference.handle.prepare("SELECT count(*) AS n FROM definitions").get().n,
    DICTIONARY.definitionCount,
  );
  assert.equal(
    reference.handle.prepare("SELECT count(*) AS n FROM word_definitions").get()
      .n,
    DICTIONARY.linkCount,
  );
  assert.equal(exampleUpdates.DICTIONARY_EXAMPLE_UPDATES.length, 36);
  for (const update of exampleUpdates.DICTIONARY_EXAMPLE_UPDATES) {
    assert.equal(
      familyExamples[update.lessonId]?.[update.term],
      update.example,
    );
    const source = reference.handle
      .prepare(
        `
      SELECT w.word AS term FROM words w
      JOIN word_definitions wd ON wd.word_id = w.id
      WHERE wd.id = ? AND wd.word_id = ?
    `,
      )
      .get(update.senseId, update.entryId);
    assert.equal(
      source?.term,
      update.term,
      `Không tìm thấy đúng mục gốc cho ${update.term}.`,
    );
  }
  assert.equal(
    reviewedCorrectionData.DICTIONARY_REVIEWED_CORRECTIONS.length,
    75,
  );
  for (const correction of reviewedCorrectionData.DICTIONARY_REVIEWED_CORRECTIONS) {
    const source = reference.handle
      .prepare(
        `SELECT w.word AS term, d.definition, d.pos, d.sub_pos AS subPos,
                wd.example, wd.definition_id AS definitionId
         FROM words w
         JOIN word_definitions wd ON wd.word_id = w.id
         JOIN definitions d ON d.id = wd.definition_id
         WHERE wd.id = ? AND wd.word_id = ?`,
      )
      .get(correction.wordDefinitionId, correction.wordId);
    assert.deepEqual(
      source && {
        term: source.term,
        definition: source.definition,
        pos: source.pos,
        subPos: source.subPos,
        example: source.example,
      },
      {
        term: correction.term,
        definition: correction.originalDefinition,
        pos: correction.originalPos,
        subPos: correction.originalSubPos,
        example: correction.originalExample,
      },
      `Nguồn từ điển của ${correction.term} phải giữ nguyên trước khi áp dụng bản sửa.`,
    );
    assert.ok(
      correction.sourceUrl.startsWith("https://"),
      `Bản sửa ${correction.term} phải ghi nguồn kiểm chứng.`,
    );
    assert.equal(
      correction.exampleProvenance,
      correction.originalExample === correction.correctedExample
        ? "retained"
        : "authored",
      `Nguồn gốc ví dụ của ${correction.term} phải được ghi chính xác.`,
    );
  }
  const result = await queries.searchInDictionary(reference, "  HELLO ");
  const hello = result.items.find((row) => row.term === "hello");
  assert.ok(hello);
  assert.ok(hello.meaning.length);
  const prepositionMatches = await queries.searchInDictionary(
    reference,
    "in",
    0,
    null,
    "preposition",
  );
  const exactPreposition = prepositionMatches.items.find(
    (row) => row.term === "in",
  );
  assert.ok(exactPreposition, "A selected part of speech can find its headword.");
  assert.ok(exactPreposition.meaning.length);
  assert.ok(
    reference.handle.prepare(
      `SELECT d.pos FROM word_definitions wd
       JOIN definitions d ON d.id = wd.definition_id
       WHERE wd.word_id = ? AND d.definition = ?`,
    ).all(exactPreposition.id, exactPreposition.meaning)
      .some((row) => domain.dictionaryPartOfSpeech(row.pos) === "preposition"),
    "The displayed meaning belongs to the selected part of speech.",
  );
  assert.ok(
    prepositionMatches.items.every((row) =>
      reference.handle.prepare(
        `SELECT d.pos FROM word_definitions wd
         JOIN definitions d ON d.id = wd.definition_id
         WHERE wd.word_id = ?`,
      ).all(row.id)
        .some((sense) => domain.dictionaryPartOfSpeech(sense.pos) === "preposition"),
    ),
    "Every listed headword has a matching sense.",
  );
  const filterFixture = new DatabaseSync(":memory:");
  filterFixture.exec(`
    CREATE TABLE words (id INTEGER PRIMARY KEY, word TEXT, lang_code TEXT);
    CREATE TABLE definitions (
      id INTEGER PRIMARY KEY, definition TEXT, pos TEXT, sub_pos TEXT,
      definition_lang TEXT
    );
    CREATE TABLE word_definitions (
      id INTEGER PRIMARY KEY, word_id INTEGER, definition_id INTEGER, example TEXT
    );
    CREATE TABLE vocabflow_course_tags (
      word_id INTEGER, course_id TEXT, course_title TEXT
    );
    INSERT INTO words VALUES (1, 'survey', 'en'), (2, 'surveyor', 'en'), (3, 'surviving', 'en');
    INSERT INTO definitions VALUES
      (1, 'một cuộc khảo sát', 'n', NULL, 'vi'),
      (2, 'khảo sát, xem xét', 'v', NULL, 'vi'),
      (3, 'người khảo sát', 'n', NULL, 'vi'),
      (4, 'đang sống sót', 'v', NULL, 'vi');
    INSERT INTO word_definitions VALUES
      (1, 1, 1, NULL), (2, 1, 2, NULL), (3, 2, 3, NULL), (4, 3, 4, NULL);
    INSERT INTO vocabflow_course_tags VALUES
      (1, 'ielts-topic-vocabulary-v1', 'IELTS'),
      (2, 'ielts-topic-vocabulary-v1', 'IELTS');
  `);
  const filterFixtureDb = {
    getFirstAsync: async (sql, ...params) => filterFixture.prepare(sql).get(...params),
    getAllAsync: async (sql, ...params) => filterFixture.prepare(sql).all(...params),
  };
  const courseAndNounMatches = await queries.searchInDictionary(
    filterFixtureDb,
    "surv",
    0,
    "ielts-topic-vocabulary-v1",
    "noun",
  );
  assert.deepEqual(
    courseAndNounMatches.items.map((row) => row.term),
    ["survey", "surveyor"],
    "Course and part-of-speech filters both constrain the headword list.",
  );
  assert.equal(
    courseAndNounMatches.items.find((row) => row.term === "survey").meaning,
    "một cuộc khảo sát",
    "Combined filtering shows the matching noun sense, not the first unrelated verb sense.",
  );
  filterFixture.close();
  const recommended = await queries.randomUnlearnedInDictionary(
    reference,
    new Set(["hello"]),
  );
  assert.ok(recommended, "An unsaved word with a definition is suggested.");
  assert.ok(recommended.meaning);
  assert.notEqual(
    recommended.term.toLocaleLowerCase("en"),
    "hello",
    "The suggested word excludes a word already in the learner's notebook.",
  );
  assert.deepEqual(await queries.searchInDictionary(reference, ""), {
    items: [],
    hasMore: false,
  });
  assert.equal(
    DICTIONARY_PAGE_SIZE,
    20,
    "Dictionary result pages are capped at twenty entries.",
  );
  assert.equal(
    (await queries.searchInDictionary(reference, "' OR 1=1--")).items.length,
    0,
  );
  assert.ok(
    (await queries.searchInDictionary(reference, "%")).items.every((row) =>
      row.term.startsWith("%"),
    ),
  );
  assert.ok(
    (await queries.searchInDictionary(reference, "_")).items.every((row) =>
      row.term.startsWith("_"),
    ),
  );
  await assert.rejects(
    queries.searchInDictionary(reference, "a", -1),
    /không hợp lệ/,
  );
  await assert.rejects(
    queries.searchInDictionary(reference, "a".repeat(201)),
    /200/,
  );
  await assert.rejects(
    queries.searchInDictionary(reference, "a", 0, null, "invalid"),
    /từ loại/i,
  );
  const first = await queries.searchInDictionary(reference, "a");
  const next = await queries.searchInDictionary(
    reference,
    "a",
    DICTIONARY_PAGE_SIZE,
  );
  assert.equal(first.items.length, DICTIONARY_PAGE_SIZE);
  assert.equal(first.hasMore, true);
  assert.ok(
    next.items.every((row) => !first.items.some((old) => old.id === row.id)),
  );
  const filteredFirst = await queries.searchInDictionary(
    reference,
    "a",
    0,
    null,
    "noun",
  );
  const filteredNext = await queries.searchInDictionary(
    reference,
    "a",
    DICTIONARY_PAGE_SIZE,
    null,
    "noun",
  );
  assert.equal(filteredFirst.items.length, DICTIONARY_PAGE_SIZE);
  assert.ok(filteredFirst.hasMore);
  assert.ok(
    filteredNext.items.every(
      (row) => !filteredFirst.items.some((old) => old.id === row.id),
    ),
    "Part-of-speech filtering preserves stable pagination.",
  );
  const entry = await queries.entryInDictionary(reference, hello.id);
  assert.ok(entry.partsOfSpeech.length > 0);
  const lookupWordId = (term) =>
    reference.handle
      .prepare("SELECT id FROM words WHERE word = ? ORDER BY id LIMIT 1")
      .get(term)?.id;
  const unfoldedRoots = await queries.inflectionRootsInDictionary(
    reference,
    lookupWordId("unfolded"),
  );
  assert.deepEqual(
    unfoldedRoots.map((root) => root.term),
    ["unfold"],
    "An explicit past-tense definition links unfolded to its local root entry.",
  );
  const studiesRoots = await queries.inflectionRootsInDictionary(
    reference,
    lookupWordId("studies"),
  );
  assert.ok(
    studiesRoots.some((root) => root.term === "study"),
    "An explicit third-person singular definition links studies to study.",
  );
  const axesRoots = await queries.inflectionRootsInDictionary(
    reference,
    lookupWordId("axes"),
  );
  for (const root of ["axe", "ax", "axis"]) {
    assert.ok(
      axesRoots.some((candidate) => candidate.term === root),
      `The explicit plural definition links axes to ${root}.`,
    );
  }
  assert.deepEqual(
    await queries.inflectionRootsInDictionary(reference, lookupWordId("news")),
    [],
    "A matching suffix without a grammatical-form definition does not create a root link.",
  );
  const multi = reference.handle
    .prepare(
      `SELECT wd.word_id AS id, COUNT(*) AS n
    FROM word_definitions wd JOIN definitions d ON d.id=wd.definition_id
    GROUP BY wd.word_id HAVING COUNT(*) > 30 AND COUNT(DISTINCT d.pos) > 1
    ORDER BY n DESC LIMIT 1`,
    )
    .get();
  assert.ok(multi);
  const rawSenses = reference.handle
    .prepare(
      `SELECT wd.id,d.pos FROM word_definitions wd
    JOIN definitions d ON d.id=wd.definition_id WHERE wd.word_id=? ORDER BY wd.id`,
    )
    .all(multi.id);
  const expectedParts = [
    ...new Set(rawSenses.map((row) => domain.dictionaryPartOfSpeech(row.pos))),
  ].sort();
  const firstType = domain.dictionaryPartOfSpeech(rawSenses[0].pos);
  const firstPage = await queries.entryInDictionary(
    reference,
    multi.id,
    0,
    "first",
  );
  assert.equal(firstPage.partsOfSpeech[0], firstType);
  const firstIds = rawSenses
    .filter((row) => domain.dictionaryPartOfSpeech(row.pos) === firstType)
    .map((row) => row.id);
  assert.deepEqual(
    firstPage.senses.map((row) => row.id),
    firstIds.slice(0, DICTIONARY_PAGE_SIZE),
    "Auto default must filter before LIMIT, using the earliest source sense",
  );
  const since = (
    await queries.searchInDictionary(reference, "since")
  ).items.find((row) => row.term === "since");
  assert.ok(since);
  const sinceDefault = await queries.entryInDictionary(
    reference,
    since.id,
    0,
    "first",
  );
  assert.equal(sinceDefault.partsOfSpeech[0], "adverb");
  assert.ok(
    sinceDefault.senses.every(
      (row) => domain.dictionaryPartOfSpeech(row.pos) === "adverb",
    ),
  );
  const prepositionId = lookupWordId("in");
  const prepositionEntry = await queries.entryInDictionary(
    reference,
    prepositionId,
    0,
    ["preposition"],
  );
  assert.ok(prepositionEntry.partsOfSpeech.includes("preposition"));
  assert.ok(prepositionEntry.senses.length);
  assert.ok(
    prepositionEntry.senses.every(
      (row) => domain.dictionaryPartOfSpeech(row.pos) === "preposition",
    ),
    "Filtering a headword with multiple senses returns only its preposition senses.",
  );
  const determinerId = lookupWordId("one");
  const determinerEntry = await queries.entryInDictionary(
    reference,
    determinerId,
    0,
    ["determiner"],
  );
  assert.ok(determinerEntry.partsOfSpeech.includes("determiner"));
  const numeralSense = determinerEntry.senses.find(
    (row) => row.pos?.trim().toLowerCase() === "m",
  );
  assert.ok(numeralSense, "Numeral source senses are included in the determiner group.");
  const determinerDraft = await queries.draftInDictionary(
    reference,
    determinerId,
    numeralSense.id,
  );
  assert.ok(
    determinerDraft.meaning.startsWith("(Determiner) "),
    "Saved meanings use the same normalized type label as the filter.",
  );
  for (const selected of [
    ["verb"],
    ["noun", "verb"],
    ["adverb"],
    ["idiom"],
    ["other"],
  ]) {
    const expectedIds = rawSenses
      .filter((row) =>
        selected.includes(domain.dictionaryPartOfSpeech(row.pos)),
      )
      .map((row) => row.id);
    const received = [];
    let page;
    do {
      page = await queries.entryInDictionary(
        reference,
        multi.id,
        received.length,
        selected,
      );
      assert.deepEqual(
        [...page.partsOfSpeech].sort(),
        expectedParts,
        "Choices must include types from every page, not just selected results",
      );
      received.push(...page.senses.map((row) => row.id));
      assert.ok(!page.hasMore || page.senses.length === DICTIONARY_PAGE_SIZE);
    } while (page.hasMore);
    assert.deepEqual(
      received,
      expectedIds,
      "Pagination must happen after the union of selected POS filters",
    );
  }
  const absentType = domain.DICTIONARY_PARTS.find(
    (part) => !entry.partsOfSpeech.includes(part.id),
  );
  assert.ok(absentType);
  const emptyFiltered = await queries.entryInDictionary(
    reference,
    hello.id,
    0,
    [absentType.id],
  );
  assert.equal(emptyFiltered.senses.length, 0);
  assert.equal(emptyFiltered.hasMore, false);
  assert.deepEqual(emptyFiltered.partsOfSpeech, entry.partsOfSpeech);
  await assert.rejects(
    queries.entryInDictionary(reference, hello.id, 0, ["invalid"]),
    /Bộ lọc/,
  );
  assert.ok(entry.pronunciations.length && entry.senses.length);
  const sense = entry.senses.at(-1);
  const draft = await queries.draftInDictionary(reference, hello.id, sense.id);
  assert.equal(draft.term, hello.term);
  assert.ok(draft.meaning.includes(sense.definition));
  assert.equal(draft.example, sense.example ?? "");
  assert.equal(draft.ipa, domain.formatDictionaryPronunciations(entry.pronunciations));
  assert.ok(draft.note.includes("CC BY-SA"));
  const wordNetWord = reference.handle
    .prepare(
      `SELECT w.id, w.word AS term
       FROM words AS w
       JOIN vocabflow_dictionary_provenance AS p ON p.word_id = w.id
        JOIN vocabflow_dictionary_sources AS s ON s.source_id = p.source_id
        WHERE s.meaning_source_id LIKE 'oewn-2024-gloss+%'
       ORDER BY w.word COLLATE NOCASE, w.id
       LIMIT 1`,
    )
    .get();
  assert.ok(wordNetWord, "The expanded database contains a provenance-tagged WordNet term.");
  const wordNetEntry = await queries.entryInDictionary(reference, wordNetWord.id);
  assert.deepEqual(
    [...new Set(wordNetEntry.pronunciations.map((row) => row.region))].sort(),
    ["UK", "US"],
    "Every added term exposes both explicit IPA regions and no unlabeled third row.",
  );
  assert.ok(wordNetEntry.sourceNote.includes("Open English WordNet 2024"));
  const wordNetDraft = await queries.draftInDictionary(
    reference,
    wordNetWord.id,
    wordNetEntry.senses[0].id,
  );
  assert.ok(wordNetDraft.note.includes("AI dịch từ gloss"));
  assert.equal(wordNetDraft.example, "", "WordNet examples are never imported.");
  await assert.rejects(
    queries.draftInDictionary(reference, hello.id, 1),
    /Không tìm thấy/,
  );
  await assert.rejects(
    queries.entryInDictionary(reference, -1),
    /không hợp lệ/,
  );

  personal = createRepository(root);
  assert.equal(
    (await personal.repo.listWords()).length,
    0,
    "Lookup/draft must never auto-save",
  );
  await personal.repo.saveWord(draft);
  const [word] = await personal.repo.listWords();
  assert.equal(word.term, draft.term);
  assert.equal(word.meaning, draft.meaning);
  assert.equal(word.level, 1);
  assert.equal(srs.isDue(word, "2026-01-01"), true);
  await personal.repo.recordReview(word.id, true, 0);
  await personal.repo.setWordFrozen(word.id, true);
  const snapshot = (await personal.repo.listWords())[0];
  await assert.rejects(
    personal.repo.saveWord({ ...draft, term: " HELLO " }),
    /đã có/,
  );
  assert.deepEqual(
    (await personal.repo.listWords())[0],
    snapshot,
    "Duplicate import cannot reset content, progress, or freeze",
  );

  // Exercise production initialization, backed by real Node SQLite.
  const { sha256 } = await import("@noble/hashes/sha2.js");
  let downloads = 0;
  let nextDeserializeFailure = null;
  const deleted = [];
  const sqlite = {
    openDatabaseAsync: async (filename) => adapter(join(root, filename)),
    importDatabaseFromAssetAsync: async () => {},
    deserializeDatabaseAsync: async (data) => {
      if (nextDeserializeFailure) {
        const failure = nextDeserializeFailure;
        nextDeserializeFailure = null;
        throw failure;
      }
      assert.equal(
        data[18],
        1,
        "Memory import must not retain a WAL write-format header",
      );
      assert.equal(
        data[19],
        1,
        "Memory import must not retain a WAL read-format header",
      );
      const filename = join(root, "import-source.db");
      writeFileSync(filename, data);
      return adapter(filename);
    },
    backupDatabaseAsync: async ({ sourceDatabase, destDatabase }) =>
      backup(sourceDatabase.handle, destDatabase.filename),
    deleteDatabaseAsync: async (filename) => {
      deleted.push(filename);
      assert.ok(
        filename.startsWith("vocabflow-dictionary-"),
        "Never delete personal storage",
      );
      rmSync(join(root, filename), { force: true });
    },
  };
  function repository(fetch, pageOrigin, bundledAssetId = null, databaseRoot = root) {
    const isWeb = Boolean(pageOrigin);
    const files = new Map();
    const startupTimings = [];
    const sqliteDirectory = join(databaseRoot, "SQLite");
    mkdirSync(sqliteDirectory, { recursive: true });
    let courseBundleLoads = 0;
    let assetImportCalls = 0;
    const pathFor = (parts) =>
      parts
        .map((part) =>
          typeof part === "object" && part !== null ? part.path : String(part),
        )
        .join("/");
    const localPathFor = (value) =>
      value.startsWith("file://")
        ? decodeURIComponent(new URL(value).pathname)
        : value;
    class MockDirectory {
      constructor(...parts) {
        this.path = pathFor(parts);
      }
      get exists() {
        return true;
      }
      create() {}
    }
    class MockFile {
      constructor(...parts) {
        if (isWeb) {
          throw new Error("expo-file-system is not supported on web");
        }
        this.path = localPathFor(pathFor(parts));
      }
      get uri() {
        return this.path;
      }
      get exists() {
        return files.has(this.path) || existsSync(this.path);
      }
      get size() {
        return files.get(this.path)?.byteLength ??
          (existsSync(this.path) ? statSync(this.path).size : 0);
      }
      delete() {
        files.delete(this.path);
        rmSync(this.path, { force: true });
      }
      create() {
        files.set(this.path, Buffer.alloc(0));
      }
      open(mode) {
        const data = files.get(this.path);
        return {
          readBytes: async (length) => new Uint8Array(data.subarray(0, length)),
          writeBytes: async (chunk) => {
            const current = files.get(this.path);
            files.set(
              this.path,
              Buffer.concat([current, Buffer.from(chunk)]),
            );
          },
          close() {},
        };
      }
      async digest() {
        return createHash("sha256").update(files.get(this.path)).digest("hex");
      }
    }
    MockFile.downloadFileAsync = async (url, destination, options) => {
      const response = await fetch(url, { signal: options?.signal });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      files.set(destination.path, Buffer.from(await response.arrayBuffer()));
      options?.onProgress?.({
        bytesWritten: files.get(destination.path).byteLength,
        totalBytes: files.get(destination.path).byteLength,
      });
      return new MockFile(destination.path);
    };
    const fileSystem = {
      File: MockFile,
      Directory: MockDirectory,
      FileMode: { ReadOnly: "r", WriteOnly: "w" },
      Paths: {
        cache: new MockDirectory("cache"),
          document: new MockDirectory(databaseRoot),
      },
    };
    const offlineCourseBundle = {
      dictionaryIndex: courseIndexData,
      courses: [],
    };
    const openTestDatabase = async (
      filename,
      _options,
      directory = `file://${sqliteDirectory}`,
    ) => {
      const path = join(localPathFor(directory), filename);
      const downloadedBytes = files.get(path);
      if (downloadedBytes) writeFileSync(path, downloadedBytes);
      return adapter(path);
    };
    const deleteTestDatabase = async (
      filename,
      directory = `file://${sqliteDirectory}`,
    ) => {
      if (!filename.endsWith(".download")) deleted.push(filename);
      assert.ok(
        filename.startsWith("vocabflow-dictionary-"),
        "Never delete personal storage",
      );
      const path = join(localPathFor(directory), filename);
      files.delete(path);
      rmSync(path, { force: true });
      rmSync(`${path}-journal`, { force: true });
      rmSync(`${path}-wal`, { force: true });
      rmSync(`${path}-shm`, { force: true });
    };
    const activeSqlite = {
      ...sqlite,
      defaultDatabaseDirectory: `file://${sqliteDirectory}`,
      openDatabaseAsync: openTestDatabase,
      deleteDatabaseAsync: deleteTestDatabase,
      ...(bundledAssetId == null
        ? {}
        : {
            importDatabaseFromAssetAsync: async (filename, sourceOptions) => {
              assetImportCalls += 1;
              assert.equal(sourceOptions.assetId, bundledAssetId);
              writeFileSync(
                join(sqliteDirectory, filename),
                readFileSync(
                  join(__dirname, "../assets/offline/vocabflow-dictionary.db"),
                ),
              );
            },
          }),
    };
    const loadedRepository = loadTs(
      join(__dirname, "../data/dictionary.ts"),
      {
        "expo-sqlite": activeSqlite,
        "../assets/offline/vocabflow-dictionary.db": bundledAssetId,
        "expo-file-system": fileSystem,
        "@noble/hashes/sha2.js": { sha256 },
        "../domain/dictionary": domain,
        "../domain/course-data-package": courseDataPackage,
        "../domain/dictionary-download": download,
        "../domain/dictionary-import": importer,
        "../domain/dictionary-example-updates": exampleUpdates,
        "../domain/dictionary-local-additions": localAdditionData,
        "./dictionary-local-additions": localAdditions,
        "../domain/dictionary-pronunciation-corrections":
          pronunciationCorrectionData,
        "./dictionary-pronunciation-corrections": pronunciationCorrections,
        "../domain/dictionary-reviewed-corrections":
          reviewedCorrectionData,
        "./dictionary-reviewed-corrections": reviewedCorrections,
        "./dictionary-course-index": courseIndexModule,
        "./offline-course-data": {
          getOfflineCourseBundle: async () => {
            courseBundleLoads += 1;
            return offlineCourseBundle;
          },
        },
        "../domain/course-ids": courseIds,
        "./dictionary-queries": queries,
        "./sqlite-connection": sqliteConnection,
        "react-native": { Platform: { OS: isWeb ? "web" : "android" } },
      },
      {
        fetch,
        process: { env: { EXPO_PUBLIC_DOMAIN: "unused.invalid" } },
        document: pageOrigin ? {} : undefined,
        globalThis: pageOrigin
          ? { location: { origin: pageOrigin } }
          : globalThis,
        console: {
          info: (...args) => startupTimings.push(args.join(" ")),
          warn: (...args) => startupTimings.push(args.join(" ")),
        },
      },
    );
    loadedRepository.getCourseBundleLoads = () => courseBundleLoads;
    loadedRepository.getAssetImportCalls = () => assetImportCalls;
    loadedRepository.getStartupTimings = () => startupTimings;
    return loadedRepository;
  }
  const stages = [];
  let repo = repository(async (url, options) => {
    assert.equal(
      url,
      publicUrl,
      "Browser must bypass private development-host authentication for public data",
    );
    assert.equal(
      options.credentials,
      "omit",
      "Public browser dictionary downloads do not send account cookies",
    );
    downloads++;
    const response = rangeResponse(bytes, options, false);
    assert.equal(
      response.headers.get("content-range"),
      null,
      "Browser responses can hide Content-Range when the host does not expose it to CORS",
    );
    return response;
  }, "https://phone.expo.example");
  embeddedRoot = mkdtempSync(join(tmpdir(), "vocabflow-embedded-dictionary-"));
  const downloadsBeforeEmbeddedInstall = downloads;
  const embeddedRepo = repository(
    async () => {
      downloads++;
      throw new Error("Bundled Android dictionary must not use the network.");
    },
    null,
    1,
    embeddedRoot,
  );
  const dictionaryImplementation = readFileSync(
    join(__dirname, "../data/dictionary.ts"),
    "utf8",
  );
  assert.doesNotMatch(
    dictionaryImplementation,
    /readBytes\(\s*DICTIONARY\.bytes\s*\)/,
    "Native dictionary imports must not load the full SQLite file into JavaScript.",
  );
  assert.deepEqual(
    await embeddedRepo.getOfflineDictionaryStatus(),
    { state: "installed", bytes: DICTIONARY.bytes },
    "A fresh Android install imports the verified APK database without network access.",
  );
  assert.equal(
    downloads,
    downloadsBeforeEmbeddedInstall,
    "The embedded Android database never starts a download.",
  );
  assert.equal(
    embeddedRepo.getAssetImportCalls(),
    1,
    "A fresh install copies the embedded SQLite asset once.",
  );
  const coldStartupTimings = embeddedRepo.getStartupTimings();
  const reopenedEmbeddedRepo = repository(
    async () => {
      throw new Error("Reopening an installed Android dictionary must stay offline.");
    },
    null,
    1,
    embeddedRoot,
  );
  const reopenedEmbeddedDb = await reopenedEmbeddedRepo.openDictionary();
  await reopenedEmbeddedRepo.searchDictionary("amend");
  for (const correction of reviewedCorrectionData.DICTIONARY_REVIEWED_CORRECTIONS) {
    const applied = await reopenedEmbeddedDb.getFirstAsync(
      `SELECT d.definition, d.pos, wd.example
       FROM word_definitions wd
       JOIN definitions d ON d.id = wd.definition_id
       WHERE wd.id = ? AND wd.word_id = ?`,
      correction.wordDefinitionId,
      correction.wordId,
    );
    assert.equal(
      applied?.pos,
      correction.correctedPos ?? correction.originalPos,
      `Từ loại của ${correction.term} phải khớp với bản sửa đã duyệt.`,
    );
    assert.equal(
      applied?.definition,
      correction.correctedDefinition,
      `Nghĩa sửa của ${correction.term} phải được áp dụng khi cài từ điển offline.`,
    );
    assert.equal(
      applied?.example,
      correction.correctedExample,
      `Ví dụ sửa của ${correction.term} phải được áp dụng khi cài từ điển offline.`,
    );
    const original = reference.handle
      .prepare(
        "SELECT definition_id FROM word_definitions WHERE id = ? AND word_id = ?",
      )
      .get(correction.wordDefinitionId, correction.wordId);
    const originalDefinition = await reopenedEmbeddedDb.getFirstAsync(
      "SELECT definition FROM definitions WHERE id = ?",
      original.definition_id,
    );
    assert.equal(
      originalDefinition?.definition,
      correction.originalDefinition,
      `Không được sửa trực tiếp nghĩa dùng chung của ${correction.term}.`,
    );
  }
  assert.equal(
    (
      await reopenedEmbeddedDb.getFirstAsync("PRAGMA user_version")
    ).user_version,
    Number.parseInt(DICTIONARY.sha256.slice(0, 7), 16),
    "The persistent user_version marker identifies the installed dictionary source.",
  );
  assert.equal(
    reopenedEmbeddedRepo.getAssetImportCalls(),
    0,
    "A new app process reopens the persisted database instead of copying it from the APK again.",
  );
  assert.equal(
    reopenedEmbeddedRepo.getCourseBundleLoads(),
    0,
    "A new app process skips decoding the course bundle when its index revision is current.",
  );
  await reopenedEmbeddedDb.closeAsync();
  const warmStartupTimings = reopenedEmbeddedRepo.getStartupTimings();
  assert.ok(
    coldStartupTimings.some((line) => line.includes("[DictionaryStartup] asset-copy ")),
    "Cold installation reports how long the APK asset copy takes.",
  );
  assert.ok(
    warmStartupTimings.some((line) =>
      line.includes("[DictionaryStartup] asset-copy-skipped "),
    ),
    "A matching database version skips the asset copy on reopen.",
  );
  assert.ok(
    warmStartupTimings.some((line) =>
      line.includes("[DictionaryStartup] first-prefix-search "),
    ),
    "The first actual prefix search reports its own elapsed time.",
  );
  console.log(
    "Dictionary startup timings from Node SQLite regression harness " +
      "(not Samsung device measurements):",
  );
  console.log(`cold import: ${coldStartupTimings.join(" | ")}`);
  console.log(`warm reopen/search: ${warmStartupTimings.join(" | ")}`);
  const waiting = [];
  assert.deepEqual(
    await repo.getOfflineDictionaryStatus(),
    { state: "missing", bytes: 0 },
    "Browser status checks use SQLite and never construct unsupported Expo File objects",
  );
  assert.equal(downloads, 0, "Checking browser status does not download");
  await assert.rejects(
    repo.openDictionary((stage) => waiting.push(stage)),
    /Cần xác nhận/,
  );
  assert.deepEqual(waiting, ["checking", "awaiting-consent"]);
  assert.equal(
    downloads,
    0,
    "Opening a dictionary screen must not spend mobile data",
  );
  await assert.rejects(repo.searchDictionary("hello"), /Cần xác nhận/);
  await assert.rejects(repo.getDictionaryEntry(hello.id), /Cần xác nhận/);
  await assert.rejects(
    repo.getDictionaryDraft(hello.id, sense.id),
    /Cần xác nhận/,
  );
  await assert.rejects(repo.suggestDictionary("helo"), /Cần xác nhận/);
  await assert.rejects(
    repo.getDictionaryPronunciationsForTerms(["regional-only"]),
    /Cần xác nhận/,
    "Pronunciation lookup must use the bundled dictionary and cannot bypass its download consent.",
  );
  assert.equal(
    downloads,
    0,
    "Deep links and background readers cannot bypass consent",
  );
  assert.equal(
    deleted.length,
    0,
    "Waiting for permission does not delete any cache",
  );
  const loaded = await repo.openDictionary((stage) => stages.push(stage), {
    allowDownload: true,
  });
  assert.deepEqual(stages, [
    "checking",
    "downloading",
    "verifying",
    "importing",
    "validating-import",
    "updating-content",
    "saving",
    "indexing-courses",
    "ready",
  ]);
  assert.equal(downloads, expectedDownloadChunks);
  assert.deepEqual(
    await repo.getOfflineDictionaryStatus(),
    { state: "installed", bytes: DICTIONARY.bytes },
    "An installed browser SQLite dictionary is recognized without FileSystem",
  );
  const pronunciationProgress = [];
  const bulkPronunciations = await repo.getDictionaryPronunciationsForTerms(
    ["hello", "water"],
    (completed, total) => pronunciationProgress.push({ completed, total }),
  );
  assert.ok(bulkPronunciations.get("hello"));
  assert.ok(bulkPronunciations.get("water"));
  assert.deepEqual(pronunciationProgress.at(-1), { completed: 2, total: 2 });
  for (const update of exampleUpdates.DICTIONARY_EXAMPLE_UPDATES) {
    const stored = await loaded.getFirstAsync(
      "SELECT example FROM word_definitions WHERE id = ? AND word_id = ?",
      update.senseId,
      update.entryId,
    );
    assert.equal(
      stored?.example,
      update.example,
      `Ví dụ ${update.term} phải được lưu trong từ điển offline.`,
    );
  }
  for (const correction of reviewedCorrectionData.DICTIONARY_REVIEWED_CORRECTIONS) {
    const applied = await loaded.getFirstAsync(
      `SELECT d.definition, wd.example
       FROM word_definitions wd
       JOIN definitions d ON d.id = wd.definition_id
       WHERE wd.id = ? AND wd.word_id = ?`,
      correction.wordDefinitionId,
      correction.wordId,
    );
    assert.equal(
      applied?.definition,
      correction.correctedDefinition,
      `Nghĩa sửa của ${correction.term} phải xuất hiện trong kho từ điển offline.`,
    );
    assert.equal(
      applied?.example,
      correction.correctedExample,
      `Ví dụ sửa của ${correction.term} phải xuất hiện trong kho từ điển offline.`,
    );
  }
  for (const [typo, expected] of [
    ["sincth", "since"],
    ["helo", "hello"],
    ["recieve", "receive"],
    ["langauge", "language"],
    ["xello", "hello"],
  ]) {
    let reads = 0;
    const results = await queries.suggestInDictionary(
      {
        getAllAsync: async (sql, ...parameters) => {
          reads++;
          return loaded.getAllAsync(sql, ...parameters);
        },
      },
      typo,
    );
    assert.ok(
      results.some((item) => item.term.toLowerCase() === expected),
      `${typo} should suggest ${expected}: ${results.map((item) => item.term).join(", ")}`,
    );
    assert.ok(results.length <= 10);
    assert.equal(
      new Set(results.map((item) => item.term.toLowerCase())).size,
      results.length,
    );
    assert.ok(
      reads <= Math.ceil(spelling.SPELLING_VARIANT_LIMIT / 160) + 2,
      "Every fuzzy lookup has a bounded number of indexed probes",
    );
  }
  assert.match(
    loaded.handle
      .prepare(
        "EXPLAIN QUERY PLAN SELECT id,word FROM words WHERE word COLLATE NOCASE IN (?)",
      )
      .all("hello")
      .map((row) => row.detail)
      .join(" "),
    /SEARCH.*idx_vocabflow_words_nocase/i,
  );
  for (const query of [
    "",
    "%",
    "_",
    "' OR 1=1--",
    "a".repeat(33),
    "zzzzzzzz",
  ]) {
    assert.deepEqual(await repo.suggestDictionary(query), []);
  }
  assert.match(
    loaded.handle
      .prepare(
        "EXPLAIN QUERY PLAN SELECT id FROM words WHERE word LIKE ? ORDER BY word COLLATE NOCASE,id",
      )
      .all("a%")
      .map((row) => row.detail)
      .join(" "),
    /idx_vocabflow_words_nocase/,
  );
  await assert.rejects(loaded.runAsync("DELETE FROM words"), /readonly/);
  await loaded.closeAsync();

  // Exercise the Expo Go file-writing path: each range is appended before
  // integrity verification and SQLite import.
  const nativeCacheName = `vocabflow-dictionary-${DICTIONARY.sha256.slice(0, 16)}.db`;
  rmSync(join(root, "SQLite", nativeCacheName), { force: true });
  let nativeRangeRequests = 0;
  repo = repository(async (url, options) => {
    assert.equal(url, publicUrl);
    assert.equal(options.credentials, "omit");
    nativeRangeRequests++;
    return rangeResponse(bytes, options);
  });
  const unsubscribeFromDownload = repo.subscribeToOfflineDictionaryDownload(
    () => {},
  );
  const nativeDownloadTask = repo.downloadOfflineDictionary();
  assert.equal(
    repo.getOfflineDictionaryDownloadSnapshot().state,
    "downloading",
    "The transfer state is published outside the Settings screen.",
  );
  unsubscribeFromDownload();
  assert.strictEqual(
    repo.downloadOfflineDictionary(),
    nativeDownloadTask,
    "Reopening Settings reuses the active transfer instead of starting another.",
  );
  await nativeDownloadTask;
  assert.equal(
    repo.getOfflineDictionaryDownloadSnapshot().state,
    "completed",
    "The transfer completes after its screen subscriber unmounts.",
  );
  assert.equal(nativeRangeRequests, expectedDownloadChunks);
  const nativeDictionary = await repo.openDictionary();
  const baseTerms = new Set(
    reference.handle
      .prepare("SELECT word FROM words WHERE lang_code = 'en'")
      .all()
      .map((row) => row.word.trim().replace(/\s+/g, " ").toLocaleLowerCase("en")),
  );
  const newLocalTerms = new Set(
    localAdditionData.ALL_LOCAL_DICTIONARY_ADDITIONS.map((entry) =>
      entry.term.trim().replace(/\s+/g, " ").toLocaleLowerCase("en"),
    ),
  );
  const newCourseTerms = new Set(
    courseIndexData.terms
      .filter((term) => term.senses?.length)
      .map((term) =>
        term.term.trim().replace(/\s+/g, " ").toLocaleLowerCase("en"),
      ),
  );
  const expectedFinalWordCount =
    DICTIONARY.wordCount +
    [...newLocalTerms].filter((term) => !baseTerms.has(term)).length +
    [...newCourseTerms].filter(
      (term) => !baseTerms.has(term) && !newLocalTerms.has(term),
    ).length;
  assert.equal(
    (
      await nativeDictionary.getFirstAsync(
        "SELECT COUNT(*) AS count FROM words",
      )
    ).count,
    expectedFinalWordCount,
    "The native file-backed SQLite import contains the complete verified download",
  );
  assert.deepEqual(
    await repo.getOfflineDictionaryStatus(),
    { state: "installed", bytes: DICTIONARY.bytes },
    "A valid SQLite dictionary is reported installed even if file-system metadata disagrees.",
  );
  await nativeDictionary.closeAsync();

  // Simulate a dictionary cache created by the previous app version: examples
  // are still upstream, and its metadata has no example revision column.
  const name = `vocabflow-dictionary-${DICTIONARY.sha256.slice(0, 16)}.db`;
  const cachePath = join(root, "SQLite", name);
  const initialCountScans = dictionaryWordCountQueries.filter(
    (path) => path === cachePath,
  ).length;
  const initialIntegrityChecks = dictionaryIntegrityChecks.filter(
    (path) => path === cachePath,
  ).length;
  const maintenanceQueriesBeforeReopen = dictionaryMaintenanceQueries.length;
  assert.ok(
    initialCountScans >= 1,
    "The full word count runs during installation.",
  );
  repo = repository(async () => {
    throw new Error("Offline: no network allowed");
  });
  const cachedReopen = await repo.openDictionary();
  assert.equal(
    dictionaryWordCountQueries.filter((path) => path === cachePath).length,
    initialCountScans,
    "A later offline open trusts verified metadata instead of rescanning every word.",
  );
  assert.equal(
    dictionaryIntegrityChecks.filter((path) => path === cachePath).length,
    initialIntegrityChecks,
    "A current database does not run a full integrity scan on reopen.",
  );
  assert.equal(
    dictionaryMaintenanceQueries.length,
    maintenanceQueriesBeforeReopen,
    "VACUUM and ANALYZE are not run on each dictionary open.",
  );
  assert.equal(
    repo.getCourseBundleLoads(),
    0,
    "Reopening an already-current dictionary does not reread the 10 MB course package.",
  );
  await cachedReopen.closeAsync();
  const oldCache = new DatabaseSync(cachePath);
  oldCache.exec(
    "DROP TABLE vocabflow_dictionary_meta; CREATE TABLE vocabflow_dictionary_meta (source_hash TEXT NOT NULL);",
  );
  oldCache
    .prepare("INSERT INTO vocabflow_dictionary_meta (source_hash) VALUES (?)")
    .run(DICTIONARY.sha256);
  const restoreOriginal = oldCache.prepare(
    "UPDATE word_definitions SET example = ? WHERE id = ? AND word_id = ?",
  );
  for (const update of exampleUpdates.DICTIONARY_EXAMPLE_UPDATES) {
    const sourceExample = reference.handle
      .prepare(
        "SELECT example FROM word_definitions WHERE id = ? AND word_id = ?",
      )
      .get(update.senseId, update.entryId);
    restoreOriginal.run(sourceExample.example, update.senseId, update.entryId);
  }
  const restoreReviewed = oldCache.prepare(
    "UPDATE word_definitions SET definition_id = ?, example = ? WHERE id = ? AND word_id = ?",
  );
  for (const correction of reviewedCorrectionData.DICTIONARY_REVIEWED_CORRECTIONS) {
    const original = reference.handle
      .prepare(
        "SELECT definition_id FROM word_definitions WHERE id = ? AND word_id = ?",
      )
      .get(correction.wordDefinitionId, correction.wordId);
    restoreReviewed.run(
      original.definition_id,
      correction.originalExample,
      correction.wordDefinitionId,
      correction.wordId,
    );
  }
  oldCache.close();

  repo = repository(async () => {
    throw new Error("Offline: no network allowed");
  });
  const offlineStages = [];
  const reopened = await repo.openDictionary((stage) =>
    offlineStages.push(stage),
  );
  assert.equal(
    repo.getCourseBundleLoads(),
    1,
    "An outdated content revision loads the course package exactly when needed.",
  );
  assert.deepEqual(
    offlineStages,
    ["checking", "indexing-courses", "ready"],
    "Upgrading the cached dictionary stays offline",
  );
  assert.equal(
    downloads,
    expectedDownloadChunks,
    "Applying local example updates must not download the source again",
  );
  for (const update of exampleUpdates.DICTIONARY_EXAMPLE_UPDATES) {
    const stored = await reopened.getFirstAsync(
      "SELECT example FROM word_definitions WHERE id = ? AND word_id = ?",
      update.senseId,
      update.entryId,
    );
    assert.equal(
      stored?.example,
      update.example,
      `Đã nâng cấp ví dụ ${update.term} trong từ điển cũ.`,
    );
    assert.equal(
      (await repo.getDictionaryDraft(update.entryId, update.senseId)).example,
      update.example,
    );
  }
  for (const correction of reviewedCorrectionData.DICTIONARY_REVIEWED_CORRECTIONS) {
    const applied = await reopened.getFirstAsync(
      `SELECT d.definition, wd.example
       FROM word_definitions wd
       JOIN definitions d ON d.id = wd.definition_id
       WHERE wd.id = ? AND wd.word_id = ?`,
      correction.wordDefinitionId,
      correction.wordId,
    );
    assert.equal(
      applied?.definition,
      correction.correctedDefinition,
      `Nghĩa sửa của ${correction.term} phải được nâng cấp trên kho đã có.`,
    );
    assert.equal(
      applied?.example,
      correction.correctedExample,
      `Ví dụ sửa của ${correction.term} phải được nâng cấp trên kho đã có.`,
    );
  }
  const revision = await reopened.getFirstAsync(
    "SELECT example_revision FROM vocabflow_dictionary_meta LIMIT 1",
  );
  assert.equal(
    revision.example_revision,
    `${exampleUpdates.DICTIONARY_EXAMPLE_REVISION}+${localAdditionData.LOCAL_DICTIONARY_ADDITIONS_REVISION}+${pronunciationCorrectionData.DICTIONARY_PRONUNCIATION_CORRECTION_REVISION}+${reviewedCorrectionData.DICTIONARY_REVIEWED_CORRECTIONS_REVISION}+${courseIndexData.contentSha256}`,
  );
  for (const entry of localAdditionData.ALL_LOCAL_DICTIONARY_ADDITIONS) {
    const result = await repo.searchDictionary(entry.term);
    assert.ok(
      result.items.some((item) => item.term === entry.term),
      `The offline dictionary includes ${entry.term}.`,
    );
  }
  assert.ok(
    (await repo.searchDictionary("hello")).items.some(
      (row) => row.id === hello.id,
    ),
  );
  assert.ok(
    (await repo.suggestDictionary("helo")).some((row) => row.id === hello.id),
    "Spelling suggestions must work without a network",
  );
  assert.equal(
    (await repo.getDictionaryDraft(hello.id, sense.id)).meaning,
    draft.meaning,
  );
  await reopened.closeAsync();

  const downloadsBeforeTransientRead = downloads;
  const deletionsBeforeTransientRead = deleted.length;
  const transientRepo = repository(async (_url, options) => {
    downloads++;
    return rangeResponse(bytes, options);
  }, "https://phone.expo.example");
  failNextDictionaryRead = true;
  assert.deepEqual(
    await transientRepo.getOfflineDictionaryStatus(),
    { state: "unavailable", bytes: DICTIONARY.bytes },
    "A temporary SQLite read failure is not a missing or damaged dictionary",
  );
  assert.equal(
    deleted.length,
    deletionsBeforeTransientRead,
    "A temporary SQLite read failure must preserve the installed dictionary",
  );
  assert.equal(
    downloads,
    downloadsBeforeTransientRead,
    "Checking an unavailable installed dictionary must not trigger a download",
  );
  const reopenedAfterTransientRead = await transientRepo.openDictionary();
  assert.ok((await transientRepo.searchDictionary("hello")).items.length);
  assert.deepEqual(
    await transientRepo.getOfflineDictionaryStatus(),
    { state: "installed", bytes: DICTIONARY.bytes },
    "The preserved dictionary opens normally after the transient failure",
  );
  assert.equal(downloads, downloadsBeforeTransientRead);
  await reopenedAfterTransientRead.closeAsync();

  // Remove ONLY the disposable reference cache to emulate first use without a network.
  rmSync(cachePath);
  let online = false;
  repo = repository(async (_url, options) => {
    if (!online) throw new Error("No connection");
    return rangeResponse(bytes, options);
  });
  await assert.rejects(
    repo.openDictionary(undefined, { allowDownload: true }),
    /Không thể nạp/,
  );
  assert.equal(
    deleted.length,
    deletionsBeforeTransientRead,
    "A failed transfer must not trigger cleanup of an installed cache",
  );
  assert.deepEqual((await personal.repo.listWords())[0], snapshot);
  await assert.rejects(
    repo.openDictionary(),
    /Cần xác nhận/,
    "A failed transfer must request fresh permission before retrying",
  );
  online = true;
  const recovered = await repo.openDictionary(undefined, {
    allowDownload: true,
  });
  assert.ok((await repo.searchDictionary("hello")).items.length);
  await recovered.closeAsync();

  rmSync(cachePath);
  const deletionsBeforeMemoryFailure = deleted.length;
  const lowMemoryRepo = repository(
    async (_url, options) => rangeResponse(bytes, options),
    "https://phone.expo.example",
  );
  nextDeserializeFailure = new Error("memory access out of bounds");
  await assert.rejects(
    lowMemoryRepo.openDictionary(undefined, { allowDownload: true }),
    /SQLite Web không đủ bộ nhớ tạm/,
  );
  assert.equal(
    deleted.length,
    deletionsBeforeMemoryFailure,
    "A WebAssembly memory failure must not delete the database cache",
  );
  assert.deepEqual(
    (await personal.repo.listWords())[0],
    snapshot,
    "A WebAssembly memory failure must preserve personal words and progress",
  );

  rmSync(cachePath, { force: true });
  const corruptBytes = Buffer.alloc(DICTIONARY.bytes);
  repo = repository(async (url, options) =>
    rangeResponse(corruptBytes, options),
  );
  await assert.rejects(
    repo.openDictionary(undefined, { allowDownload: true }),
    /không đúng phiên bản/,
  );
  assert.deepEqual((await personal.repo.listWords())[0], snapshot);
  console.log(
    "PASS: bounded indexed typo suggestions on real data and offline; pinned public no-login download; no transfer before consent; retry approval; paging; draft/save/SRS; duplicate/freeze preservation; verified import and personal-data isolation.",
  );
})()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => {
    for (const handle of handles) {
      try {
        handle.close();
      } catch {}
    }
    try {
      personal?.db?.close();
    } catch {}
    rmSync(root, { recursive: true, force: true });
    if (embeddedRoot) rmSync(embeddedRoot, { recursive: true, force: true });
  });
