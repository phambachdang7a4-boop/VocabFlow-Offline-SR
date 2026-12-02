const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { loadTs } = require("./test-support.cjs");

const root = join(__dirname, "..");
const packagePath = join(
  root,
  "assets/offline/vocabflow-courses-v1.coursepack",
);
const packageBytes = readFileSync(packagePath);
const packageData = JSON.parse(packageBytes.toString("utf8"));
const { OFFLINE_COURSE_DATA } = loadTs(
  join(root, "domain/course-data-package.ts"),
);

assert.equal(packageBytes.byteLength, OFFLINE_COURSE_DATA.bytes);
assert.equal(
  createHash("sha256").update(packageBytes).digest("hex"),
  OFFLINE_COURSE_DATA.sha256,
);
assert.equal(packageData.formatVersion, OFFLINE_COURSE_DATA.version);
assert.equal(packageData.courses.length, OFFLINE_COURSE_DATA.courseCount);
assert.ok(packageData.courses.every((course) => course.lessons.length > 0));

const metroConfig = readFileSync(join(root, "metro.config.js"), "utf8");
const androidLoader = readFileSync(
  join(root, "data/bundled-course-package.android.ts"),
  "utf8",
);
const offlineData = readFileSync(
  join(root, "data/offline-course-data.ts"),
  "utf8",
);
assert.match(metroConfig, /"coursepack"/);
assert.match(androidLoader, /vocabflow-courses-v1\.coursepack/);
assert.match(androidLoader, /Asset\.fromModule/);
assert.match(offlineData, /installBundledOfflineCourseData/);
assert.match(offlineData, /ensureBundledOfflineCourseData/);

console.log(
  `Bundled course package verified: ${packageData.courses.length} courses, ${packageBytes.byteLength} bytes.`,
);
