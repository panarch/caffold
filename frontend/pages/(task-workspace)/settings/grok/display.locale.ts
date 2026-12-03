import type { Messages } from "#app/localization.js";

export const copy = {
  usage: { en: "Usage", ko: "사용량", ja: "使用量", es: "Uso" },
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
  resetsReset: {
    en: "resets {reset}",
    ko: "{reset} 초기화",
    ja: "リセット {reset}",
    es: "Restablece {reset}",
  },
  usedUsed: {
    en: "{used} used",
    ko: "{used} 사용",
    ja: "{used}中古",
    es: "{used} usado",
  },
  capCap: {
    en: "cap {cap}",
    ko: "한도 {cap}",
    ja: "キャップ{cap}",
    es: "Gorra {cap}",
  },
  weekly: { en: "Weekly", ko: "주간", ja: "週間", es: "Semanal" },
  monthly: { en: "Monthly", ko: "월간", ja: "毎月", es: "Mensual" },
  allModels: {
    en: "All Models",
    ko: "전체 모델",
    ja: "すべてのモデル",
    es: "Todos los modelos",
  },
} satisfies Messages;
