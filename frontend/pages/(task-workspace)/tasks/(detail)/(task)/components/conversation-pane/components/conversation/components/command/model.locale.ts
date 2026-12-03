import type { Messages } from "#app/localization.js";

export const copy = {
  exitExitCode: {
    en: "Exit {exitCode}",
    ko: "종료 코드 {exitCode}",
    ja: "{exitCode}から退出する",
    es: "Salir {exitCode}",
  },
  commandUnavailable: {
    en: "(command unavailable)",
    ko: "(명령을 확인할 수 없음)",
    ja: "（コマンド不可用）",
    es: "(comando no disponible)",
  },
  completed: { en: "Completed", ko: "완료", ja: "完了", es: "Completada" },
  failed: { en: "Failed", ko: "실패", ja: "失敗", es: "Error" },
  declined: { en: "Declined", ko: "거절됨", ja: "拒否", es: "Rechazada" },
  inProgress: {
    en: "In progress",
    ko: "진행 중",
    ja: "進行中",
    es: "En curso",
  },
} satisfies Messages;
