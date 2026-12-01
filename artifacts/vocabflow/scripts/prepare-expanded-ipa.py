#!/usr/bin/env python3
"""Prepare licensed US/UK IPA plus local eSpeak fallbacks for every dictionary term."""

from __future__ import annotations

import hashlib
import json
import re
import sqlite3
import subprocess
import unicodedata
import urllib.request
from collections import defaultdict
from pathlib import Path


ROOT = Path(__file__).resolve().parents[3]
BASE_DB = ROOT / "generated-artifacts/dictionary/dictionary_en_vi.db"
DATA_DIR = ROOT / "generated-artifacts/dictionary"
SOURCE_DIR = DATA_DIR / "sources"
CANDIDATE_FILE = DATA_DIR / "oewn-2024-candidates.jsonl"
OUTPUT_FILE = DATA_DIR / "oewn-2024-pronunciations.jsonl"
REPORT_FILE = DATA_DIR / "oewn-2024-pronunciations-manifest.json"
IPA_COMMIT = "972cd67dd5f96bc5660e28070cde26e3928abcd7"
IPA_REPOSITORY = "https://github.com/open-dict-data/ipa-dict"
IPA_SOURCES = {
    "us": {
        "file": "en_US.txt",
        "url": f"https://raw.githubusercontent.com/open-dict-data/ipa-dict/{IPA_COMMIT}/data/en_US.txt",
        "bytes": 3_180_267,
        "sha256": "2af6f154a5c363275f052d1f85acedef38ed185ca9745aa4314be77f6b70de67",
        "license": "MIT",
    },
    "uk": {
        "file": "en_UK.txt",
        "url": f"https://raw.githubusercontent.com/open-dict-data/ipa-dict/{IPA_COMMIT}/data/en_UK.txt",
        "bytes": 1_684_124,
        "sha256": "221394caef0cf723b4f2df81a98ac33191293257b88aed5b1fb89466d3a0dc77",
        "license": "GPL-3.0",
    },
}
SOURCE_LICENSES = {
    "base": "CC-BY-SA-4.0",
    "ipa-dict-us": "MIT",
    "ipa-dict-uk": "GPL-3.0",
    "espeak-ng": "GPL-3.0-or-later",
}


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


def verify_or_download_ipa_source(accent: str, source: dict) -> Path:
    SOURCE_DIR.mkdir(parents=True, exist_ok=True)
    path = SOURCE_DIR / source["file"]
    valid = (
        path.is_file()
        and path.stat().st_size == source["bytes"]
        and sha256_file(path) == source["sha256"]
    )
    if not valid:
        with urllib.request.urlopen(source["url"], timeout=120) as response:
            data = response.read()
        if len(data) != source["bytes"]:
            raise RuntimeError(
                f"{accent} IPA source byte mismatch: {len(data)} != {source['bytes']}"
            )
        digest = hashlib.sha256(data).hexdigest()
        if digest != source["sha256"]:
            raise RuntimeError(f"{accent} IPA source SHA-256 mismatch.")
        path.write_bytes(data)
    return path


def parse_ipa_source(path: Path) -> dict[str, list[str]]:
    records: dict[str, list[str]] = defaultdict(list)
    with path.open(encoding="utf-8") as source:
        for line in source:
            line = line.rstrip("\r\n")
            separator = line.find("\t")
            if separator <= 0:
                continue
            term = normalize(line[:separator])
            ipa = " ".join(line[separator + 1 :].split())
            if term and ipa and ipa not in records[term]:
                records[term].append(ipa)
    return records


def base_pronunciations() -> dict[str, dict[str, list[str]]]:
    result: dict[str, dict[str, list[str]]] = defaultdict(
        lambda: {"us": [], "uk": []}
    )
    with sqlite3.connect(f"file:{BASE_DB}?mode=ro", uri=True) as db:
        rows = db.execute(
            """
            SELECT w.word, p.ipa, p.region
            FROM words w
            JOIN pronunciations p ON p.word_id = w.id
            WHERE w.lang_code = 'en'
              AND p.ipa IS NOT NULL
              AND TRIM(p.ipa) <> ''
            """
        )
        for word, ipa, region in rows:
            normalized_region = re.sub(r"[^a-z]", "", (region or "").lower())
            accent = None
            if normalized_region in {"us", "name", "generalamerican", "american"}:
                accent = "us"
            elif normalized_region in {
                "uk",
                "bre",
                "receivedpronunciation",
                "british",
            }:
                accent = "uk"
            if accent:
                normalized_term = normalize(word)
                value = " ".join(ipa.split())
                if normalized_term and value and value not in result[normalized_term][accent]:
                    result[normalized_term][accent].append(value)
    return result


def phonemize(accent: str, terms: list[str]) -> dict[str, str]:
    if not terms:
        return {}
    voice = "en-us" if accent == "us" else "en-gb"

    def run(rows: list[str]) -> list[str]:
        process = subprocess.run(
            ["espeak-ng", "-q", "--ipa", "-v", voice],
            input="\n".join(rows) + "\n",
            text=True,
            encoding="utf-8",
            capture_output=True,
            check=True,
        )
        return process.stdout.splitlines()

    def normalize_output(value: str) -> str:
        ipa = re.sub(r"\s+", " ", value.replace("\u200d", "").strip())
        if ipa and not (ipa.startswith("/") and ipa.endswith("/")):
            ipa = f"/{ipa}/"
        return ipa

    def recover(rows: list[str]) -> dict[str, str]:
        output_lines = run(rows)
        if len(output_lines) == len(rows):
            return {
                term: normalize_output(output)
                for term, output in zip(rows, output_lines, strict=True)
                if normalize_output(output)
            }
        if len(rows) == 1:
            variants = [
                normalize_output(output)
                for output in output_lines
                if normalize_output(output)
            ]
            return {rows[0]: " · ".join(dict.fromkeys(variants))} if variants else {}
        midpoint = len(rows) // 2
        left = recover(rows[:midpoint])
        right = recover(rows[midpoint:])
        return {**left, **right}

    result: dict[str, str] = {}
    for offset in range(0, len(terms), 5_000):
        result.update(recover(terms[offset : offset + 5_000]))
    return result


def main() -> None:
    if not BASE_DB.is_file():
        raise FileNotFoundError(f"Missing base dictionary: {BASE_DB}")
    candidates = read_json_lines(CANDIDATE_FILE)
    candidate_terms = {normalize(item["term"]) for item in candidates}

    base = base_pronunciations()
    source_records = {
        accent: parse_ipa_source(verify_or_download_ipa_source(accent, source))
        for accent, source in IPA_SOURCES.items()
    }
    with sqlite3.connect(f"file:{BASE_DB}?mode=ro", uri=True) as db:
        base_terms = {
            normalize(row[0])
            for row in db.execute(
                "SELECT word FROM words WHERE lang_code = 'en'"
            )
            if normalize(row[0])
        }
    terms = sorted(base_terms | candidate_terms)
    if len(terms) < 200_001:
        raise RuntimeError(f"Only {len(terms):,} unique terms; need at least 200,001.")

    chosen: dict[str, dict[str, dict[str, list[str]]]] = {}
    source_counts = {
        accent: {"base": 0, f"ipa-dict-{accent}": 0, "espeak-ng": 0}
        for accent in ("us", "uk")
    }
    missing_by_accent: dict[str, list[str]] = {"us": [], "uk": []}
    for term in terms:
        chosen[term] = {}
        for accent in ("us", "uk"):
            values: list[str] = []
            source_names: list[str] = []
            for value in base.get(term, {}).get(accent, []):
                if value not in values:
                    values.append(value)
                    if "base" not in source_names:
                        source_names.append("base")
            for value in source_records[accent].get(term, []):
                if value not in values:
                    values.append(value)
                    source_name = f"ipa-dict-{accent}"
                    if source_name not in source_names:
                        source_names.append(source_name)
            if not values:
                missing_by_accent[accent].append(term)
            else:
                for source_name in source_names:
                    source_counts[accent][source_name] += 1
            chosen[term][accent] = {"ipa": values, "sources": source_names}

    for accent in ("us", "uk"):
        generated = phonemize(accent, missing_by_accent[accent])
        if set(generated) != set(missing_by_accent[accent]):
            missing_after = set(missing_by_accent[accent]) - set(generated)
            raise RuntimeError(
                f"eSpeak left {len(missing_after):,} {accent} terms without IPA; "
                f"sample: {sorted(missing_after)[:8]}"
            )
        for term, ipa in generated.items():
            chosen[term][accent] = {"ipa": [ipa], "sources": ["espeak-ng"]}
        source_counts[accent]["espeak-ng"] = len(generated)

    if not all(
        chosen[term][accent]["ipa"]
        for term in terms
        for accent in ("us", "uk")
    ):
        raise RuntimeError("At least one term is missing a required IPA region.")

    with OUTPUT_FILE.open("w", encoding="utf-8", newline="\n") as target:
        for term in terms:
            target.write(
                json.dumps(
                    {
                        "term": term,
                        "us": chosen[term]["us"]["ipa"],
                        "uk": chosen[term]["uk"]["ipa"],
                        "usSources": chosen[term]["us"]["sources"],
                        "ukSources": chosen[term]["uk"]["sources"],
                    },
                    ensure_ascii=False,
                )
                + "\n"
            )

    report = {
        "termCount": len(terms),
        "coverage": {
            "us": sum(bool(chosen[term]["us"]["ipa"]) for term in terms),
            "uk": sum(bool(chosen[term]["uk"]["ipa"]) for term in terms),
        },
        "pronunciationVariantRowsUS": sum(
            len(chosen[term]["us"]["ipa"]) for term in terms
        ),
        "pronunciationVariantRowsUK": sum(
            len(chosen[term]["uk"]["ipa"]) for term in terms
        ),
        "sourceTermCounts": source_counts,
        "espeakVersion": subprocess.run(
            ["espeak-ng", "--version"],
            check=True,
            text=True,
            capture_output=True,
        ).stdout.strip(),
        "sources": [
            {
                "id": "skypedia-en-vi-db",
                "license": SOURCE_LICENSES["base"],
                "note": "Regional IPA values explicitly labeled in the pinned source database.",
            },
            {
                "id": "ipa-dict-us",
                "repository": IPA_REPOSITORY,
                "commit": IPA_COMMIT,
                "file": "data/en_US.txt",
                "sha256": IPA_SOURCES["us"]["sha256"],
                "license": IPA_SOURCES["us"]["license"],
            },
            {
                "id": "ipa-dict-uk",
                "repository": IPA_REPOSITORY,
                "commit": IPA_COMMIT,
                "file": "data/en_UK.txt",
                "sha256": IPA_SOURCES["uk"]["sha256"],
                "license": IPA_SOURCES["uk"]["license"],
            },
            {
                "id": "espeak-ng",
                "method": "local grapheme-to-phoneme fallback",
                "license": SOURCE_LICENSES["espeak-ng"],
                "note": "Used only when neither the pinned source nor IPA-Dict contains that accent.",
            },
        ],
        "examplesImported": 0,
        "outputFile": OUTPUT_FILE.name,
        "outputBytes": OUTPUT_FILE.stat().st_size,
        "outputSha256": sha256_file(OUTPUT_FILE),
    }
    REPORT_FILE.write_text(
        json.dumps(report, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
