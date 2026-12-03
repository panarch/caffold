import type { Messages } from "#app/localization.js";

export const copy = {
  exitExitCode: {
    en: "Exit {exitCode}",
    ko: "종료 코드 {exitCode}",
    ja: "{exitCode}から退出する",
  },
  commandUnavailable: {
    en: "(command unavailable)",
    ko: "(명령을 확인할 수 없음)",
    ja: "（コマンド不可用）",
  },
  completed: { en: "Completed", ko: "완료", ja: "完了" },
  failed: { en: "Failed", ko: "실패", ja: "失敗" },
  declined: { en: "Declined", ko: "거절됨", ja: "拒否" },
  inProgress: { en: "In progress", ko: "진행 중", ja: "進行中" },
} satisfies Messages;
