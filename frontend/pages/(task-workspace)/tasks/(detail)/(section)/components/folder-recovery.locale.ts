import type { Messages } from "#app/localization.js";

export const copy = {
  reconnectFolder: { en: "Reconnect folder", ko: "폴더 다시 연결" },
  sectionFolderUnavailable: {
    en: "Section folder unavailable",
    ko: "섹션 폴더를 사용할 수 없음",
  },
  originalFolderCouldNotBeFoundChooseCurrentLocation: {
    en: "The original folder could not be found. Choose its current location.",
    ko: "원래 폴더를 찾지 못했습니다. 현재 위치를 선택하세요.",
  },
  previousLocation: { en: "Previous location", ko: "이전 위치" },
  newLocation: { en: "New location", ko: "새 위치" },
  reconnectSectionAndContinueTasksInSelectedFolder: {
    en: "Reconnect this Section and continue its Tasks in the selected folder.",
    ko: "이 섹션을 다시 연결하고 선택한 폴더에서 작업을 계속합니다.",
  },
  checkFolderAgain: { en: "Check folder again", ko: "폴더 다시 확인" },
  checkAgain: { en: "Check again", ko: "다시 확인" },
  reconnecting: { en: "Reconnecting…", ko: "다시 연결하는 중…" },
  checkingFolder: { en: "Checking folder…", ko: "폴더 확인 중…" },
  checkTheSectionFolderBeforeContinuing: {
    en: "Check the Section folder before continuing.",
    ko: "계속하기 전에 섹션 폴더를 확인하세요.",
  },
} satisfies Messages;
