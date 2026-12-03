const assert = require("node:assert/strict");
const appConfig = require("../app.json").expo;
const withAndroidReleaseStability = require("../plugins/with-android-release-stability");

async function runPlugin(modResults) {
  const config = withAndroidReleaseStability({ mods: {}, name: "VocabFlow" });
  return config.mods.android.gradleProperties({
    modResults,
    modRequest: { nextMod: (result) => result },
  });
}

async function main() {
  assert.equal(appConfig.version, "1.19");
  assert.equal(appConfig.android.versionCode, 27);
  assert.ok(
    appConfig.plugins.includes("./plugins/with-android-release-stability"),
    "Release stability plugin must be enabled in app config",
  );

  const existingProperty = {
    type: "property",
    key: "android.enableMinifyInReleaseBuilds",
    value: "true",
  };
  const existingResult = await runPlugin([existingProperty]);
  assert.equal(existingProperty.value, "false");
  assert.equal(
    existingResult.modResults.filter(
      (property) => property.key === "android.enableMinifyInReleaseBuilds",
    ).length,
    1,
  );

  const newResult = await runPlugin([]);
  assert.deepEqual(newResult.modResults, [
    {
      type: "property",
      key: "android.enableMinifyInReleaseBuilds",
      value: "false",
    },
  ]);

  console.log(
    "Android release startup config verified: version 1.19, versionCode 27, R8 minification disabled.",
  );
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
