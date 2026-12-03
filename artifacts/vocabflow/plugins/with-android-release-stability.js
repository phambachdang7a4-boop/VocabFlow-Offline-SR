const { withGradleProperties } = require("expo/config-plugins");

module.exports = function withAndroidReleaseStability(config) {
  return withGradleProperties(config, (mod) => {
    // Keep reflection-based Android startup code intact while the WorkManager
    // initialization crash is being addressed.
    const minifyProperty = mod.modResults.find(
      (property) =>
        property.type === "property" &&
        property.key === "android.enableMinifyInReleaseBuilds",
    );

    if (minifyProperty) {
      minifyProperty.value = "false";
    } else {
      mod.modResults.push({
        type: "property",
        key: "android.enableMinifyInReleaseBuilds",
        value: "false",
      });
    }

    return mod;
  });
};
