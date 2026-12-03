import type { Messages } from "#app/localization.js";

export const copy = {
  foldersFirst: { en: "Folders first", ko: "폴더 먼저" },
  showFoldersBeforeFilesAndOtherEntries: {
    en: "Show folders before files and other entries.",
    ko: "파일과 다른 항목보다 폴더를 먼저 표시합니다.",
  },
  allEntriesByName: { en: "All entries by name", ko: "모든 항목을 이름순으로" },
  mixFoldersFilesAndOtherEntriesUsingTheirNames: {
    en: "Mix folders, files, and other entries using their names.",
    ko: "폴더와 파일을 비롯한 모든 항목을 이름순으로 함께 정렬합니다.",
  },
  useLabelOrdering: { en: "Use {label} ordering", ko: "{label} 정렬 사용" },
  chooseHowCaffoldOrdersSharedFileTreesInBrowser: {
    en: "Choose how Caffold orders shared file trees in this browser.",
    ko: "이 브라우저의 파일 트리 정렬 방식을 선택하세요.",
  },
  fileTreeOrdering: { en: "File tree ordering", ko: "파일 트리 정렬" },
  fileSettings: { en: "File settings", ko: "파일 설정" },
} satisfies Messages;
