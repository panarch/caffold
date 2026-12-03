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
  backCommit: {
    en: "Back to commit",
    ko: "커밋으로 돌아가기",
    ja: "コミットに戻す",
    es: "Volver al commit",
  },
  commitFiles: {
    en: "Commit files",
    ko: "커밋 파일",
    ja: "ファイルをコミットする",
    es: "Comitir archivos",
  },
  fileNoLongerPartCommit: {
    en: "This file is no longer part of the commit.",
    ko: "이 파일은 더 이상 이 커밋에 포함되지 않습니다.",
    ja: "このファイルはもはやコミットの一部ではありません。",
    es: "Este archivo ya no forma parte del commit.",
  },
  changes: { en: "Changes", ko: "변경 사항", ja: "変更", es: "Cambios" },
} satisfies Messages;
