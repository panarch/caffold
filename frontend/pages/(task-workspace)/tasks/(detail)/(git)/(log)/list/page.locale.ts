import type { Messages } from "#app/localization.js";

export const copy = {
  newestPage: { en: "Newest page", ko: "가장 최근 페이지", ja: "最新ページ" },
  newerPage: { en: "Newer page", ko: "더 최근 페이지", ja: "新しいページ" },
  olderPage: { en: "Older page", ko: "더 오래된 페이지", ja: "古いページ" },
  oldestPage: {
    en: "Oldest page",
    ko: "가장 오래된 페이지",
    ja: "最も古いページ",
  },
  loadingLog: {
    en: "Loading log...",
    ko: "로그 불러오는 중…",
    ja: "ログの読み込み中…",
  },
  noCommits: {
    en: "No commits.",
    ko: "커밋이 없습니다.",
    ja: "コミットなし。",
  },
  collapse: { en: "Collapse", ko: "접기", ja: "折りたたむ" },
  expand: { en: "Expand", ko: "펼치기", ja: "展開" },
  openCommitDiffForShortSha: {
    en: "Open commit diff for {shortSha}",
    ko: "{shortSha} 커밋 Diff 열기",
    ja: "{shortSha}のコミットDiffを開く",
  },
  noSubject: { en: "(no subject)", ko: "(제목 없음)", ja: "（主題なし）" },
  verbCommitBodyForShortSha: {
    en: "{verb} commit body for {shortSha}",
    ko: "{shortSha} 커밋 본문 {verb}",
    ja: "{verb} {shortSha} のコミットボディ",
  },
  diff: { en: "Diff", ko: "Diff", ja: "Diff" },
  logPagination: {
    en: "Log pagination",
    ko: "로그 페이지 탐색",
    ja: "ログページング",
  },
  log: { en: "Log", ko: "로그", ja: "ログ" },
  fetchRemote: {
    en: "Fetch remote",
    ko: "원격에서 가져오기",
    ja: "リモコンを検索する",
  },
  gitLog: { en: "Git log", ko: "Git 로그", ja: "Gitログ" },
  fetchingRemoteDefaultBranch: {
    en: "Fetching remote default branch",
    ko: "원격 기본 브랜치 가져오는 중",
    ja: "リモート既定ブランチを取得しています。",
  },
  fetchFailedReason: {
    en: "Fetch failed. {reason}",
    ko: "가져오지 못했습니다. {reason}",
    ja: "取得に失敗しました。{reason}",
  },
  fetchRemoteBranchAgain: {
    en: "Fetch {remote}/{branch} again",
    ko: "{remote}/{branch} 다시 가져오기",
    ja: "{remote}/{branch}をもう一度取得する",
  },
  fetchAgain: {
    en: "Fetch again",
    ko: "다시 가져오기",
    ja: "もう一度取得する",
  },
  fetchRemoteDefaultBranch: {
    en: "Fetch remote default branch",
    ko: "원격 기본 브랜치 가져오기",
    ja: "リモート既定ブランチを取得する",
  },
  tryAgain: {
    en: "Try again.",
    ko: "다시 시도하세요.",
    ja: "もう一度試してください。",
  },
} satisfies Messages;
