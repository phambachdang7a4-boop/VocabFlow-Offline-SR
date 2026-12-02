import type { SQLiteDatabase } from "expo-sqlite";
import {
  DICTIONARY_PRONUNCIATION_CORRECTIONS,
} from "../domain/dictionary-pronunciation-corrections";

export async function applyDictionaryPronunciationCorrections(
  db: SQLiteDatabase,
): Promise<void> {
  await db.withTransactionAsync(async () => {
    for (const correction of DICTIONARY_PRONUNCIATION_CORRECTIONS) {
      const word = await db.getFirstAsync<{ id: number }>(
        `SELECT id FROM words
         WHERE lang_code = 'en' AND word = ? COLLATE NOCASE
         ORDER BY id LIMIT 1`,
        correction.term,
      );
      if (!word) continue;

      const verified = await db.getFirstAsync<{ id: number }>(
        `SELECT id FROM pronunciations
         WHERE word_id = ? AND region = ? AND ipa = ?
         LIMIT 1`,
        word.id,
        correction.region,
        correction.keepIpa,
      );
      if (!verified) continue;

      await db.runAsync(
        `DELETE FROM pronunciations
         WHERE word_id = ? AND region = ? AND ipa = ?`,
        word.id,
        correction.region,
        correction.removeIpa,
      );
    }
  });
}
