import type { Messages } from "#app/localization.js";

export const copy = {
  newestPage: { en: "Newest page", ko: "가장 최근 페이지" },
  newerPage: { en: "Newer page", ko: "더 최근 페이지" },
  olderPage: { en: "Older page", ko: "더 오래된 페이지" },
  oldestPage: { en: "Oldest page", ko: "가장 오래된 페이지" },
  loadingLog: { en: "Loading log...", ko: "로그 불러오는 중…" },
  noCommits: { en: "No commits.", ko: "커밋이 없습니다." },
  collapse: { en: "Collapse", ko: "접기" },
  expand: { en: "Expand", ko: "펼치기" },
  openCommitDiffForShortSha: {
    en: "Open commit diff for {shortSha}",
    ko: "{shortSha} 커밋 Diff 열기",
  },
  noSubject: { en: "(no subject)", ko: "(제목 없음)" },
  verbCommitBodyForShortSha: {
    en: "{verb} commit body for {shortSha}",
    ko: "{shortSha} 커밋 본문 {verb}",
  },
  diff: { en: "Diff", ko: "Diff" },
  logPagination: { en: "Log pagination", ko: "로그 페이지 탐색" },
  log: { en: "Log", ko: "로그" },
  fetchRemote: { en: "Fetch remote", ko: "원격에서 가져오기" },
  gitLog: { en: "Git log", ko: "Git 로그" },
  fetchingRemoteDefaultBranch: {
    en: "Fetching remote default branch",
    ko: "원격 기본 브랜치 가져오는 중",
  },
  fetchFailedReason: {
    en: "Fetch failed. {reason}",
    ko: "가져오지 못했습니다. {reason}",
  },
  fetchRemoteBranchAgain: {
    en: "Fetch {remote}/{branch} again",
    ko: "{remote}/{branch} 다시 가져오기",
  },
  fetchAgain: { en: "Fetch again", ko: "다시 가져오기" },
  fetchRemoteDefaultBranch: {
    en: "Fetch remote default branch",
    ko: "원격 기본 브랜치 가져오기",
  },
  tryAgain: { en: "Try again.", ko: "다시 시도하세요." },
} satisfies Messages;
