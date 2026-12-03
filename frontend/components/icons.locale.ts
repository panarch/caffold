import type { Messages } from "#app/localization.js";

export const copy = {
  file: { en: "File", ko: "파일", ja: "ファイル" },
  blocked: { en: "Blocked", ko: "차단됨", ja: "ブロック中" },
  openDirectory: {
    en: "Open directory",
    ko: "열린 디렉터리",
    ja: "ディレクトリを開く",
  },
  gitRepository: {
    en: "Git repository",
    ko: "Git 저장소",
    ja: "Git リポジトリ",
  },
  directoryLink: {
    en: "Directory link",
    ko: "디렉터리 링크",
    ja: "ディレクトリリンク",
  },
  directory: { en: "Directory", ko: "디렉터리", ja: "ディレクトリ" },
  symbolicLink: {
    en: "Symbolic link",
    ko: "심볼릭 링크",
    ja: "シンボリックリンク",
  },
  otherFile: { en: "Other file", ko: "기타 파일", ja: "他のファイル" },
  fileLink: { en: "File link", ko: "파일 링크", ja: "ファイルリンク" },
  commandOrLockFile: {
    en: "Command or lock file",
    ko: "명령 또는 잠금 파일",
    ja: "コマンドまたはロックファイル",
  },
  textDocument: { en: "Text document", ko: "텍스트 문서", ja: "テキスト文書" },
  jSONFile: { en: "JSON file", ko: "JSON 파일", ja: "JSON ファイル" },
  sQLFile: { en: "SQL file", ko: "SQL 파일", ja: "SQL ファイル" },
  configurationFile: {
    en: "Configuration file",
    ko: "설정 파일",
    ja: "構成ファイル",
  },
  imageFile: { en: "Image file", ko: "이미지 파일", ja: "画像ファイル" },
  archiveFile: {
    en: "Archive file",
    ko: "압축 파일",
    ja: "アーカイブファイル",
  },
  sourceFile: { en: "Source file", ko: "원본 파일", ja: "ソースファイル" },
} satisfies Messages;
