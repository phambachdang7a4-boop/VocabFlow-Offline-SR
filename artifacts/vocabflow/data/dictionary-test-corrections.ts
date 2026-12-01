import { Platform } from "react-native";
import * as FileSystem from "expo-file-system/legacy";
import * as Sharing from "expo-sharing";

const FILE_NAME = "vocabflow-dictionary-test-corrections.json";
const EXPORT_FILE_NAME = "vocabflow-dictionary-hotfix.json";
const WEB_STORAGE_KEY = "vocabflow.dictionaryTestCorrections.v1";
export const DICTIONARY_TEST_BATCH_SIZE = 100;

export interface DictionaryTestCorrection {
  wordId: number;
  term: string;
  senseId: number;
  originalMeaning: string;
  correctedMeaning: string;
  originalExample: string;
  correctedExample: string;
  firstReviewedAt: string;
  updatedAt: string;
  audioIssueCount: number;
  audioIssueLastReportedAt?: string;
}

export interface DictionaryTestBatchTerm {
  wordId: number;
  term: string;
  selectedAt: string;
  reviewedAt?: string;
}

export interface DictionaryTestBatch {
  id: string;
  startedAt: string;
  completedAt?: string;
  terms: DictionaryTestBatchTerm[];
}

export interface DictionaryTestBatchProgress {
  batch: DictionaryTestBatch | null;
  reviewedCount: number;
  selectedCount: number;
  isComplete: boolean;
}

interface CorrectionFile {
  schemaVersion: 2;
  corrections: DictionaryTestCorrection[];
  batches: DictionaryTestBatch[];
}

function parseCorrectionFile(contents: string): CorrectionFile {
  const parsed: unknown = JSON.parse(contents);
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    !("schemaVersion" in parsed) ||
    (parsed.schemaVersion !== 1 && parsed.schemaVersion !== 2) ||
    !("corrections" in parsed) ||
    !Array.isArray(parsed.corrections)
  ) {
    throw new Error("Tệp ghi nhận sửa từ điển không đúng định dạng.");
  }
  const legacy = parsed as {
    schemaVersion: 1 | 2;
    corrections: DictionaryTestCorrection[];
    batches?: DictionaryTestBatch[];
  };
  return {
    schemaVersion: 2,
    corrections: legacy.corrections,
    batches: Array.isArray(legacy.batches) ? legacy.batches : [],
  };
}

async function readCorrectionFile(): Promise<CorrectionFile> {
  if (Platform.OS === "web") {
    const contents = window.localStorage.getItem(WEB_STORAGE_KEY);
    return contents
      ? parseCorrectionFile(contents)
      : { schemaVersion: 2, corrections: [], batches: [] };
  }
  const directory = FileSystem.documentDirectory;
  if (!directory) {
    throw new Error("Thiết bị không có thư mục lưu tệp sửa từ điển.");
  }
  const uri = `${directory}${FILE_NAME}`;
  const info = await FileSystem.getInfoAsync(uri);
  if (!info.exists) return { schemaVersion: 2, corrections: [], batches: [] };
  return parseCorrectionFile(
    await FileSystem.readAsStringAsync(uri, {
      encoding: FileSystem.EncodingType.UTF8,
    }),
  );
}

async function writeCorrectionFile(file: CorrectionFile): Promise<void> {
  const contents = JSON.stringify(file, null, 2);
  if (Platform.OS === "web") {
    window.localStorage.setItem(WEB_STORAGE_KEY, contents);
    return;
  }
  const directory = FileSystem.documentDirectory;
  if (!directory) {
    throw new Error("Thiết bị không có thư mục lưu tệp sửa từ điển.");
  }
  await FileSystem.writeAsStringAsync(`${directory}${FILE_NAME}`, contents, {
    encoding: FileSystem.EncodingType.UTF8,
  });
}

export async function getDictionaryTestCorrectionCount(): Promise<number> {
  return (await readCorrectionFile()).corrections.length;
}

function normalizedTerm(term: string): string {
  return term
    .normalize("NFKC")
    .trim()
    .replace(/\s+/g, " ")
    .toLocaleLowerCase("en");
}

function latestBatch(file: CorrectionFile): DictionaryTestBatch | null {
  return file.batches[file.batches.length - 1] ?? null;
}

function toBatchProgress(
  batch: DictionaryTestBatch | null,
): DictionaryTestBatchProgress {
  const reviewedCount = batch?.terms.filter((term) => term.reviewedAt).length ?? 0;
  return {
    batch,
    reviewedCount,
    selectedCount: batch?.terms.length ?? 0,
    isComplete: Boolean(batch?.completedAt),
  };
}

function createBatch(): DictionaryTestBatch {
  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
    startedAt: new Date().toISOString(),
    terms: [],
  };
}

export async function getDictionaryTestBatchProgress(): Promise<DictionaryTestBatchProgress> {
  return toBatchProgress(latestBatch(await readCorrectionFile()));
}

export async function startDictionaryTestBatch(): Promise<DictionaryTestBatchProgress> {
  const file = await readCorrectionFile();
  const last = latestBatch(file);
  if (last && !last.completedAt) return toBatchProgress(last);
  const batch = createBatch();
  file.batches.push(batch);
  await writeCorrectionFile(file);
  return toBatchProgress(batch);
}

export async function addDictionaryTestBatchTerm(input: {
  wordId: number;
  term: string;
}): Promise<{
  progress: DictionaryTestBatchProgress;
  added: boolean;
  capacityReached: boolean;
}> {
  const file = await readCorrectionFile();
  let batch = latestBatch(file);
  if (!batch || batch.completedAt) {
    batch = createBatch();
    file.batches.push(batch);
  }
  const existing = batch.terms.find(
    (item) => normalizedTerm(item.term) === normalizedTerm(input.term),
  );
  if (existing) {
    return {
      progress: toBatchProgress(batch),
      added: false,
      capacityReached: false,
    };
  }
  if (batch.terms.length >= DICTIONARY_TEST_BATCH_SIZE) {
    return {
      progress: toBatchProgress(batch),
      added: false,
      capacityReached: true,
    };
  }
  batch.terms.push({
    wordId: input.wordId,
    term: input.term,
    selectedAt: new Date().toISOString(),
  });
  await writeCorrectionFile(file);
  return {
    progress: toBatchProgress(batch),
    added: true,
    capacityReached: false,
  };
}

export async function markDictionaryTestBatchTermReviewed(
  wordId: number,
): Promise<DictionaryTestBatchProgress> {
  const file = await readCorrectionFile();
  const batch = latestBatch(file);
  if (!batch || batch.completedAt) return toBatchProgress(batch);
  const term = batch.terms.find((item) => item.wordId === wordId);
  if (!term || term.reviewedAt) return toBatchProgress(batch);
  term.reviewedAt = new Date().toISOString();
  if (
    batch.terms.length === DICTIONARY_TEST_BATCH_SIZE &&
    batch.terms.every((item) => item.reviewedAt)
  ) {
    batch.completedAt = new Date().toISOString();
  }
  await writeCorrectionFile(file);
  return toBatchProgress(batch);
}

export async function saveDictionaryTestCorrection(input: {
  wordId: number;
  term: string;
  senseId: number;
  originalMeaning: string;
  correctedMeaning: string;
  originalExample: string;
  correctedExample: string;
}): Promise<number> {
  const file = await readCorrectionFile();
  const now = new Date().toISOString();
  const existingIndex = file.corrections.findIndex(
    (entry) =>
      entry.wordId === input.wordId && entry.senseId === input.senseId,
  );
  const existing =
    existingIndex >= 0 ? file.corrections[existingIndex] : undefined;
  const correction: DictionaryTestCorrection = {
    wordId: input.wordId,
    term: input.term,
    senseId: input.senseId,
    originalMeaning: existing?.originalMeaning ?? input.originalMeaning,
    correctedMeaning: input.correctedMeaning,
    originalExample: existing?.originalExample ?? input.originalExample,
    correctedExample: input.correctedExample,
    firstReviewedAt: existing?.firstReviewedAt ?? now,
    updatedAt: now,
    audioIssueCount: existing?.audioIssueCount ?? 0,
    ...(existing?.audioIssueLastReportedAt
      ? { audioIssueLastReportedAt: existing.audioIssueLastReportedAt }
      : {}),
  };
  if (existingIndex >= 0) {
    file.corrections[existingIndex] = correction;
  } else {
    file.corrections.push(correction);
  }
  await writeCorrectionFile(file);
  return file.corrections.length;
}

export async function recordDictionaryTestAudioIssue(input: {
  wordId: number;
  term: string;
  senseId: number;
  meaning: string;
  example: string;
}): Promise<number> {
  const file = await readCorrectionFile();
  const now = new Date().toISOString();
  const existingIndex = file.corrections.findIndex(
    (entry) =>
      entry.wordId === input.wordId && entry.senseId === input.senseId,
  );
  const existing =
    existingIndex >= 0 ? file.corrections[existingIndex] : undefined;
  const correction: DictionaryTestCorrection = {
    wordId: input.wordId,
    term: input.term,
    senseId: input.senseId,
    originalMeaning: existing?.originalMeaning ?? input.meaning,
    correctedMeaning: existing?.correctedMeaning ?? input.meaning,
    originalExample: existing?.originalExample ?? input.example,
    correctedExample: existing?.correctedExample ?? input.example,
    firstReviewedAt: existing?.firstReviewedAt ?? now,
    updatedAt: now,
    audioIssueCount: (existing?.audioIssueCount ?? 0) + 1,
    audioIssueLastReportedAt: now,
  };
  if (existingIndex >= 0) {
    file.corrections[existingIndex] = correction;
  } else {
    file.corrections.push(correction);
  }
  await writeCorrectionFile(file);
  return file.corrections.length;
}

export async function shareDictionaryTestCorrections(): Promise<void> {
  const file = await readCorrectionFile();
  if (!file.corrections.length && !file.batches.length) {
    throw new Error("Chưa có lô kiểm từ hoặc lỗi nào để xuất.");
  }
  const contents = JSON.stringify(
    {
      schemaVersion: 2,
      app: "VocabFlow",
      exportedAt: new Date().toISOString(),
      correctionCount: file.corrections.length,
      batches: file.batches,
      corrections: file.corrections,
    },
    null,
    2,
  );
  if (Platform.OS === "web") {
    const url = URL.createObjectURL(
      new Blob([contents], { type: "application/json" }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = EXPORT_FILE_NAME;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    return;
  }
  const directory = FileSystem.documentDirectory;
  if (!directory) {
    throw new Error("Thiết bị không có thư mục lưu tệp sửa từ điển.");
  }
  const uri = `${directory}${EXPORT_FILE_NAME}`;
  await FileSystem.writeAsStringAsync(uri, contents, {
    encoding: FileSystem.EncodingType.UTF8,
  });
  if (!(await Sharing.isAvailableAsync())) {
    throw new Error("Thiết bị hiện không hỗ trợ chia sẻ tệp.");
  }
  await Sharing.shareAsync(uri, {
    mimeType: "application/json",
    dialogTitle: "Trích xuất tệp sửa lỗi",
  });
}
