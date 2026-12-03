import type { Messages } from "#app/localization.js";

export const copy = {
  reconnectFolder: {
    en: "Reconnect folder",
    ko: "폴더 다시 연결",
    ja: "フォルダを再接続する",
  },
  sectionFolderUnavailable: {
    en: "Section folder unavailable",
    ko: "섹션 폴더를 사용할 수 없음",
    ja: "セクションフォルダが使用できません。",
  },
  originalFolderCouldNotBeFoundChooseCurrentLocation: {
    en: "The original folder could not be found. Choose its current location.",
    ko: "원래 폴더를 찾지 못했습니다. 현재 위치를 선택하세요.",
    ja: "元のフォルダが見つかりませんでした。現在の場所を選択してください。",
  },
  previousLocation: {
    en: "Previous location",
    ko: "이전 위치",
    ja: "前の場所",
  },
  newLocation: { en: "New location", ko: "새 위치", ja: "新しい場所" },
  reconnectSectionAndContinueTasksInSelectedFolder: {
    en: "Reconnect this Section and continue its Tasks in the selected folder.",
    ko: "이 섹션을 다시 연결하고 선택한 폴더에서 작업을 계속합니다.",
    ja: "このセクションを再接続し、選択したフォルダでそのタスクを続行します。",
  },
  checkFolderAgain: {
    en: "Check folder again",
    ko: "폴더 다시 확인",
    ja: "フォルダをもう一度確認してください",
  },
  checkAgain: {
    en: "Check again",
    ko: "다시 확인",
    ja: "もう一度確認してください",
  },
  reconnecting: {
    en: "Reconnecting…",
    ko: "다시 연결하는 중…",
    ja: "再接続中…",
  },
  checkingFolder: {
    en: "Checking folder…",
    ko: "폴더 확인 중…",
    ja: "フォルダを確認中…",
  },
  checkTheSectionFolderBeforeContinuing: {
    en: "Check the Section folder before continuing.",
    ko: "계속하기 전에 섹션 폴더를 확인하세요.",
    ja: "続行する前に、セクションフォルダを確認してください。",
  },
} satisfies Messages;
