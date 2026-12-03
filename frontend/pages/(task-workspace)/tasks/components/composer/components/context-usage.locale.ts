import type { Messages } from "#app/localization.js";

export const copy = {
  contextUsage: { en: "Context usage", ko: "컨텍스트 사용량" },
  used: { en: "Used", ko: "사용됨" },
  window: { en: "Window", ko: "창" },
  notReportedYet: { en: "Not reported yet.", ko: "아직 보고되지 않았습니다." },
  contextUsageNotReportedYet: {
    en: "Context usage: not reported yet",
    ko: "컨텍스트 사용량: 아직 보고되지 않음",
  },
  contextUsagePercent: {
    en: "Context usage: {percent}%",
    ko: "컨텍스트 사용량: {percent}%",
  },
  countTokensPercent: {
    en: "{count} tokens ({percent}%)",
    ko: "토큰 {count}개({percent}%)",
  },
  countTokens: { en: "{count} tokens", ko: "토큰 {count}개" },
} satisfies Messages;
