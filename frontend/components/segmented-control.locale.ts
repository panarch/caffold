import type { Messages } from "#app/localization.js";

export const copy = {
  options: { en: "Options", ko: "옵션", ja: "オプション" },
  choiceAction: {
    en: "{verb} {choice}",
    ko: "{choice} {verb}",
    ja: "{choice}を{verb}",
  },
  select: { en: "Select", ko: "선택", ja: "選択する" },
} satisfies Messages;
