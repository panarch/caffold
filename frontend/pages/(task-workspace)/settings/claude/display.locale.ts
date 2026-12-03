import type { Messages } from "#app/localization.js";

export const copy = {
  weeklyModel: { en: "Weekly · {model}", ko: "주간 · {model}" },
  session: { en: "Session", ko: "세션" },
  weekly: { en: "Weekly", ko: "주간" },
  percentUsed: { en: "{percent}% used", ko: "{percent}% 사용" },
  percentResetsReset: {
    en: "{percent} · resets {reset}",
    ko: "{percent} · {reset} 초기화",
  },
  minutesMin: { en: "{minutes} min", ko: "{minutes}분" },
  seconds: { en: "{seconds}s", ko: "{seconds}초" },
} satisfies Messages;
