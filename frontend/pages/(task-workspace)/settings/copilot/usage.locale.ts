import type { Messages } from "#app/localization.js";

export const copy = {
  aICredits: { en: "AI credits", ko: "AI 크레딧", ja: "AIクレジット" },
  premiumInteractions: {
    en: "Premium interactions",
    ko: "프리미엄 상호작용",
    ja: "プレミアムインタラクション",
  },
  codeCompletions: {
    en: "Code completions",
    ko: "코드 완성",
    ja: "コードの完了",
  },
  unlimited: { en: "Unlimited", ko: "무제한", ja: "無制限の" },
  usedTotal: {
    en: "{used} of {total}",
    ko: "전체 {total}개 중 {used}",
    ja: "{total}の{used}",
  },
  usedUnitUsed: {
    en: "{used} {unit} used",
    ko: "{used}{unit} 사용",
    ja: "{used} {unit} 中古",
  },
  usedUsed: { en: "{used} used", ko: "{used} 사용", ja: "{used}中古" },
  percentRemaining: {
    en: "{percent}% remaining",
    ko: "{percent}% 남음",
    ja: "{percent}%残っている",
  },
  estimatedResetReset: {
    en: "estimated reset {reset}",
    ko: "예상 초기화 {reset}",
    ja: "推定リセット{reset}",
  },
  resetsReset: {
    en: "resets {reset}",
    ko: "{reset} 초기화",
    ja: "リセット {reset}",
  },
} satisfies Messages;
