import type { Messages } from "#app/localization.js";

export const copy = {
  selectScrollArea: { en: "Select a scroll area", ko: "스크롤 영역 선택" },
  typeShownCodePressForKeyboardShortcutsOrEscape: {
    en: "Type a shown code. Press ? for keyboard shortcuts or Escape to cancel.",
    ko: "표시된 코드를 입력하세요. 단축키는 ?, 취소는 Esc를 누르세요.",
  },
  typedBuffer: { en: "Typed {buffer}", ko: "입력: {buffer}" },
} satisfies Messages;
