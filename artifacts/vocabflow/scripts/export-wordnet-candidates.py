#!/usr/bin/env python3
"""Export licensed OEWN terms and glosses missing from the pinned VocabFlow DB."""

from __future__ import annotations

import hashlib
import json
import re
import shutil
import sqlite3
import unicodedata
from collections import defaultdict
from pathlib import Path

import wn


ROOT = Path(__file__).resolve().parents[3]
BASE_DB = ROOT / "generated-artifacts/dictionary/dictionary_en_vi.db"
OUTPUT_DIR = ROOT / "generated-artifacts/dictionary"
SOURCE_DIR = OUTPUT_DIR / "sources"
OEWN_SPEC = "oewn:2024"
OEWN_LICENSE = "https://creativecommons.org/licenses/by/4.0"
OEWN_URL = "https://github.com/globalwordnet/english-wordnet"
BASE_BYTES = 44_212_224
BASE_SHA256 = "2b65bea9577c2a4149caa90940c806f321d1c6cfac503ed8bbd9f93e43a0033a"
VALID_TERM = re.compile(r"^[\w][\w' -]*$", re.UNICODE)
POS_MAP = {"n": "n", "v": "v", "a": "a", "s": "a", "r": "d"}


def normalize(term: str) -> str:
    term = unicodedata.normalize("NFKC", term).replace("_", " ")
    return " ".join(term.strip().split()).casefold()


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def verify_base() -> set[str]:
    if not BASE_DB.is_file():
        raise FileNotFoundError(
            f"Missing pinned source database: {BASE_DB}. "
            "Run prepare-base-dictionary.cjs first."
        )
    if BASE_DB.stat().st_size != BASE_BYTES:
        raise RuntimeError("Pinned source database byte count does not match.")
    if sha256_file(BASE_DB) != BASE_SHA256:
        raise RuntimeError("Pinned source database SHA-256 does not match.")

    with sqlite3.connect(f"file:{BASE_DB}?mode=ro", uri=True) as db:
        return {
            normalize(row[0])
            for row in db.execute(
                "SELECT word FROM words WHERE lang_code = 'en'"
            )
            if normalize(row[0])
        }


def main() -> None:
    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    SOURCE_DIR.mkdir(parents=True, exist_ok=True)
    base_terms = verify_base()

    source_path = Path(wn.download(OEWN_SPEC))
    lexicons = wn.lexicons(lexicon=OEWN_SPEC)
    if len(lexicons) != 1 or lexicons[0].license != OEWN_LICENSE:
        raise RuntimeError(
            f"OEWN license mismatch: {[item.license for item in lexicons]}"
        )
    source_copy = SOURCE_DIR / "english-wordnet-2024.xml.gz"
    if source_path.is_file():
        shutil.copyfile(source_path, source_copy)
        source_hash = sha256_file(source_copy)
        source_bytes = source_copy.stat().st_size
    else:
        source_hash = None
        source_bytes = None

    wn_db_path = wn.config.database_path
    with sqlite3.connect(f"file:{wn_db_path}?mode=ro", uri=True) as wn_db:
        lexicon_row = wn_db.execute(
            "SELECT rowid FROM lexicons WHERE specifier = ?",
            (OEWN_SPEC,),
        ).fetchone()
        if not lexicon_row:
            raise RuntimeError(f"{OEWN_SPEC} was not installed in the WN cache.")
        lexicon_id = lexicon_row[0]
        source_word_count = wn_db.execute(
            "SELECT COUNT(*) FROM entries WHERE lexicon_rowid = ?",
            (lexicon_id,),
        ).fetchone()[0]
        source_rows = wn_db.execute(
            """
            SELECT e.pos, f.form, d.definition
            FROM entries e
            JOIN forms f
              ON f.entry_rowid = e.rowid
             AND f.lexicon_rowid = e.lexicon_rowid
            JOIN senses s
              ON s.entry_rowid = e.rowid
             AND s.lexicon_rowid = e.lexicon_rowid
            JOIN definitions d
              ON d.synset_rowid = s.synset_rowid
             AND d.lexicon_rowid = s.lexicon_rowid
            WHERE e.lexicon_rowid = ?
              AND d.language IS NULL
            """,
            (lexicon_id,),
        )
        terms: dict[str, dict[str, set[str]]] = defaultdict(
            lambda: defaultdict(set)
        )
        for source_pos, form, raw_gloss in source_rows:
            term = normalize(form)
            if not (
                term
                and VALID_TERM.fullmatch(term)
                and any(character.isalpha() for character in term)
            ):
                continue
            gloss = " ".join((raw_gloss or "").split())
            if gloss:
                terms[term][POS_MAP.get(source_pos, "x")].add(gloss)

    candidates = []
    for term in sorted(terms):
        if term in base_terms:
            continue
        senses = [
            {
                "pos": pos,
                "glosses": sorted(glosses)[:5],
            }
            for pos, glosses in sorted(terms[term].items())
            if glosses
        ]
        if senses:
            candidates.append({"term": term, "senses": senses})

    total_terms = len(base_terms) + len(candidates)
    if total_terms < 200_001:
        raise RuntimeError(
            f"Only {total_terms:,} unique terms have source glosses; "
            "the requested threshold is at least 200,001."
        )

    candidate_path = OUTPUT_DIR / "oewn-2024-candidates.jsonl"
    with candidate_path.open("w", encoding="utf-8", newline="\n") as target:
        for item in candidates:
            target.write(json.dumps(item, ensure_ascii=False) + "\n")

    report = {
        "source": "Open English WordNet",
        "resource": OEWN_SPEC,
        "sourceUrl": OEWN_URL,
        "license": OEWN_LICENSE,
        "sourceFile": source_copy.name if source_hash else None,
        "sourceBytes": source_bytes,
        "sourceSha256": source_hash,
        "sourceWordRecords": source_word_count,
        "normalizedSourceTerms": len(terms),
        "existingBaseTerms": len(base_terms),
        "newGlossedTerms": len(candidates),
        "combinedUniqueTerms": total_terms,
        "examplesImported": 0,
        "candidateFile": candidate_path.name,
        "candidateFileBytes": candidate_path.stat().st_size,
        "candidateFileSha256": sha256_file(candidate_path),
    }
    (OUTPUT_DIR / "oewn-2024-candidates-manifest.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
