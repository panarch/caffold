import type { Messages } from "#app/localization.js";

export const copy = {
  weeklyModel: {
    en: "Weekly · {model}",
    ko: "주간 · {model}",
    ja: "毎週 · {model}",
  },
  session: { en: "Session", ko: "세션", ja: "会議" },
  weekly: { en: "Weekly", ko: "주간", ja: "週間" },
  percentUsed: {
    en: "{percent}% used",
    ko: "{percent}% 사용",
    ja: "{percent}% 使用済み",
  },
  percentResetsReset: {
    en: "{percent} · resets {reset}",
    ko: "{percent} · {reset} 초기화",
    ja: "{percent} · リセット {reset}",
  },
  minutesMin: { en: "{minutes} min", ko: "{minutes}분", ja: "{minutes} 分" },
  seconds: { en: "{seconds}s", ko: "{seconds}초", ja: "{seconds}s" },
} satisfies Messages;
