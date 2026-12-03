import type { Messages } from "#app/localization.js";

export const copy = {
  waitingForApproval: { en: "Waiting for approval", ko: "승인 대기 중" },
  waitingForInput: { en: "Waiting for input", ko: "입력 대기 중" },
  waitingForApproval2: { en: "waiting for approval", ko: "승인 대기 중" },
  waitingForInput2: { en: "waiting for input", ko: "입력 대기 중" },
  backgroundWork: { en: "background work", ko: "백그라운드 작업" },
  notLoaded: { en: "not loaded", ko: "불러오지 않음" },
  approvalBadge: { en: "approval", ko: "승인" },
  backgroundBadge: { en: "background", ko: "백그라운드" },
  failedBadge: { en: "failed", ko: "실패" },
  inputBadge: { en: "input", ko: "입력" },
  runningBadge: { en: "running", ko: "실행 중" },
} satisfies Messages;
