import { Platform } from "react-native";
import * as FileSystem from "expo-file-system/legacy";
import * as Sharing from "expo-sharing";

const FILE_NAME = "vocabflow-dictionary-test-corrections.json";
const WEB_STORAGE_KEY = "vocabflow.dictionaryTestCorrections.v1";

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

interface CorrectionFile {
  schemaVersion: 1;
  corrections: DictionaryTestCorrection[];
}

function parseCorrectionFile(contents: string): CorrectionFile {
  const parsed: unknown = JSON.parse(contents);
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    !("schemaVersion" in parsed) ||
    parsed.schemaVersion !== 1 ||
    !("corrections" in parsed) ||
    !Array.isArray(parsed.corrections)
  ) {
    throw new Error("Tệp ghi nhận sửa từ điển không đúng định dạng.");
  }
  return parsed as CorrectionFile;
}

async function readCorrectionFile(): Promise<CorrectionFile> {
  if (Platform.OS === "web") {
    const contents = window.localStorage.getItem(WEB_STORAGE_KEY);
    return contents
      ? parseCorrectionFile(contents)
      : { schemaVersion: 1, corrections: [] };
  }
  const directory = FileSystem.documentDirectory;
  if (!directory) {
    throw new Error("Thiết bị không có thư mục lưu tệp sửa từ điển.");
  }
  const uri = `${directory}${FILE_NAME}`;
  const info = await FileSystem.getInfoAsync(uri);
  if (!info.exists) return { schemaVersion: 1, corrections: [] };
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
  if (!file.corrections.length) {
    throw new Error("Chưa có bản sửa hoặc lỗi audio nào để xuất.");
  }
  const contents = JSON.stringify(file, null, 2);
  if (Platform.OS === "web") {
    const url = URL.createObjectURL(
      new Blob([contents], { type: "application/json" }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = FILE_NAME;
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
  const uri = `${directory}${FILE_NAME}`;
  await FileSystem.writeAsStringAsync(uri, contents, {
    encoding: FileSystem.EncodingType.UTF8,
  });
  if (!(await Sharing.isAvailableAsync())) {
    throw new Error("Thiết bị hiện không hỗ trợ chia sẻ tệp.");
  }
  await Sharing.shareAsync(uri, {
    mimeType: "application/json",
    dialogTitle: "Chia sẻ bản sửa từ điển",
  });
}
