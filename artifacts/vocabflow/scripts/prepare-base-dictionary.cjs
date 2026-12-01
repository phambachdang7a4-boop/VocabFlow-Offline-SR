// Download and verify the original, unchanged source DB used to build the expanded dictionary.
const fs = require("node:fs/promises");
const { createHash } = require("node:crypto");
const { join, resolve } = require("node:path");

const BASE = {
  commit: "388adc0826300912e5b0311c089e0e70494b065f",
  sha256: "2b65bea9577c2a4149caa90940c806f321d1c6cfac503ed8bbd9f93e43a0033a",
  bytes: 44_212_224,
  repository: "https://github.com/skypediacode/english-vietnamese-dictionary",
};
const UPSTREAM_COMMIT = "f11b18fcc12dc291eff91dbebbd1f7ffac17aa5b";

function hash(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

async function fetchText(url, label) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${label} download failed (${response.status})`);
  return response.text();
}

async function main() {
  const root = resolve(__dirname, "../../..");
  const directory = join(root, "generated-artifacts/dictionary");
  const filename = join(directory, "dictionary_en_vi.db");
  const baseUrl = `${BASE.repository}/${BASE.commit}`;
  await fs.mkdir(directory, { recursive: true });
  let bytes;
  try {
    bytes = await fs.readFile(filename);
  } catch {}
  if (
    !bytes ||
    bytes.length !== BASE.bytes ||
    hash(bytes) !== BASE.sha256
  ) {
    const response = await fetch(`${baseUrl}/dictionary_en_vi.db`);
    if (!response.ok) {
      throw new Error(`Pinned base dictionary download failed (${response.status})`);
    }
    bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length !== BASE.bytes || hash(bytes) !== BASE.sha256) {
      throw new Error("Pinned base dictionary failed byte-count/SHA-256 verification.");
    }
    await fs.writeFile(filename, bytes);
  }

  const notices = {};
  for (const [key, name] of [
    ["license", "LICENSE"],
    ["attribution", "ATTRIBUTION.md"],
  ]) {
    notices[key] = await fetchText(`${baseUrl}/${name}`, name);
  }
  notices.upstreamLicense = await fetchText(
    `https://raw.githubusercontent.com/minhqnd/dictionary/${UPSTREAM_COMMIT}/LICENSE`,
    "MinhQND license",
  );
  notices.upstreamCommit = UPSTREAM_COMMIT;
  await fs.writeFile(
    join(__dirname, "../assets/dictionary-notices.json"),
    JSON.stringify(notices, null, 2) + "\n",
  );
  console.log(
    `Verified unchanged base source: ${bytes.length.toLocaleString()} bytes, SHA-256 ${BASE.sha256}.`,
  );
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
