import type { Messages } from "#app/localization.js";

export const copy = {
  noDiffForFile: {
    en: "No diff for this file.",
    ko: "이 파일에 표시할 Diff가 없습니다.",
    ja: "このファイルに Diff はありません。",
    es: "Este archivo no tiene un Diff.",
  },
  gitDiff: {
    en: "Git diff",
    ko: "Git Diff",
    ja: "Git Diff",
    es: "Diferencia Git",
  },
  fileDiff: {
    en: "File diff",
    ko: "파일 Diff",
    ja: "ファイルの Diff",
    es: "Diff del archivo",
  },
} satisfies Messages;
