import type { Messages } from "#app/localization.js";

export const copy = {
  loadingCommit: {
    en: "Loading commit...",
    ko: "커밋 불러오는 중…",
    ja: "コミットを読み込んでいます…",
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
  backLog: { en: "Back to log", ko: "로그로 돌아가기", ja: "ログに戻る" },
  commit: { en: "Commit", ko: "커밋", ja: "約束する" },
  commitFiles: {
    en: "Commit files",
    ko: "커밋 파일",
    ja: "ファイルをコミットする",
  },
  additionsAdditionsAndDeletionsDeletions: {
    en: "{additions} additions and {deletions} deletions",
    ko: "{additions}줄 추가, {deletions}줄 삭제",
    ja: "追加 {additions} 行、削除 {deletions} 行",
  },
  showCommitDiffForRepoRelativePath: {
    en: "Show commit diff for {repoRelativePath}",
    ko: "{repoRelativePath}의 커밋 Diff 보기",
    ja: "{repoRelativePath}のコミットDiffを表示する",
  },
} satisfies Messages;
