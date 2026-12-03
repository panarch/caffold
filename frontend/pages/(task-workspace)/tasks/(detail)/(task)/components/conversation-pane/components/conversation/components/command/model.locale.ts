import type { Messages } from "#app/localization.js";

export const copy = {
  exitExitCode: { en: "Exit {exitCode}", ko: "종료 코드 {exitCode}" },
  commandUnavailable: {
    en: "(command unavailable)",
    ko: "(명령을 확인할 수 없음)",
  },
  completed: { en: "Completed", ko: "완료" },
  failed: { en: "Failed", ko: "실패" },
  declined: { en: "Declined", ko: "거절됨" },
  inProgress: { en: "In progress", ko: "진행 중" },
} satisfies Messages;
