import type { Messages } from "#app/localization.js";

export const copy = {
  openNameInEmailApp: {
    en: "Open {name} in an email app",
    ko: "메일 앱에서 {name} 열기",
    ja: "{name}をメールアプリで開く",
    es: "Abrir {name} en una aplicación de correo",
  },
  openNameInNewTab: {
    en: "Open {name} in a new tab",
    ko: "새 탭에서 {name} 열기",
    ja: "{name}を新しいタブで開く",
    es: "Abrir {name} en una pestaña nueva",
  },
  openName: {
    en: "Open {name}",
    ko: "{name} 열기",
    ja: "{name}を開く",
    es: "Abrir {name}",
  },
} satisfies Messages;
