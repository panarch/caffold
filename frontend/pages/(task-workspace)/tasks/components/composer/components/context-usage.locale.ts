import type { Messages } from "#app/localization.js";

export const copy = {
  contextUsage: {
    en: "Context usage",
    ko: "컨텍스트 사용량",
    ja: "文脈の使用",
    es: "Uso del contexto",
  },
  used: { en: "Used", ko: "사용됨", ja: "中古の", es: "Usado" },
  window: { en: "Window", ko: "창", ja: "窓", es: "Ventana" },
  notReportedYet: {
    en: "Not reported yet.",
    ko: "아직 보고되지 않았습니다.",
    ja: "まだ報告されていません。",
    es: "Todavía no se ha informado.",
  },
  contextUsageNotReportedYet: {
    en: "Context usage: not reported yet",
    ko: "컨텍스트 사용량: 아직 보고되지 않음",
    ja: "コンテキストの使用：まだ報告されていません",
    es: "Uso en contexto: aún no reportado",
  },
  contextUsagePercent: {
    en: "Context usage: {percent}%",
    ko: "컨텍스트 사용량: {percent}%",
    ja: "文脈の使用：{percent}%",
    es: "Uso en contexto: {percent}%",
  },
  countTokensPercent: {
    en: "{count} tokens ({percent}%)",
    ko: "토큰 {count}개({percent}%)",
    ja: "{count}トークン（{percent}%）",
    es: "Tokens {count} ({percent}%)",
  },
  countTokens: {
    en: "{count} tokens",
    ko: "토큰 {count}개",
    ja: "{count}トークン",
    es: "Tokens {count}",
  },
} satisfies Messages;
