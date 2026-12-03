import type { Messages } from "#app/localization.js";

export const copy = {
  openNameInEmailApp: {
    en: "Open {name} in an email app",
    ko: "메일 앱에서 {name} 열기",
    ja: "{name}をメールアプリで開く",
  },
  openNameInNewTab: {
    en: "Open {name} in a new tab",
    ko: "새 탭에서 {name} 열기",
    ja: "{name}を新しいタブで開く",
  },
  openName: { en: "Open {name}", ko: "{name} 열기", ja: "{name}を開く" },
} satisfies Messages;
