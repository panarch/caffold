import type { Messages } from "#app/localization.js";

export const copy = {
  sidePanel: {
    en: "review side panel",
    ko: "리뷰 사이드 패널",
    ja: "レビューのサイドパネル",
  },
  resizePane: {
    en: "Resize review side panel",
    ko: "리뷰 사이드 패널 크기 조절",
    ja: "レビューのサイドパネルの幅を変更",
  },
  backCompare: {
    en: "Back to compare",
    ko: "비교로 돌아가기",
    ja: "比較に戻る",
  },
  comparedFiles: {
    en: "Compared files",
    ko: "비교한 파일",
    ja: "比較対象のファイル",
  },
  fileNoLongerPartComparison: {
    en: "This file is no longer part of the comparison.",
    ko: "이 파일은 더 이상 비교 대상에 포함되지 않습니다.",
    ja: "このファイルは比較の対象外になりました。",
  },
  changes: { en: "Changes", ko: "변경 사항", ja: "変更" },
} satisfies Messages;
