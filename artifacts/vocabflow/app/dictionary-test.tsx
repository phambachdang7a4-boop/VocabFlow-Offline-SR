import React from "react";
import {
  ActivityIndicator,
  Keyboard,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { Feather } from "@expo/vector-icons";
import * as Speech from "expo-speech";
import { KeyboardAwareScrollViewCompat } from "@/components/KeyboardAwareScrollViewCompat";
import { Button, ErrorBanner, F, MaterialSheen } from "@/components/ui";
import {
  getDictionaryEntry,
  getRandomDictionaryTestTerm,
  saveDictionaryTestCorrection as saveDictionarySense,
  searchDictionaryTestTerms,
} from "@/data/dictionary";
import {
  getDictionaryTestCorrectionCount,
  recordDictionaryTestAudioIssue,
  saveDictionaryTestCorrection as saveCorrectionFile,
  shareDictionaryTestCorrections,
} from "@/data/dictionary-test-corrections";
import {
  dictionaryPartOfSpeechLabel,
  pronunciationAccent,
  type DictionaryEntry,
  type DictionaryMatch,
  type DictionarySense,
} from "@/domain/dictionary";
import { useSpeechPreferences } from "@/contexts/SpeechPreferencesContext";
import { useColors } from "@/hooks/useColors";
import { useSafeAreaInsets } from "react-native-safe-area-context";

type OriginalSense = {
  definition: string;
  example: string;
};

function normalizedTerm(term: string): string {
  return term
    .normalize("NFKC")
    .trim()
    .replace(/\s+/g, " ")
    .toLocaleLowerCase("en");
}

function userFacingDictionaryError(cause: unknown, fallback: string): string {
  if (cause instanceof Error && cause.message.includes("Cần xác nhận")) {
    return "Từ điển offline chưa được cài. Hãy quay lại Cài đặt và cài từ điển trước.";
  }
  return cause instanceof Error ? cause.message : fallback;
}

export default function DictionaryTestScreen() {
  const c = useColors();
  const insets = useSafeAreaInsets();
  const speech = useSpeechPreferences();
  const [entry, setEntry] = React.useState<DictionaryEntry | null>(null);
  const [sense, setSense] = React.useState<DictionarySense | null>(null);
  const [meaning, setMeaning] = React.useState("");
  const [example, setExample] = React.useState("");
  const [seenTerms, setSeenTerms] = React.useState<Set<string>>(
    () => new Set(),
  );
  const seenTermsRef = React.useRef<Set<string>>(new Set());
  const originalSense = React.useRef<OriginalSense | null>(null);
  const requestId = React.useRef(0);
  const [loading, setLoading] = React.useState(false);
  const [loadingMoreSenses, setLoadingMoreSenses] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [sharing, setSharing] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [query, setQuery] = React.useState("");
  const [searchResults, setSearchResults] = React.useState<DictionaryMatch[]>([]);
  const [searching, setSearching] = React.useState(false);
  const [searchError, setSearchError] = React.useState<string | null>(null);
  const [correctionCount, setCorrectionCount] = React.useState(0);
  const [audioIssueReported, setAudioIssueReported] = React.useState(false);
  const [audioIssueBusy, setAudioIssueBusy] = React.useState(false);
  const [exampleSpeaking, setExampleSpeaking] = React.useState(false);

  const setCurrentEntry = React.useCallback((next: DictionaryEntry) => {
    const firstSense = next.senses[0] ?? null;
    setEntry(next);
    setSense(firstSense);
    const initial = firstSense
      ? { definition: firstSense.definition, example: firstSense.example ?? "" }
      : null;
    originalSense.current = initial;
    setMeaning(initial?.definition ?? "");
    setExample(initial?.example ?? "");
    setAudioIssueReported(false);
    setNotice(null);
    setError(null);
  }, []);

  const openEntry = React.useCallback(
    async (wordId: number, markAsSeen = true) => {
      const request = ++requestId.current;
      setLoading(true);
      setError(null);
      setSearchError(null);
      try {
        const next = await getDictionaryEntry(wordId, 0, []);
        if (request !== requestId.current) return;
        if (!next.senses.length) {
          setError("Mục từ này chưa có nghĩa để kiểm tra.");
          return;
        }
        setCurrentEntry(next);
        if (markAsSeen) {
          const nextSeen = new Set(seenTermsRef.current);
          nextSeen.add(normalizedTerm(next.term));
          seenTermsRef.current = nextSeen;
          setSeenTerms(nextSeen);
        }
      } catch (cause) {
        if (request === requestId.current) {
          setError(userFacingDictionaryError(cause, "Không thể mở mục từ điển."));
        }
      } finally {
        if (request === requestId.current) setLoading(false);
      }
    },
    [setCurrentEntry],
  );

  const loadNextRandom = React.useCallback(async () => {
    if (loading) return;
    const request = ++requestId.current;
    setLoading(true);
    setError(null);
    setNotice(null);
    try {
      const candidate = await getRandomDictionaryTestTerm(seenTermsRef.current);
      if (request !== requestId.current) return;
      if (!candidate) {
        setEntry(null);
        setSense(null);
        setError("Đã kiểm tra hết các từ có thể chọn trong kho hiện tại.");
        return;
      }
      const next = await getDictionaryEntry(candidate.id, 0, []);
      if (request !== requestId.current) return;
      if (!next.senses.length) {
        setError("Mục từ ngẫu nhiên chưa có nghĩa để kiểm tra.");
        return;
      }
      setCurrentEntry(next);
      const nextSeen = new Set(seenTermsRef.current);
      nextSeen.add(normalizedTerm(next.term));
      seenTermsRef.current = nextSeen;
      setSeenTerms(nextSeen);
    } catch (cause) {
      if (request === requestId.current) {
        setError(userFacingDictionaryError(cause, "Không thể lấy từ tiếp theo."));
      }
    } finally {
      if (request === requestId.current) setLoading(false);
    }
  }, [loading, setCurrentEntry]);

  React.useEffect(() => {
    void getDictionaryTestCorrectionCount()
      .then(setCorrectionCount)
      .catch(() => setCorrectionCount(0));
    void loadNextRandom();
    return () => {
      requestId.current += 1;
      void speech.stopSpeaking();
      void Speech.stop();
    };
  }, []);

  React.useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed) {
      setSearchResults([]);
      setSearching(false);
      setSearchError(null);
      return;
    }
    let active = true;
    setSearching(true);
    setSearchError(null);
    const timer = setTimeout(() => {
      void searchDictionaryTestTerms(trimmed)
        .then((results) => {
          if (active) setSearchResults(results);
        })
        .catch((cause) => {
          if (active) {
            setSearchResults([]);
            setSearchError(
              userFacingDictionaryError(
                cause,
                "Không tìm được từ trong từ điển.",
              ),
            );
          }
        })
        .finally(() => {
          if (active) setSearching(false);
        });
    }, 220);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [query]);

  const saveEdits = async () => {
    if (!entry || !sense || saving) return;
    const original = originalSense.current;
    if (!original) return;
    const nextMeaning = meaning.trim().replace(/\s+/g, " ");
    const nextExample = example.trim().replace(/\s+/g, " ");
    if (!nextMeaning) {
      setError("Nghĩa tiếng Việt không được để trống.");
      return;
    }
    if (
      nextMeaning === sense.definition &&
      nextExample === (sense.example ?? "")
    ) {
      setNotice("Chưa có thay đổi cần lưu.");
      return;
    }

    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      await saveDictionarySense(entry.id, sense.id, {
        definition: nextMeaning,
        example: nextExample,
      });
      const savedCount = await saveCorrectionFile({
        wordId: entry.id,
        term: entry.term,
        senseId: sense.id,
        originalMeaning: original.definition,
        correctedMeaning: nextMeaning,
        originalExample: original.example,
        correctedExample: nextExample,
      });
      const updatedSense = {
        ...sense,
        definition: nextMeaning,
        example: nextExample,
      };
      setSense(updatedSense);
      setEntry((current) =>
        current
          ? {
              ...current,
              senses: current.senses.map((item) =>
                item.id === sense.id ? updatedSense : item,
              ),
            }
          : current,
      );
      setMeaning(nextMeaning);
      setExample(nextExample);
      setCorrectionCount(savedCount);
      setNotice("Đã sửa từ điển trên thiết bị và lưu vào tệp JSON.");
    } catch (cause) {
      setError(
        cause instanceof Error
          ? `Không lưu được đầy đủ: ${cause.message}`
          : "Không lưu được bản sửa. Hãy thử lại.",
      );
    } finally {
      setSaving(false);
    }
  };

  const reportAudioIssue = async () => {
    if (!entry || !sense || audioIssueBusy || audioIssueReported) return;
    setAudioIssueBusy(true);
    setError(null);
    try {
      const savedCount = await recordDictionaryTestAudioIssue({
        wordId: entry.id,
        term: entry.term,
        senseId: sense.id,
        meaning: sense.definition,
        example: sense.example ?? "",
      });
      setCorrectionCount(savedCount);
      setAudioIssueReported(true);
      setNotice("Đã ghi nhận lỗi audio vào tệp sửa từ điển.");
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Không thể ghi nhận lỗi audio.",
      );
    } finally {
      setAudioIssueBusy(false);
    }
  };

  const shareCorrections = async () => {
    setSharing(true);
    setError(null);
    try {
      await shareDictionaryTestCorrections();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Không thể chia sẻ tệp sửa.",
      );
    } finally {
      setSharing(false);
    }
  };

  const selectSense = (nextSense: DictionarySense) => {
    if (hasUnsavedChanges || saving) return;
    setSense(nextSense);
    originalSense.current = {
      definition: nextSense.definition,
      example: nextSense.example ?? "",
    };
    setMeaning(nextSense.definition);
    setExample(nextSense.example ?? "");
    setAudioIssueReported(false);
    setNotice(null);
    setError(null);
  };

  const loadMoreSenses = async () => {
    if (!entry || loadingMoreSenses || !entry.hasMore || hasUnsavedChanges)
      return;
    setLoadingMoreSenses(true);
    try {
      const nextPage = await getDictionaryEntry(entry.id, entry.senses.length, []);
      setEntry((current) =>
        current?.id === entry.id
          ? {
              ...current,
              senses: [...current.senses, ...nextPage.senses],
              hasMore: nextPage.hasMore,
            }
          : current,
      );
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "Không thể tải thêm nghĩa của từ.",
      );
    } finally {
      setLoadingMoreSenses(false);
    }
  };

  const playExample = () => {
    const text = example.trim();
    if (!text) {
      setError("Từ này chưa có câu ví dụ để đọc.");
      return;
    }
    setError(null);
    setExampleSpeaking(true);
    Speech.speak(text, {
      language: "en-US",
      onDone: () => setExampleSpeaking(false),
      onStopped: () => setExampleSpeaking(false),
      onError: () => {
        setExampleSpeaking(false);
        setError("Không phát được câu ví dụ. Hãy kiểm tra giọng đọc trên máy.");
      },
    });
  };

  const pronunciations = React.useMemo(() => {
    const us = entry?.pronunciations
      .filter((item) => pronunciationAccent(item.region) === "us")
      .map((item) => item.ipa.trim())
      .filter(Boolean);
    const uk = entry?.pronunciations
      .filter((item) => pronunciationAccent(item.region) === "uk")
      .map((item) => item.ipa.trim())
      .filter(Boolean);
    return {
      us: [...new Set(us ?? [])].join(" · "),
      uk: [...new Set(uk ?? [])].join(" · "),
    };
  }, [entry?.pronunciations]);
  const hasUnsavedChanges = Boolean(
    sense &&
      (meaning.trim().replace(/\s+/g, " ") !== sense.definition ||
        example.trim().replace(/\s+/g, " ") !== (sense.example ?? "")),
  );
  const bottomPadding = (Platform.OS === "web" ? 34 : insets.bottom) + 24;

  return (
    <>
      <KeyboardAwareScrollViewCompat
        style={{ backgroundColor: c.background }}
        contentContainerStyle={[
          styles.content,
          { paddingBottom: bottomPadding, backgroundColor: c.background },
        ]}
        bottomOffset={24}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.intro}>
          <Text style={[styles.eyebrow, { color: c.primary }]}>
            KIỂM TRA CHẤT LƯỢNG
          </Text>
          <Text style={[styles.title, { color: c.foreground }]}>
            Rà từ điển offline
          </Text>
          <Text style={[styles.description, { color: c.mutedForeground }]}>
            Sửa nghĩa hoặc ví dụ sẽ cập nhật riêng mục này trên thiết bị. Lỗi
            audio được ghi nhận vào tệp để kiểm tra sau.
          </Text>
        </View>

        <View
          style={[
            styles.card,
            {
              backgroundColor: c.card,
              borderColor: c.border,
              borderRadius: c.radius + 4,
            },
          ]}
        >
          <MaterialSheen radius={c.radius + 4} />
          <View style={styles.cardHeading}>
            <Feather name="search" size={18} color={c.primary} />
            <Text style={[styles.cardTitle, { color: c.foreground }]}>
              Tìm một từ
            </Text>
          </View>
          <View
            style={[
              styles.searchBox,
              { backgroundColor: c.background, borderColor: c.border },
            ]}
          >
            <Feather name="search" size={18} color={c.mutedForeground} />
            <TextInput
              testID="dictionary-test-search"
              accessibilityLabel="Tìm từ trong từ điển"
              value={query}
              onChangeText={setQuery}
              onSubmitEditing={Keyboard.dismiss}
              placeholder="Nhập từ hoặc cụm từ"
              placeholderTextColor={c.mutedForeground}
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType="search"
              style={[styles.searchInput, { color: c.foreground }]}
            />
            {query ? (
              <Pressable
                testID="dictionary-test-clear-search"
                accessibilityRole="button"
                accessibilityLabel="Xóa từ khóa"
                onPress={() => setQuery("")}
                hitSlop={10}
              >
                <Feather name="x-circle" size={18} color={c.mutedForeground} />
              </Pressable>
            ) : null}
          </View>
          {searchError ? (
            <Text style={[styles.inlineError, { color: c.destructiveText }]}>
              {searchError}
            </Text>
          ) : null}
          {searching ? (
            <ActivityIndicator color={c.primary} />
          ) : searchResults.length ? (
            <View style={styles.results}>
              {searchResults.slice(0, 8).map((result) => {
                const alreadySeen = seenTerms.has(normalizedTerm(result.term));
                return (
                  <Pressable
                    key={result.id}
                    testID={`dictionary-test-result-${result.id}`}
                    accessibilityRole="button"
                    accessibilityState={{
                      disabled: alreadySeen || loading || hasUnsavedChanges,
                    }}
                    onPress={() => {
                      if (!alreadySeen && !loading && !hasUnsavedChanges) {
                        void openEntry(result.id);
                      }
                    }}
                    disabled={alreadySeen || loading || hasUnsavedChanges}
                    style={({ pressed }) => [
                      styles.result,
                      {
                        backgroundColor: c.secondary,
                        borderColor: c.border,
                        opacity: alreadySeen ? 0.5 : pressed ? 0.72 : 1,
                      },
                    ]}
                  >
                    <View style={styles.resultText}>
                      <Text
                        numberOfLines={1}
                        style={[styles.resultTerm, { color: c.foreground }]}
                      >
                        {result.term}
                      </Text>
                      <Text
                        numberOfLines={2}
                        style={[
                          styles.resultMeaning,
                          { color: c.mutedForeground },
                        ]}
                      >
                        {result.meaning || "Chưa có nghĩa"}
                      </Text>
                    </View>
                    <Text style={[styles.resultState, { color: c.primary }]}>
                      {alreadySeen ? "Đã xem" : "Mở"}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          ) : query.trim() && !searching ? (
            <Text style={[styles.help, { color: c.mutedForeground }]}>
              Không tìm thấy từ phù hợp.
            </Text>
          ) : null}
        </View>

        <View
          style={[
            styles.card,
            {
              backgroundColor: c.card,
              borderColor: c.border,
              borderRadius: c.radius + 4,
            },
          ]}
        >
          <MaterialSheen radius={c.radius + 4} />
          <View style={styles.wordHeader}>
            <View style={styles.wordHeadingText}>
              <Text
                testID="dictionary-test-term"
                style={[styles.word, { color: c.foreground }]}
              >
                {entry?.term ?? (loading ? "Đang chọn từ…" : "Chưa có từ")}
              </Text>
              <Text style={[styles.counter, { color: c.mutedForeground }]}>
                Đã kiểm tra {seenTerms.size.toLocaleString("vi-VN")} từ ·{" "}
                {correctionCount.toLocaleString("vi-VN")} mục đã ghi nhận
              </Text>
            </View>
            <Pressable
              testID="dictionary-test-next"
              accessibilityRole="button"
              accessibilityLabel="Chọn từ ngẫu nhiên tiếp theo"
              onPress={() => void loadNextRandom()}
              disabled={loading || saving || hasUnsavedChanges}
              style={({ pressed }) => [
                styles.nextIcon,
                {
                  backgroundColor: c.secondary,
                  borderColor: c.border,
                  opacity: pressed ? 0.72 : loading ? 0.55 : 1,
                },
              ]}
            >
              {loading ? (
                <ActivityIndicator size="small" color={c.primary} />
              ) : (
                <Feather name="skip-forward" size={19} color={c.primary} />
              )}
            </Pressable>
          </View>
          {hasUnsavedChanges ? (
            <Text style={[styles.help, { color: c.mutedForeground }]}>
              Lưu hoặc bỏ sửa trước khi chuyển sang từ khác.
            </Text>
          ) : null}

          {error ? <ErrorBanner message={error} /> : null}
          {notice ? (
            <Text
              testID="dictionary-test-notice"
              accessibilityLiveRegion="polite"
              style={[styles.notice, { color: c.successText }]}
            >
              {notice}
            </Text>
          ) : null}

          {entry && sense ? (
            <>
              <View style={styles.sensesHeading}>
                <Text style={[styles.fieldLabel, { color: c.foreground }]}>
                  Chọn nghĩa cần kiểm tra
                </Text>
                <Text style={[styles.help, { color: c.mutedForeground }]}>
                  {entry.senses.length.toLocaleString("vi-VN")} nghĩa
                </Text>
              </View>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.senseChips}
              >
                {entry.senses.map((candidate, index) => {
                  const selected = candidate.id === sense.id;
                  return (
                    <Pressable
                      key={candidate.id}
                      testID={`dictionary-test-sense-${candidate.id}`}
                      accessibilityRole="button"
                      accessibilityLabel={`Nghĩa ${index + 1}: ${candidate.definition}`}
                      accessibilityState={{
                        selected,
                        disabled: hasUnsavedChanges || saving,
                      }}
                      onPress={() => selectSense(candidate)}
                      disabled={hasUnsavedChanges || saving}
                      style={({ pressed }) => [
                        styles.senseChip,
                        {
                          backgroundColor: selected ? c.primary : c.secondary,
                          borderColor: selected ? c.primary : c.border,
                          opacity: pressed ? 0.76 : 1,
                        },
                      ]}
                    >
                      <Text
                        numberOfLines={1}
                        style={[
                          styles.senseChipTitle,
                          {
                            color: selected
                              ? c.primaryForeground
                              : c.foreground,
                          },
                        ]}
                      >
                        Nghĩa {index + 1}
                        {candidate.pos
                          ? ` · ${dictionaryPartOfSpeechLabel(candidate.pos)}`
                          : ""}
                      </Text>
                      <Text
                        numberOfLines={1}
                        style={[
                          styles.senseChipMeaning,
                          {
                            color: selected
                              ? c.primaryForeground
                              : c.mutedForeground,
                          },
                        ]}
                      >
                        {candidate.definition}
                      </Text>
                    </Pressable>
                  );
                })}
              </ScrollView>
              {entry.hasMore ? (
                <Button
                  testID="dictionary-test-load-more-senses"
                  label="Tải thêm nghĩa"
                  icon="chevron-down"
                  variant="ghost"
                  onPress={() => void loadMoreSenses()}
                  loading={loadingMoreSenses}
                  disabled={hasUnsavedChanges || saving}
                />
              ) : null}
              <View style={styles.audioRow}>
                <View style={styles.ipaList}>
                  <Text style={[styles.ipa, { color: c.mutedForeground }]}>
                    Anh-Mỹ:{" "}
                    <Text style={[styles.ipaValue, { color: c.foreground }]}>
                      {pronunciations.us || "Chưa có"}
                    </Text>
                  </Text>
                  <Text style={[styles.ipa, { color: c.mutedForeground }]}>
                    Anh-Anh:{" "}
                    <Text style={[styles.ipaValue, { color: c.foreground }]}>
                      {pronunciations.uk || "Chưa có"}
                    </Text>
                  </Text>
                </View>
                <Button
                  testID="dictionary-test-play-word"
                  label="Nghe từ"
                  icon="volume-2"
                  variant="ghost"
                  onPress={() => void speech.speakWord(entry.term, entry.id)}
                />
              </View>

              <Text style={[styles.fieldLabel, { color: c.foreground }]}>
                Nghĩa tiếng Việt
              </Text>
              <TextInput
                testID="dictionary-test-meaning"
                accessibilityLabel="Sửa nghĩa tiếng Việt"
                value={meaning}
                onChangeText={setMeaning}
                multiline
                textAlignVertical="top"
                editable={!saving}
                placeholder="Nhập nghĩa đúng"
                placeholderTextColor={c.mutedForeground}
                style={[
                  styles.editField,
                  styles.meaningField,
                  {
                    backgroundColor: c.background,
                    borderColor: c.border,
                    color: c.foreground,
                  },
                ]}
              />
              <View style={styles.exampleHeading}>
                <Text style={[styles.fieldLabel, { color: c.foreground }]}>
                  Ví dụ tiếng Anh
                </Text>
                <Pressable
                  testID="dictionary-test-play-example"
                  accessibilityRole="button"
                  accessibilityLabel="Đọc ví dụ tiếng Anh"
                  onPress={playExample}
                  disabled={exampleSpeaking}
                  style={({ pressed }) => [
                    styles.iconButton,
                    {
                      backgroundColor: c.secondary,
                      borderColor: c.border,
                      opacity: pressed ? 0.72 : 1,
                    },
                  ]}
                >
                  {exampleSpeaking ? (
                    <ActivityIndicator size="small" color={c.primary} />
                  ) : (
                    <Feather name="volume-2" size={18} color={c.primary} />
                  )}
                </Pressable>
              </View>
              <TextInput
                testID="dictionary-test-example"
                accessibilityLabel="Sửa câu ví dụ tiếng Anh"
                value={example}
                onChangeText={setExample}
                multiline
                textAlignVertical="top"
                editable={!saving}
                placeholder="Chưa có ví dụ · bạn có thể ghi câu thay thế"
                placeholderTextColor={c.mutedForeground}
                style={[
                  styles.editField,
                  styles.exampleField,
                  {
                    backgroundColor: c.background,
                    borderColor: c.border,
                    color: c.foreground,
                  },
                ]}
              />
              <Button
                testID="dictionary-test-save"
                label="Lưu sửa vào từ điển và tệp"
                icon="save"
                onPress={() => void saveEdits()}
                loading={saving}
                disabled={loading || audioIssueBusy}
              />
              {hasUnsavedChanges ? (
                <Button
                  testID="dictionary-test-discard"
                  label="Bỏ sửa chưa lưu"
                  icon="rotate-ccw"
                  variant="ghost"
                  onPress={() => {
                    setMeaning(sense.definition);
                    setExample(sense.example ?? "");
                    setNotice("Đã bỏ các thay đổi chưa lưu.");
                  }}
                  disabled={saving}
                />
              ) : null}
              <Button
                testID="dictionary-test-report-audio"
                label={
                  audioIssueReported
                    ? "Đã ghi nhận lỗi audio"
                    : "Báo lỗi audio không phát"
                }
                icon={audioIssueReported ? "check" : "alert-circle"}
                variant="ghost"
                onPress={() => void reportAudioIssue()}
                loading={audioIssueBusy}
                disabled={audioIssueReported || saving}
              />
            </>
          ) : null}

          <Button
            testID="dictionary-test-share-corrections"
            label={`Chia sẻ tệp sửa · ${correctionCount}`}
            icon="share-2"
            variant="ghost"
            onPress={() => void shareCorrections()}
            loading={sharing}
            disabled={correctionCount === 0 || saving || audioIssueBusy}
          />
        </View>
      </KeyboardAwareScrollViewCompat>
    </>
  );
}

const styles = StyleSheet.create({
  content: { padding: 18, gap: 14 },
  intro: { gap: 6, marginBottom: 2 },
  eyebrow: { fontFamily: F.b, fontSize: 11, letterSpacing: 1.2 },
  title: { fontFamily: F.b, fontSize: 24 },
  description: { fontFamily: F.r, fontSize: 14, lineHeight: 20 },
  card: { borderWidth: 1, padding: 14, gap: 12, overflow: "hidden" },
  cardHeading: { flexDirection: "row", alignItems: "center", gap: 8 },
  cardTitle: { fontFamily: F.b, fontSize: 16 },
  searchBox: {
    minHeight: 48,
    borderWidth: 1,
    borderRadius: 14,
    paddingHorizontal: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  searchInput: { flex: 1, minHeight: 46, fontFamily: F.r, fontSize: 15 },
  inlineError: { fontFamily: F.r, fontSize: 13 },
  results: { gap: 7 },
  result: {
    minHeight: 54,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 11,
    paddingVertical: 8,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  resultText: { flex: 1, gap: 3 },
  resultTerm: { fontFamily: F.b, fontSize: 15 },
  resultMeaning: { fontFamily: F.r, fontSize: 12 },
  resultState: { fontFamily: F.b, fontSize: 12 },
  help: { fontFamily: F.r, fontSize: 13 },
  wordHeader: { flexDirection: "row", alignItems: "center", gap: 10 },
  wordHeadingText: { flex: 1, gap: 3 },
  word: { fontFamily: F.b, fontSize: 25 },
  counter: { fontFamily: F.r, fontSize: 12 },
  nextIcon: {
    width: 42,
    height: 42,
    borderWidth: 1,
    borderRadius: 14,
    justifyContent: "center",
    alignItems: "center",
  },
  notice: { fontFamily: F.b, fontSize: 13, lineHeight: 19 },
  audioRow: { gap: 8 },
  ipaList: { gap: 4 },
  ipa: { fontFamily: F.r, fontSize: 13, lineHeight: 19 },
  ipaValue: { fontFamily: F.b, fontSize: 14 },
  fieldLabel: { fontFamily: F.b, fontSize: 14 },
  editField: {
    borderWidth: 1,
    borderRadius: 13,
    paddingHorizontal: 12,
    paddingVertical: 11,
    fontFamily: F.r,
    fontSize: 15,
    lineHeight: 21,
  },
  meaningField: { minHeight: 78 },
  exampleHeading: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  sensesHeading: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  senseChips: { gap: 8, paddingVertical: 2 },
  senseChip: {
    width: 176,
    minHeight: 58,
    borderWidth: 1,
    borderRadius: 13,
    paddingHorizontal: 10,
    paddingVertical: 8,
    justifyContent: "center",
    gap: 4,
  },
  senseChipTitle: { fontFamily: F.b, fontSize: 12 },
  senseChipMeaning: { fontFamily: F.r, fontSize: 11 },
  iconButton: {
    width: 38,
    height: 38,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  exampleField: { minHeight: 106 },
});
