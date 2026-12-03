import type { Messages } from "#app/localization.js";

export const copy = {
  loadingPullRequestFiles: {
    en: "Loading pull request files...",
    ko: "풀 리퀘스트 파일 불러오는 중…",
    ja: "プルリクエストファイルを読み込んでいます…",
    es: "Cargando archivos de pull request…",
  },
  noFilesChanged: {
    en: "No files changed.",
    ko: "변경된 파일이 없습니다.",
    ja: "変更されたファイルはありません。",
    es: "No hay archivos modificados.",
  },
  oneFile: {
    en: "{count} file",
    ko: "파일 {count}개",
    ja: "ファイル {count} 件",
    es: "{count} archivo",
  },
  fileCount: {
    en: "{count} files",
    ko: "파일 {count}개",
    ja: "ファイル {count} 件",
    es: "{count} archivos",
  },
  files: { en: "Files", ko: "파일", ja: "ファイル", es: "Archivos" },
  pullRequestFiles: {
    en: "Pull request files",
    ko: "풀 리퀘스트 파일",
    ja: "プルリクエストファイル",
    es: "Archivos de pull request",
  },
  showPullRequestDiffForRepoRelativePath: {
    en: "Show pull request diff for {repoRelativePath}",
    ko: "{repoRelativePath}의 풀 리퀘스트 Diff 보기",
    ja: "{repoRelativePath}のプルリクエストのDiffを表示する",
    es: "Mostrar la diferencia de pull request para {repoRelativePath}",
  },
} satisfies Messages;
