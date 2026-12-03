import type { Messages } from "#app/localization.js";

export const copy = {
  openKey: { en: "Open {key}", ko: "{key} 열기", ja: "{key}を開く" },
  files: { en: "Files", ko: "파일", ja: "ファイル" },
  loading: { en: "Loading...", ko: "불러오는 중…", ja: "読み込み中…" },
  unableLoadDirectory: {
    en: "Unable to load directory.",
    ko: "디렉터리를 불러올 수 없습니다.",
    ja: "ディレクトリを読み込めません。",
  },
  collapse: { en: "Collapse", ko: "접기", ja: "折りたたむ" },
  expand: { en: "Expand", ko: "펼치기", ja: "展開" },
} satisfies Messages;
