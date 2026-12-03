import type { Messages } from "#app/localization.js";

export const copy = {
  openKey: { en: "Open {key}", ko: "{key} 열기" },
  files: { en: "Files", ko: "파일" },
  loading: { en: "Loading...", ko: "불러오는 중…" },
  unableLoadDirectory: {
    en: "Unable to load directory.",
    ko: "디렉터리를 불러올 수 없습니다.",
  },
  collapse: { en: "Collapse", ko: "접기" },
  expand: { en: "Expand", ko: "펼치기" },
} satisfies Messages;
