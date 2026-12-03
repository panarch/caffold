import type { Messages } from "#app/localization.js";

export const copy = {
  name: {
    en: "Name",
    ko: "이름",
    ja: "名前",
    es: "Nombre",
    "zh-Hans": "名称",
    "zh-Hant": "名稱",
  },
  nameLineLine: {
    en: "{name}, line {line}",
    ko: "{name}, {line}행",
    ja: "{name}、{line} 行目",
    es: "{name}, línea {line}",
    "zh-Hans": "{name}，线路{line}",
    "zh-Hant": "{name}，線路{line}",
  },
} satisfies Messages;
