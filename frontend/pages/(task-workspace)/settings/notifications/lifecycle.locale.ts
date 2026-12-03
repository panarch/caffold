import type { Messages } from "#app/localization.js";

export const copy = {
  browserOnPlatformDevice: {
    en: "{browser} on {platform}{device}",
    ko: "{platform}의 {browser}{device}",
  },
  browser: { en: "Browser", ko: "브라우저" },
  device: { en: "Device", ko: "기기" },
} satisfies Messages;
