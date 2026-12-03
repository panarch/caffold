import type { Messages } from "#app/localization.js";

export const copy = {
  weeklyModel: {
    en: "Weekly · {model}",
    ko: "주간 · {model}",
    ja: "毎週 · {model}",
    es: "Semanal · {model}",
  },
  session: { en: "Session", ko: "세션", ja: "会議", es: "Sesión" },
  weekly: { en: "Weekly", ko: "주간", ja: "週間", es: "Semanal" },
  percentUsed: {
    en: "{percent}% used",
    ko: "{percent}% 사용",
    ja: "{percent}% 使用済み",
    es: "{percent} % usado",
  },
  percentResetsReset: {
    en: "{percent} · resets {reset}",
    ko: "{percent} · {reset} 초기화",
    ja: "{percent} · リセット {reset}",
    es: "{percent} · se restablece {reset}",
  },
  minutesMin: {
    en: "{minutes} min",
    ko: "{minutes}분",
    ja: "{minutes} 分",
    es: "{minutes} min",
  },
  seconds: {
    en: "{seconds}s",
    ko: "{seconds}초",
    ja: "{seconds}s",
    es: "{seconds}s",
  },
} satisfies Messages;
