import type { SQLiteDatabase } from 'expo-sqlite';
import {
  DICTIONARY_PAGE_SIZE, DICTIONARY_PARTS, dictionaryDraft,
  dictionaryMeaningSourceNote, lookupPrefix, validDictionaryId,
  type DictionaryEntry, type DictionaryMatch, type DictionaryMatches, type DictionaryPronunciation, type DictionarySense, type DictionarySuggestion, type DictionaryPartOfSpeech,
} from '../domain/dictionary';
import { canSuggest, rankSuggestions, spellingVariants, suggestionTerm } from '../domain/dictionary-suggestions';
import { explicitInflectionLemmas } from '../domain/dictionary-inflections';
import { COURSE_DICTIONARY_COURSES } from '../domain/course-ids';

const courseTagTableExists = new WeakMap<object, Promise<boolean>>();

async function hasCourseTagTable(db: SQLiteDatabase): Promise<boolean> {
  let tableExists = courseTagTableExists.get(db);
  if (!tableExists) {
    tableExists = db
      .getFirstAsync<{ name: string }>(
        `SELECT name FROM sqlite_master
         WHERE type = 'table' AND name = 'vocabflow_course_tags'`,
      )
      .then((row) => Boolean(row));
    courseTagTableExists.set(db, tableExists);
  }
  return tableExists;
}

function checkPage(offset: number) {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > 1_000_000) {
    throw new Error('Trang từ điển không hợp lệ.');
  }
}
function checkId(id: number) {
  if (!validDictionaryId(id)) throw new Error('Mã từ điển không hợp lệ.');
}

async function courseTagsForWordIds(
  db: SQLiteDatabase,
  wordIds: number[],
): Promise<Map<number, string[]>> {
  const tagsByWordId = new Map<number, string[]>();
  if (!wordIds.length) return tagsByWordId;

  if (!(await hasCourseTagTable(db))) return tagsByWordId;

  for (let offset = 0; offset < wordIds.length; offset += 400) {
    const batch = wordIds.slice(offset, offset + 400);
    const rows = await db.getAllAsync<{
      wordId: number;
      courseTitle: string;
    }>(
      `SELECT word_id AS wordId, course_title AS courseTitle
       FROM vocabflow_course_tags
       WHERE word_id IN (${batch.map(() => '?').join(',')})
       ORDER BY course_title COLLATE NOCASE`,
      ...batch,
    );
    for (const row of rows) {
      const tags = tagsByWordId.get(row.wordId) ?? [];
      if (!tags.includes(row.courseTitle)) tags.push(row.courseTitle);
      tagsByWordId.set(row.wordId, tags);
    }
  }
  return tagsByWordId;
}

export async function searchInDictionary(
  db: SQLiteDatabase,
  query: string,
  offset = 0,
  courseId: string | null = null,
  partOfSpeech: DictionaryPartOfSpeech | null = null,
): Promise<DictionaryMatches> {
  checkPage(offset);
  if (!query.trim()) return { items: [], hasMore: false };
  if (query.length > 200) throw new Error('Từ tra cứu tối đa 200 ký tự.');
  if (partOfSpeech !== null && !DICTIONARY_PARTS.some((part) => part.id === partOfSpeech)) {
    throw new Error('Bộ lọc từ loại không hợp lệ.');
  }
  if (courseId !== null) {
    if (!COURSE_DICTIONARY_COURSES.some((course) => course.id === courseId)) {
      throw new Error('Khóa học được chọn không hợp lệ.');
    }
    if (!(await hasCourseTagTable(db))) return { items: [], hasMore: false };
  }
  const parameters: (string | number)[] = [];
  const meaningPartFilter = partOfSpeech === null ? '' : `AND (${PART_SQL}) = ?`;
  if (partOfSpeech !== null) parameters.push(partOfSpeech);
  parameters.push(`${lookupPrefix(query)}%`);
  const courseFilter = courseId === null ? '' : `AND EXISTS (
         SELECT 1 FROM vocabflow_course_tags ct
         WHERE ct.word_id = w.id AND ct.course_id = ?
       )`;
  if (courseId !== null) parameters.push(courseId);
  const posFilter = partOfSpeech === null ? '' : `AND EXISTS (
         SELECT 1 FROM word_definitions pos_wd
         JOIN definitions pos_d ON pos_d.id = pos_wd.definition_id
         WHERE pos_wd.word_id = w.id AND (${partSql('pos_d')}) = ?
       )`;
  if (partOfSpeech !== null) parameters.push(partOfSpeech);
  parameters.push(DICTIONARY_PAGE_SIZE + 1, offset);
  const rows = await db.getAllAsync<DictionaryMatch>(
    `SELECT w.id, w.word AS term,
       COALESCE((SELECT d.definition FROM word_definitions wd JOIN definitions d ON d.id = wd.definition_id
         WHERE wd.word_id = w.id ${meaningPartFilter} ORDER BY wd.id LIMIT 1), '') AS meaning
     FROM words w WHERE w.word LIKE ? ESCAPE '\\'
       ${courseFilter}
       ${posFilter}
     ORDER BY w.word COLLATE NOCASE, w.id LIMIT ? OFFSET ?`,
    ...parameters,
  );
  const items = rows.slice(0, DICTIONARY_PAGE_SIZE);
  const tagsByWordId = await courseTagsForWordIds(
    db,
    items.map((item) => item.id),
  );
  return {
    items: items.map((item) => {
      const courseTags = tagsByWordId.get(item.id);
      return courseTags?.length ? { ...item, courseTags } : item;
    }),
    hasMore: rows.length > DICTIONARY_PAGE_SIZE,
  };
}

export async function searchEnglishDictionaryTestTerms(
  db: SQLiteDatabase,
  query: string,
): Promise<DictionaryMatch[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];
  if (trimmed.length > 200) {
    throw new Error("Từ tìm kiếm tối đa 200 ký tự.");
  }
  return db.getAllAsync<DictionaryMatch>(
    `SELECT w.id, w.word AS term,
       COALESCE((SELECT d.definition
         FROM word_definitions wd JOIN definitions d ON d.id = wd.definition_id
         WHERE wd.word_id = w.id ORDER BY wd.id LIMIT 1), '') AS meaning
     FROM words w
     WHERE w.lang_code = 'en' AND w.word LIKE ? ESCAPE '\\'
     ORDER BY w.word COLLATE NOCASE, w.id LIMIT 8`,
    `${lookupPrefix(trimmed)}%`,
  );
}

// Codes and IDs are trusted constants, never user input. Both filtering and
// available options share this classification; unknown/empty tags are Others.
function partSql(definitionAlias: 'd' | 'pos_d' = 'd') {
  return `CASE ${DICTIONARY_PARTS.filter(part => part.id !== 'other').map(part =>
    `WHEN LOWER(TRIM(COALESCE(${definitionAlias}.pos, ''))) IN (${part.codes.map(code => `'${code}'`).join(',')}) THEN '${part.id}'`,
  ).join(' ')} ELSE 'other' END`;
}
const PART_SQL = partSql();

export async function entryInDictionary(db: SQLiteDatabase, id: number, offset = 0, parts: DictionaryPartOfSpeech[] | 'first' = []): Promise<DictionaryEntry> {
  checkId(id);
  checkPage(offset);
  if (parts !== 'first' && (!Array.isArray(parts) || parts.length > DICTIONARY_PARTS.length
    || parts.some(value => !DICTIONARY_PARTS.some(part => part.id === value)))) {
    throw new Error('Bộ lọc từ loại không hợp lệ.');
  }
  const word = await db.getFirstAsync<{
    id: number;
    term: string;
    meaningSourceId: string | null;
    meaningLicense: string | null;
  }>(
    `SELECT w.id, w.word AS term,
            s.meaning_source_id AS meaningSourceId,
            s.meaning_license AS meaningLicense
     FROM words AS w
     LEFT JOIN vocabflow_dictionary_provenance AS p ON p.word_id = w.id
     LEFT JOIN vocabflow_dictionary_sources AS s ON s.source_id = p.source_id
     WHERE w.id = ?`,
    id,
  );
  if (!word) throw new Error('Không tìm thấy từ trong kho tra cứu.');
  const pronunciations = await db.getAllAsync<DictionaryPronunciation>(
    'SELECT ipa, region FROM pronunciations WHERE word_id = ? ORDER BY id', id,
  );
  const sourceNote =
    word.meaningSourceId && word.meaningLicense
      ? dictionaryMeaningSourceNote(
          word.meaningSourceId,
          word.meaningLicense,
        )
      : undefined;
  const available = await db.getAllAsync<{ part: DictionaryPartOfSpeech }>(
    `SELECT ${PART_SQL} AS part
     FROM word_definitions wd JOIN definitions d ON d.id = wd.definition_id WHERE wd.word_id = ?
     GROUP BY part ORDER BY MIN(wd.id)`, id,
  );
  const courseTags = (await courseTagsForWordIds(db, [id])).get(id);
  const selected = parts === 'first' ? available.slice(0, 1).map(row => row.part) : [...new Set(parts)];
  const senses = await db.getAllAsync<DictionarySense>(
    `SELECT wd.id, d.definition, d.pos, d.sub_pos AS subPos, wd.example
     FROM word_definitions wd JOIN definitions d ON d.id = wd.definition_id
     WHERE wd.word_id = ? ${selected.length ? `AND (${PART_SQL}) IN (${selected.map(() => '?').join(',')})` : ''}
     ORDER BY wd.id LIMIT ? OFFSET ?`,
    id, ...selected, DICTIONARY_PAGE_SIZE + 1, offset,
  );
  return { id: word.id, term: word.term, pronunciations,
    ...(sourceNote ? { sourceNote } : {}),
    senses: senses.slice(0, DICTIONARY_PAGE_SIZE), hasMore: senses.length > DICTIONARY_PAGE_SIZE,
    partsOfSpeech: available.map(row => row.part),
    ...(courseTags?.length ? { courseTags } : {}) };
}

export async function inflectionRootsInDictionary(
  db: SQLiteDatabase,
  id: number,
): Promise<DictionarySuggestion[]> {
  checkId(id);
  const word = await db.getFirstAsync<{ id: number; term: string }>(
    'SELECT id, word AS term FROM words WHERE id = ?',
    id,
  );
  if (!word) throw new Error('Không tìm thấy từ trong kho tra cứu.');
  const definitions = await db.getAllAsync<{ definition: string }>(
    `SELECT d.definition
     FROM word_definitions wd JOIN definitions d ON d.id = wd.definition_id
     WHERE wd.word_id = ? AND d.definition_lang = 'vi'
     ORDER BY wd.id`,
    id,
  );
  const roots = explicitInflectionLemmas(
    definitions.map((row) => row.definition),
  ).filter((root) => root.toLocaleLowerCase('en') !== word.term.toLocaleLowerCase('en'));
  if (!roots.length) return [];

  const matches = await db.getAllAsync<DictionarySuggestion>(
    `SELECT w.id, w.word AS term
     FROM words w
     WHERE w.lang_code = 'en'
       AND w.word COLLATE NOCASE IN (${roots.map(() => '?').join(',')})
       AND EXISTS (
         SELECT 1 FROM word_definitions wd
         JOIN definitions d ON d.id = wd.definition_id
         WHERE wd.word_id = w.id AND d.definition_lang = 'vi'
       )
     ORDER BY w.word COLLATE NOCASE, w.id`,
    ...roots,
  );
  const byTerm = new Map(
    matches.map((match) => [match.term.toLocaleLowerCase('en'), match]),
  );
  return roots.flatMap((root) => {
    const match = byTerm.get(root.toLocaleLowerCase('en'));
    return match && match.id !== id ? [match] : [];
  });
}

export async function suggestInDictionary(db: SQLiteDatabase, query: string): Promise<DictionarySuggestion[]> {
  const term = suggestionTerm(query);
  if (!canSuggest(term)) return [];
  const candidates: DictionarySuggestion[] = [];
  const variants = spellingVariants(term);
  // Keep bind counts below SQLite's conservative parameter limit.
  for (let start = 0; start < variants.length; start += 160) {
    const batch = variants.slice(start, start + 160);
    candidates.push(...await db.getAllAsync<DictionarySuggestion>(
      `SELECT id, word AS term FROM words
       WHERE word COLLATE NOCASE IN (${batch.map(() => '?').join(',')})
       ORDER BY word COLLATE NOCASE, id LIMIT 160`,
      ...batch,
    ));
  }
  // Two bounded indexed prefix ranges cover common two-edit suffix mistakes.
  // Ranking runs only on this small pool, never all 104k dictionary words.
  for (const prefix of new Set([term.slice(0, 3), term.slice(0, 2)])) {
    candidates.push(...await db.getAllAsync<DictionarySuggestion>(
      `SELECT id, word AS term FROM words
       WHERE word LIKE ? ESCAPE '\\' AND LENGTH(word) BETWEEN ? AND ?
       ORDER BY ABS(LENGTH(word) - ?), word COLLATE NOCASE, id LIMIT 192`,
      `${lookupPrefix(prefix)}%`, Math.max(1, term.length - 2), term.length + 2, term.length,
    ));
  }
  return rankSuggestions(term, candidates);
}

export async function randomUnlearnedInDictionary(
  db: SQLiteDatabase,
  learnedTerms: ReadonlySet<string>,
): Promise<DictionaryMatch | null> {
  const totalRow = await db.getFirstAsync<{ count: number }>(
    `SELECT COUNT(*) AS count FROM words w
     WHERE EXISTS (SELECT 1 FROM word_definitions wd WHERE wd.word_id = w.id)`,
  );
  const total = totalRow?.count ?? 0;
  if (!total) return null;

  // Start at a random indexed position, then scan bounded batches only if the
  // learner has already saved every candidate in the current window.
  const batchSize = 512;
  let remaining = total;
  let offset = Math.floor(Math.random() * total);
  while (remaining > 0) {
    const limit = Math.min(batchSize, remaining, total - offset);
    const rows = await db.getAllAsync<DictionaryMatch>(
      `SELECT w.id, w.word AS term,
         (SELECT d.definition FROM word_definitions wd
          JOIN definitions d ON d.id = wd.definition_id
          WHERE wd.word_id = w.id ORDER BY wd.id LIMIT 1) AS meaning
       FROM words w
       WHERE EXISTS (SELECT 1 FROM word_definitions wd WHERE wd.word_id = w.id)
       ORDER BY w.id LIMIT ? OFFSET ?`,
      limit,
      offset,
    );
    if (!rows.length) {
      if (offset === 0) return null;
      offset = 0;
      continue;
    }
    const unlearned = rows.filter((row) =>
      !learnedTerms.has(
        row.term.normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('en'),
      ),
    );
    if (unlearned.length) {
      return unlearned[Math.floor(Math.random() * unlearned.length)];
    }
    remaining -= rows.length;
    offset = (offset + rows.length) % total;
  }
  return null;
}

export async function randomDictionaryTestTermInDictionary(
  db: SQLiteDatabase,
  excludedTerms: ReadonlySet<string>,
): Promise<DictionarySuggestion | null> {
  const maximum = await db.getFirstAsync<{ maxId: number | null }>(
    "SELECT MAX(id) AS maxId FROM words",
  );
  if (!maximum?.maxId) return null;

  const start = 1 + Math.floor(Math.random() * maximum.maxId);
  const scanRange = async (
    firstId: number,
    lastId: number,
  ): Promise<DictionarySuggestion | null> => {
    let cursor = firstId;
    while (cursor <= lastId) {
      const rows = await db.getAllAsync<DictionarySuggestion>(
        `SELECT w.id, w.word AS term
         FROM words w
         WHERE w.id >= ? AND w.id <= ? AND w.lang_code = 'en'
           AND EXISTS (SELECT 1 FROM word_definitions wd WHERE wd.word_id = w.id)
         ORDER BY w.id LIMIT 64`,
        cursor,
        lastId,
      );
      if (!rows.length) return null;
      const candidate = rows.find(
        (row) =>
          !excludedTerms.has(
            row.term
              .normalize("NFKC")
              .trim()
              .replace(/\s+/g, " ")
              .toLocaleLowerCase("en"),
          ),
      );
      if (candidate) return candidate;
      cursor = rows[rows.length - 1].id + 1;
    }
    return null;
  };

  return (
    (await scanRange(start, maximum.maxId)) ??
    (start > 1 ? await scanRange(1, start - 1) : null)
  );
}

export async function updateDictionaryTestSenseInDictionary(
  db: SQLiteDatabase,
  wordId: number,
  senseId: number,
  correction: { definition: string; example: string },
): Promise<void> {
  checkId(wordId);
  checkId(senseId);
  const definition = correction.definition.trim().replace(/\s+/g, " ");
  const example = correction.example.trim().replace(/\s+/g, " ");
  if (!definition) throw new Error("Nghĩa tiếng Việt không được để trống.");
  if (definition.length > 1_000 || example.length > 3_000) {
    throw new Error("Nghĩa hoặc ví dụ vượt quá độ dài cho phép.");
  }

  await db.withTransactionAsync(async () => {
    const current = await db.getFirstAsync<{
      definition: string;
      pos: string | null;
      subPos: string | null;
      definitionLang: string | null;
    }>(
      `SELECT d.definition, d.pos, d.sub_pos AS subPos,
              d.definition_lang AS definitionLang
       FROM word_definitions wd
       JOIN definitions d ON d.id = wd.definition_id
       WHERE wd.id = ? AND wd.word_id = ?`,
      senseId,
      wordId,
    );
    if (!current) throw new Error("Không tìm thấy nghĩa của từ cần sửa.");

    let definitionId: number | null = null;
    if (definition !== current.definition) {
      const language = current.definitionLang ?? "vi";
      await db.runAsync(
        `INSERT OR IGNORE INTO definitions
           (definition, pos, sub_pos, definition_lang)
         VALUES (?, ?, ?, ?)`,
        definition,
        current.pos,
        current.subPos,
        language,
      );
      const matching = await db.getFirstAsync<{ id: number }>(
        `SELECT id FROM definitions
         WHERE definition = ? AND pos IS ? AND sub_pos IS ?
           AND definition_lang IS ?`,
        definition,
        current.pos,
        current.subPos,
        language,
      );
      if (!matching) {
        throw new Error("Không thể lưu nghĩa mới mà không làm thay đổi mục dùng chung.");
      }
      definitionId = matching.id;
    }

    const result = definitionId === null
      ? await db.runAsync(
          "UPDATE word_definitions SET example = ? WHERE id = ? AND word_id = ?",
          example,
          senseId,
          wordId,
        )
      : await db.runAsync(
          `UPDATE word_definitions
           SET definition_id = ?, example = ?
           WHERE id = ? AND word_id = ?`,
          definitionId,
          example,
          senseId,
          wordId,
        );
    if (result.changes !== 1) {
      throw new Error("Không thể cập nhật mục từ điển này.");
    }
  });
}

export async function draftInDictionary(db: SQLiteDatabase, id: number, senseId: number) {
  checkId(id);
  checkId(senseId);
  const word = await db.getFirstAsync<{
    id: number;
    term: string;
    meaningSourceId: string | null;
    meaningLicense: string | null;
  }>(
    `SELECT w.id, w.word AS term,
            s.meaning_source_id AS meaningSourceId,
            s.meaning_license AS meaningLicense
     FROM words AS w
     LEFT JOIN vocabflow_dictionary_provenance AS p ON p.word_id = w.id
     LEFT JOIN vocabflow_dictionary_sources AS s ON s.source_id = p.source_id
     WHERE w.id = ?`,
    id,
  );
  const sense = await db.getFirstAsync<DictionarySense>(
    `SELECT wd.id, d.definition, d.pos, d.sub_pos AS subPos, wd.example
     FROM word_definitions wd JOIN definitions d ON d.id = wd.definition_id
     WHERE wd.word_id = ? AND wd.id = ?`, id, senseId,
  );
  if (!word || !sense) throw new Error('Không tìm thấy nghĩa đã chọn trong kho tra cứu.');
  const pronunciations = await db.getAllAsync<DictionaryPronunciation>(
    'SELECT ipa, region FROM pronunciations WHERE word_id = ? ORDER BY id', id,
  );
  const courseTags = (await courseTagsForWordIds(db, [id])).get(id);
  const sourceNote =
    word.meaningSourceId && word.meaningLicense
      ? dictionaryMeaningSourceNote(
          word.meaningSourceId,
          word.meaningLicense,
        )
      : undefined;
  return dictionaryDraft(
    {
      ...word,
      pronunciations,
      ...(sourceNote ? { sourceNote } : {}),
      ...(courseTags?.length ? { courseTags } : {}),
    },
    sense,
  );
}
