import type { Messages } from "#app/localization.js";

export const copy = {
  selectScrollArea: {
    en: "Select a scroll area",
    ko: "스크롤 영역 선택",
    ja: "スクロール領域を選択",
    es: "Seleccionar un área de desplazamiento",
  },
  typeShownCodePressForKeyboardShortcutsOrEscape: {
    en: "Type a shown code. Press ? for keyboard shortcuts or Escape to cancel.",
    ko: "표시된 코드를 입력하세요. 단축키는 ?, 취소는 Esc를 누르세요.",
    ja: "表示されたコードを入力します。キーボードショートカットは「?」を押し、キャンセルは「Escape」を押します。",
    es: "Escribe uno de los códigos que se muestran. Pulsa ? para abrir los atajos de teclado o Esc para cancelar.",
  },
  typedBuffer: {
    en: "Typed {buffer}",
    ko: "입력: {buffer}",
    ja: "{buffer}と入力しました",
    es: "Escrito {buffer}",
  },
} satisfies Messages;
