import { requireOptionalNativeModule } from "expo";

type NativeSpeechModule = {
  speak(text: string, speed: number): Promise<boolean>;
  stop(): Promise<void>;
};

export const nativeSpeech =
  requireOptionalNativeModule<NativeSpeechModule>("VocabFlowNativeSpeech");
