import type { Messages } from "#app/localization.js";

export const copy = {
  selectPullRequestInspectIt: {
    en: "Select a pull request to inspect it.",
    ko: "살펴볼 풀 리퀘스트를 선택하세요.",
    ja: "プルリクエストを選択して検査します。",
  },
  loadingPullRequestNumber: {
    en: "Loading pull request #{number}...",
    ko: "풀 리퀘스트 #{number} 불러오는 중…",
    ja: "プルリクエスト#{number}を読み込んでいます…",
  },
  noDescription: {
    en: "No description.",
    ko: "설명이 없습니다.",
    ja: "説明なし。",
  },
  openConversationCommentNumberOnGitHubInNewTab: {
    en: "Open conversation comment {number} on GitHub in a new tab",
    ko: "새 탭에서 GitHub 대화 댓글 {number} 열기",
    ja: "GitHub の会話コメント {number} を新しいタブで開く",
  },
  noCommentBody: {
    en: "No comment body.",
    ko: "댓글 본문이 없습니다.",
    ja: "コメント本文なし。",
  },
  noReviewBody: {
    en: "No review body.",
    ko: "리뷰 본문이 없습니다.",
    ja: "レビューボディなし。",
  },
  openCommitShortShaOnGitHubInNewTab: {
    en: "Open commit {shortSha} on GitHub in a new tab",
    ko: "새 탭에서 GitHub 커밋 {shortSha} 열기",
    ja: "GitHub のコミット {shortSha} を新しいタブで開く",
  },
  startTaskForPullRequestNumber: {
    en: "Start Task for pull request #{number}",
    ko: "풀 리퀘스트 #{number} 작업 시작",
    ja: "プルリクエスト#{number}のタスクを開始する",
  },
  startTask: { en: "Start Task", ko: "작업 시작", ja: "タスクを開始" },
  openFilesForPRNumber: {
    en: "Open files for PR #{number}",
    ko: "PR #{number}의 파일 열기",
    ja: "PR #{number} のファイルを開きます。",
  },
  files: { en: "Files", ko: "파일", ja: "ファイル" },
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
  openPullRequestNumberOnGitHubInNewTab: {
    en: "Open pull request #{number} on GitHub in a new tab",
    ko: "새 탭에서 GitHub 풀 리퀘스트 #{number} 열기",
    ja: "GitHub のプルリクエスト #{number} を新しいタブで開く",
  },
  draft: { en: "Draft", ko: "초안", ja: "下書き" },
  description: { en: "Description", ko: "설명", ja: "説明" },
  conversation: { en: "Conversation", ko: "대화", ja: "会話" },
  noComments: {
    en: "No comments.",
    ko: "댓글이 없습니다.",
    ja: "コメントなし。",
  },
  reviews: { en: "Reviews", ko: "리뷰", ja: "レビュー" },
  noReviewSummaries: {
    en: "No review summaries.",
    ko: "리뷰 요약이 없습니다.",
    ja: "レビューの要約はありません。",
  },
  commits: { en: "Commits", ko: "커밋", ja: "コミット" },
  noCommits: {
    en: "No commits.",
    ko: "커밋이 없습니다.",
    ja: "コミットなし。",
  },
  pullRequestDetails: {
    en: "Pull request details",
    ko: "풀 리퀘스트 상세 정보",
    ja: "プルリクエストの詳細",
  },
  pullRequestMarkdownNumber: {
    en: "Pull request Markdown {number}",
    ko: "풀 리퀘스트 Markdown {number}",
    ja: "プルリクエストMarkdown {number}",
  },
} satisfies Messages;
