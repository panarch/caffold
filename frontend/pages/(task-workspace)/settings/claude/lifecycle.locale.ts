import type { Messages } from "#app/localization.js";

export const copy = {
  configDirectoryCouldNotBeSaved: {
    en: "The config directory could not be saved.",
    ko: "설정 디렉터리를 저장하지 못했습니다.",
    ja: "構成ディレクトリを保存できませんでした。",
    es: "No se pudo guardar el directorio de configuración.",
    "zh-Hans": "无法保存配置目录。",
    "zh-Hant": "無法儲存配置目錄。",
  },
  caffoldCouldNotReadClaudeSConfigDirectory: {
    en: "Caffold could not read Claude's config directory.",
    ko: "Claude 설정 디렉터리를 읽지 못했습니다.",
    ja: "CaffoldはClaudeの構成ディレクトリを読み込めませんでした。",
    es: "Caffold no pudo leer el directorio de configuración de Claude.",
    "zh-Hans": "Caffold无法读取Claude的配置目录。",
    "zh-Hant": "Caffold無法讀取Claude的配置目錄。",
  },
  caffoldReturnedInvalidClaudeSettings: {
    en: "Caffold returned invalid Claude settings.",
    ko: "Caffold가 잘못된 Claude 설정을 반환했습니다.",
    ja: "Caffoldは無効なClaude設定を返しました。",
    es: "Caffold devolvió configuraciones Claude inválidas.",
    "zh-Hans": "Caffold返回无效的Claude设置。",
    "zh-Hant": "Caffold返回了無效的Claude設定。",
  },
} satisfies Messages;
