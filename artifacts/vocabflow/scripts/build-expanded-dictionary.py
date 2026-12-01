#!/usr/bin/env python3
"""Build the expanded offline SQLite dictionary and a reproducible source manifest."""

from __future__ import annotations

import hashlib
import json
import sqlite3
import unicodedata
from collections import defaultdict
from pathlib import Path


ROOT = Path(__file__).resolve().parents[3]
DATA_DIR = ROOT / "generated-artifacts/dictionary"
BASE_DB = DATA_DIR / "dictionary_en_vi.db"
CANDIDATE_FILE = DATA_DIR / "oewn-2024-candidates.jsonl"
CANDIDATE_MANIFEST = DATA_DIR / "oewn-2024-candidates-manifest.json"
MEANING_FILE = DATA_DIR / "oewn-2024-meanings-ai.jsonl"
MEANING_USAGE_FILE = DATA_DIR / "oewn-2024-meanings-usage.jsonl"
IPA_FILE = DATA_DIR / "oewn-2024-pronunciations.jsonl"
IPA_MANIFEST = DATA_DIR / "oewn-2024-pronunciations-manifest.json"
OUTPUT_DB = DATA_DIR / "vocabflow-dictionary-200k.db"
OUTPUT_MANIFEST = DATA_DIR / "vocabflow-dictionary-200k-manifest.json"
PROJECT_SOURCE_MANIFEST = (
    ROOT / "artifacts/vocabflow/assets/offline/dictionary-source-manifest.json"
)
BUNDLE_MANIFEST = ROOT / "artifacts/vocabflow/assets/offline/bundle-manifest.json"
MIN_UNIQUE_TERMS = 200_001
BASE_REPOSITORY = "https://github.com/skypediacode/english-vietnamese-dictionary"
BASE_COMMIT = "388adc0826300912e5b0311c089e0e70494b065f"
SOURCE_LICENSES = {
    "base": "CC-BY-SA-4.0",
    "ipa-dict-us": "MIT",
    "ipa-dict-uk": "GPL-3.0",
    "espeak-ng": "GPL-3.0-or-later",
}
OEWN_LICENSE = "CC-BY-4.0"
AI_MODEL = "gpt-5.6-luna"


def normalize(term: str) -> str:
    term = unicodedata.normalize("NFKC", term).replace("_", " ")
    return " ".join(term.strip().split()).casefold()


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def read_json_lines(path: Path) -> list[dict]:
    with path.open(encoding="utf-8") as source:
        return [json.loads(line) for line in source if line.strip()]


def license_for_sources(sources: list[str]) -> str:
    return "; ".join(
        f"{source}:{SOURCE_LICENSES[source]}"
        for source in sources
    )


def load_and_validate_inputs():
    candidate_manifest = json.loads(CANDIDATE_MANIFEST.read_text(encoding="utf-8"))
    if candidate_manifest["candidateFileBytes"] != CANDIDATE_FILE.stat().st_size:
        raise RuntimeError("OEWN candidate byte count changed after export.")
    if candidate_manifest["candidateFileSha256"] != sha256_file(CANDIDATE_FILE):
        raise RuntimeError("OEWN candidate hash does not match its manifest.")

    candidates = read_json_lines(CANDIDATE_FILE)
    if len(candidates) != candidate_manifest["newGlossedTerms"]:
        raise RuntimeError("OEWN candidate count does not match its manifest.")
    candidate_by_term = {normalize(row["term"]): row for row in candidates}
    if len(candidate_by_term) != len(candidates):
        raise RuntimeError("OEWN candidates contain duplicate normalized terms.")

    meanings = read_json_lines(MEANING_FILE)
    meanings_by_term = {normalize(row["term"]): row for row in meanings}
    if len(meanings_by_term) != len(meanings):
        raise RuntimeError("AI meaning output contains duplicate normalized terms.")
    if set(meanings_by_term) != set(candidate_by_term):
        missing = sorted(set(candidate_by_term) - set(meanings_by_term))
        extra = sorted(set(meanings_by_term) - set(candidate_by_term))
        raise RuntimeError(
            f"AI meaning coverage mismatch: {len(missing):,} missing, "
            f"{len(extra):,} unexpected."
        )
    for term, candidate in candidate_by_term.items():
        output = meanings_by_term[term]
        expected_pos = {sense["pos"] for sense in candidate["senses"]}
        output_senses = {
            sense["pos"]: sense.get("meaning_vi", "").strip()
            for sense in output.get("senses", [])
        }
        if set(output_senses) != expected_pos or any(
            not output_senses[pos] for pos in expected_pos
        ):
            raise RuntimeError(f"AI POS/meaning coverage mismatch for {term!r}.")
    usage_rows = read_json_lines(MEANING_USAGE_FILE)
    if any(row.get("model") != AI_MODEL for row in usage_rows):
        raise RuntimeError("AI usage log contains an unexpected model.")
    usage_summary = {
        "model": AI_MODEL,
        "requestCount": len(usage_rows),
        "promptTokens": sum(row.get("promptTokens", 0) for row in usage_rows),
        "completionTokens": sum(
            row.get("completionTokens", 0) for row in usage_rows
        ),
        "totalTokens": sum(row.get("totalTokens", 0) for row in usage_rows),
        "accountingNote": (
            "Counts successful validated responses; rejected outputs and retries "
            "may not be represented."
        ),
    }

    ipa_manifest = json.loads(IPA_MANIFEST.read_text(encoding="utf-8"))
    ipa_rows = read_json_lines(IPA_FILE)
    if ipa_manifest["outputBytes"] != IPA_FILE.stat().st_size:
        raise RuntimeError("IPA file byte count does not match its manifest.")
    if ipa_manifest["outputSha256"] != sha256_file(IPA_FILE):
        raise RuntimeError("IPA file hash does not match its manifest.")
    ipa_by_term = {normalize(row["term"]): row for row in ipa_rows}
    if len(ipa_by_term) != len(ipa_rows):
        raise RuntimeError("IPA file contains duplicate normalized terms.")
    if ipa_manifest["termCount"] != len(ipa_by_term):
        raise RuntimeError("IPA term count does not match its manifest.")
    if ipa_manifest["coverage"] != {
        "us": len(ipa_by_term),
        "uk": len(ipa_by_term),
    }:
        raise RuntimeError("IPA coverage is not complete in both regions.")
    for term, row in ipa_by_term.items():
        if not row.get("us") or not row.get("uk"):
            raise RuntimeError(f"Missing US or UK IPA for {term!r}.")
        if not row.get("usSources") or not row.get("ukSources"):
            raise RuntimeError(f"Missing IPA provenance for {term!r}.")

    return (
        candidate_manifest,
        candidate_by_term,
        meanings_by_term,
        usage_summary,
        ipa_manifest,
        ipa_by_term,
    )


def ensure_source_hash(path: Path, manifest: dict, field: str) -> None:
    if not path.is_file() or sha256_file(path) != manifest[field]:
        raise RuntimeError(f"Source file failed SHA-256 verification: {path.name}")


def main() -> None:
    if not BASE_DB.is_file():
        raise FileNotFoundError(f"Missing pinned base database: {BASE_DB}")
    (
        candidate_manifest,
        candidate_by_term,
        meanings_by_term,
        usage_summary,
        ipa_manifest,
        ipa_by_term,
    ) = load_and_validate_inputs()
    source_archive = DATA_DIR / "sources" / candidate_manifest["sourceFile"]
    if candidate_manifest.get("sourceSha256"):
        ensure_source_hash(source_archive, candidate_manifest, "sourceSha256")

    source_terms = set(candidate_by_term)
    ipa_terms = set(ipa_by_term)
    with sqlite3.connect(f"file:{BASE_DB}?mode=ro", uri=True) as base:
        base_terms = {
            normalize(row[0])
            for row in base.execute(
                "SELECT word FROM words WHERE lang_code = 'en'"
            )
            if normalize(row[0])
        }
        base_raw_word_count = base.execute(
            "SELECT COUNT(*) FROM words WHERE lang_code = 'en'"
        ).fetchone()[0]
        base_definition_count = base.execute(
            "SELECT COUNT(*) FROM definitions"
        ).fetchone()[0]
        base_link_count = base.execute(
            "SELECT COUNT(*) FROM word_definitions"
        ).fetchone()[0]
    all_terms = base_terms | source_terms
    if len(all_terms) < MIN_UNIQUE_TERMS:
        raise RuntimeError(
            f"Only {len(all_terms):,} normalized unique terms; "
            f"need at least {MIN_UNIQUE_TERMS:,}."
        )
    if ipa_terms != all_terms:
        raise RuntimeError(
            f"IPA term set differs from dictionary terms: "
            f"{len(all_terms - ipa_terms):,} missing, {len(ipa_terms - all_terms):,} extra."
        )

    DATA_DIR.mkdir(parents=True, exist_ok=True)
    OUTPUT_DB.unlink(missing_ok=True)
    with sqlite3.connect(BASE_DB) as base, sqlite3.connect(OUTPUT_DB) as db:
        base.backup(db)
        db.execute("PRAGMA foreign_keys = ON")
        db.execute("PRAGMA journal_mode = DELETE")

        existing_ids: dict[str, list[int]] = defaultdict(list)
        for word_id, word in db.execute(
            "SELECT id, word FROM words WHERE lang_code = 'en'"
        ):
            existing_ids[normalize(word)].append(word_id)
        new_terms = sorted(source_terms - set(existing_ids))
        db.executemany(
            "INSERT INTO words (word, lang_code) VALUES (?, 'en')",
            ((term,) for term in new_terms),
        )
        for word_id, word in db.execute(
            "SELECT id, word FROM words WHERE lang_code = 'en'"
        ):
            key = normalize(word)
            if word_id not in existing_ids[key]:
                existing_ids[key].append(word_id)
        if set(existing_ids) != all_terms:
            raise RuntimeError("Expanded word rows do not match the normalized term set.")

        definition_id_cache: dict[tuple[str, str, str | None, str], int] = {}
        for definition_id, definition, pos, sub_pos, language in db.execute(
            "SELECT id, definition, pos, sub_pos, definition_lang FROM definitions"
        ):
            definition_id_cache[(definition, pos or "", sub_pos, language or "vi")] = definition_id
        insert_definition = db.cursor()
        insert_link = db.cursor()
        for term in sorted(source_terms):
            result = meanings_by_term[term]
            word_ids = existing_ids[term]
            senses = result["senses"]
            for sense in senses:
                pos = sense["pos"]
                meaning = sense["meaning_vi"].strip()
                key = (meaning, pos, None, "vi")
                definition_id = definition_id_cache.get(key)
                if definition_id is None:
                    insert_definition.execute(
                        """
                        INSERT OR IGNORE INTO definitions
                            (definition, pos, sub_pos, definition_lang)
                        VALUES (?, ?, NULL, 'vi')
                        """,
                        (meaning, pos),
                    )
                    row = db.execute(
                        """
                        SELECT id FROM definitions
                        WHERE definition = ? AND pos IS ? AND sub_pos IS NULL
                          AND definition_lang = 'vi'
                        LIMIT 1
                        """,
                        (meaning, pos),
                    ).fetchone()
                    if not row:
                        raise RuntimeError(f"Could not resolve definition ID for {term!r}.")
                    definition_id = row[0]
                    definition_id_cache[key] = definition_id
                for word_id in word_ids:
                    insert_link.execute(
                        """
                        INSERT INTO word_definitions (word_id, definition_id, example)
                        VALUES (?, ?, NULL)
                        """,
                        (word_id, definition_id),
                    )

        db.execute("DELETE FROM pronunciations")
        db.execute(
            """
            CREATE TABLE IF NOT EXISTS vocabflow_dictionary_provenance (
                word_id INTEGER PRIMARY KEY,
                term_source_id TEXT NOT NULL,
                term_license TEXT NOT NULL,
                meaning_source_id TEXT NOT NULL,
                meaning_license TEXT NOT NULL,
                meaning_method TEXT NOT NULL,
                us_ipa_sources TEXT NOT NULL,
                us_ipa_licenses TEXT NOT NULL,
                uk_ipa_sources TEXT NOT NULL,
                uk_ipa_licenses TEXT NOT NULL
            )
            """
        )
        db.execute("DELETE FROM vocabflow_dictionary_provenance")

        pronunciation_rows = []
        provenance_rows = []
        for term in sorted(all_terms):
            pronunciation = ipa_by_term[term]
            term_is_new = term in source_terms
            if term_is_new:
                term_source = "open-english-wordnet-2024"
                term_license = OEWN_LICENSE
                meaning_source = f"oewn-2024-gloss+{AI_MODEL}"
                meaning_license = (
                    "Source gloss: CC-BY-4.0; Vietnamese translation is AI-generated "
                    "under the provider's applicable terms."
                )
                meaning_method = (
                    f"Vietnamese translation of WordNet glosses using {AI_MODEL}; "
                    "no source examples imported."
                )
            else:
                term_source = "skypediacode-en-vi-dictionary"
                term_license = "CC-BY-SA-4.0; see source-attribution caveat"
                meaning_source = "skypediacode-en-vi-dictionary"
                meaning_license = "CC-BY-SA-4.0; see source-attribution caveat"
                meaning_method = "Existing Vietnamese definitions retained from the pinned base."

            us_sources = pronunciation["usSources"]
            uk_sources = pronunciation["ukSources"]
            us_licenses = license_for_sources(us_sources)
            uk_licenses = license_for_sources(uk_sources)
            for word_id in existing_ids[term]:
                for ipa in pronunciation["us"]:
                    pronunciation_rows.append((word_id, ipa, "US"))
                for ipa in pronunciation["uk"]:
                    pronunciation_rows.append((word_id, ipa, "UK"))
                provenance_rows.append(
                    (
                        word_id,
                        term_source,
                        term_license,
                        meaning_source,
                        meaning_license,
                        meaning_method,
                        json.dumps(us_sources, ensure_ascii=False),
                        us_licenses,
                        json.dumps(uk_sources, ensure_ascii=False),
                        uk_licenses,
                    )
                )

        db.executemany(
            "INSERT INTO pronunciations (word_id, ipa, region) VALUES (?, ?, ?)",
            pronunciation_rows,
        )
        db.executemany(
            """
            INSERT INTO vocabflow_dictionary_provenance (
                word_id, term_source_id, term_license, meaning_source_id,
                meaning_license, meaning_method, us_ipa_sources, us_ipa_licenses,
                uk_ipa_sources, uk_ipa_licenses
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            provenance_rows,
        )
        db.execute(
            "CREATE INDEX IF NOT EXISTS idx_vocabflow_words_nocase "
            "ON words(word COLLATE NOCASE, id)"
        )
        db.execute(
            "CREATE INDEX IF NOT EXISTS idx_vocabflow_provenance_source "
            "ON vocabflow_dictionary_provenance(term_source_id, meaning_source_id)"
        )
        db.commit()
        db.execute("VACUUM")

        integrity = db.execute("PRAGMA quick_check").fetchone()[0]
        if integrity != "ok":
            raise RuntimeError(f"SQLite integrity check failed: {integrity}")
        raw_word_count = db.execute(
            "SELECT COUNT(*) FROM words WHERE lang_code = 'en'"
        ).fetchone()[0]
        raw_definition_count = db.execute(
            "SELECT COUNT(*) FROM definitions"
        ).fetchone()[0]
        link_count = db.execute(
            "SELECT COUNT(*) FROM word_definitions"
        ).fetchone()[0]
        ipa_counts = dict(
            db.execute(
                "SELECT region, COUNT(DISTINCT word_id) "
                "FROM pronunciations GROUP BY region"
            ).fetchall()
        )
        if set(ipa_counts) != {"US", "UK"}:
            raise RuntimeError(f"Unexpected pronunciation regions: {ipa_counts}")
        if any(ipa_counts[region] != raw_word_count for region in ("US", "UK")):
            raise RuntimeError(f"IPA does not cover every word row: {ipa_counts}")
        example_count = db.execute(
            "SELECT COUNT(*) FROM word_definitions WHERE example IS NOT NULL "
            "AND trim(example) <> ''"
        ).fetchone()[0]
        missing_vietnamese_meaning_count = db.execute(
            """
            SELECT COUNT(*)
            FROM words AS w
            WHERE w.lang_code = 'en'
              AND NOT EXISTS (
                  SELECT 1
                  FROM word_definitions AS wd
                  JOIN definitions AS d ON d.id = wd.definition_id
                  WHERE wd.word_id = w.id
                    AND d.definition_lang = 'vi'
                    AND trim(d.definition) <> ''
              )
            """
        ).fetchone()[0]
        if missing_vietnamese_meaning_count:
            raise RuntimeError(
                "Vietnamese meaning missing for "
                f"{missing_vietnamese_meaning_count:,} English word rows."
            )
        unique_term_count = len(existing_ids)

    if unique_term_count != len(all_terms):
        raise RuntimeError(
            f"Unique term count mismatch: {unique_term_count:,} != {len(all_terms):,}"
        )
    if unique_term_count < MIN_UNIQUE_TERMS:
        raise RuntimeError("Final database does not meet the unique-term threshold.")
    db.close()
    base.close()

    db_size = OUTPUT_DB.stat().st_size
    report = {
        "format": "SQLite",
        "filename": OUTPUT_DB.name,
        "bytes": db_size,
        "sha256": sha256_file(OUTPUT_DB),
        "rawEnglishWordRows": raw_word_count,
        "uniqueNormalizedTerms": unique_term_count,
        "definitions": raw_definition_count,
        "wordDefinitionLinks": link_count,
        "vietnameseMeaningCoverage": raw_word_count
        - missing_vietnamese_meaning_count,
        "pronunciationCoverage": {
            "us": ipa_counts["US"],
            "uk": ipa_counts["UK"],
        },
        "pronunciationRegions": ["US", "UK"],
        "examplesImportedFromWordNet": 0,
        "existingAndOfflineExamplesPreserved": example_count,
        "base": {
            "filename": BASE_DB.name,
            "repository": BASE_REPOSITORY,
            "commit": BASE_COMMIT,
            "sha256": sha256_file(BASE_DB),
            "uniqueTerms": len(base_terms),
            "rawEnglishWordRows": base_raw_word_count,
            "definitions": base_definition_count,
            "wordDefinitionLinks": base_link_count,
            "license": "CC-BY-SA-4.0",
            "attributionNote": (
                "The app retains the original source's attribution/licensing caveat."
            ),
        },
        "wordNet": {
            **candidate_manifest,
            "license": OEWN_LICENSE,
        },
        "meanings": {
            "providerModel": AI_MODEL,
            "termsTranslated": len(candidate_by_term),
            "method": "AI translation of OEWN glosses; no examples.",
            "outputFile": MEANING_FILE.name,
            "outputBytes": MEANING_FILE.stat().st_size,
            "outputSha256": sha256_file(MEANING_FILE),
            "usageFile": MEANING_USAGE_FILE.name,
            "usageBytes": MEANING_USAGE_FILE.stat().st_size,
            "usageSha256": sha256_file(MEANING_USAGE_FILE),
            "usage": usage_summary,
        },
        "ipa": ipa_manifest,
        "databaseSourceTable": "vocabflow_dictionary_provenance",
        "distribution": {
            "includedInApk": False,
            "delivery": "consented App Storage download",
            "objectKey": f"vocabflow/dictionary-{sha256_file(OUTPUT_DB)[:16]}.db",
            "requiresNetworkForInitialInstall": True,
            "cachedForOfflineUse": True,
        },
    }
    report_text = json.dumps(report, ensure_ascii=False, indent=2) + "\n"
    OUTPUT_MANIFEST.write_text(
        report_text,
        encoding="utf-8",
    )
    PROJECT_SOURCE_MANIFEST.write_text(report_text, encoding="utf-8")
    bundle = json.loads(BUNDLE_MANIFEST.read_text(encoding="utf-8"))
    bundle["formatVersion"] = 2
    bundle["dictionary"] = {
        "filename": OUTPUT_DB.name,
        "embeddedInApk": False,
        "delivery": "consented App Storage download",
        "sourceSha256": report["base"]["sha256"],
        "bytes": report["bytes"],
        "sha256": report["sha256"],
        "wordCount": report["rawEnglishWordRows"],
        "uniqueTermCount": report["uniqueNormalizedTerms"],
        "pronunciationCoverage": report["pronunciationCoverage"],
        "manifestFile": PROJECT_SOURCE_MANIFEST.name,
        "manifestSha256": sha256_file(PROJECT_SOURCE_MANIFEST),
    }
    BUNDLE_MANIFEST.write_text(
        json.dumps(bundle, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
