import type { Messages } from "#app/localization.js";

export const copy = {
  loadingPullRequestFiles: {
    en: "Loading pull request files...",
    ko: "풀 리퀘스트 파일 불러오는 중…",
    ja: "プルリクエストファイルを読み込んでいます…",
  },
  noFilesChanged: {
    en: "No files changed.",
    ko: "변경된 파일이 없습니다.",
    ja: "変更されたファイルはありません。",
  },
  oneFile: {
    en: "{count} file",
    ko: "파일 {count}개",
    ja: "ファイル {count} 件",
  },
  fileCount: {
    en: "{count} files",
    ko: "파일 {count}개",
    ja: "ファイル {count} 件",
  },
  files: { en: "Files", ko: "파일", ja: "ファイル" },
  pullRequestFiles: {
    en: "Pull request files",
    ko: "풀 리퀘스트 파일",
    ja: "プルリクエストファイル",
  },
  showPullRequestDiffForRepoRelativePath: {
    en: "Show pull request diff for {repoRelativePath}",
    ko: "{repoRelativePath}의 풀 리퀘스트 Diff 보기",
    ja: "{repoRelativePath}のプルリクエストのDiffを表示する",
  },
} satisfies Messages;
