import type { Messages } from "#app/localization.js";

export const copy = {
  usage: { en: "Usage", ko: "사용량" },
  percentUsed: { en: "{percent}% used", ko: "{percent}% 사용" },
  percentResetsReset: {
    en: "{percent} · resets {reset}",
    ko: "{percent} · {reset} 초기화",
  },
  resetsReset: { en: "resets {reset}", ko: "{reset} 초기화" },
  usedUsed: { en: "{used} used", ko: "{used} 사용" },
  capCap: { en: "cap {cap}", ko: "한도 {cap}" },
  weekly: { en: "Weekly", ko: "주간" },
  monthly: { en: "Monthly", ko: "월간" },
  allModels: { en: "All Models", ko: "전체 모델" },
} satisfies Messages;
