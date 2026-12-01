const assert = require("node:assert/strict");
const { createRequire } = require("node:module");
const { join, resolve } = require("node:path");
const { readFileSync } = require("node:fs");
const { Readable } = require("node:stream");

const requireServer = createRequire(resolve(__dirname, "../package.json"));
const ts = requireServer("typescript");
const express = requireServer("express");
const sourcePath = join(__dirname, "../src/routes/dictionary.ts");
const compiled = ts.transpileModule(readFileSync(sourcePath, "utf8"), {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
    esModuleInterop: true,
  },
  fileName: sourcePath,
}).outputText;
const bytes = Buffer.from("0123456789");
const file = {
  async getMetadata() {
    return [
      {
        size: String(bytes.length),
        metadata: {
          sha256: "a".repeat(64),
          uniqueTerms: "207400",
        },
      },
    ];
  },
  createReadStream(range) {
    const start = range?.start ?? 0;
    const end = range?.end ?? bytes.length - 1;
    return Readable.from([bytes.subarray(start, end + 1)]);
  },
};
const moduleObject = { exports: {} };
new Function("require", "exports", "module", compiled)(
  (request) => {
    if (request === "express") return express;
    if (request === "@workspace/api-zod") {
      return { DownloadDictionaryAsset503Response: { parse: (value) => value } };
    }
    if (request === "../lib/dictionary-storage") {
      return {
        findDictionaryAsset: async () => file,
        findAudioDictionaryAsset: async () => file,
        findCourseDataAsset: async () => file,
        findUkIpaAsset: async () => file,
      };
    }
    return requireServer(request);
  },
  moduleObject.exports,
  moduleObject,
);

async function main() {
  const app = express();
  app.use("/api", moduleObject.exports.default);
  const server = await new Promise((resolve) => {
    const instance = app.listen(0, "127.0.0.1", () => resolve(instance));
  });
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}/api/dictionary/asset`;
  try {
    const partial = await fetch(base, { headers: { Range: "bytes=2-5" } });
    assert.equal(partial.status, 206);
    assert.equal(partial.headers.get("content-range"), "bytes 2-5/10");
    assert.equal(partial.headers.get("accept-ranges"), "bytes");
    assert.equal(partial.headers.get("x-dictionary-sha256"), "a".repeat(64));
    assert.equal(partial.headers.get("x-dictionary-unique-terms"), "207400");
    assert.equal(await partial.text(), "2345");

    const full = await fetch(base);
    assert.equal(full.status, 200);
    assert.equal(await full.text(), "0123456789");

    const invalid = await fetch(base, {
      headers: { Range: "bytes=10-12" },
    });
    assert.equal(invalid.status, 416);
    assert.equal(invalid.headers.get("content-range"), "bytes */10");
  } finally {
    await new Promise((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
}

main()
  .then(() => console.log("Dictionary range endpoint serves and validates byte ranges."))
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
