import type { Messages } from "#app/localization.js";

export const copy = {
  loadingCommit: { en: "Loading commit...", ko: "커밋 불러오는 중…" },
  noFilesChanged: { en: "No files changed.", ko: "변경된 파일이 없습니다." },
  oneFile: { en: "{count} file", ko: "파일 {count}개" },
  fileCount: { en: "{count} files", ko: "파일 {count}개" },
  backLog: { en: "Back to log", ko: "로그로 돌아가기" },
  commit: { en: "Commit", ko: "커밋" },
  commitFiles: { en: "Commit files", ko: "커밋 파일" },
  additionsAdditionsAndDeletionsDeletions: {
    en: "{additions} additions and {deletions} deletions",
    ko: "{additions}줄 추가, {deletions}줄 삭제",
  },
  showCommitDiffForRepoRelativePath: {
    en: "Show commit diff for {repoRelativePath}",
    ko: "{repoRelativePath}의 커밋 Diff 보기",
  },
} satisfies Messages;
