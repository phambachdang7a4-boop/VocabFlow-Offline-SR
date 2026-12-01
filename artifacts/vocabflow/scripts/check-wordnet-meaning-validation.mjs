import assert from "node:assert/strict";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  hasVietnameseText,
  loadVietnameseWordSet,
} from "./wordnet-meaning-validation.mjs";

const scriptDir = resolve(fileURLToPath(new URL(".", import.meta.url)));
const dictionaryPath = resolve(
  scriptDir,
  "../../../generated-artifacts/dictionary/dictionary_en_vi.db",
);
const vietnameseWords = loadVietnameseWordSet(dictionaryPath);

assert.ok(vietnameseWords.size > 1_000, "Vietnamese vocabulary loaded from base dictionary");
assert.equal(hasVietnameseText("khoe khoang", vietnameseWords), true);
assert.equal(hasVietnameseText("show off", vietnameseWords), false);
assert.equal(hasVietnameseText("talk proudly", vietnameseWords), false);
assert.equal(hasVietnameseText("sự khoe khoang", vietnameseWords), true);
assert.equal(hasVietnameseText("chim Chunga Argentina", vietnameseWords), true);
assert.equal(hasVietnameseText("sinh con non", vietnameseWords), true);
assert.equal(hasVietnameseText("bay qua", vietnameseWords), true);
assert.equal(hasVietnameseText("fly over", vietnameseWords), false);
assert.equal(hasVietnameseText("bay over", vietnameseWords), false);
assert.equal(hasVietnameseText("10 gam", vietnameseWords), true);
assert.equal(hasVietnameseText("con artist", vietnameseWords), false);
assert.equal(hasVietnameseText("10 game", vietnameseWords), false);
assert.equal(hasVietnameseText("", vietnameseWords), false);

console.log("PASS: Vietnamese meanings with and without tone marks are accepted; English glosses are rejected.");
