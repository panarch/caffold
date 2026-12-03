import type { Messages } from "#app/localization.js";

export const copy = {
  openKey: {
    en: "Open {key}",
    ko: "{key} 열기",
    ja: "{key}を開く",
    es: "Abrir {key}",
    "zh-Hans": "打开{key}",
    "zh-Hant": "開啟{key}",
  },
  files: {
    en: "Files",
    ko: "파일",
    ja: "ファイル",
    es: "Archivos",
    "zh-Hans": "文件",
    "zh-Hant": "檔案",
  },
  loading: {
    en: "Loading...",
    ko: "불러오는 중…",
    ja: "読み込み中…",
    es: "Cargando…",
    "zh-Hans": "正在加载...",
    "zh-Hant": "載入中...",
  },
  unableLoadDirectory: {
    en: "Unable to load directory.",
    ko: "디렉터리를 불러올 수 없습니다.",
    ja: "ディレクトリを読み込めません。",
    es: "No se puede cargar el directorio.",
    "zh-Hans": "无法加载目录。",
    "zh-Hant": "無法載入目錄。",
  },
  collapse: {
    en: "Collapse",
    ko: "접기",
    ja: "折りたたむ",
    es: "Contraer",
    "zh-Hans": "崩溃",
    "zh-Hant": "崩潰",
  },
  expand: {
    en: "Expand",
    ko: "펼치기",
    ja: "展開",
    es: "Expandir",
    "zh-Hans": "扩大",
    "zh-Hant": "擴大",
  },
} satisfies Messages;
