#!/usr/bin/env python3
"""Build a Sherpa-ONNX lexicon from the app's existing UK IPA records."""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import sqlite3
import unicodedata
from pathlib import Path


APP_DIR = Path(__file__).resolve().parents[1]
VOICE_DIR = APP_DIR / "assets/offline/sherpa-tts-en-gb-male"
DICTIONARY = APP_DIR / "assets/offline/vocabflow-dictionary.db"
TOKENS_FILE = VOICE_DIR / "tokens.txt"
LEXICON_FILE = VOICE_DIR / "lexicon-en-gb.txt"
MANIFEST_FILE = VOICE_DIR / "manifest.json"
IPA_GROUP = re.compile(r"/([^/]+)/")
TOKEN_LINE = re.compile(r"^(.*?)\s+(\d+)$")


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def read_tokens() -> set[str]:
    tokens: set[str] = set()
    for line in TOKENS_FILE.read_text(encoding="utf-8").splitlines():
        match = TOKEN_LINE.fullmatch(line)
        if match and match.group(1):
            tokens.add(match.group(1))
    if not tokens:
        raise RuntimeError(f"No phoneme tokens found in {TOKENS_FILE}")
    return tokens


def phoneme_sequences(ipa: str, tokens: set[str]) -> tuple[list[str], set[str]]:
    groups = IPA_GROUP.findall(ipa) or [ipa]
    sequences: list[str] = []
    unsupported: set[str] = set()

    for group in groups:
        phones: list[str] = []
        invalid = False
        for char in unicodedata.normalize("NFD", group):
            if char.isspace() or char in "[]·":
                continue
            if unicodedata.combining(char):
                continue
            if char not in tokens:
                unsupported.add(char)
                invalid = True
                continue
            phones.append(char)
        if phones and not invalid:
            sequences.append(" ".join(phones))

    return sequences, unsupported


def build_entries() -> tuple[list[str], dict[str, int], set[str]]:
    if not DICTIONARY.is_file():
        raise FileNotFoundError(
            f"Dictionary is missing: {DICTIONARY}. Restore the Git LFS asset first."
        )

    tokens = read_tokens()
    connection = sqlite3.connect(f"file:{DICTIONARY}?mode=ro", uri=True)
    try:
        rows = connection.execute(
            """
            SELECT w.word, p.ipa
            FROM pronunciations AS p
            JOIN words AS w ON w.id = p.word_id
            WHERE p.region = 'UK'
              AND p.ipa IS NOT NULL
              AND TRIM(p.ipa) <> ''
            ORDER BY w.word COLLATE NOCASE, p.id
            """
        )
        unique_lines: set[str] = set()
        unique_terms: set[str] = set()
        unsupported: set[str] = set()
        source_rows = 0
        skipped_terms = 0

        for raw_word, ipa in rows:
            source_rows += 1
            word = raw_word.strip().lower().replace("’", "'")
            if not word or any(char.isspace() for char in word):
                skipped_terms += 1
                continue

            sequences, missing_tokens = phoneme_sequences(ipa, tokens)
            unsupported.update(missing_tokens)
            if not sequences:
                skipped_terms += 1
                continue

            unique_terms.add(word)
            for phones in sequences:
                unique_lines.add(f"{word} || {phones}")

        stats = {
            "sourcePronunciationRows": source_rows,
            "lexiconTerms": len(unique_terms),
            "lexiconPronunciations": len(unique_lines),
            "skippedRows": skipped_terms,
        }
        return sorted(unique_lines), stats, unsupported
    finally:
        connection.close()


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--check",
        action="store_true",
        help="Verify the generated lexicon and manifest without writing files.",
    )
    args = parser.parse_args()

    lines, stats, unsupported = build_entries()
    output = ("\n".join(lines) + "\n").encode("utf-8")
    output_hash = hashlib.sha256(output).hexdigest()
    dictionary_hash = sha256_file(DICTIONARY)

    manifest = json.loads(MANIFEST_FILE.read_text(encoding="utf-8"))
    expected_files = manifest.setdefault("files", {})
    current_output = LEXICON_FILE.read_bytes() if LEXICON_FILE.exists() else None
    valid = (
        current_output == output
        and expected_files.get(LEXICON_FILE.name) == output_hash
        and manifest.get("lexicon", {}).get("sourceDictionarySha256")
        == dictionary_hash
        and manifest.get("lexicon", {}).get("termCount") == stats["lexiconTerms"]
        and manifest.get("lexicon", {}).get("pronunciationCount")
        == stats["lexiconPronunciations"]
    )

    if args.check:
        if not valid:
            raise SystemExit(
                "UK Sherpa lexicon is stale. Run "
                "`python3 scripts/build-sherpa-uk-lexicon.py`."
            )
        print(
            "UK Sherpa lexicon is current: "
            f"{stats['lexiconTerms']:,} terms, "
            f"{stats['lexiconPronunciations']:,} pronunciations."
        )
        return

    LEXICON_FILE.write_bytes(output)
    expected_files[LEXICON_FILE.name] = output_hash
    manifest["lexicon"] = {
        "source": "vocabflow-dictionary.db UK pronunciation records",
        "sourceLicense": (
            "UK pronunciation data has multiple source licenses; see "
            "assets/offline/dictionary-source-manifest.json."
        ),
        "sourceDictionarySha256": dictionary_hash,
        "termCount": stats["lexiconTerms"],
        "pronunciationCount": stats["lexiconPronunciations"],
        "skippedRows": stats["skippedRows"],
        "sha256": output_hash,
    }
    MANIFEST_FILE.write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )

    print(
        f"Wrote {LEXICON_FILE.name}: {stats['lexiconTerms']:,} terms, "
        f"{stats['lexiconPronunciations']:,} pronunciations, "
        f"{len(output):,} bytes, SHA-256 {output_hash}."
    )
    if unsupported:
        print(
            "IPA symbols without model tokens (affected pronunciations skipped): "
            + ", ".join(sorted(unsupported))
        )


if __name__ == "__main__":
    main()
