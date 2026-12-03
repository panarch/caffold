import type { Messages } from "#app/localization.js";

export const copy = {
  loadingPullRequestFiles: {
    en: "Loading pull request files...",
    ko: "풀 리퀘스트 파일 불러오는 중…",
  },
  noFilesChanged: { en: "No files changed.", ko: "변경된 파일이 없습니다." },
  oneFile: { en: "{count} file", ko: "파일 {count}개" },
  fileCount: { en: "{count} files", ko: "파일 {count}개" },
  files: { en: "Files", ko: "파일" },
  pullRequestFiles: { en: "Pull request files", ko: "풀 리퀘스트 파일" },
  showPullRequestDiffForRepoRelativePath: {
    en: "Show pull request diff for {repoRelativePath}",
    ko: "{repoRelativePath}의 풀 리퀘스트 Diff 보기",
  },
} satisfies Messages;
