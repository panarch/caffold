import type { Messages } from "#app/localization.js";

export const copy = {
  newestPullRequestPage: {
    en: "Newest pull request page",
    ko: "가장 최근 풀 리퀘스트 페이지",
    ja: "最新のプルリクエストページ",
    es: "Página de las pull requests más recientes",
  },
  newerPullRequestPage: {
    en: "Newer pull request page",
    ko: "더 최근 풀 리퀘스트 페이지",
    ja: "最新のプルリクエストページ",
    es: "Página de pull request más reciente",
  },
  olderPullRequestPage: {
    en: "Older pull request page",
    ko: "더 오래된 풀 리퀘스트 페이지",
    ja: "古いプルリクエストページ",
    es: "Página de pull request más antigua",
  },
  oldestPullRequestPage: {
    en: "Oldest pull request page",
    ko: "가장 오래된 풀 리퀘스트 페이지",
    ja: "最も古いプルリクエストページ",
    es: "Página de pull request más antigua",
  },
  noTitle: {
    en: "(no title)",
    ko: "(제목 없음)",
    ja: "（タイトルなし）",
    es: "(sin título)",
  },
  loadingPullRequests: {
    en: "Loading pull requests...",
    ko: "풀 리퀘스트 불러오는 중…",
    ja: "プルリクエストを読み込んでいます…",
    es: "Cargando pull requests…",
  },
  gitHubPullRequestsAreUnavailable: {
    en: "GitHub pull requests are unavailable.",
    ko: "GitHub 풀 리퀘스트를 불러올 수 없습니다.",
    ja: "GitHubのプルリクエストは利用できません。",
    es: "Las pull requests GitHub no están disponibles.",
  },
  pullRequest: {
    en: "Pull request",
    ko: "풀 리퀘스트",
    ja: "プルリクエスト",
    es: "Pull request",
  },
  pullRequestPagination: {
    en: "Pull request pagination",
    ko: "풀 리퀘스트 페이지 탐색",
    ja: "プルリクエストページング",
    es: "Paginación de pull requests",
  },
  openPullRequestNumberTitle: {
    en: "Open pull request #{number}: {title}",
    ko: "풀 리퀘스트 #{number} 열기: {title}",
    ja: "プルリクエスト#{number}を開く：{title}",
    es: "Pull request abierta #{number}: {title}",
  },
  oneComment: {
    en: "{count} comment",
    ko: "댓글 {count}개",
    ja: "コメント {count} 件",
    es: "{count} comentario",
  },
  commentCount: {
    en: "{count} comments",
    ko: "댓글 {count}개",
    ja: "コメント {count} 件",
    es: "{count} comentarios",
  },
  draft: { en: "Draft", ko: "초안", ja: "下書き", es: "Borrador" },
  noPullRequests: {
    en: "No pull requests.",
    ko: "풀 리퀘스트가 없습니다.",
    ja: "プルリクエストはありません。",
    es: "Sin pull requests.",
  },
  gitHubPullRequests: {
    en: "GitHub pull requests",
    ko: "GitHub 풀 리퀘스트",
    ja: "GitHubプルリクエスト",
    es: "Pull requests GitHub",
  },
} satisfies Messages;
