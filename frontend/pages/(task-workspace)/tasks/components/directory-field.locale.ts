import type { Messages } from "#app/localization.js";

export const copy = {
  folders: { en: "Folders", ko: "폴더", ja: "フォルダ" },
  stopTyping: {
    en: "Stop typing",
    ko: "입력 중지",
    ja: "タイピングを止めてください",
  },
  typePath: { en: "Type a path", ko: "경로 입력", ja: "パスを入力する" },
  hideFolders: {
    en: "Hide folders",
    ko: "폴더 숨기기",
    ja: "フォルダを非表示にする",
  },
  showFolders: {
    en: "Show folders",
    ko: "폴더 표시",
    ja: "フォルダを表示する",
  },
  folder: { en: "Folder", ko: "폴더", ja: "フォルダ" },
  workingDirectoryPath: {
    en: "Working directory path",
    ko: "작업 디렉터리 경로",
    ja: "作業ディレクトリのパス",
  },
  loadingFolders: {
    en: "Loading folders...",
    ko: "폴더 불러오는 중…",
    ja: "フォルダを読み込んでいます…",
  },
  noMatchingFolders: {
    en: "No matching folders.",
    ko: "일치하는 폴더가 없습니다.",
    ja: "一致するフォルダはありません。",
  },
  noFoldersHere: {
    en: "No folders here.",
    ko: "이 폴더가 비어 있습니다.",
    ja: "ここにはフォルダはありません。",
  },
  openParentFolder: {
    en: "Open parent folder",
    ko: "상위 폴더 열기",
    ja: "親フォルダを開く",
  },
  openNameFolder: {
    en: "Open {name} folder",
    ko: "{name} 폴더 열기",
    ja: "{name}フォルダを開く",
  },
} satisfies Messages;
