import type { Messages } from "#app/localization.js";

export const copy = {
  showDetailsForName: {
    en: "Show details for {name}",
    ko: "{name} 상세 정보 표시",
    ja: "{name}の詳細を表示する",
    es: "Mostrar detalles de {name}",
  },
  hidePaths: {
    en: "Hide paths",
    ko: "경로 숨기기",
    ja: "パスを隠す",
    es: "Ocultar rutas",
  },
  showPaths: {
    en: "Show paths",
    ko: "경로 표시",
    ja: "パスを表示",
    es: "Mostrar rutas",
  },
  showDetails: {
    en: "Show details",
    ko: "상세 정보 표시",
    ja: "詳細を表示する",
    es: "Mostrar detalles",
  },
  fileDetails: {
    en: "File details",
    ko: "파일 상세 정보",
    ja: "ファイルの詳細",
    es: "Detalles del archivo",
  },
  path: { en: "path", ko: "경로", ja: "パス", es: "ruta" },
  repositoryPath: {
    en: "repository path",
    ko: "저장소 경로",
    ja: "リポジトリのパス",
    es: "ruta del repositorio",
  },
  unknown: { en: "Unknown", ko: "알 수 없음", ja: "不明", es: "Desconocido" },
  download: {
    en: "Download",
    ko: "다운로드",
    ja: "ダウンロード",
    es: "Descargar",
  },
  savesFileDevice: {
    en: "Saves the file to this device.",
    ko: "이 기기에 파일을 저장합니다.",
    ja: "このデバイスにファイルを保存します。",
    es: "Guarda el archivo en este dispositivo.",
  },
  loading: {
    en: "Loading…",
    ko: "불러오는 중…",
    ja: "読み込み中…",
    es: "Cargando…",
  },
} satisfies Messages;
