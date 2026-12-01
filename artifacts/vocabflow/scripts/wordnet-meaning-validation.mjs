import { DatabaseSync } from "node:sqlite";

const VIETNAMESE_DIACRITICS =
  /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/iu;
const UNACCENTED_VIETNAMESE_HOMOGRAPHS = new Set(["sinh", "con", "non"]);
const UNACCENTED_VIETNAMESE_PHRASES = new Set(["bay qua"]);
const VIETNAMESE_NUMERIC_MEASURE =
  /^\s*\d+(?:[.,]\d+)?\s*(?:gam|g|kilôgam|kilogram|kg|miligam|mg|mét|cm|mm|km|lít|ml)\s*$/iu;

function normalizeVietnameseToken(value) {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/gu, "")
    .replace(/[đĐ]/gu, "d")
    .toLocaleLowerCase("vi");
}

function wordsIn(value) {
  return value.match(/[\p{L}]+/gu) ?? [];
}

export function loadVietnameseWordSet(databasePath, additionalEnglishTerms = []) {
  const database = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const englishWords = new Set();
    const englishTerms = database
      .prepare("SELECT word FROM words WHERE lang_code = 'en'")
      .iterate();
    for (const row of englishTerms) {
      for (const token of wordsIn(row.word)) {
        englishWords.add(normalizeVietnameseToken(token));
      }
    }
    for (const term of additionalEnglishTerms) {
      for (const token of wordsIn(term)) {
        englishWords.add(normalizeVietnameseToken(token));
      }
    }

    const vocabulary = new Set();
    const definitions = database
      .prepare(
        "SELECT definition FROM definitions WHERE definition_lang = 'vi'",
      )
      .iterate();
    for (const row of definitions) {
      for (const token of wordsIn(row.definition)) {
        const normalized = normalizeVietnameseToken(token);
        if (normalized.length >= 2 && !englishWords.has(normalized)) {
          vocabulary.add(normalized);
        }
      }
    }
    for (const word of UNACCENTED_VIETNAMESE_HOMOGRAPHS) {
      vocabulary.add(word);
    }
    vocabulary.ambiguousHomographs = UNACCENTED_VIETNAMESE_HOMOGRAPHS;
    return vocabulary;
  } finally {
    database.close();
  }
}

export function hasVietnameseText(value, vietnameseWords) {
  if (typeof value !== "string" || !value.trim()) return false;
  if (VIETNAMESE_DIACRITICS.test(value)) return true;
  if (VIETNAMESE_NUMERIC_MEASURE.test(value)) return true;

  // Some correct Vietnamese phrases have no tone marks or contain source
  // proper names, such as "khoe khoang" or "chim Chunga Argentina". Require
  // at least one Vietnamese word from existing definitions; English-only
  // headwords are excluded from this vocabulary.
  const tokens = wordsIn(value).map(normalizeVietnameseToken);
  if (!tokens.length) return false;
  if (UNACCENTED_VIETNAMESE_PHRASES.has(tokens.join(" "))) return true;
  const recognizedTokens = tokens.filter((token) => vietnameseWords.has(token));
  if (recognizedTokens.length >= 2) return true;
  return (
    recognizedTokens.length === 1 &&
    !vietnameseWords.ambiguousHomographs?.has(recognizedTokens[0])
  );
}
