import type { Messages } from "#app/localization.js";

export const copy = {
  leaveTerminal: { en: "Leave terminal", ko: "터미널 나가기" },
  openTerminal: { en: "Open terminal", ko: "터미널 열기" },
  terminal: { en: "Terminal", ko: "터미널" },
  terminalCtrl: { en: "Terminal (Ctrl+`)", ko: "터미널(Ctrl+`)" },
  terminalOpensOnceTaskHasLoaded: {
    en: "Terminal opens once the Task has loaded",
    ko: "작업을 불러오면 터미널이 열립니다",
  },
} satisfies Messages;
