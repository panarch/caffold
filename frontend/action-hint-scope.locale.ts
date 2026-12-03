import type { Messages } from "#app/localization.js";

export const copy = {
  openNameInEmailApp: {
    en: "Open {name} in an email app",
    ko: "메일 앱에서 {name} 열기",
    ja: "{name}をメールアプリで開く",
    es: "Abrir {name} en una aplicación de correo",
    "zh-Hans": "在电子邮件应用程序中打开{name}",
    "zh-Hant": "在電子郵件應用程式中開啟{name}",
  },
  openNameInNewTab: {
    en: "Open {name} in a new tab",
    ko: "새 탭에서 {name} 열기",
    ja: "{name}を新しいタブで開く",
    es: "Abrir {name} en una pestaña nueva",
    "zh-Hans": "在新的标签页中打开 {name}",
    "zh-Hant": "在新分頁中開啟{name}",
  },
  openName: {
    en: "Open {name}",
    ko: "{name} 열기",
    ja: "{name}を開く",
    es: "Abrir {name}",
    "zh-Hans": "打开{name}",
    "zh-Hant": "開啟{name}",
  },
} satisfies Messages;
