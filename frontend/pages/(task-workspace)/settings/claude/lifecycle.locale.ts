import type { Messages } from "#app/localization.js";

export const copy = {
  configDirectoryCouldNotBeSaved: {
    en: "The config directory could not be saved.",
    ko: "설정 디렉터리를 저장하지 못했습니다.",
    ja: "構成ディレクトリを保存できませんでした。",
    es: "No se pudo guardar el directorio de configuración.",
  },
  caffoldCouldNotReadClaudeSConfigDirectory: {
    en: "Caffold could not read Claude's config directory.",
    ko: "Claude 설정 디렉터리를 읽지 못했습니다.",
    ja: "CaffoldはClaudeの構成ディレクトリを読み込めませんでした。",
    es: "Caffold no pudo leer el directorio de configuración de Claude.",
  },
  caffoldReturnedInvalidClaudeSettings: {
    en: "Caffold returned invalid Claude settings.",
    ko: "Caffold가 잘못된 Claude 설정을 반환했습니다.",
    ja: "Caffoldは無効なClaude設定を返しました。",
    es: "Caffold devolvió configuraciones Claude inválidas.",
  },
} satisfies Messages;
