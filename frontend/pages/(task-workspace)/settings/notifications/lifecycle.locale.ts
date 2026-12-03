import type { Messages } from "#app/localization.js";

export const copy = {
  browserOnPlatformDevice: {
    en: "{browser} on {platform}{device}",
    ko: "{platform}의 {browser}{device}",
    ja: "{browser}（{platform}{device}）",
    es: "{browser} ({platform}{device})",
    "zh-Hans": "{browser}在{platform}{device}上",
    "zh-Hant": "{browser}在{platform}{device}上",
  },
  browser: {
    en: "Browser",
    ko: "브라우저",
    ja: "ブラウザー",
    es: "Navegador",
    "zh-Hans": "浏览器",
    "zh-Hant": "瀏覽器",
  },
  device: {
    en: "Device",
    ko: "기기",
    ja: "デバイス",
    es: "Dispositivo",
    "zh-Hans": "装置",
    "zh-Hant": "裝置",
  },
} satisfies Messages;
