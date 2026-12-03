import type { Messages } from "#app/localization.js";

export const copy = {
  browserOnPlatformDevice: {
    en: "{browser} on {platform}{device}",
    ko: "{platform}의 {browser}{device}",
    ja: "{browser}（{platform}{device}）",
    es: "{browser} ({platform}{device})",
  },
  browser: { en: "Browser", ko: "브라우저", ja: "ブラウザー", es: "Navegador" },
  device: { en: "Device", ko: "기기", ja: "デバイス", es: "Dispositivo" },
} satisfies Messages;
