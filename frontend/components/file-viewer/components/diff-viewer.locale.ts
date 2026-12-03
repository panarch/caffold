import type { Messages } from "#app/localization.js";

export const copy = {
  noDiffForFile: {
    en: "No diff for this file.",
    ko: "이 파일에 표시할 Diff가 없습니다.",
    ja: "このファイルに Diff はありません。",
    es: "Este archivo no tiene un Diff.",
    "zh-Hans": "这个文件没有差异。",
    "zh-Hant": "此檔案沒有差異。",
  },
  gitDiff: {
    en: "Git diff",
    ko: "Git Diff",
    ja: "Git Diff",
    es: "Diferencia Git",
    "zh-Hans": "Git差异",
    "zh-Hant": "Git差分",
  },
  fileDiff: {
    en: "File diff",
    ko: "파일 Diff",
    ja: "ファイルの Diff",
    es: "Diff del archivo",
    "zh-Hans": "文件差异",
    "zh-Hant": "檔案差異",
  },
} satisfies Messages;
