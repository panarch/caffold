import type { Messages } from "#app/localization.js";

export const copy = {
  options: { en: "Options", ko: "옵션", ja: "オプション", es: "Opciones" },
  choiceAction: {
    en: "{verb} {choice}",
    ko: "{choice} {verb}",
    ja: "{choice}を{verb}",
    es: "{verb} {choice}",
  },
  select: { en: "Select", ko: "선택", ja: "選択する", es: "Seleccionar" },
} satisfies Messages;
