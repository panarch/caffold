import type { Messages } from "#app/localization.js";

export const copy = {
  voiceSettingsCouldNotBeLoaded: {
    en: "Voice settings could not be loaded.",
    ko: "음성 설정을 불러오지 못했습니다.",
    ja: "音声設定を読み込めませんでした。",
    es: "No se pudieron cargar la configuración de voz.",
  },
  voiceProviderCouldNotBeChanged: {
    en: "The voice provider could not be changed.",
    ko: "음성 서비스 제공자를 변경하지 못했습니다.",
    ja: "音声プロバイダーを変更することができませんでした。",
    es: "No se pudo cambiar el proveedor de voz.",
  },
  whisperDownloadCouldNotBeStarted: {
    en: "The Whisper download could not be started.",
    ko: "Whisper 다운로드를 시작하지 못했습니다.",
    ja: "Whisperのダウンロードを開始できませんでした。",
    es: "No se pudo iniciar la descarga de Whisper.",
  },
  whisperModelCouldNotBeRemoved: {
    en: "The Whisper model could not be removed.",
    ko: "Whisper 모델을 제거하지 못했습니다.",
    ja: "Whisperモデルは削除できません。",
    es: "El modelo Whisper no se pudo eliminar.",
  },
  aPIKeyCouldNotBeSaved: {
    en: "The API key could not be saved.",
    ko: "API 키를 저장하지 못했습니다.",
    ja: "API キーを保存できませんでした。",
    es: "No se pudo guardar la clave de API.",
  },
  aPIKeyCouldNotBeRemoved: {
    en: "The API key could not be removed.",
    ko: "API 키를 제거하지 못했습니다.",
    ja: "API キーを外すことができませんでした。",
    es: "La llave API no se pudo quitar.",
  },
  voiceSettingsCouldNotBeRefreshed: {
    en: "Voice settings could not be refreshed.",
    ko: "음성 설정을 새로 고치지 못했습니다.",
    ja: "音声設定を更新できませんでした。",
    es: "No se pudo actualizar la configuración de voz.",
  },
  caffoldReturnedInvalidVoiceSettings: {
    en: "Caffold returned invalid voice settings.",
    ko: "Caffold가 잘못된 음성 설정을 반환했습니다.",
    ja: "Caffoldは無効な音声設定を返しました。",
    es: "Caffold devolvió configuraciones de voz inválidas.",
  },
} satisfies Messages;
