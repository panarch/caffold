import type { Messages } from "#app/localization.js";

export const copy = {
  selectScrollArea: {
    en: "Select a scroll area",
    ko: "스크롤 영역 선택",
    ja: "スクロール領域を選択",
    es: "Seleccionar un área de desplazamiento",
    "zh-Hans": "选择一个滚动区域",
    "zh-Hant": "選擇一個滾動區域",
  },
  typeShownCodePressForKeyboardShortcutsOrEscape: {
    en: "Type a shown code. Press ? for keyboard shortcuts or Escape to cancel.",
    ko: "표시된 코드를 입력하세요. 단축키는 ?, 취소는 Esc를 누르세요.",
    ja: "表示されたコードを入力します。キーボードショートカットは「?」を押し、キャンセルは「Escape」を押します。",
    es: "Escribe uno de los códigos que se muestran. Pulsa ? para abrir los atajos de teclado o Esc para cancelar.",
    "zh-Hans": "输入显示的代码。按？键输入键盘快捷键或按Esc键取消。",
    "zh-Hant": "輸入顯示的程式。按？鍵以使用鍵盤快捷方式，或按Esc鍵以取消。",
  },
  typedBuffer: {
    en: "Typed {buffer}",
    ko: "입력: {buffer}",
    ja: "{buffer}と入力しました",
    es: "Escrito {buffer}",
    "zh-Hans": "输入{buffer}",
    "zh-Hant": "鍵入{buffer}",
  },
} satisfies Messages;
