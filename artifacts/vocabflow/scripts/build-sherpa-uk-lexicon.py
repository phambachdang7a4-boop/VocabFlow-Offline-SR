#!/usr/bin/env python3
"""Build and validate the Sherpa-ONNX lexicons for both bundled voices."""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import sqlite3
import unicodedata
from pathlib import Path


APP_DIR = Path(__file__).resolve().parents[1]
ASSETS_DIR = APP_DIR / "assets/offline"
US_VOICE_DIR = ASSETS_DIR / "sherpa-tts-kristin"
UK_VOICE_DIR = ASSETS_DIR / "sherpa-tts-en-gb-male"
DICTIONARY = APP_DIR / "assets/offline/vocabflow-dictionary.db"
US_TOKENS_FILE = US_VOICE_DIR / "tokens.txt"
US_LEXICON_FILE = US_VOICE_DIR / "lexicon-en-us.txt"
US_MANIFEST_FILE = US_VOICE_DIR / "manifest.json"
UK_TOKENS_FILE = UK_VOICE_DIR / "tokens.txt"
UK_LEXICON_FILE = UK_VOICE_DIR / "lexicon-en-gb.txt"
UK_MANIFEST_FILE = UK_VOICE_DIR / "manifest.json"
IPA_GROUP = re.compile(r"/([^/]+)/")
TOKEN_LINE = re.compile(r"^(.*?)\s+(\d+)$")
PHONE_ALIASES = {"I": "ɪ"}


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def read_tokens(path: Path) -> set[str]:
    tokens: set[str] = set()
    for line in path.read_text(encoding="utf-8").splitlines():
        match = TOKEN_LINE.fullmatch(line)
        if match and match.group(1):
            tokens.add(match.group(1))
    if not tokens:
        raise RuntimeError(f"No phoneme tokens found in {path}")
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
            char = PHONE_ALIASES.get(char, char)
            if char not in tokens:
                unsupported.add(char)
                invalid = True
                continue
            phones.append(char)
        if phones and not invalid:
            sequences.append(" ".join(phones))

    return sequences, unsupported


def build_uk_entries() -> tuple[list[str], dict[str, int]]:
    if not DICTIONARY.is_file():
        raise FileNotFoundError(
            f"Dictionary is missing: {DICTIONARY}. Restore the Git LFS asset first."
        )

    tokens = read_tokens(UK_TOKENS_FILE)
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
        pronunciations_by_term: dict[str, str] = {}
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
            if word in pronunciations_by_term:
                continue
            if not sequences:
                skipped_terms += 1
                continue

            pronunciations_by_term[word] = sequences[0]

        if unsupported:
            sample = ", ".join(sorted(unsupported))
            raise RuntimeError(
                "UK IPA contains symbols missing from its tokens.txt: "
                f"{sample}"
            )

        stats = {
            "sourcePronunciationRows": source_rows,
            "lexiconTerms": len(pronunciations_by_term),
            "lexiconPronunciations": len(pronunciations_by_term),
            "skippedRows": skipped_terms,
        }
        lines = [
            f"{word} {phones}"
            for word, phones in sorted(pronunciations_by_term.items())
        ]
        return lines, stats
    finally:
        connection.close()


def normalize_us_source(source_path: Path) -> tuple[list[str], dict[str, int]]:
    tokens = read_tokens(US_TOKENS_FILE)
    pronunciations_by_term: dict[str, str] = {}
    skipped_rows = 0

    for line_number, raw_line in enumerate(
        source_path.read_text(encoding="utf-8").splitlines(), start=1
    ):
        line = raw_line.strip()
        if not line or line.startswith("#"):
            skipped_rows += 1
            continue

        fields = line.split()
        if len(fields) < 2:
            raise RuntimeError(
                f"Malformed US lexicon row {line_number}: expected a word and phones."
            )
        word = fields[0].lower().replace("’", "'")
        phones = fields[1:]
        missing = [
            phone
            for phone in phones
            if len(phone) != 1 or phone not in tokens
        ]
        if missing:
            raise RuntimeError(
                f"US lexicon row {line_number} ({word}) has phoneme(s) "
                f"not present as single tokens in its tokens.txt: "
                f"{', '.join(missing)}"
            )
        if any(char.isspace() for char in word):
            skipped_rows += 1
            continue

        pronunciations_by_term.setdefault(word, " ".join(phones))

    if not pronunciations_by_term:
        raise RuntimeError(f"No usable US lexicon rows found in {source_path}")

    lines = [
        f"{word} {phones}"
        for word, phones in sorted(pronunciations_by_term.items())
    ]
    return lines, {
        "lexiconTerms": len(pronunciations_by_term),
        "skippedRows": skipped_rows,
    }


def validate_lexicon(path: Path, tokens_path: Path) -> list[str]:
    tokens = read_tokens(tokens_path)
    lines = path.read_text(encoding="utf-8").splitlines()
    seen_terms: set[str] = set()

    for line_number, line in enumerate(lines, start=1):
        fields = line.split(" ")
        if (
            not line
            or line.startswith("#")
            or "||" in line
            or " ".join(fields) != line
            or len(fields) < 2
        ):
            raise RuntimeError(
                f"Invalid Sherpa lexicon row in {path} at line {line_number}."
            )

        word = fields[0]
        if word != word.lower() or any(char.isspace() for char in word):
            raise RuntimeError(
                f"Word must be lowercase and contain no spaces in "
                f"{path}:{line_number}: {word}"
            )
        if word in seen_terms:
            raise RuntimeError(
                f"Duplicate word in {path}:{line_number}: {word}"
            )
        seen_terms.add(word)

        for phone in fields[1:]:
            if len(phone) != 1 or phone not in tokens:
                raise RuntimeError(
                    f"Unknown {path.parent.name} phoneme at "
                    f"{path}:{line_number}: {phone}"
                )
    return lines


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--check",
        action="store_true",
        help="Validate both lexicons and the generated UK manifest without writing.",
    )
    parser.add_argument(
        "--us-source",
        type=Path,
        help="Normalize a corrected US lexicon source using the Kristin tokens.",
    )
    args = parser.parse_args()

    if args.check and args.us_source:
        parser.error("--check cannot be combined with --us-source")

    uk_lines, uk_stats = build_uk_entries()
    uk_output = ("\n".join(uk_lines) + "\n").encode("utf-8")
    uk_output_hash = hashlib.sha256(uk_output).hexdigest()
    dictionary_hash = sha256_file(DICTIONARY)

    uk_manifest = json.loads(UK_MANIFEST_FILE.read_text(encoding="utf-8"))
    uk_expected_files = uk_manifest.setdefault("files", {})
    current_uk_output = (
        UK_LEXICON_FILE.read_bytes() if UK_LEXICON_FILE.exists() else None
    )
    uk_valid = (
        current_uk_output == uk_output
        and uk_expected_files.get(UK_LEXICON_FILE.name) == uk_output_hash
        and uk_manifest.get("lexicon", {}).get("sourceDictionarySha256")
        == dictionary_hash
        and uk_manifest.get("lexicon", {}).get("termCount")
        == uk_stats["lexiconTerms"]
        and uk_manifest.get("lexicon", {}).get("pronunciationCount")
        == uk_stats["lexiconPronunciations"]
    )

    if args.check:
        if not uk_valid:
            raise SystemExit(
                "UK Sherpa lexicon is stale. Run "
                "`python3 scripts/build-sherpa-uk-lexicon.py`."
            )
        us_lines = validate_lexicon(US_LEXICON_FILE, US_TOKENS_FILE)
        validate_lexicon(UK_LEXICON_FILE, UK_TOKENS_FILE)
        us_manifest = json.loads(US_MANIFEST_FILE.read_text(encoding="utf-8"))
        us_hash = sha256_file(US_LEXICON_FILE)
        if us_manifest.get("files", {}).get(US_LEXICON_FILE.name) != us_hash:
            raise SystemExit("US Sherpa lexicon does not match its manifest.")
        print(f"US Sherpa lexicon is valid: {len(us_lines):,} unique words.")
        print(
            "UK Sherpa lexicon is current: "
            f"{uk_stats['lexiconTerms']:,} unique words."
        )
        return

    if args.us_source:
        us_lines, us_stats = normalize_us_source(args.us_source)
        us_output = ("\n".join(us_lines) + "\n").encode("utf-8")
        US_LEXICON_FILE.write_bytes(us_output)
        us_manifest = json.loads(US_MANIFEST_FILE.read_text(encoding="utf-8"))
        us_manifest.setdefault("files", {})[US_LEXICON_FILE.name] = hashlib.sha256(
            us_output
        ).hexdigest()
        US_MANIFEST_FILE.write_text(
            json.dumps(us_manifest, ensure_ascii=False, indent=2) + "\n",
            encoding="utf-8",
        )
        validate_lexicon(US_LEXICON_FILE, US_TOKENS_FILE)
        print(
            f"Wrote {US_LEXICON_FILE.name}: {us_stats['lexiconTerms']:,} unique words."
        )

    UK_LEXICON_FILE.write_bytes(uk_output)
    uk_expected_files[UK_LEXICON_FILE.name] = uk_output_hash
    uk_manifest["lexicon"] = {
        "source": "vocabflow-dictionary.db UK pronunciation records",
        "sourceLicense": (
            "UK pronunciation data has multiple source licenses; see "
            "assets/offline/dictionary-source-manifest.json."
        ),
        "sourceDictionarySha256": dictionary_hash,
        "termCount": uk_stats["lexiconTerms"],
        "pronunciationCount": uk_stats["lexiconPronunciations"],
        "skippedRows": uk_stats["skippedRows"],
        "sha256": uk_output_hash,
    }
    UK_MANIFEST_FILE.write_text(
        json.dumps(uk_manifest, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    validate_lexicon(UK_LEXICON_FILE, UK_TOKENS_FILE)

    print(
        f"Wrote {UK_LEXICON_FILE.name}: {uk_stats['lexiconTerms']:,} unique words, "
        f"{len(uk_output):,} bytes, SHA-256 {uk_output_hash}."
    )


if __name__ == "__main__":
    main()
