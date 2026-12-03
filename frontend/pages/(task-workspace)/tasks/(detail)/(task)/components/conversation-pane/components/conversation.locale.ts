import type { Messages } from "#app/localization.js";

export const copy = {
  taskDetailsCouldNotBeRefreshed: {
    en: "Task details could not be refreshed.",
    ko: "작업 상세 정보를 새로 고치지 못했습니다.",
  },
  retry: { en: "Retry", ko: "다시 시도" },
  taskConversation: { en: "Task conversation", ko: "작업 대화" },
  conversation: { en: "Conversation", ko: "대화" },
  labelOutput: { en: "{label} output", ko: "{label} 출력" },
  toolOutput: { en: "Tool output", ko: "도구 출력" },
  filesChanged: { en: "Files changed", ko: "변경된 파일" },
  pendingApprovals: { en: "Pending approvals", ko: "대기 중인 승인" },
} satisfies Messages;
