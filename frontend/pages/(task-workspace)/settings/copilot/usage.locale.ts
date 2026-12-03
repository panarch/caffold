import type { Messages } from "#app/localization.js";

export const copy = {
  aICredits: {
    en: "AI credits",
    ko: "AI 크레딧",
    ja: "AIクレジット",
    es: "Créditos de IA",
  },
  premiumInteractions: {
    en: "Premium interactions",
    ko: "프리미엄 상호작용",
    ja: "プレミアムインタラクション",
    es: "Interacciones premium",
  },
  codeCompletions: {
    en: "Code completions",
    ko: "코드 완성",
    ja: "コードの完了",
    es: "Completación de códigos",
  },
  unlimited: { en: "Unlimited", ko: "무제한", ja: "無制限の", es: "Ilimitado" },
  usedTotal: {
    en: "{used} of {total}",
    ko: "전체 {total}개 중 {used}",
    ja: "{total}の{used}",
    es: "{used} de {total}",
  },
  usedUnitUsed: {
    en: "{used} {unit} used",
    ko: "{used}{unit} 사용",
    ja: "{used} {unit} 中古",
    es: "{used} {unit} usado",
  },
  usedUsed: {
    en: "{used} used",
    ko: "{used} 사용",
    ja: "{used}中古",
    es: "{used} usado",
  },
  percentRemaining: {
    en: "{percent}% remaining",
    ko: "{percent}% 남음",
    ja: "{percent}%残っている",
    es: "{percent}% restante",
  },
  estimatedResetReset: {
    en: "estimated reset {reset}",
    ko: "예상 초기화 {reset}",
    ja: "推定リセット{reset}",
    es: "Reinicio estimado {reset}",
  },
  resetsReset: {
    en: "resets {reset}",
    ko: "{reset} 초기화",
    ja: "リセット {reset}",
    es: "Restablece {reset}",
  },
} satisfies Messages;
