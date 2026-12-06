import type { SQLiteDatabase } from "expo-sqlite";
import {
  DICTIONARY_REVIEWED_CORRECTIONS,
} from "../domain/dictionary-reviewed-corrections";

export async function applyDictionaryReviewedCorrections(
  db: SQLiteDatabase,
): Promise<void> {
  await db.withTransactionAsync(async () => {
    for (const correction of DICTIONARY_REVIEWED_CORRECTIONS) {
      const correctedPos =
        "correctedPos" in correction
          ? correction.correctedPos
          : correction.originalPos;
      const current = await db.getFirstAsync<{
        term: string;
        definitionId: number;
        definition: string;
        pos: string | null;
        subPos: string | null;
        example: string | null;
      }>(
        `SELECT w.word AS term, d.id AS definitionId, d.definition,
                d.pos, d.sub_pos AS subPos, wd.example
         FROM words w
         JOIN word_definitions wd ON wd.word_id = w.id
         JOIN definitions d ON d.id = wd.definition_id
         WHERE w.id = ? AND wd.id = ? AND w.lang_code = 'en'
           AND w.word = ? COLLATE NOCASE`,
        correction.wordId,
        correction.wordDefinitionId,
        correction.term,
      );

      if (!current) {
        throw new Error(
          `Không tìm thấy đúng nghĩa gốc của "${correction.term}".`,
        );
      }
      if (
        current.definition === correction.correctedDefinition &&
        current.example === correction.correctedExample &&
        current.pos === correctedPos &&
        current.subPos === correction.originalSubPos
      ) {
        continue;
      }
      if (
        current.definition !== correction.originalDefinition ||
        current.pos !== correction.originalPos ||
        current.subPos !== correction.originalSubPos ||
        current.example !== correction.originalExample
      ) {
        throw new Error(
          `Nội dung gốc của "${correction.term}" đã đổi; từ chối ghi đè.`,
        );
      }

      let correctedDefinition = await db.getFirstAsync<{ id: number }>(
        `SELECT id FROM definitions
         WHERE definition = ? AND pos IS ? AND sub_pos IS ?
         LIMIT 1`,
        correction.correctedDefinition,
        correctedPos,
        correction.originalSubPos,
      );
      if (!correctedDefinition) {
        const inserted = await db.runAsync(
          `INSERT INTO definitions (definition, pos, sub_pos, definition_lang)
           VALUES (?, ?, ?, 'vi')`,
          correction.correctedDefinition,
          correctedPos,
          correction.originalSubPos,
        );
        correctedDefinition = { id: inserted.lastInsertRowId };
      }

      const update = await db.runAsync(
        `UPDATE word_definitions
         SET definition_id = ?, example = ?
         WHERE id = ? AND word_id = ? AND definition_id = ? AND example IS ?`,
        correctedDefinition.id,
        correction.correctedExample,
        correction.wordDefinitionId,
        correction.wordId,
        current.definitionId,
        correction.originalExample,
      );
      if (update.changes !== 1) {
        throw new Error(
          `Không thể cập nhật nghĩa đã rà soát cho "${correction.term}".`,
        );
      }
    }
  });
}
