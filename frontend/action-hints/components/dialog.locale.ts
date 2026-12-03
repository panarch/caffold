import type { Messages } from "#app/localization.js";

export const copy = {
  actionHints: {
    en: "Action Hints",
    ko: "동작 힌트",
    ja: "アクションヒント",
    es: "Indicaciones de acciones",
    "zh-Hans": "操作提示",
    "zh-Hant": "操作提示",
  },
  typeShownCodePressForKeyboardShortcutsOrEscape: {
    en: "Type a shown code. Press ? for keyboard shortcuts or Escape to cancel.",
    ko: "표시된 코드를 입력하세요. 단축키는 ?, 취소는 Esc를 누르세요.",
    ja: "表示されたコードを入力します。ショートカット一覧は「?」、キャンセルは Esc キーです。",
    es: "Escribe uno de los códigos que se muestran. Pulsa ? para abrir los atajos de teclado o Esc para cancelar.",
    "zh-Hans": "输入显示的代码。按？键输入键盘快捷键或按Esc键取消。",
    "zh-Hant": "輸入顯示的程式。按？鍵以使用鍵盤快捷方式，或按Esc鍵以取消。",
  },
  typedBuffer: {
    en: "Typed {buffer}",
    ko: "입력: {buffer}",
    ja: "{buffer}と入力しました",
    es: "Código ingresado: {buffer}",
    "zh-Hans": "输入{buffer}",
    "zh-Hant": "鍵入{buffer}",
  },
} satisfies Messages;
