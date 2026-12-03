import type { Messages } from "#app/localization.js";

export const copy = {
  escapeKey: { en: "Escape", ko: "Esc 키", ja: "脱出" },
  tabKey: { en: "Tab", ko: "탭 키", ja: "タブ" },
  controlKey: { en: "Control", ko: "컨트롤 키", ja: "コントロール" },
  leftArrow: { en: "Left arrow", ko: "왼쪽 화살표", ja: "左矢印" },
  upArrow: { en: "Up arrow", ko: "위쪽 화살표", ja: "上矢印" },
  downArrow: { en: "Down arrow", ko: "아래쪽 화살표", ja: "下矢印" },
  rightArrow: { en: "Right arrow", ko: "오른쪽 화살표", ja: "右矢印" },
  copy: { en: "Copy", ko: "복사", ja: "コピー" },
  copied: { en: "Copied", ko: "복사됨", ja: "コピーしました" },
  copyFailed: {
    en: "Copy failed",
    ko: "복사 실패",
    ja: "コピーに失敗しました",
  },
  specialKeys: { en: "Special keys", ko: "특수 키", ja: "特別なキー" },
  pasteFailed: {
    en: "Paste failed",
    ko: "붙여넣기 실패",
    ja: "貼り付けに失敗しました",
  },
  paste: { en: "Paste", ko: "붙여넣기", ja: "ペースト" },
} satisfies Messages;
