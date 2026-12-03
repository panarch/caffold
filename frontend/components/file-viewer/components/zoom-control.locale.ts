import type { Messages } from "#app/localization.js";

export const copy = {
  fitWidth: { en: "Fit width", ko: "너비에 맞춤", ja: "幅に合わせる" },
  fitPage: { en: "Fit page", ko: "페이지에 맞춤", ja: "ページに合わせる" },
  zoomOut: { en: "Zoom out", ko: "축소", ja: "ズームアウト" },
  zoomText: {
    en: "Zoom ({text})",
    ko: "확대/축소({text})",
    ja: "ズーム（{text}）",
  },
  zoom: { en: "Zoom", ko: "확대/축소", ja: "ズーム" },
  zoomIn: { en: "Zoom in", ko: "확대", ja: "ズームイン" },
  zoomPercent: { en: "Zoom percent", ko: "확대/축소 비율", ja: "ズーム倍率" },
  fit: { en: "Fit", ko: "맞춤", ja: "サイズを合わせる" },
  choose: { en: "Choose", ko: "선택", ja: "選択" },
} satisfies Messages;
