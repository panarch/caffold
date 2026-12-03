import type { Messages } from "#app/localization.js";

export const copy = {
  sidePanel: {
    en: "review side panel",
    ko: "리뷰 사이드 패널",
    ja: "レビューのサイドパネル",
    es: "panel lateral de revisión",
  },
  resizePane: {
    en: "Resize review side panel",
    ko: "리뷰 사이드 패널 크기 조절",
    ja: "レビューのサイドパネルの幅を変更",
    es: "Ajustar el tamaño del panel lateral de revisión",
  },
  backCompare: {
    en: "Back to compare",
    ko: "비교로 돌아가기",
    ja: "比較に戻る",
    es: "Volver a comparar",
  },
  comparedFiles: {
    en: "Compared files",
    ko: "비교한 파일",
    ja: "比較対象のファイル",
    es: "Archivos comparados",
  },
  fileNoLongerPartComparison: {
    en: "This file is no longer part of the comparison.",
    ko: "이 파일은 더 이상 비교 대상에 포함되지 않습니다.",
    ja: "このファイルは比較の対象外になりました。",
    es: "Este archivo ya no forma parte de la comparación.",
  },
  changes: { en: "Changes", ko: "변경 사항", ja: "変更", es: "Cambios" },
} satisfies Messages;
