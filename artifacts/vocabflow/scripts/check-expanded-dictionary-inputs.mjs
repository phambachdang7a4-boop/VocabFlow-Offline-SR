import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { resolve } from "node:path";
import {
  hasVietnameseText,
  loadVietnameseWordSet,
} from "./wordnet-meaning-validation.mjs";

const dataDirectory = resolve(
  import.meta.dirname,
  "../../../generated-artifacts/dictionary",
);
const baseDatabasePath = resolve(dataDirectory, "dictionary_en_vi.db");
const candidatePath = resolve(dataDirectory, "oewn-2024-candidates.jsonl");
const candidateManifestPath = resolve(
  dataDirectory,
  "oewn-2024-candidates-manifest.json",
);
const meaningsPath = resolve(dataDirectory, "oewn-2024-meanings-ai.jsonl");
const minimumUniqueTerms = 200_001;

function readJsonLines(path) {
  return readFileSync(path, "utf8")
    .split(/\r?\n/u)
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

function normalize(term) {
  return term
    .normalize("NFKC")
    .replaceAll("_", " ")
    .trim()
    .replace(/\s+/gu, " ")
    .toLocaleLowerCase("en");
}

const candidateManifest = JSON.parse(
  readFileSync(candidateManifestPath, "utf8"),
);
const candidates = readJsonLines(candidatePath);
const meanings = readJsonLines(meaningsPath);
const candidatesByTerm = new Map(
  candidates.map((row) => [normalize(row.term), row]),
);
const meaningsByTerm = new Map(
  meanings.map((row) => [normalize(row.term), row]),
);

assert.equal(
  candidates.length,
  candidateManifest.newGlossedTerms,
  "Candidate count must match its manifest.",
);
assert.equal(
  candidatesByTerm.size,
  candidates.length,
  "Candidates must have unique normalized terms.",
);
assert.equal(
  meaningsByTerm.size,
  meanings.length,
  "Translated entries must have unique normalized terms.",
);

const unexpectedTerms = [...meaningsByTerm.keys()].filter(
  (term) => !candidatesByTerm.has(term),
);
assert.equal(
  unexpectedTerms.length,
  0,
  "Translated terms must belong to the validated OEWN candidate set.",
);

const base = new DatabaseSync(baseDatabasePath, { readOnly: true });
let baseTerms;
try {
  baseTerms = new Set(
    base
      .prepare("SELECT word FROM words WHERE lang_code = 'en'")
      .all()
      .map((row) => normalize(row.word)),
  );
} finally {
  base.close();
}

const selectedTerms = new Set(meaningsByTerm.keys());
const baseOverlap = [...selectedTerms].filter((term) => baseTerms.has(term));
assert.equal(
  baseOverlap.length,
  0,
  "New translated entries must not duplicate existing dictionary terms.",
);

const vietnameseWords = loadVietnameseWordSet(
  baseDatabasePath,
  candidates.map((row) => row.term),
);
const invalidMeanings = [];
for (const [term, result] of meaningsByTerm) {
  const candidate = candidatesByTerm.get(term);
  const expectedPartsOfSpeech = new Set(
    candidate.senses.map((sense) => sense.pos),
  );
  const translatedPartsOfSpeech = new Set(
    (result.senses ?? []).map((sense) => sense.pos),
  );
  if (
    expectedPartsOfSpeech.size !== translatedPartsOfSpeech.size ||
    [...expectedPartsOfSpeech].some((pos) => !translatedPartsOfSpeech.has(pos))
  ) {
    invalidMeanings.push({ term, reason: "part-of-speech coverage mismatch" });
    continue;
  }

  for (const sense of result.senses ?? []) {
    if (!hasVietnameseText(sense.meaning_vi, vietnameseWords)) {
      invalidMeanings.push({
        term,
        meaning: sense.meaning_vi,
        reason: "meaning failed Vietnamese-language validation",
      });
    }
  }
}

assert.equal(
  invalidMeanings.length,
  0,
  `Found ${invalidMeanings.length} invalid translated senses: ${JSON.stringify(
    invalidMeanings.slice(0, 20),
  )}`,
);

const combinedUniqueTerms = new Set([...baseTerms, ...selectedTerms]).size;
assert.ok(
  combinedUniqueTerms >= minimumUniqueTerms,
  `Only ${combinedUniqueTerms.toLocaleString()} unique terms; at least ${minimumUniqueTerms.toLocaleString()} are required.`,
);

console.log(
  [
    "Validated expanded dictionary inputs:",
    `${selectedTerms.size.toLocaleString()} translated new terms`,
    `${(candidates.length - meanings.length).toLocaleString()} untranslated terms excluded`,
    `${combinedUniqueTerms.toLocaleString()} combined unique terms`,
    "Vietnamese senses and duplicate checks passed.",
  ].join(" "),
);
