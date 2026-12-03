import type { Messages } from "#app/localization.js";

export const copy = {
  noChangesComparedWithBase: {
    en: "No changes compared with {base}.",
    ko: "{base}와 비교해 변경 사항이 없습니다.",
    ja: "{base}と比較して変更はありません。",
    es: "Sin cambios en comparación con {base}.",
    "zh-Hans": "与{base}相比没有变化。",
    "zh-Hant": "與{base}相比沒有任何變化。",
  },
  theSelectedBase: {
    en: "the selected base",
    ko: "선택한 기준",
    ja: "選択されたベース",
    es: "La base seleccionada",
    "zh-Hans": "所选基准",
    "zh-Hant": "所選基準",
  },
} satisfies Messages;
