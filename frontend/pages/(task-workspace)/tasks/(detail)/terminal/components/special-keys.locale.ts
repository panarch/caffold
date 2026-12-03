import type { Messages } from "#app/localization.js";

export const copy = {
  escapeKey: { en: "Escape", ko: "Esc 키" },
  tabKey: { en: "Tab", ko: "탭 키" },
  controlKey: { en: "Control", ko: "컨트롤 키" },
  leftArrow: { en: "Left arrow", ko: "왼쪽 화살표" },
  upArrow: { en: "Up arrow", ko: "위쪽 화살표" },
  downArrow: { en: "Down arrow", ko: "아래쪽 화살표" },
  rightArrow: { en: "Right arrow", ko: "오른쪽 화살표" },
  copy: { en: "Copy", ko: "복사" },
  copied: { en: "Copied", ko: "복사됨" },
  copyFailed: { en: "Copy failed", ko: "복사 실패" },
  specialKeys: { en: "Special keys", ko: "특수 키" },
  pasteFailed: { en: "Paste failed", ko: "붙여넣기 실패" },
  paste: { en: "Paste", ko: "붙여넣기" },
} satisfies Messages;
