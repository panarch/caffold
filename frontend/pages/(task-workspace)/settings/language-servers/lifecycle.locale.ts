import type { Messages } from "#app/localization.js";

export const copy = {
  languageCouldNotBeTurnedOnOrOff: {
    en: "The language could not be turned on or off.",
    ko: "언어 사용 여부를 변경하지 못했습니다.",
    ja: "言語をオン/オフにすることはできません。",
    es: "El idioma no se pudo encender ni apagar.",
    "zh-Hans": "无法打开或关闭语言。",
    "zh-Hant": "無法開啟或關閉語言。",
  },
  caffoldCouldNotReadLanguages: {
    en: "Caffold could not read the languages.",
    ko: "언어 목록을 읽지 못했습니다.",
    ja: "Caffoldは言語を読み込めませんでした。",
    es: "Caffold no pudo leer los idiomas.",
    "zh-Hans": "Caffold无法读取这些语言。",
    "zh-Hant": "Caffold無法讀取語言。",
  },
  languageServersCouldNotBeTurnedOff: {
    en: "The language servers could not be turned off.",
    ko: "언어 서버를 끄지 못했습니다.",
    ja: "言語サーバーをオフにすることはできませんでした。",
    es: "Los servidores de lenguaje no se pudieron apagar.",
    "zh-Hans": "语言服务器无法关闭。",
    "zh-Hant": "無法關閉語言伺服器。",
  },
  caffoldCouldNotReadRunningLanguageServers: {
    en: "Caffold could not read the running language servers.",
    ko: "실행 중인 언어 서버를 읽지 못했습니다.",
    ja: "Caffoldは実行中の言語サーバーを読み込めませんでした。",
    es: "Caffold no pudo leer los servidores de lenguaje de ejecución.",
    "zh-Hans": "Caffold无法读取正在运行的语言服务器。",
    "zh-Hant": "Caffold無法讀取正在執行的語言伺服器。",
  },
  caffoldReturnedInvalidLanguageServerSettings: {
    en: "Caffold returned invalid language server settings.",
    ko: "Caffold가 잘못된 언어 서버 설정을 반환했습니다.",
    ja: "Caffoldは無効な言語サーバー設定を返しました。",
    es: "Caffold devolvió configuraciones de servidor de lenguaje inválidas.",
    "zh-Hans": "Caffold返回无效的语言服务器设置。",
    "zh-Hant": "Caffold返回無效的語言伺服器設定。",
  },
  caffoldReturnedInvalidRunningLanguageServers: {
    en: "Caffold returned invalid running language servers.",
    ko: "Caffold가 잘못된 실행 중 언어 서버 목록을 반환했습니다.",
    ja: "Caffoldは無効な実行言語サーバーを返しました。",
    es: "Caffold devolvió servidores de lenguaje de ejecución inválidos.",
    "zh-Hans": "Caffold返回无效的运行语言服务器。",
    "zh-Hant": "Caffold返回了無效的執行語言伺服器。",
  },
} satisfies Messages;
