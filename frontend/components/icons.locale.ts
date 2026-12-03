import type { Messages } from "#app/localization.js";

export const copy = {
  file: { en: "File", ko: "파일" },
  blocked: { en: "Blocked", ko: "차단됨" },
  openDirectory: { en: "Open directory", ko: "열린 디렉터리" },
  gitRepository: { en: "Git repository", ko: "Git 저장소" },
  directoryLink: { en: "Directory link", ko: "디렉터리 링크" },
  directory: { en: "Directory", ko: "디렉터리" },
  symbolicLink: { en: "Symbolic link", ko: "심볼릭 링크" },
  otherFile: { en: "Other file", ko: "기타 파일" },
  fileLink: { en: "File link", ko: "파일 링크" },
  commandOrLockFile: { en: "Command or lock file", ko: "명령 또는 잠금 파일" },
  textDocument: { en: "Text document", ko: "텍스트 문서" },
  jSONFile: { en: "JSON file", ko: "JSON 파일" },
  sQLFile: { en: "SQL file", ko: "SQL 파일" },
  configurationFile: { en: "Configuration file", ko: "설정 파일" },
  imageFile: { en: "Image file", ko: "이미지 파일" },
  archiveFile: { en: "Archive file", ko: "압축 파일" },
  sourceFile: { en: "Source file", ko: "원본 파일" },
} satisfies Messages;
