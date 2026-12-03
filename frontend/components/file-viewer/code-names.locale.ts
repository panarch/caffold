import type { Messages } from "#app/localization.js";

export const copy = {
  name: { en: "Name", ko: "이름", ja: "名前" },
  nameLineLine: {
    en: "{name}, line {line}",
    ko: "{name}, {line}행",
    ja: "{name}、{line} 行目",
  },
} satisfies Messages;
