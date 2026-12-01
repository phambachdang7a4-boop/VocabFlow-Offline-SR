import React from 'react';
import { Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { BASE_DICTIONARY_SOURCE, DICTIONARY } from '@/domain/dictionary';
import { useColors } from '@/hooks/useColors';
import { F } from '@/components/ui';
import notices from '@/assets/dictionary-notices.json';

function Block({ title, body, testID }: { title: string; body: string; testID: string }) {
  const c = useColors();
  return (
    <View testID={testID} style={[styles.block, { backgroundColor: c.card, borderColor: c.border, borderRadius: c.radius }]}>
      <Text style={[styles.h, { color: c.foreground }]}>{title}</Text>
      <Text style={[styles.raw, { color: c.foreground }]} selectable>{body}</Text>
    </View>
  );
}

export default function DictionarySourcesScreen() {
  const c = useColors();
  const insets = useSafeAreaInsets();
  const n = notices as { license: string; attribution: string; upstreamLicense: string };
  const row = (k: string, v: string) => (
    <View style={styles.kv} key={k}>
      <Text style={[styles.k, { color: c.mutedForeground }]}>{k}</Text>
      <Text style={[styles.v, { color: c.foreground }]} selectable>{v}</Text>
    </View>
  );
  return (
    <ScrollView testID="sources-scroll" style={{ backgroundColor: c.background }}
      contentContainerStyle={{ padding: 20, gap: 16, paddingBottom: (Platform.OS === 'web' ? 34 : insets.bottom) + 24 }}>
      <View style={{ gap: 6 }}>
        <Text style={[styles.title, { color: c.foreground }]}>Nguồn từ điển</Text>
        <Text style={[styles.p, { color: c.mutedForeground }]}>
          Kho hiện có {DICTIONARY.uniqueTermCount.toLocaleString('vi-VN')} từ và cụm từ duy nhất, kèm phiên âm Anh-Mỹ và Anh-Anh trong cùng cơ sở dữ liệu offline. Không cần tải riêng gói IPA.
        </Text>
      </View>
      <View style={[styles.block, { backgroundColor: c.secondary, borderColor: c.secondary, borderRadius: c.radius }]}>
        {row('Từ/cụm duy nhất', DICTIONARY.uniqueTermCount.toLocaleString('vi-VN'))}
        {row('Bản ghi từ tiếng Anh', DICTIONARY.wordCount.toLocaleString('vi-VN'))}
        {row('Mục có IPA Anh-Mỹ', DICTIONARY.uniqueTermCount.toLocaleString('vi-VN'))}
        {row('Mục có IPA Anh-Anh', DICTIONARY.uniqueTermCount.toLocaleString('vi-VN'))}
        {row('Số nghĩa', DICTIONARY.definitionCount.toLocaleString('vi-VN'))}
        {row('Dung lượng', `${(DICTIONARY.bytes / 1048576).toFixed(1)} MiB`)}
        {row('SHA-256', DICTIONARY.sha256)}
      </View>
      <View style={[styles.block, { backgroundColor: c.accentSoft, borderColor: c.accentSoft, borderRadius: c.radius }]}>
        <Text style={[styles.h, { color: c.foreground }]}>Nguồn từ và nghĩa</Text>
        <Text style={[styles.p, { color: c.foreground }]}>
          {BASE_DICTIONARY_SOURCE.repository} · commit {BASE_DICTIONARY_SOURCE.commit}. Từ điển gốc công bố theo CC BY-SA 4.0; nguồn có ghi công OVDP theo GPLv2. Tệp LICENSE của bản MinhQND và README không thống nhất, vì vậy giấy phép nguồn gốc vẫn cần được rà soát.
        </Text>
        <Text style={[styles.p, { color: c.foreground }]}>
          Bổ sung {(DICTIONARY.uniqueTermCount - BASE_DICTIONARY_SOURCE.uniqueTermCount).toLocaleString('vi-VN')} từ/cụm và gloss từ Open English WordNet 2024, CC BY 4.0: https://github.com/globalwordnet/english-wordnet. Nghĩa tiếng Việt được AI dịch từ gloss; chưa được biên tập thủ công từng mục. Không nhập câu ví dụ từ WordNet.
        </Text>
      </View>
      <View style={[styles.block, { backgroundColor: c.accentSoft, borderColor: c.accentSoft, borderRadius: c.radius }]}>
        <Text style={[styles.h, { color: c.foreground }]}>Nguồn phiên âm</Text>
        <Text style={[styles.p, { color: c.foreground }]}>
          Anh-Mỹ: open-dict-data/ipa-dict, en_US.txt, MIT. Anh-Anh: cùng kho, en_UK.txt, GPL-3.0. Phiên âm còn thiếu được tạo cục bộ bằng eSpeak NG 1.51.1, GPL-3.0-or-later. Mỗi mục chỉ lưu các hàng có nhãn US hoặc UK; không đưa IPA không rõ vùng vào kết quả.
        </Text>
        <Text style={[styles.p, { color: c.foreground }]}>
          Hai vùng phiên âm nằm trong cùng cơ sở dữ liệu SQLite với từ điển; sau lần tải đầu, ứng dụng dùng bản đã lưu trên máy. Nguồn UK cũ được tạo bằng Claude không còn được dùng.
        </Text>
      </View>
      <Block testID="sources-attribution" title="Ghi công (nguyên văn)" body={n.attribution} />
      <Block testID="sources-license" title="Giấy phép (nguyên văn)" body={n.license} />
      <Block testID="sources-upstream-license" title="Tệp LICENSE của MinhQND (nguyên văn)" body={n.upstreamLicense} />
      <View style={[styles.block, { backgroundColor: c.secondary, borderColor: c.border, borderRadius: c.radius }]}>
        {row('Kho IPA', 'https://github.com/open-dict-data/ipa-dict')}
        {row('Commit IPA', '972cd67dd5f96bc5660e28070cde26e3928abcd7')}
        {row('IPA Anh-Mỹ', 'MIT · SHA-256 2af6f154a5c363275f052d1f85acedef38ed185ca9745aa4314be77f6b70de67')}
        {row('IPA Anh-Anh', 'GPL-3.0 · SHA-256 221394caef0cf723b4f2df81a98ac33191293257b88aed5b1fb89466d3a0dc77')}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  title: { fontFamily: F.b, fontSize: 24, letterSpacing: -0.4 },
  p: { fontFamily: F.r, fontSize: 14, lineHeight: 21 },
  block: { padding: 16, gap: 10, borderWidth: 1 },
  h: { fontFamily: F.s, fontSize: 15 },
  raw: { fontFamily: Platform.select({ ios: 'Menlo', android: 'monospace', default: 'monospace' }), fontSize: 12.5, lineHeight: 19 },
  kv: { gap: 2 },
  k: { fontFamily: F.s, fontSize: 11, letterSpacing: 1, textTransform: 'uppercase' },
  v: { fontFamily: F.m, fontSize: 14 },
});
