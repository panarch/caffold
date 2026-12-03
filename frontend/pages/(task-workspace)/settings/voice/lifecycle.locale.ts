import type { Messages } from "#app/localization.js";

export const copy = {
  voiceSettingsCouldNotBeLoaded: {
    en: "Voice settings could not be loaded.",
    ko: "음성 설정을 불러오지 못했습니다.",
  },
  voiceProviderCouldNotBeChanged: {
    en: "The voice provider could not be changed.",
    ko: "음성 서비스 제공자를 변경하지 못했습니다.",
  },
  whisperDownloadCouldNotBeStarted: {
    en: "The Whisper download could not be started.",
    ko: "Whisper 다운로드를 시작하지 못했습니다.",
  },
  whisperModelCouldNotBeRemoved: {
    en: "The Whisper model could not be removed.",
    ko: "Whisper 모델을 제거하지 못했습니다.",
  },
  aPIKeyCouldNotBeSaved: {
    en: "The API key could not be saved.",
    ko: "API 키를 저장하지 못했습니다.",
  },
  aPIKeyCouldNotBeRemoved: {
    en: "The API key could not be removed.",
    ko: "API 키를 제거하지 못했습니다.",
  },
  voiceSettingsCouldNotBeRefreshed: {
    en: "Voice settings could not be refreshed.",
    ko: "음성 설정을 새로 고치지 못했습니다.",
  },
  caffoldReturnedInvalidVoiceSettings: {
    en: "Caffold returned invalid voice settings.",
    ko: "Caffold가 잘못된 음성 설정을 반환했습니다.",
  },
} satisfies Messages;
