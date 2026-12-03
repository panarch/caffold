import type { Messages } from "#app/localization.js";

export const copy = {
  approvalRequested: {
    en: "Approval requested",
    ko: "승인 요청됨",
    ja: "承認を要求します",
  },
  approvalCommand: {
    en: "Approval command",
    ko: "승인 대상 명령",
    ja: "承認コマンド",
  },
  networkDestination: {
    en: "Network destination",
    ko: "네트워크 대상",
    ja: "ネットワークの目的地",
  },
  networkRequest: {
    en: "Network request",
    ko: "네트워크 요청",
    ja: "ネットワークリクエスト",
  },
  server: { en: "Server", ko: "서버", ja: "サーバー" },
  app: { en: "App", ko: "앱", ja: "アプリ" },
  toolContext: {
    en: "Tool context",
    ko: "도구 컨텍스트",
    ja: "ツールコンテキスト",
  },
  toolArguments: { en: "Tool arguments", ko: "도구 인수", ja: "ツール引数" },
  requestedPermissions: {
    en: "Requested permissions",
    ko: "요청된 권한",
    ja: "要求された権限",
  },
  grantRoot: { en: "Grant root", ko: "루트 권한 부여", ja: "許可ルート" },
  workingDirectory: {
    en: "Working directory",
    ko: "작업 디렉터리",
    ja: "作業ディレクトリ",
  },
  environment: { en: "Environment", ko: "환경", ja: "環境" },
  requestContext: {
    en: "Request context",
    ko: "요청 컨텍스트",
    ja: "リクエストのコンテキスト",
  },
  percentSureNeedsYou: {
    en: "{percent}% sure this needs you",
    ko: "사용자 확인이 필요할 확률 {percent}%",
    ja: "{percent}% は、これがあなたを必要としていることを確信しています。",
  },
  reviewerAnswer: {
    en: "Reviewer answer",
    ko: "리뷰어 응답",
    ja: "レビュアーの回答",
  },
} satisfies Messages;
