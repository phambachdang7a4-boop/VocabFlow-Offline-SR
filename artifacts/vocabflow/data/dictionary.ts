import {
  backupDatabaseAsync,
  deleteDatabaseAsync,
  defaultDatabaseDirectory,
  deserializeDatabaseAsync,
  importDatabaseFromAssetAsync,
  openDatabaseAsync,
  type SQLiteDatabase,
} from "expo-sqlite";
import { File, FileMode } from "expo-file-system";
import { Platform } from "react-native";
import { sha256 } from "@noble/hashes/sha2.js";
import {
  DICTIONARY,
  formatDictionaryPronunciations,
  type DictionaryStage,
  type DictionaryPronunciation,
} from "../domain/dictionary";
import { COURSE_DICTIONARY_INDEX_REVISION } from "../domain/course-data-package";
import { dictionaryDownloadUrl } from "../domain/dictionary-download";
import { dictionaryImportBytes } from "../domain/dictionary-import";
import {
  DICTIONARY_EXAMPLE_REVISION,
  DICTIONARY_EXAMPLE_UPDATES,
} from "../domain/dictionary-example-updates";
import {
  LOCAL_DICTIONARY_ADDITIONS_REVISION,
} from "../domain/dictionary-local-additions";
import { applyLocalDictionaryAdditions } from "./dictionary-local-additions";
import {
  DICTIONARY_PRONUNCIATION_CORRECTION_REVISION,
} from "../domain/dictionary-pronunciation-corrections";
import {
  DICTIONARY_REVIEWED_CORRECTIONS_REVISION,
} from "../domain/dictionary-reviewed-corrections";
import {
  applyDictionaryPronunciationCorrections,
} from "./dictionary-pronunciation-corrections";
import {
  applyDictionaryReviewedCorrections,
} from "./dictionary-reviewed-corrections";
import {
  applyCourseDictionaryIndex,
  courseDictionaryIndexRevision,
} from "./dictionary-course-index";
import { getOfflineCourseBundle } from "./offline-course-data";
import { TOEIC_TOPIC_COURSE_ID } from "../domain/course-ids";
import {
  draftInDictionary,
  entryInDictionary,
  inflectionRootsInDictionary,
  randomDictionaryTestTermInDictionary,
  randomUnlearnedInDictionary,
  searchEnglishDictionaryTestTerms,
  searchInDictionary,
  suggestInDictionary,
  updateDictionaryTestSenseInDictionary,
} from "./dictionary-queries";
import type { DictionaryPartOfSpeech } from "../domain/dictionary";
import { openDatabaseSafely, storageFailureMessage } from "./sqlite-connection";

const filename = `vocabflow-dictionary-${DICTIONARY.sha256.slice(0, 16)}.db`;
const bundledDictionaryAsset = require("../assets/offline/vocabflow-dictionary.db");
const DICTIONARY_DOWNLOAD_CHUNK_BYTES = 4 * 1024 * 1024;
const DICTIONARY_DATABASE_VERSION = Number.parseInt(
  DICTIONARY.sha256.slice(0, 7),
  16,
);

function monotonicNow(): number {
  return globalThis.performance?.now?.() ?? Date.now();
}

function sqliteDirectoryFileUri(): string {
  const directory = String(defaultDatabaseDirectory);
  return directory.startsWith("file://") ? directory : `file://${directory}`;
}

function logDictionaryStartupTiming(
  step: string,
  startedAt: number,
  details = "",
): void {
  if (Platform.OS !== "android") return;
  const elapsedMs = Math.max(0, monotonicNow() - startedAt);
  console.info(
    `[DictionaryStartup] ${step} ${elapsedMs.toFixed(1)}ms${details ? ` ${details}` : ""}`,
  );
}

async function publishDictionaryStage(
  onStage: ((stage: DictionaryStage) => void) | undefined,
  stage: DictionaryStage,
): Promise<void> {
  onStage?.(stage);
  // Let React Native paint the current stage and process navigation input
  // before the next SQLite or bundled-asset operation begins.
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
}

function dictionaryContentRevision(
  courseIndexRevision: string | null,
): string {
  return [
    DICTIONARY_EXAMPLE_REVISION,
    LOCAL_DICTIONARY_ADDITIONS_REVISION,
    DICTIONARY_PRONUNCIATION_CORRECTION_REVISION,
    DICTIONARY_REVIEWED_CORRECTIONS_REVISION,
    courseIndexRevision ?? "course-index-not-installed",
  ].join("+");
}

async function applyInstalledCourseIndex(
  db: SQLiteDatabase,
  courseBundle: Awaited<ReturnType<typeof getOfflineCourseBundle>>,
  onStage?: (stage: DictionaryStage) => void,
): Promise<void> {
  if (!courseBundle) return;
  const toeicEntries = courseBundle.courses.find(
    (course) => course.id === TOEIC_TOPIC_COURSE_ID,
  )?.entriesByTerm;
  await publishDictionaryStage(onStage, "indexing-courses");
  await applyCourseDictionaryIndex(
    db,
    courseBundle.dictionaryIndex,
    toeicEntries,
  );
}
let connection: Promise<SQLiteDatabase> | undefined;
let firstPrefixSearchLogged = false;
export type OfflineDictionaryDownloadSnapshot = {
  state: "idle" | "downloading" | "completed" | "failed";
  stage: DictionaryStage | null;
  bytesWritten: number;
  totalBytes: number;
  error: string | null;
};

const EMPTY_DICTIONARY_DOWNLOAD: OfflineDictionaryDownloadSnapshot = {
  state: "idle",
  stage: null,
  bytesWritten: 0,
  totalBytes: DICTIONARY.bytes,
  error: null,
};
let dictionaryDownloadSnapshot = EMPTY_DICTIONARY_DOWNLOAD;
let dictionaryDownloadTask: Promise<void> | null = null;
const dictionaryDownloadListeners = new Set<() => void>();

function publishDictionaryDownload(
  snapshot: OfflineDictionaryDownloadSnapshot,
): void {
  dictionaryDownloadSnapshot = snapshot;
  for (const listener of dictionaryDownloadListeners) listener();
}

export function getOfflineDictionaryDownloadSnapshot(): OfflineDictionaryDownloadSnapshot {
  return dictionaryDownloadSnapshot;
}

export function subscribeToOfflineDictionaryDownload(
  listener: () => void,
): () => void {
  dictionaryDownloadListeners.add(listener);
  return () => dictionaryDownloadListeners.delete(listener);
}

/**
 * Keep the installation task outside any screen so navigating away does not
 * lose its progress or start a second download when Settings is reopened.
 */
export function downloadOfflineDictionary(
  allowDownload = true,
): Promise<void> {
  if (dictionaryDownloadTask) return dictionaryDownloadTask;

  publishDictionaryDownload({
    state: "downloading",
    stage: "checking",
    bytesWritten: 0,
    totalBytes: DICTIONARY.bytes,
    error: null,
  });

  const task = openDictionary(
    (stage) =>
      publishDictionaryDownload({
        ...dictionaryDownloadSnapshot,
        state: "downloading",
        stage,
      }),
    {
      allowDownload,
      onProgress: (bytesWritten, totalBytes) =>
        publishDictionaryDownload({
          ...dictionaryDownloadSnapshot,
          state: "downloading",
          bytesWritten,
          totalBytes,
        }),
    },
  )
    .then(() => {
      publishDictionaryDownload({
        state: "completed",
        stage: "ready",
        bytesWritten: DICTIONARY.bytes,
        totalBytes: DICTIONARY.bytes,
        error: null,
      });
    })
    .catch((failure) => {
      publishDictionaryDownload({
        ...dictionaryDownloadSnapshot,
        state: "failed",
        error: failure instanceof Error ? failure.message : String(failure),
      });
      throw failure;
    })
    .finally(() => {
      if (dictionaryDownloadTask === task) dictionaryDownloadTask = null;
    });

  dictionaryDownloadTask = task;
  return task;
}

function sha256Hex(bytes: Uint8Array): string {
  return Array.from(sha256(bytes), (byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

async function fetchDictionaryChunk(
  url: string,
  start: number,
  end: number,
): Promise<Uint8Array> {
  const response = await fetch(url, {
    headers: { Range: `bytes=${start}-${end}` },
    credentials: "omit",
    cache: "no-store",
  });
  if (response.status !== 206) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error(
      `Không thể tải đoạn từ điển ${start}-${end} (HTTP ${response.status}). Hãy thử lại.`,
    );
  }
  const expectedRange = `bytes ${start}-${end}/${DICTIONARY.bytes}`;
  // Content-Range is not a CORS-safelisted response header. Public hosts may
  // serve the correct 206 range without exposing it to browser JavaScript.
  // If it is readable, still reject a mismatched range; the complete file's
  // pinned SHA-256 below verifies the exact byte order when the header is hidden.
  const contentRange = response.headers.get("content-range");
  if (contentRange !== null && contentRange !== expectedRange) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error("Máy chủ trả về đoạn từ điển không đúng vị trí.");
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength !== end - start + 1) {
    throw new Error("Đoạn từ điển tải chưa đủ. Hãy thử lại.");
  }
  return bytes;
}

async function forEachDictionaryDownloadChunk(
  receiveChunk: (bytes: Uint8Array, offset: number) => Promise<void>,
  onProgress?: (bytesWritten: number, totalBytes: number) => void,
): Promise<void> {
  const url = dictionaryDownloadUrl();
  for (let start = 0; start < DICTIONARY.bytes; start += DICTIONARY_DOWNLOAD_CHUNK_BYTES) {
    const end = Math.min(
      start + DICTIONARY_DOWNLOAD_CHUNK_BYTES - 1,
      DICTIONARY.bytes - 1,
    );
    const chunk = await fetchDictionaryChunk(url, start, end);
    await receiveChunk(chunk, start);
    onProgress?.(end + 1, DICTIONARY.bytes);
  }
}

export class DictionaryDownloadConsentRequired extends Error {
  constructor() {
    super("Cần xác nhận trước khi tải từ điển.");
    this.name = "DictionaryDownloadConsentRequired";
  }
}

async function applyExampleUpdates(db: SQLiteDatabase): Promise<void> {
  await db.withTransactionAsync(async () => {
    for (const update of DICTIONARY_EXAMPLE_UPDATES) {
      const result = await db.runAsync(
        `UPDATE word_definitions
         SET example = ?
         WHERE id = ? AND word_id = ?
           AND EXISTS (SELECT 1 FROM words WHERE id = ? AND word = ?)`,
        update.example,
        update.senseId,
        update.entryId,
        update.entryId,
        update.term,
      );
      if (result.changes !== 1) {
        throw new Error(
          `Không thể cập nhật ví dụ từ điển cho "${update.term}".`,
        );
      }
    }
  });
}

async function initialize(
  onStage?: (stage: DictionaryStage) => void,
  allowDownload = false,
  onProgress?: (bytesWritten: number, totalBytes: number) => void,
): Promise<SQLiteDatabase> {
  const startupStartedAt = monotonicNow();
  await publishDictionaryStage(onStage, "checking");
  const hasAndroidAsset =
    Platform.OS === "android" && bundledDictionaryAsset != null;
  let localDatabaseExists = false;
  if (hasAndroidAsset) {
    const fileCheckStartedAt = monotonicNow();
    localDatabaseExists = new File(
      sqliteDirectoryFileUri(),
      filename,
    ).exists;
    logDictionaryStartupTiming(
      "file-check",
      fileCheckStartedAt,
      `exists=${localDatabaseExists}`,
    );
  }

  const databaseOpenStartedAt = monotonicNow();
  let db = await openDatabaseSafely(() => openDatabaseAsync(filename));
  logDictionaryStartupTiming("database-open", databaseOpenStartedAt);

  const versionCheckStartedAt = monotonicNow();
  const databaseVersionRow = await db.getFirstAsync<{
    user_version: number;
  }>("PRAGMA user_version");
  let storedDatabaseVersion = Number(databaseVersionRow?.user_version ?? 0);
  logDictionaryStartupTiming(
    "version-check",
    versionCheckStartedAt,
    `stored=${storedDatabaseVersion} expected=${DICTIONARY_DATABASE_VERSION}`,
  );

  if (hasAndroidAsset && storedDatabaseVersion !== DICTIONARY_DATABASE_VERSION) {
    await db.closeAsync();
    await publishDictionaryStage(onStage, "importing");
    const assetCopyStartedAt = monotonicNow();
    await importDatabaseFromAssetAsync(filename, {
      assetId: bundledDictionaryAsset,
      forceOverwrite: true,
    });
    logDictionaryStartupTiming(
      "asset-copy",
      assetCopyStartedAt,
      `reason=${localDatabaseExists ? "version-mismatch" : "missing-file"}`,
    );
    onProgress?.(DICTIONARY.bytes, DICTIONARY.bytes);
    const reopenedDatabaseStartedAt = monotonicNow();
    db = await openDatabaseSafely(() => openDatabaseAsync(filename));
    logDictionaryStartupTiming(
      "database-open-after-copy",
      reopenedDatabaseStartedAt,
    );
    const copiedVersionRow = await db.getFirstAsync<{
      user_version: number;
    }>("PRAGMA user_version");
    storedDatabaseVersion = Number(copiedVersionRow?.user_version ?? 0);
  } else if (hasAndroidAsset) {
    logDictionaryStartupTiming(
      "asset-copy-skipped",
      monotonicNow(),
      `reason=version-match file=${localDatabaseExists}`,
    );
  }
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  let courseBundle: Awaited<ReturnType<typeof getOfflineCourseBundle>> | undefined;
  let courseBundleChecked = false;
  const loadCourseBundle = async () => {
    if (!courseBundleChecked) {
      courseBundle = await getOfflineCourseBundle().catch(() => null);
      courseBundleChecked = true;
    }
    return courseBundle ?? null;
  };
  let contentRevision = dictionaryContentRevision(
    COURSE_DICTIONARY_INDEX_REVISION,
  );
  let deleteCacheOnFailure = false;
  try {
    const table = await db.getFirstAsync<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'vocabflow_dictionary_meta'",
    );
    const wordsTable = await db.getFirstAsync<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'words'",
    );
    const hasExistingWords = Boolean(wordsTable);
    if (table) {
      const columns = await db.getAllAsync<{ name: string }>(
        "PRAGMA table_info(vocabflow_dictionary_meta)",
      );
      if (!columns.some((column) => column.name === "example_revision")) {
        await db.execAsync(
          "ALTER TABLE vocabflow_dictionary_meta ADD COLUMN example_revision TEXT NOT NULL DEFAULT '';",
        );
      }
      if (!columns.some((column) => column.name === "dictionary_word_count")) {
        await db.execAsync(
          "ALTER TABLE vocabflow_dictionary_meta ADD COLUMN dictionary_word_count INTEGER NOT NULL DEFAULT 0;",
        );
      }
    }
    const cached = table
      ? await db.getFirstAsync<{
          source_hash: string;
          example_revision: string;
          dictionary_word_count: number;
        }>(
          "SELECT source_hash, example_revision, dictionary_word_count FROM vocabflow_dictionary_meta LIMIT 1",
        )
      : null;
    if (
      cached?.source_hash !== DICTIONARY.sha256 ||
      cached.example_revision !== contentRevision
    ) {
      const installedCourseBundle = await loadCourseBundle();
      contentRevision = dictionaryContentRevision(
        installedCourseBundle
          ? courseDictionaryIndexRevision(
              installedCourseBundle.dictionaryIndex,
            )
          : null,
      );
    }
    if (
      cached?.source_hash !== DICTIONARY.sha256 &&
      Platform.OS === "android" &&
      bundledDictionaryAsset != null &&
      !table &&
      hasExistingWords
    ) {
      // A new Android install copied this exact, build-verified SQLite asset
      // from the APK. Finish local migrations without requiring a network.
      deleteCacheOnFailure = true;
      await publishDictionaryStage(onStage, "validating-import");
      const check = await db.getFirstAsync<{ quick_check: string }>(
        "PRAGMA quick_check",
      );
      if (check?.quick_check !== "ok")
        throw new Error("Kho từ điển trong APK bị lỗi.");
      await publishDictionaryStage(onStage, "updating-content");
      await applyExampleUpdates(db);
      await applyLocalDictionaryAdditions(db);
      await applyDictionaryPronunciationCorrections(db);
      await applyDictionaryReviewedCorrections(db);
      await applyInstalledCourseIndex(db, courseBundle ?? null, onStage);
      await db.execAsync(
        "CREATE INDEX IF NOT EXISTS idx_vocabflow_words_nocase ON words(word COLLATE NOCASE, id);",
      );
      const count = await db.getFirstAsync<{ count: number }>(
        "SELECT COUNT(*) AS count FROM words",
      );
      if (!count || count.count < DICTIONARY.wordCount)
        throw new Error("Số lượng từ trong APK không khớp phiên bản.");
      await db.withTransactionAsync(async () => {
        await db.execAsync(`CREATE TABLE IF NOT EXISTS vocabflow_dictionary_meta (
          source_hash TEXT NOT NULL,
          example_revision TEXT NOT NULL DEFAULT '',
          dictionary_word_count INTEGER NOT NULL DEFAULT 0
        ); DELETE FROM vocabflow_dictionary_meta;`);
        await db.runAsync(
          "INSERT INTO vocabflow_dictionary_meta (source_hash, example_revision, dictionary_word_count) VALUES (?, ?, ?)",
          DICTIONARY.sha256,
          contentRevision,
          count.count,
        );
      });
      deleteCacheOnFailure = false;
    } else if (cached?.source_hash !== DICTIONARY.sha256) {
      if (!allowDownload) {
        await publishDictionaryStage(onStage, "awaiting-consent");
        throw new DictionaryDownloadConsentRequired();
      }
      await publishDictionaryStage(onStage, "downloading");
      let buffer: Uint8Array | undefined;
      let stagedDatabaseName: string | undefined;
      let hash: string;
      if (Platform.OS === "web") {
        const webBuffer = new Uint8Array(DICTIONARY.bytes);
        buffer = webBuffer;
        await forEachDictionaryDownloadChunk(
          async (chunk, offset) => webBuffer.set(chunk, offset),
          onProgress,
        );
        await publishDictionaryStage(onStage, "verifying");
        hash = sha256Hex(webBuffer);
      } else {
        stagedDatabaseName = `${filename}.download`;
        await deleteDatabaseAsync(stagedDatabaseName, defaultDatabaseDirectory);
        const downloadFile = new File(
          sqliteDirectoryFileUri(),
          stagedDatabaseName,
        );
        let verifiedDownload = false;
        try {
          if (downloadFile.exists) downloadFile.delete();
          downloadFile.create({ intermediates: true, overwrite: true });
          const handle = downloadFile.open(FileMode.WriteOnly);
          try {
            await forEachDictionaryDownloadChunk(
              (chunk) => handle.writeBytes(chunk),
              onProgress,
            );
          } finally {
            handle.close();
          }
          if (downloadFile.size !== DICTIONARY.bytes) {
            throw new Error(
              "Tệp từ điển chưa tải đủ. Hãy thử lại khi có mạng ổn định.",
            );
          }
          await publishDictionaryStage(onStage, "verifying");
          hash = await downloadFile.digest("SHA-256");
          verifiedDownload = true;
        } finally {
          if (!verifiedDownload && downloadFile.exists) downloadFile.delete();
        }
      }
      if (Platform.OS === "web" && buffer?.byteLength !== DICTIONARY.bytes)
        throw new Error(
          "Tệp từ điển chưa tải đủ. Hãy thử lại khi có mạng ổn định.",
        );
      if (hash.toLowerCase() !== DICTIONARY.sha256) {
        if (stagedDatabaseName) {
          await deleteDatabaseAsync(
            stagedDatabaseName,
            defaultDatabaseDirectory,
          );
        }
        throw new Error(
          "Tệp từ điển không đúng phiên bản hoặc bị hỏng. Hãy tải lại.",
        );
      }
      await publishDictionaryStage(onStage, "importing");
      let imported: SQLiteDatabase | undefined;
      try {
        if (Platform.OS === "web") {
          if (!buffer) throw new Error("Không có dữ liệu từ điển để nhập.");
          imported = await deserializeDatabaseAsync(
            dictionaryImportBytes(buffer, { copy: false }),
          );
        } else {
          if (!stagedDatabaseName) {
            throw new Error("Không có tệp từ điển đã tải để nhập.");
          }
          imported = await openDatabaseSafely(() =>
            openDatabaseAsync(
              stagedDatabaseName,
              { useNewConnection: true },
              defaultDatabaseDirectory,
            ),
          );
        }
        await publishDictionaryStage(onStage, "validating-import");
        const check = await imported.getFirstAsync<{ quick_check: string }>(
          "PRAGMA quick_check",
        );
        if (check?.quick_check !== "ok")
          throw new Error("Kho từ điển bị lỗi. Hãy tải lại.");
        // The pinned SHA-256 verifies the exact source bytes. Avoid scanning
        // the full words table here; the final installed count is checked below.
        await publishDictionaryStage(onStage, "updating-content");
        await applyExampleUpdates(imported);
        await applyLocalDictionaryAdditions(imported);
        await applyDictionaryPronunciationCorrections(imported);
        await applyDictionaryReviewedCorrections(imported);
        deleteCacheOnFailure = !hasExistingWords;
        await publishDictionaryStage(onStage, "saving");
        await backupDatabaseAsync({
          sourceDatabase: imported,
          destDatabase: db,
        });
      } finally {
        if (imported) await imported.closeAsync();
        if (stagedDatabaseName) {
          await deleteDatabaseAsync(
            stagedDatabaseName,
            defaultDatabaseDirectory,
          );
        }
      }
      buffer = undefined;
      await applyInstalledCourseIndex(db, courseBundle ?? null, onStage);
      await db.execAsync(
        "CREATE INDEX IF NOT EXISTS idx_vocabflow_words_nocase ON words(word COLLATE NOCASE, id);",
      );
      const count = await db.getFirstAsync<{ count: number }>(
        "SELECT COUNT(*) AS count FROM words",
      );
      if (!count || count.count < DICTIONARY.wordCount)
        throw new Error("Số lượng từ điển không khớp phiên bản đã kiểm tra.");
      await db.withTransactionAsync(async () => {
        await db.execAsync(`CREATE TABLE IF NOT EXISTS vocabflow_dictionary_meta (
          source_hash TEXT NOT NULL,
          example_revision TEXT NOT NULL DEFAULT '',
          dictionary_word_count INTEGER NOT NULL DEFAULT 0
        ); DELETE FROM vocabflow_dictionary_meta;`);
        await db.runAsync(
          "INSERT INTO vocabflow_dictionary_meta (source_hash, example_revision, dictionary_word_count) VALUES (?, ?, ?)",
          DICTIONARY.sha256,
          contentRevision,
          count.count,
        );
      });
      deleteCacheOnFailure = false;
    } else if (cached.example_revision !== contentRevision) {
      // Upgrade an already-downloaded offline copy in place without downloading the source again.
      const check = await db.getFirstAsync<{ quick_check: string }>(
        "PRAGMA quick_check",
      );
      if (check?.quick_check !== "ok") {
        deleteCacheOnFailure = allowDownload;
        throw new Error("Kho từ điển bị lỗi. Hãy tải lại.");
      }
      await db.execAsync("PRAGMA query_only = OFF;");
      await applyExampleUpdates(db);
      await applyLocalDictionaryAdditions(db);
      await applyDictionaryPronunciationCorrections(db);
      await applyDictionaryReviewedCorrections(db);
      await applyInstalledCourseIndex(db, courseBundle ?? null, onStage);
      const count = await db.getFirstAsync<{ count: number }>(
        "SELECT COUNT(*) AS count FROM words",
      );
      if (!count || count.count < DICTIONARY.wordCount) {
        deleteCacheOnFailure = allowDownload;
        throw new Error("Số lượng từ điển không khớp phiên bản đã kiểm tra.");
      }
      await db.runAsync(
        "UPDATE vocabflow_dictionary_meta SET example_revision = ?, dictionary_word_count = ?",
        contentRevision,
        count.count,
      );
    } else if (cached) {
      // The source file hash and row count were verified at install time.
      // Trust the small metadata row on later opens instead of scanning the
      // entire words table every time the dictionary is used.
      if (
        !Number.isSafeInteger(cached.dictionary_word_count) ||
        cached.dictionary_word_count < DICTIONARY.wordCount
      ) {
        deleteCacheOnFailure = allowDownload;
        throw new Error("Số lượng từ điển không khớp phiên bản đã kiểm tra.");
      }
    }
    if (storedDatabaseVersion !== DICTIONARY_DATABASE_VERSION) {
      await db.execAsync(
        `PRAGMA user_version = ${DICTIONARY_DATABASE_VERSION};`,
      );
    }
    // No application query may mutate the reference dictionary after setup.
    await db.execAsync("PRAGMA query_only = ON;");
    // A persisted marker alone is insufficient if the file has become unreadable.
    const firstQueryStartedAt = monotonicNow();
    await db.getFirstAsync("SELECT id FROM words LIMIT 1");
    logDictionaryStartupTiming("first-query", firstQueryStartedAt);
    await publishDictionaryStage(onStage, "ready");
    logDictionaryStartupTiming("startup-total", startupStartedAt);
    return db;
  } catch (failure) {
    try {
      await db.closeAsync();
    } catch {
      // Keep the original initialization error.
    }
    // Preserve a previously installed cache on transient open/query failures.
    // Only remove a fresh partial import, or known-corrupt data after the user
    // explicitly approved a retry.
    if (deleteCacheOnFailure)
      await deleteDatabaseAsync(filename);
    throw failure;
  }
}

export function openDictionary(
  onStage?: (stage: DictionaryStage) => void,
  options: {
    allowDownload?: boolean;
    onProgress?: (bytesWritten: number, totalBytes: number) => void;
  } = {},
): Promise<SQLiteDatabase> {
  if (!connection) {
    connection = initialize(
      onStage,
      options.allowDownload === true,
      options.onProgress,
    ).catch((failure) => {
      connection = undefined;
      if (failure instanceof DictionaryDownloadConsentRequired) throw failure;
      const detail = failure instanceof Error ? failure.message : "";
      if (
        Platform.OS === "web" &&
        /memory access out of bounds|out of memory/i.test(detail)
      ) {
        throw new Error(
          `SQLite Web không đủ bộ nhớ tạm để nhập kho từ điển ${(DICTIONARY.bytes / 1_048_576).toFixed(1)} MiB. Hãy đóng các tab VocabFlow khác rồi tải lại trang; trên Android, có thể dùng Expo Go. Sổ cá nhân không bị thay đổi.`,
        );
      }
      throw new Error(
        storageFailureMessage(
          failure,
          /từ điển|kho tra cứu/i.test(detail)
            ? detail
            : "Không thể nạp kho từ điển trên thiết bị. Sổ cá nhân không bị thay đổi.",
        ),
      );
    });
  }
  return connection;
}

async function hasExpectedDictionaryMetadata(
  db: SQLiteDatabase,
): Promise<boolean> {
  const [metadata, wordsTable] = await Promise.all([
    db.getFirstAsync<{
      source_hash: string;
      dictionary_word_count: number;
    }>(
      "SELECT source_hash, dictionary_word_count FROM vocabflow_dictionary_meta LIMIT 1",
    ),
    db.getFirstAsync<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'words'",
    ),
  ]);
  return (
    Boolean(wordsTable) &&
    metadata?.source_hash === DICTIONARY.sha256 &&
    Number.isSafeInteger(metadata.dictionary_word_count) &&
    metadata.dictionary_word_count >= DICTIONARY.wordCount
  );
}

function isDictionaryIntegrityFailure(failure: unknown): boolean {
  const detail =
    failure instanceof Error ? failure.message : String(failure ?? "");
  return /Kho từ điển bị lỗi|Số lượng từ điển|database disk image is malformed|file is not a database|not a database|no such table|no such column|SQLITE_CORRUPT|SQLITE_NOTADB/i.test(
    detail,
  );
}

export async function getOfflineDictionaryStatus(): Promise<{
  state: "missing" | "installed" | "damaged" | "unavailable";
  bytes: number;
}> {
  if (dictionaryDownloadTask) {
    return { state: "missing", bytes: dictionaryDownloadSnapshot.bytesWritten };
  }

  try {
    const db = await openDictionary();
    if (!(await hasExpectedDictionaryMetadata(db)))
      return { state: "damaged", bytes: DICTIONARY.bytes };
    return { state: "installed", bytes: DICTIONARY.bytes };
  } catch (error) {
    if (error instanceof DictionaryDownloadConsentRequired)
      return { state: "missing", bytes: 0 };
    return {
      state: isDictionaryIntegrityFailure(error) ? "damaged" : "unavailable",
      bytes: DICTIONARY.bytes,
    };
  }
}

export async function deleteOfflineDictionary(): Promise<void> {
  const current = connection;
  connection = undefined;
  if (current) {
    try {
      await (await current).closeAsync();
    } catch {
      // The database may already have closed after a failed download.
    }
  }
  await deleteDatabaseAsync(filename);
  dictionaryDownloadTask = null;
  publishDictionaryDownload(EMPTY_DICTIONARY_DOWNLOAD);
}

export async function searchDictionary(
  query: string,
  offset = 0,
  courseId: string | null = null,
  partOfSpeech: DictionaryPartOfSpeech | null = null,
) {
  const db = await openDictionary();
  const firstSearch = !firstPrefixSearchLogged && Boolean(query.trim());
  const startedAt = monotonicNow();
  const result = await searchInDictionary(
    db,
    query,
    offset,
    courseId,
    partOfSpeech,
  );
  if (firstSearch) {
    firstPrefixSearchLogged = true;
    logDictionaryStartupTiming("first-prefix-search", startedAt);
  }
  return result;
}
export async function searchDictionaryTestTerms(query: string) {
  return searchEnglishDictionaryTestTerms(await openDictionary(), query);
}
export async function suggestDictionary(query: string) {
  return suggestInDictionary(await openDictionary(), query);
}

export async function getDictionaryPronunciationsForTerms(
  terms: readonly string[],
  onProgress?: (completed: number, total: number) => void,
): Promise<Map<string, string>> {
  const cleanTerms = [...new Set(
    terms.map((term) => term.trim().replace(/\s+/g, " ")).filter(Boolean),
  )];
  const normalizedTerms = [
    ...new Set(cleanTerms.map((term) =>
      term.normalize("NFKC").toLocaleLowerCase("en"),
    )),
  ];
  if (!cleanTerms.length) return new Map();
  const baseByTerm = new Map<string, DictionaryPronunciation[]>();
  const db = await openDictionary();

  for (let start = 0; start < normalizedTerms.length; start += 180) {
    const batch = normalizedTerms.slice(start, start + 180);
    const rows = await db.getAllAsync<{
      term: string;
      ipa: string;
      region: string | null;
    }>(
      `SELECT w.word AS term, p.ipa, p.region
       FROM words w
       JOIN pronunciations p ON p.word_id = w.id
       WHERE w.lang_code = 'en'
         AND w.word COLLATE NOCASE IN (${batch.map(() => "?").join(",")})
       ORDER BY w.word COLLATE NOCASE, w.id, p.id`,
      ...batch,
    );
    for (const row of rows) {
      const key = row.term.normalize("NFKC").trim().replace(/\s+/g, " ").toLocaleLowerCase("en");
      const existing = baseByTerm.get(key) ?? [];
      existing.push({ ipa: row.ipa, region: row.region });
      baseByTerm.set(key, existing);
    }
    onProgress?.(start + batch.length, normalizedTerms.length);
  }

  const results = new Map<string, string>();
  for (const term of cleanTerms) {
    const key = term.normalize("NFKC").toLocaleLowerCase("en");
    results.set(
      term,
      formatDictionaryPronunciations(baseByTerm.get(key) ?? []),
    );
  }
  return results;
}

export async function getRandomUnlearnedDictionaryWord(
  learnedTerms: ReadonlySet<string>,
) {
  return randomUnlearnedInDictionary(await openDictionary(), learnedTerms);
}
export async function getRandomDictionaryTestTerm(
  excludedTerms: ReadonlySet<string>,
) {
  return randomDictionaryTestTermInDictionary(
    await openDictionary(),
    excludedTerms,
  );
}
export async function getDictionaryEntry(
  id: number,
  offset = 0,
  parts: DictionaryPartOfSpeech[] | "first" = [],
) {
  return entryInDictionary(await openDictionary(), id, offset, parts);
}

export async function getDictionaryInflectionRoots(id: number) {
  return inflectionRootsInDictionary(await openDictionary(), id);
}

export async function getDictionaryDraft(id: number, senseId: number) {
  return draftInDictionary(await openDictionary(), id, senseId);
}

export async function saveDictionaryTestCorrection(
  wordId: number,
  senseId: number,
  correction: { definition: string; example: string },
): Promise<void> {
  const db =
    Platform.OS === "web"
      ? await openDictionary()
      : await openDatabaseAsync(filename, { useNewConnection: true });
  try {
    if (Platform.OS === "web") {
      await db.execAsync("PRAGMA query_only = OFF;");
    }
    await updateDictionaryTestSenseInDictionary(
      db,
      wordId,
      senseId,
      correction,
    );
  } finally {
    if (Platform.OS === "web") {
      await db.execAsync("PRAGMA query_only = ON;");
    } else {
      await db.closeAsync();
    }
  }
}
