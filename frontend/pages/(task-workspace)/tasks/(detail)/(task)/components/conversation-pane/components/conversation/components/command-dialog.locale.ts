import type { Messages } from "#app/localization.js";

export const copy = {
  commandOutput: { en: "Command output", ko: "명령 출력" },
  closeCommandOutput: { en: "Close command output", ko: "명령 출력 닫기" },
  commandDialog: { en: "Command dialog", ko: "명령 대화상자" },
  noOutputYet: { en: "(No output yet)", ko: "(아직 출력 없음)" },
  noOutput: { en: "(No output)", ko: "(출력 없음)" },
  command: { en: "Command", ko: "명령" },
  commandUnavailable: {
    en: "(command unavailable)",
    ko: "(명령을 확인할 수 없음)",
  },
  workingDirectory: { en: "Working directory", ko: "작업 디렉터리" },
  status: { en: "Status", ko: "상태" },
  duration: { en: "Duration", ko: "소요 시간" },
  exitCode: { en: "Exit code", ko: "종료 코드" },
  timelineTime: { en: "Timeline time", ko: "타임라인 시각" },
  output: { en: "Output", ko: "출력" },
  plainText: { en: "Plain text", ko: "일반 텍스트" },
  completed: { en: "Completed", ko: "완료" },
  failed: { en: "Failed", ko: "실패" },
  declined: { en: "Declined", ko: "거절됨" },
  inProgress: { en: "In progress", ko: "진행 중" },
} satisfies Messages;
