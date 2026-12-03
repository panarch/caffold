import type { Messages } from "#app/localization.js";

export const copy = {
  newestPullRequestPage: {
    en: "Newest pull request page",
    ko: "가장 최근 풀 리퀘스트 페이지",
    ja: "最新のプルリクエストページ",
  },
  newerPullRequestPage: {
    en: "Newer pull request page",
    ko: "더 최근 풀 리퀘스트 페이지",
    ja: "最新のプルリクエストページ",
  },
  olderPullRequestPage: {
    en: "Older pull request page",
    ko: "더 오래된 풀 리퀘스트 페이지",
    ja: "古いプルリクエストページ",
  },
  oldestPullRequestPage: {
    en: "Oldest pull request page",
    ko: "가장 오래된 풀 리퀘스트 페이지",
    ja: "最も古いプルリクエストページ",
  },
  noTitle: { en: "(no title)", ko: "(제목 없음)", ja: "（タイトルなし）" },
  loadingPullRequests: {
    en: "Loading pull requests...",
    ko: "풀 리퀘스트 불러오는 중…",
    ja: "プルリクエストを読み込んでいます…",
  },
  gitHubPullRequestsAreUnavailable: {
    en: "GitHub pull requests are unavailable.",
    ko: "GitHub 풀 리퀘스트를 불러올 수 없습니다.",
    ja: "GitHubのプルリクエストは利用できません。",
  },
  pullRequest: { en: "Pull request", ko: "풀 리퀘스트", ja: "プルリクエスト" },
  pullRequestPagination: {
    en: "Pull request pagination",
    ko: "풀 리퀘스트 페이지 탐색",
    ja: "プルリクエストページング",
  },
  openPullRequestNumberTitle: {
    en: "Open pull request #{number}: {title}",
    ko: "풀 리퀘스트 #{number} 열기: {title}",
    ja: "プルリクエスト#{number}を開く：{title}",
  },
  oneComment: {
    en: "{count} comment",
    ko: "댓글 {count}개",
    ja: "コメント {count} 件",
  },
  commentCount: {
    en: "{count} comments",
    ko: "댓글 {count}개",
    ja: "コメント {count} 件",
  },
  draft: { en: "Draft", ko: "초안", ja: "下書き" },
  noPullRequests: {
    en: "No pull requests.",
    ko: "풀 리퀘스트가 없습니다.",
    ja: "プルリクエストはありません。",
  },
  gitHubPullRequests: {
    en: "GitHub pull requests",
    ko: "GitHub 풀 리퀘스트",
    ja: "GitHubプルリクエスト",
  },
} satisfies Messages;
