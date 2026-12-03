import type { Messages } from "#app/localization.js";

export const copy = {
  approvalRequested: { en: "Approval requested", ko: "승인 요청됨" },
  approvalCommand: { en: "Approval command", ko: "승인 대상 명령" },
  networkDestination: { en: "Network destination", ko: "네트워크 대상" },
  networkRequest: { en: "Network request", ko: "네트워크 요청" },
  server: { en: "Server", ko: "서버" },
  app: { en: "App", ko: "앱" },
  toolContext: { en: "Tool context", ko: "도구 컨텍스트" },
  toolArguments: { en: "Tool arguments", ko: "도구 인수" },
  requestedPermissions: { en: "Requested permissions", ko: "요청된 권한" },
  grantRoot: { en: "Grant root", ko: "루트 권한 부여" },
  workingDirectory: { en: "Working directory", ko: "작업 디렉터리" },
  environment: { en: "Environment", ko: "환경" },
  requestContext: { en: "Request context", ko: "요청 컨텍스트" },
  percentSureNeedsYou: {
    en: "{percent}% sure this needs you",
    ko: "사용자 확인이 필요할 확률 {percent}%",
  },
  reviewerAnswer: { en: "Reviewer answer", ko: "리뷰어 응답" },
} satisfies Messages;
