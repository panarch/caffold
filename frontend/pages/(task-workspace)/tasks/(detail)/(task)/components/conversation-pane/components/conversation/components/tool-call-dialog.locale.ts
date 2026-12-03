import type { Messages } from "#app/localization.js";

export const copy = {
  closeToolCallDetails: {
    en: "Close tool call details",
    ko: "도구 호출 상세 정보 닫기",
  },
  toolCallDetails: { en: "Tool call details", ko: "도구 호출 상세 정보" },
  tool: { en: "Tool", ko: "도구" },
  toolCall: { en: "Tool call", ko: "도구 호출" },
  server: { en: "Server", ko: "서버" },
  status: { en: "Status", ko: "상태" },
  duration: { en: "Duration", ko: "소요 시간" },
  timelineTime: { en: "Timeline time", ko: "타임라인 시각" },
  input: { en: "Input", ko: "입력" },
  toolCallInput: { en: "Tool call input", ko: "도구 호출 입력" },
  noInput: { en: "(No input)", ko: "(입력 없음)" },
  result: { en: "Result", ko: "결과" },
  toolCallResultNumber: {
    en: "Tool call result {number}",
    ko: "도구 호출 결과 {number}",
  },
  mediaTypeNotShown: {
    en: "({mediaType} not shown)",
    ko: "({mediaType} 표시 생략)",
  },
  binaryContentNotShown: {
    en: "(Binary content not shown)",
    ko: "(바이너리 내용 생략)",
  },
  plainText: { en: "Plain text", ko: "일반 텍스트" },
  noResultYet: { en: "(No result yet)", ko: "(아직 결과 없음)" },
  noResult: { en: "(No result)", ko: "(결과 없음)" },
  completed: { en: "Completed", ko: "완료" },
  failed: { en: "Failed", ko: "실패" },
  declined: { en: "Declined", ko: "거절됨" },
  inProgress: { en: "In progress", ko: "진행 중" },
} satisfies Messages;
