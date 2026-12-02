import { Asset } from "expo-asset";
import { File } from "expo-file-system";

const bundledCoursePackageAsset: number = require("../assets/offline/vocabflow-courses-v1.coursepack");

export async function readBundledCoursePackage(): Promise<Uint8Array> {
  const asset = await Asset.fromModule(bundledCoursePackageAsset).downloadAsync();
  if (!asset.localUri) {
    throw new Error("Không đọc được gói khóa học đã nhúng trong APK.");
  }
  return new File(asset.localUri).bytes();
}
