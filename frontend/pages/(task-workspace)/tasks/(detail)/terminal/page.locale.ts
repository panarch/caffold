import type { Messages } from "#app/localization.js";

export const copy = {
  showHeader: {
    en: "Show header",
    ko: "머리글 표시",
    ja: "ヘッダーを表示する",
  },
  hideHeader: {
    en: "Hide header",
    ko: "머리글 숨기기",
    ja: "ヘッダーを非表示にする",
  },
  specialKeys: { en: "Special keys", ko: "특수 키", ja: "特別なキー" },
  killTerminal: {
    en: "Kill terminal",
    ko: "터미널 종료",
    ja: "ターミナルを殺す",
  },
  leaveTerminal: {
    en: "Leave terminal",
    ko: "터미널 나가기",
    ja: "ターミナルを出る",
  },
  focusTerminal: {
    en: "Focus terminal",
    ko: "터미널에 포커스",
    ja: "フォーカス端末",
  },
  terminalConnectionFailed: {
    en: "The terminal connection failed.",
    ko: "터미널 연결에 실패했습니다.",
    ja: "端末接続に失敗しました。",
  },
  noTerminalRunningHere: {
    en: "No terminal is running here.",
    ko: "실행 중인 터미널이 없습니다.",
    ja: "ここではどの端末も実行されていません。",
  },
  terminalOpenOnAnotherScreen: {
    en: "This terminal is open on another screen.",
    ko: "이 터미널은 다른 화면에서 열려 있습니다.",
    ja: "この端末は別の画面で開いています。",
  },
  terminalConnectionWasLost: {
    en: "The terminal connection was lost.",
    ko: "터미널 연결이 끊겼습니다.",
    ja: "端末接続が失われました。",
  },
  openTerminal: {
    en: "Open terminal",
    ko: "터미널 열기",
    ja: "ターミナルを開く",
  },
  openHere: { en: "Open here", ko: "여기서 열기", ja: "ここを開く" },
} satisfies Messages;
