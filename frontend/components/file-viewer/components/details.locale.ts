import type { Messages } from "#app/localization.js";

export const copy = {
  showDetailsForName: {
    en: "Show details for {name}",
    ko: "{name} 상세 정보 표시",
    ja: "{name}の詳細を表示する",
  },
  hidePaths: { en: "Hide paths", ko: "경로 숨기기", ja: "パスを隠す" },
  showPaths: { en: "Show paths", ko: "경로 표시", ja: "パスを表示" },
  showDetails: {
    en: "Show details",
    ko: "상세 정보 표시",
    ja: "詳細を表示する",
  },
  fileDetails: {
    en: "File details",
    ko: "파일 상세 정보",
    ja: "ファイルの詳細",
  },
  path: { en: "path", ko: "경로", ja: "パス" },
  repositoryPath: {
    en: "repository path",
    ko: "저장소 경로",
    ja: "リポジトリのパス",
  },
  unknown: { en: "Unknown", ko: "알 수 없음", ja: "不明" },
  download: { en: "Download", ko: "다운로드", ja: "ダウンロード" },
  savesFileDevice: {
    en: "Saves the file to this device.",
    ko: "이 기기에 파일을 저장합니다.",
    ja: "このデバイスにファイルを保存します。",
  },
  loading: { en: "Loading…", ko: "불러오는 중…", ja: "読み込み中…" },
} satisfies Messages;
