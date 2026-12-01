export const OFFLINE_AUDIO_DICTIONARY = {
  sha256: "b3821cbbe15ee0e42dad72867a14202adbcefae2ed1e1712e24fcc9c389f4acc",
  bytes: 321847296,
  entryCount: 104829,
  filename: "vocabflow-audio-dictionary-b3821cbbe15ee0e4.db",
  objectKey: "vocabflow/audio-dictionary-b3821cbbe15ee0e4.db",
  assetPath: "/api/dictionary/audio",
} as const;

// The API serves byte ranges from one verified asset; each request downloads 4 MiB.
export const OFFLINE_AUDIO_CHUNK_BYTES = 4 * 1024 * 1024;

export function isValidOggOpusAudio(audio: Uint8Array): boolean {
  if (!(audio instanceof Uint8Array) || audio.byteLength < 64) return false;
  if (
    audio[0] !== 0x4f ||
    audio[1] !== 0x67 ||
    audio[2] !== 0x67 ||
    audio[3] !== 0x53 ||
    audio[4] !== 0 ||
    (audio[5] & 0x02) === 0
  ) {
    return false;
  }

  const pageSegmentCount = audio[26];
  if (pageSegmentCount < 1 || 27 + pageSegmentCount > audio.byteLength)
    return false;
  const firstPacketOffset = 27 + pageSegmentCount;
  let firstPacketLength = 0;
  for (let index = 0; index < pageSegmentCount; index += 1) {
    firstPacketLength += audio[27 + index];
  }
  if (
    firstPacketLength < 19 ||
    firstPacketOffset + firstPacketLength > audio.byteLength
  ) {
    return false;
  }

  const opusHead = [0x4f, 0x70, 0x75, 0x73, 0x48, 0x65, 0x61, 0x64];
  return opusHead.every((byte, index) => audio[firstPacketOffset + index] === byte);
}

export function offlineAudioResumeOffset(
  fileSize: number,
  totalBytes = OFFLINE_AUDIO_DICTIONARY.bytes,
): number {
  if (
    !Number.isSafeInteger(fileSize) ||
    fileSize < 0 ||
    !Number.isSafeInteger(totalBytes) ||
    totalBytes <= 0
  ) {
    throw new Error("Kích thước gói audio không hợp lệ.");
  }
  if (fileSize >= totalBytes) return fileSize === totalBytes ? totalBytes : 0;
  return Math.floor(fileSize / OFFLINE_AUDIO_CHUNK_BYTES) * OFFLINE_AUDIO_CHUNK_BYTES;
}
