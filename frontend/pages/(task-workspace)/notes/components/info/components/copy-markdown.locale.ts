import type { Messages } from "#app/localization.js";

export const copy = {
  action: { en: "Copy Markdown", ko: "Markdown 복사", ja: "Markdown をコピー" },
  description: {
    en: "Copies its content as Markdown.",
    ko: "노트 본문을 Markdown으로 복사합니다.",
    ja: "ノートの内容を Markdown としてコピーします。",
  },
  copied: { en: "Copied", ko: "복사됨", ja: "コピーしました" },
  failed: {
    en: "Copy failed — retry",
    ko: "복사 실패 — 다시 시도",
    ja: "コピーに失敗しました。再試行してください",
  },
} satisfies Messages;
