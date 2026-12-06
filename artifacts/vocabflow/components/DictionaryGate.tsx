import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Animated, Platform, ScrollView, Text, View, useWindowDimensions } from 'react-native';
import { router } from 'expo-router';
import { DICTIONARY, type DictionaryStage } from '@/domain/dictionary';
import { useColors } from '@/hooks/useColors';
import { Button, ErrorBanner, F } from './ui';
import { useBottomPad } from './ScreenHeader';
import { useSoundEffects } from '@/contexts/SoundEffectsContext';
import { soundCueFor, withSoundLoop } from '@/domain/sound-cues';

const DICTIONARY_LOOP_KEY = 'dictionary-download-import';

const STAGE_TEXT: Record<DictionaryStage, string> = {
  checking: 'Đang kiểm tra kho từ điển trên máy…',
  'awaiting-consent': 'Tải kho từ điển về máy?',
  downloading: `Đang tải kho từ điển (${(DICTIONARY.bytes / 1048576).toFixed(1)} MiB). Chỉ tải một lần, cần có mạng.`,
  verifying: 'Đang kiểm tra tính toàn vẹn của tệp…',
  importing: 'Đang mở dữ liệu từ điển trên máy…',
  'validating-import': 'Đang kiểm tra dữ liệu SQLite…',
  'updating-content': 'Đang cập nhật ví dụ và từ khóa học…',
  saving: 'Đang lưu từ điển vào bộ nhớ trên máy…',
  'indexing-courses': 'Đang thêm từ và nhãn của các khóa học vào từ điển…',
  ready: 'Sẵn sàng tra cứu ngoại tuyến.',
};

export function DictionaryGate({ stage, error, retry, approveDownload }: { stage: DictionaryStage; error: string | null; retry: () => void; approveDownload: () => Promise<boolean> }) {
  const c = useColors();
  const bottom = useBottomPad();
  const sound = useSoundEffects();
  const { width } = useWindowDimensions();
  const mounted = useRef(true);
  const approving = useRef(false);
  const attemptStartedAt = useRef(Date.now());
  const stageStartedAt = useRef(Date.now());
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [stageElapsedSeconds, setStageElapsedSeconds] = useState(0);
  const needsConsent = stage === 'awaiting-consent';
  const isBusy = !needsConsent && !error && stage !== 'ready';
  const trackWidth = Math.max(0, width - 72);
  const segmentWidth = Math.min(84, trackWidth * 0.3);
  const progress = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      sound.stopLoop(DICTIONARY_LOOP_KEY);
    };
  }, [sound.stopLoop]);

  useEffect(() => {
    if (needsConsent || stage === 'ready' || error) return;
    const timer = setInterval(
      () => {
        const now = Date.now();
        setElapsedSeconds(Math.floor((now - attemptStartedAt.current) / 1000));
        setStageElapsedSeconds(
          Math.floor((now - stageStartedAt.current) / 1000),
        );
      },
      1000,
    );
    return () => clearInterval(timer);
  }, [error, needsConsent, stage]);

  useEffect(() => {
    stageStartedAt.current = Date.now();
    setStageElapsedSeconds(0);
  }, [stage]);

  useEffect(() => {
    if (!isBusy) return;
    const animation = Animated.loop(
      Animated.timing(progress, {
        toValue: 1,
        duration: 1250,
        useNativeDriver: true,
      }),
    );
    animation.start();
    return () => animation.stop();
  }, [isBusy, progress]);

  const resetElapsed = () => {
    attemptStartedAt.current = Date.now();
    setElapsedSeconds(0);
  };

  const startDownload = () => {
    if (approving.current) return;
    approving.current = true;
    resetElapsed();
    sound.unlockFromGesture();
    void withSoundLoop(
      () => sound.startLoop(DICTIONARY_LOOP_KEY, soundCueFor('dictionaryProcessing')),
      approveDownload,
      () => sound.stopLoop(DICTIONARY_LOOP_KEY),
    ).then(completed => {
      if (mounted.current) sound.play(soundCueFor(completed ? 'dictionaryReady' : 'dictionaryFailed'));
    }).catch(() => {
      if (mounted.current) sound.play(soundCueFor('dictionaryFailed'));
    }).finally(() => {
      approving.current = false;
    });
  };

  return (
    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 20, paddingBottom: bottom, gap: 14 }}
      keyboardShouldPersistTaps="handled" testID="dictionary-gate">
      {error ? <ErrorBanner message={error} /> : null}
      {needsConsent || !error ? (
        <View style={{ padding: 16, gap: 10, borderWidth: 1, backgroundColor: c.card, borderColor: c.border, borderRadius: c.radius }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            {!needsConsent ? <ActivityIndicator color={c.primary} /> : null}
            <Text style={{ flex: 1, fontFamily: F.s, fontSize: 15, lineHeight: 21, color: c.foreground }}>
              {STAGE_TEXT[stage]}
              {!needsConsent && stage !== 'ready' && elapsedSeconds > 0
                ? ` (${elapsedSeconds} giây tổng; bước này ${stageElapsedSeconds} giây)`
                : ''}
            </Text>
          </View>
          {isBusy ? (
            <>
              <View
                testID="dictionary-initialization-progress"
                accessibilityRole="progressbar"
                accessibilityLabel="Đang nạp kho từ điển"
                accessibilityState={{ busy: true }}
                pointerEvents="none"
                style={{
                  height: 7,
                  overflow: 'hidden',
                  borderRadius: 4,
                  backgroundColor: c.reviewTrack,
                }}
              >
                <Animated.View
                  testID="dictionary-initialization-progress-indicator"
                  style={{
                    width: segmentWidth,
                    height: 7,
                    borderRadius: 4,
                    backgroundColor: c.primary,
                    transform: [
                      {
                        translateX: progress.interpolate({
                          inputRange: [0, 1],
                          outputRange: [-segmentWidth, trackWidth],
                        }),
                      },
                    ],
                  }}
                />
              </View>
              <Text
                testID="dictionary-switch-tab-hint"
                style={{ fontFamily: F.r, fontSize: 13, lineHeight: 19, color: c.mutedForeground }}
              >
                Bạn có thể chuyển tab khác; quá trình nạp vẫn tiếp tục.
              </Text>
            </>
          ) : null}
          <Text style={{ fontFamily: F.r, fontSize: 14, lineHeight: 20, color: c.mutedForeground }}>
            {Platform.OS === 'android'
              ? `Bộ ${DICTIONARY.uniqueTermCount.toLocaleString('vi-VN')} từ/cụm từ đã được nhúng trong APK. Lần đầu ứng dụng sao chép và kiểm tra dữ liệu trên máy, cần đủ dung lượng trống nhưng không cần mạng.`
              : `Lần đầu cần có mạng và đủ dung lượng trống để nạp ${DICTIONARY.uniqueTermCount.toLocaleString('vi-VN')} từ/cụm từ. Sau đó tra cứu trên máy, không gửi từ bạn tra đi đâu.`}
          </Text>
          {needsConsent ? (
            <>
              <Text testID="dictionary-mobile-data-warning" style={{ fontFamily: F.s, fontSize: 14, lineHeight: 21, color: c.foreground }}>
                Dung lượng tải: {(DICTIONARY.bytes / 1048576).toFixed(1)} MiB (khoảng {(DICTIONARY.bytes / 1000000).toFixed(1)} MB). Nếu dùng dữ liệu di động 3G/4G/5G, có thể phát sinh cước. Nên chuyển sang Wi-Fi trước khi tải.
              </Text>
              <Text style={{ fontFamily: F.r, fontSize: 14, lineHeight: 20, color: c.mutedForeground }}>App chỉ tải sau khi bạn đồng ý, kể cả khi không xác định được loại mạng.</Text>
              <Button testID="dictionary-approve-download" label="Đồng ý tải" icon="download" onPress={startDownload} />
              <Button testID="dictionary-download-later" label="Để sau" variant="ghost" onPress={() => router.replace('/')} />
            </>
          ) : null}
        </View>
      ) : null}
      {error && !needsConsent ? <Button testID="dictionary-retry" label="Kiểm tra lại" icon="refresh-cw" onPress={() => { resetElapsed(); retry(); }} /> : null}
    </ScrollView>
  );
}
