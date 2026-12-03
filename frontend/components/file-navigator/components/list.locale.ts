import type { Messages } from "#app/localization.js";

export const copy = {
  loadingFiles: { en: "Loading files...", ko: "파일 불러오는 중…" },
  files: { en: "Files", ko: "파일" },
  oneEntry: { en: "{count} entry", ko: "항목 {count}개" },
  entryCount: { en: "{count} entries", ko: "항목 {count}개" },
  liveUpdatesUnavailableRefreshManually: {
    en: "Live updates unavailable. Refresh manually.",
    ko: "실시간 업데이트를 사용할 수 없습니다. 직접 새로 고치세요.",
  },
  refreshFiles: { en: "Refresh files", ko: "파일 새로고침" },
  detached: { en: "detached", ko: "분리된 HEAD" },
  gitBranchChanges: {
    en: "Git {branch}, changes",
    ko: "Git {branch}, 변경 사항 있음",
  },
  gitBranchClean: {
    en: "Git {branch}, clean",
    ko: "Git {branch}, 변경 사항 없음",
  },
  loadingRepository: { en: "Loading repository...", ko: "저장소 불러오는 중…" },
  ignoredByGit: { en: " ignored by Git", ko: " Git에서 무시됨" },
  goParentDirectory: {
    en: "Go to parent directory",
    ko: "상위 디렉터리로 이동",
  },
  parentDirectory: { en: "Parent directory", ko: "상위 디렉터리" },
  pathResolvesOutsideRoot: {
    en: "This path resolves outside the root",
    ko: "이 경로는 루트 밖을 가리킵니다",
  },
  ignoredByGit2: { en: "Ignored by Git", ko: "Git에서 무시됨" },
} satisfies Messages;
