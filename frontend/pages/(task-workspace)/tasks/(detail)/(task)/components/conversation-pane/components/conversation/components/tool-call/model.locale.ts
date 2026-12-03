import type { Messages } from "#app/localization.js";

export const copy = {
  toolCall: { en: "Tool call", ko: "도구 호출", ja: "ツールコール" },
  completed: { en: "Completed", ko: "완료", ja: "完了" },
  failed: { en: "Failed", ko: "실패", ja: "失敗" },
  declined: { en: "Declined", ko: "거절됨", ja: "拒否" },
  inProgress: { en: "In progress", ko: "진행 중", ja: "進行中" },
} satisfies Messages;
