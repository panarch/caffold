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
  backCommit: {
    en: "Back to commit",
    ko: "커밋으로 돌아가기",
    ja: "コミットに戻す",
  },
  commitFiles: {
    en: "Commit files",
    ko: "커밋 파일",
    ja: "ファイルをコミットする",
  },
  fileNoLongerPartCommit: {
    en: "This file is no longer part of the commit.",
    ko: "이 파일은 더 이상 이 커밋에 포함되지 않습니다.",
    ja: "このファイルはもはやコミットの一部ではありません。",
  },
  changes: { en: "Changes", ko: "변경 사항", ja: "変更" },
} satisfies Messages;
