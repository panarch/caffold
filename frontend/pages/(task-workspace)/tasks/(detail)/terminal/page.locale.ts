import type { Messages } from "#app/localization.js";

export const copy = {
  showHeader: { en: "Show header", ko: "머리글 표시" },
  hideHeader: { en: "Hide header", ko: "머리글 숨기기" },
  specialKeys: { en: "Special keys", ko: "특수 키" },
  killTerminal: { en: "Kill terminal", ko: "터미널 종료" },
  leaveTerminal: { en: "Leave terminal", ko: "터미널 나가기" },
  focusTerminal: { en: "Focus terminal", ko: "터미널에 포커스" },
  terminalConnectionFailed: {
    en: "The terminal connection failed.",
    ko: "터미널 연결에 실패했습니다.",
  },
  noTerminalRunningHere: {
    en: "No terminal is running here.",
    ko: "실행 중인 터미널이 없습니다.",
  },
  terminalOpenOnAnotherScreen: {
    en: "This terminal is open on another screen.",
    ko: "이 터미널은 다른 화면에서 열려 있습니다.",
  },
  terminalConnectionWasLost: {
    en: "The terminal connection was lost.",
    ko: "터미널 연결이 끊겼습니다.",
  },
  openTerminal: { en: "Open terminal", ko: "터미널 열기" },
  openHere: { en: "Open here", ko: "여기서 열기" },
} satisfies Messages;
