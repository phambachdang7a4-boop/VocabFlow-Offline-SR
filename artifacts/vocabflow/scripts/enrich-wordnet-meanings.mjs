import { appendFile, mkdir, readFile, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { openai } from "../../../lib/integrations-openai-ai-server/src/client.ts";
import { batchProcess } from "../../../lib/integrations-openai-ai-server/src/batch/utils.ts";
import {
  hasVietnameseText as hasVietnameseMeaning,
  loadVietnameseWordSet,
} from "./wordnet-meaning-validation.mjs";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const root = resolve(scriptDir, "../../..");
const dataDir = resolve(root, "generated-artifacts/dictionary");
const baseDictionaryPath = resolve(dataDir, "dictionary_en_vi.db");
const candidatePath = resolve(dataDir, "oewn-2024-candidates.jsonl");
const outputPath = resolve(dataDir, "oewn-2024-meanings-ai.jsonl");
const usagePath = resolve(dataDir, "oewn-2024-meanings-usage.jsonl");
const MODEL = "gpt-5.6-luna";
const POS_LABELS = {
  n: "noun",
  v: "verb",
  a: "adjective",
  d: "adverb",
  x: "other",
};

function option(name, fallback) {
  const value = process.argv.find((argument) => argument.startsWith(`--${name}=`));
  return value ? Number(value.slice(name.length + 3)) : fallback;
}

function stringOption(name, fallback = "") {
  const value = process.argv.find((argument) => argument.startsWith(`--${name}=`));
  return value ? value.slice(name.length + 3) : fallback;
}

function chunks(items, size) {
  const result = [];
  for (let index = 0; index < items.length; index += size) {
    result.push(items.slice(index, index + size));
  }
  return result;
}

function parseJsonObject(text) {
  const normalized = text?.trim();
  if (!normalized) throw new Error("AI returned an empty translation batch.");
  return JSON.parse(normalized);
}

function hasVietnameseDiacritics(value) {
  return /[àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ]/iu.test(value);
}

function validateResponse(inputRows, output, vietnameseWords) {
  if (!Array.isArray(output?.entries) || output.entries.length !== inputRows.length) {
    throw new Error("AI response does not contain one result for each term.");
  }
  const byTerm = new Map(output.entries.map((entry) => [entry.term, entry]));
  const validated = [];
  for (const input of inputRows) {
    const result = byTerm.get(input.term);
    if (!result || !Array.isArray(result.senses)) {
      throw new Error(`AI omitted term or senses: ${input.term}`);
    }
    const sensesByPos = new Map(result.senses.map((sense) => [sense.pos, sense]));
    const senses = [];
    for (const sourceSense of input.senses) {
      const generated = sensesByPos.get(sourceSense.pos);
      const meaning = typeof generated?.meaning_vi === "string"
        ? generated.meaning_vi.trim().replace(/\s+/g, " ")
        : "";
      if (
        !meaning ||
        !(hasVietnameseDiacritics(meaning) || hasVietnameseMeaning(meaning, vietnameseWords))
      ) {
        throw new Error(
          `AI returned an invalid Vietnamese meaning: ${input.term}/${sourceSense.pos}: ${JSON.stringify(meaning)}`,
        );
      }
      senses.push({ pos: sourceSense.pos, meaning_vi: meaning });
    }
    if (senses.length !== result.senses.length) {
      throw new Error(`AI returned unexpected POS values: ${input.term}`);
    }
    validated.push({ term: input.term, senses });
  }
  return validated;
}

async function processChunk(inputRows, vietnameseWords) {
  const compactInput = inputRows.map((entry) => ({
    term: entry.term,
    senses: entry.senses.map((sense) => ({
      pos: sense.pos,
      part_of_speech: POS_LABELS[sense.pos] ?? "other",
      glosses: sense.glosses,
    })),
  }));
  let lastError;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const response = await openai.chat.completions.create({
        model: MODEL,
        reasoning_effort: "low",
        response_format: { type: "json_object" },
        max_completion_tokens: 8192,
        messages: [
          {
            role: "system",
            content:
              "Translate every supplied Open English WordNet gloss into concise, accurate, natural Vietnamese. " +
              "Use only the supplied glosses; do not invent meanings, add examples, or add commentary. " +
              "For each term, return exactly one Vietnamese meaning for each supplied POS code. " +
              "When a POS has multiple glosses, combine the distinct translations with semicolons. " +
              "Keep technical categories precise. Use Vietnamese wording, not English paraphrases; " +
              "for rare proper names, include a clear Vietnamese category phrase such as 'một loài chim' or 'một nhóm'; " +
              "do not return the proper name alone. Use proper Vietnamese tone marks where required. " +
              "Preserve each term and POS code exactly. " +
              (attempt > 1
                ? "The previous response contained a meaning that was not clearly Vietnamese; translate it again carefully. "
                : "") +
              'Return only JSON in this shape: {"entries":[{"term":"...","senses":[{"pos":"n","meaning_vi":"..."}]}]}.',
          },
          { role: "user", content: JSON.stringify(compactInput) },
        ],
      });
      const parsed = parseJsonObject(response.choices[0]?.message?.content);
      return {
        entries: validateResponse(inputRows, parsed, vietnameseWords),
        usage: response.usage ?? null,
      };
    } catch (error) {
      lastError = error;
      const message = error instanceof Error ? error.message : String(error);
      if (/(429|rate limit|quota)/i.test(message)) throw error;
      if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
  if (inputRows.length > 1) {
    const midpoint = Math.ceil(inputRows.length / 2);
    const left = await processChunk(inputRows.slice(0, midpoint), vietnameseWords);
    const right = await processChunk(inputRows.slice(midpoint), vietnameseWords);
    const usage = left.usage || right.usage
      ? {
          prompt_tokens:
            (left.usage?.prompt_tokens ?? 0) +
            (right.usage?.prompt_tokens ?? 0),
          completion_tokens:
            (left.usage?.completion_tokens ?? 0) +
            (right.usage?.completion_tokens ?? 0),
          total_tokens:
            (left.usage?.total_tokens ?? 0) +
            (right.usage?.total_tokens ?? 0),
        }
      : null;
    return { entries: [...left.entries, ...right.entries], usage };
  }
  throw lastError;
}

async function readJsonLines(path) {
  try {
    const text = await readFile(path, "utf8");
    return text.split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
  } catch (error) {
    if (error?.code === "ENOENT") return [];
    throw error;
  }
}

async function main() {
  await mkdir(dataDir, { recursive: true });
  const sourceRows = await readJsonLines(candidatePath);
  const vietnameseWords = loadVietnameseWordSet(
    baseDictionaryPath,
    sourceRows.map((entry) => entry.term),
  );
  const completedRows = await readJsonLines(outputPath);
  const completedByTerm = new Map(completedRows.map((entry) => [entry.term, entry]));
  const remaining = sourceRows.filter((entry) => {
    const completed = completedByTerm.get(entry.term);
    if (!completed || !Array.isArray(completed.senses)) return true;
    return entry.senses.some((sourceSense) =>
      !completed.senses.some((sense) =>
        sense.pos === sourceSense.pos &&
        typeof sense.meaning_vi === "string" &&
          (hasVietnameseDiacritics(sense.meaning_vi) ||
            hasVietnameseMeaning(sense.meaning_vi, vietnameseWords)),
      ),
    );
  });
  const limit = option("limit", Number.POSITIVE_INFINITY);
  const batchSize = option("batch-size", 128);
  const concurrency = option("concurrency", 2);
  const termFilter = stringOption("term").trim().toLocaleLowerCase("en");
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 128) {
    throw new Error("--batch-size must be an integer from 1 to 128.");
  }
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 4) {
    throw new Error("--concurrency must be an integer from 1 to 4.");
  }
  const filteredRemaining = termFilter
    ? remaining.filter((entry) => entry.term.toLocaleLowerCase("en") === termFilter)
    : remaining;
  const selected = filteredRemaining.slice(0, limit);
  if (termFilter && selected.length === 0) {
    throw new Error(`No unfinished OEWN term matches --term=${termFilter}.`);
  }
  const requestBatches = chunks(selected, batchSize);
  let checkpointQueue = Promise.resolve();
  const checkpoint = (result) => {
    checkpointQueue = checkpointQueue.then(async () => {
      for (const entry of result.entries) {
        await appendFile(outputPath, JSON.stringify(entry) + "\n", "utf8");
        completedByTerm.set(entry.term, entry);
      }
      if (result.usage) {
        await appendFile(
          usagePath,
          JSON.stringify({
            model: MODEL,
            promptTokens: result.usage.prompt_tokens ?? 0,
            completionTokens: result.usage.completion_tokens ?? 0,
            totalTokens: result.usage.total_tokens ?? 0,
          }) + "\n",
          "utf8",
        );
      }
    });
    return checkpointQueue;
  };
  console.log(
    `OEWN meanings: ${completedByTerm.size.toLocaleString()} already saved; ` +
    `${selected.length.toLocaleString()} queued in ${requestBatches.length.toLocaleString()} requests.`,
  );

  for (let start = 0; start < requestBatches.length; start += 8) {
    const group = requestBatches.slice(start, start + 8);
    const results = await batchProcess(
      group,
      async (batch) => {
        try {
          const result = await processChunk(batch, vietnameseWords);
          await checkpoint(result);
          return { ok: true };
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (/(429|rate limit|quota)/i.test(message)) throw error;
          return { ok: false, error: message };
        }
      },
      {
        concurrency,
        retries: 5,
        minTimeout: 2_000,
        maxTimeout: 60_000,
        onProgress: (completed, total) => {
          if (completed === total || completed % 2 === 0) {
            console.log(
              `Requests ${start + completed}/${requestBatches.length} complete`,
            );
          }
        },
      },
    );
    await checkpointQueue;
    const failures = results.filter((result) => !result.ok);
    if (failures.length) {
      throw new Error(
        `Could not translate ${failures.length} request batch(es): ${
          failures.map((failure) => failure.error).join("; ")
        }`,
      );
    }
    const completed = Math.min(start + group.length, requestBatches.length);
    console.log(
      `Saved ${completedByTerm.size.toLocaleString()}/${sourceRows.length.toLocaleString()} terms; ` +
      `checkpoint ${completed}/${requestBatches.length} request batches.`,
    );
  }

  const outputSize = await stat(outputPath).then((file) => file.size).catch(() => 0);
  console.log(
    `Finished selected work. ${completedByTerm.size.toLocaleString()} terms saved; ` +
    `${outputSize.toLocaleString()} bytes of checkpoint data.`,
  );
}

await main();
