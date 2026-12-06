#!/usr/bin/env python3
"""Create a deterministic 1,000-session review index for the pinned dictionary."""

from __future__ import annotations

import argparse
import hashlib
import json
import sqlite3
import unicodedata
from pathlib import Path

APP_ROOT = Path(__file__).resolve().parents[1]
DATABASE_PATH = APP_ROOT / "assets/offline/vocabflow-dictionary.db"
SOURCE_MANIFEST_PATH = APP_ROOT / "assets/offline/dictionary-source-manifest.json"
OUTPUT_PATH = APP_ROOT / "data/dictionary-audit-sessions.json"
SESSION_COUNT = 1000


def normalize(term: str) -> str:
    term = unicodedata.normalize("NFKC", term).replace("_", " ")
    return " ".join(term.strip().split()).casefold()


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def build_manifest() -> dict:
    source_manifest = json.loads(SOURCE_MANIFEST_PATH.read_text(encoding="utf-8"))
    actual_source_hash = sha256_file(DATABASE_PATH)
    expected_source_hash = source_manifest["sha256"]
    if actual_source_hash != expected_source_hash:
        raise SystemExit(
            "Pinned dictionary hash mismatch; refusing to create an audit index."
        )

    database = sqlite3.connect(f"file:{DATABASE_PATH}?mode=ro", uri=True)
    try:
        raw_terms: dict[str, list[int]] = {}
        for word_id, term in database.execute(
            "SELECT id, word FROM words WHERE lang_code = 'en' ORDER BY id"
        ):
            raw_terms.setdefault(normalize(term), []).append(word_id)
    finally:
        database.close()

    terms = sorted(raw_terms.items(), key=lambda item: item[0])
    expected_count = source_manifest["uniqueNormalizedTerms"]
    if len(terms) != expected_count:
        raise SystemExit(
            f"Expected {expected_count} normalized terms, found {len(terms)}."
        )

    base_size, remainder = divmod(len(terms), SESSION_COUNT)
    sessions = []
    offset = 0
    for session_number in range(1, SESSION_COUNT + 1):
        term_count = base_size + (1 if session_number <= remainder else 0)
        batch = terms[offset : offset + term_count]
        if len(batch) != term_count:
            raise SystemExit(f"Session {session_number} has an incomplete batch.")

        batch_digest = hashlib.sha256()
        word_record_count = 0
        for normalized_term, word_ids in batch:
            ordered_ids = sorted(word_ids)
            word_record_count += len(ordered_ids)
            batch_digest.update(normalized_term.encode("utf-8"))
            batch_digest.update(b"\0")
            batch_digest.update(
                ",".join(str(word_id) for word_id in ordered_ids).encode("ascii")
            )
            batch_digest.update(b"\n")

        sessions.append(
            {
                "session": session_number,
                "termCount": term_count,
                "wordRecordCount": word_record_count,
                "firstTerm": batch[0][0],
                "lastTerm": batch[-1][0],
                "termsAndIdsSha256": batch_digest.hexdigest(),
            }
        )
        offset += term_count

    if offset != len(terms):
        raise SystemExit("The 1,000 sessions do not cover the full term list.")

    return {
        "format": 1,
        "sourceSha256": actual_source_hash,
        "sourceUniqueNormalizedTerms": len(terms),
        "normalization": "NFKC; underscore-to-space; collapse whitespace; casefold",
        "ordering": "normalized term ascending (Unicode code-point order)",
        "sessionCount": SESSION_COUNT,
        "sessionSizes": {
            "201": remainder,
            "200": SESSION_COUNT - remainder,
        },
        "sessions": sessions,
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--check",
        action="store_true",
        help="Verify the committed session index without rewriting it.",
    )
    args = parser.parse_args()
    expected = json.dumps(build_manifest(), ensure_ascii=False, indent=2) + "\n"

    if args.check:
        if not OUTPUT_PATH.exists() or OUTPUT_PATH.read_text(encoding="utf-8") != expected:
            raise SystemExit(
                "Dictionary audit session index is missing or out of date."
            )
        print("Dictionary audit index is current: 1,000 sessions cover every term.")
        return

    OUTPUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT_PATH.write_text(expected, encoding="utf-8")
    print(
        "Created 1,000 deterministic sessions for "
        f"{json.loads(expected)['sourceUniqueNormalizedTerms']:,} terms."
    )


if __name__ == "__main__":
    main()
