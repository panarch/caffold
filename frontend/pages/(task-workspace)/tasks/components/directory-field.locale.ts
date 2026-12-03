import type { Messages } from "#app/localization.js";

export const copy = {
  folders: { en: "Folders", ko: "폴더" },
  stopTyping: { en: "Stop typing", ko: "입력 중지" },
  typePath: { en: "Type a path", ko: "경로 입력" },
  hideFolders: { en: "Hide folders", ko: "폴더 숨기기" },
  showFolders: { en: "Show folders", ko: "폴더 표시" },
  folder: { en: "Folder", ko: "폴더" },
  workingDirectoryPath: {
    en: "Working directory path",
    ko: "작업 디렉터리 경로",
  },
  loadingFolders: { en: "Loading folders...", ko: "폴더 불러오는 중…" },
  noMatchingFolders: {
    en: "No matching folders.",
    ko: "일치하는 폴더가 없습니다.",
  },
  noFoldersHere: { en: "No folders here.", ko: "이 폴더가 비어 있습니다." },
  openParentFolder: { en: "Open parent folder", ko: "상위 폴더 열기" },
  openNameFolder: { en: "Open {name} folder", ko: "{name} 폴더 열기" },
} satisfies Messages;
