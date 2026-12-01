import { DICTIONARY, DICTIONARY_ASSET_PATH } from './dictionary';

/** The API serves the version-pinned public asset from App Storage with Range support. */
export function dictionaryDownloadUrl(): string {
  const domain = process.env.EXPO_PUBLIC_DOMAIN?.trim();
  if (!domain) {
    throw new Error('Thiếu tên miền máy chủ để tải từ điển offline.');
  }
  const origin = /^[a-z][a-z\d+.-]*:\/\//i.test(domain)
    ? domain
    : `https://${domain}`;
  const url = new URL(DICTIONARY_ASSET_PATH, origin);
  // The hash makes public proxy/CDN caches version-specific when the database changes.
  url.searchParams.set('v', DICTIONARY.sha256);
  return url.toString();
}
