import type { Messages } from "#app/localization.js";

export const copy = {
  aICredits: { en: "AI credits", ko: "AI 크레딧" },
  premiumInteractions: { en: "Premium interactions", ko: "프리미엄 상호작용" },
  codeCompletions: { en: "Code completions", ko: "코드 완성" },
  unlimited: { en: "Unlimited", ko: "무제한" },
  usedTotal: { en: "{used} of {total}", ko: "전체 {total}개 중 {used}" },
  usedUnitUsed: { en: "{used} {unit} used", ko: "{used}{unit} 사용" },
  usedUsed: { en: "{used} used", ko: "{used} 사용" },
  percentRemaining: { en: "{percent}% remaining", ko: "{percent}% 남음" },
  estimatedResetReset: {
    en: "estimated reset {reset}",
    ko: "예상 초기화 {reset}",
  },
  resetsReset: { en: "resets {reset}", ko: "{reset} 초기화" },
} satisfies Messages;
