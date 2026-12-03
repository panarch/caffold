import type { Messages } from "#app/localization.js";

export const copy = {
  actionHints: {
    en: "Action Hints",
    ko: "동작 힌트",
    ja: "アクションヒント",
    es: "Indicaciones de acciones",
  },
  typeShownCodePressForKeyboardShortcutsOrEscape: {
    en: "Type a shown code. Press ? for keyboard shortcuts or Escape to cancel.",
    ko: "표시된 코드를 입력하세요. 단축키는 ?, 취소는 Esc를 누르세요.",
    ja: "表示されたコードを入力します。ショートカット一覧は「?」、キャンセルは Esc キーです。",
    es: "Escribe uno de los códigos que se muestran. Pulsa ? para abrir los atajos de teclado o Esc para cancelar.",
  },
  typedBuffer: {
    en: "Typed {buffer}",
    ko: "입력: {buffer}",
    ja: "{buffer}と入力しました",
    es: "Código ingresado: {buffer}",
  },
} satisfies Messages;
