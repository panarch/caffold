import type { Messages } from "#app/localization.js";

export const copy = {
  contextUsage: {
    en: "Context usage",
    ko: "컨텍스트 사용량",
    ja: "文脈の使用",
  },
  used: { en: "Used", ko: "사용됨", ja: "中古の" },
  window: { en: "Window", ko: "창", ja: "窓" },
  notReportedYet: {
    en: "Not reported yet.",
    ko: "아직 보고되지 않았습니다.",
    ja: "まだ報告されていません。",
  },
  contextUsageNotReportedYet: {
    en: "Context usage: not reported yet",
    ko: "컨텍스트 사용량: 아직 보고되지 않음",
    ja: "コンテキストの使用：まだ報告されていません",
  },
  contextUsagePercent: {
    en: "Context usage: {percent}%",
    ko: "컨텍스트 사용량: {percent}%",
    ja: "文脈の使用：{percent}%",
  },
  countTokensPercent: {
    en: "{count} tokens ({percent}%)",
    ko: "토큰 {count}개({percent}%)",
    ja: "{count}トークン（{percent}%）",
  },
  countTokens: {
    en: "{count} tokens",
    ko: "토큰 {count}개",
    ja: "{count}トークン",
  },
} satisfies Messages;
