const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);
// expo-sqlite uses its bundled WebAssembly asset for the browser preview.
for (const extension of ["wasm", "db", "coursepack"]) {
  if (!config.resolver.assetExts.includes(extension)) {
    config.resolver.assetExts.push(extension);
  }
}
module.exports = config;
