const { spawnSync } = require("node:child_process");
const { resolve } = require("node:path");

const appRoot = resolve(__dirname, "..");
const checks = [
  { name: "TypeScript", command: "pnpm", args: ["run", "typecheck"] },
  {
    name: "Hook and architecture rules",
    command: "pnpm",
    args: ["run", "lint:architecture"],
  },
  { name: "Speech and neural audio", command: "pnpm", args: ["run", "check:speech"] },
  { name: "Storage contracts", command: "node", args: ["scripts/check-storage.cjs"] },
  {
    name: "SQLite initialization order",
    command: "node",
    args: ["scripts/check-sqlite-connection.cjs"],
  },
  {
    name: "SRS in Vietnam timezone",
    command: "node",
    args: ["scripts/check-srs.cjs"],
    env: { TZ: "Asia/Ho_Chi_Minh" },
  },
  {
    name: "SRS in US timezone",
    command: "node",
    args: ["scripts/check-srs.cjs"],
    env: { TZ: "America/New_York" },
  },
  {
    name: "Independent word meanings",
    command: "node",
    args: ["scripts/check-independent-senses.cjs"],
  },
  { name: "Freeze and unfreeze", command: "node", args: ["scripts/check-freeze.cjs"] },
  {
    name: "Stone investment transactions",
    command: "node",
    args: ["scripts/check-stone-investment.cjs"],
  },
  { name: "Appearance contracts", command: "node", args: ["scripts/check-appearance.cjs"] },
  {
    name: "Dictionary button behavior",
    command: "node",
    args: ["scripts/check-dictionary-button.cjs"],
  },
  {
    name: "Dictionary screens and result states",
    command: "node",
    args: ["scripts/check-dictionary-ui.cjs"],
  },
  {
    name: "Dictionary SQLite runtime",
    command: "node",
    args: ["scripts/check-dictionary-wasm.cjs"],
  },
  {
    name: "Bundled dictionary integrity",
    command: "pnpm",
    args: ["run", "check:embedded-dictionary"],
  },
  {
    name: "Notebook filtering",
    command: "pnpm",
    args: ["run", "check:notebook-filter"],
  },
  {
    name: "Tab navigation",
    command: "pnpm",
    args: ["run", "check:tab-navigation"],
  },
  {
    name: "Pinned course package integrity",
    command: "node",
    args: ["scripts/check-bundled-course-data.cjs"],
  },
  {
    name: "Offline course runtime",
    command: "node",
    args: ["scripts/check-offline-course-data.cjs"],
  },
  {
    name: "Course word selection",
    command: "pnpm",
    args: ["run", "check:course-word-selection"],
  },
  {
    name: "Course dictionary index",
    command: "pnpm",
    args: ["run", "check:course-dictionary-index"],
  },
  {
    name: "Review session UI",
    command: "pnpm",
    args: ["run", "check:review-ui"],
  },
  {
    name: "Reset and offline-data safety",
    command: "pnpm",
    args: ["run", "check:reset-and-offline-data"],
  },
  {
    name: "Android release stability",
    command: "pnpm",
    args: ["run", "check:android-release-startup"],
  },
];

const failures = [];
for (const check of checks) {
  console.log(`\n=== ${check.name} ===`);
  const result = spawnSync(check.command, check.args, {
    cwd: appRoot,
    env: { ...process.env, ...check.env },
    stdio: "inherit",
  });
  if (result.error || result.status !== 0) {
    failures.push(check.name);
    console.error(
      `FAILED: ${check.name}${result.error ? ` — ${result.error.message}` : ""}`,
    );
  }
}

if (failures.length) {
  console.error(`\nRegression gate failed (${failures.length}): ${failures.join(", ")}`);
  process.exitCode = 1;
} else {
  console.log(`\nRegression gate passed (${checks.length} checks).`);
}
