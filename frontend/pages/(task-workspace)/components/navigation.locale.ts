import type { Messages } from "#app/localization.js";

export const copy = {
  tasks: { en: "Tasks", ko: "작업" },
  notes: { en: "Notes", ko: "노트" },
  settings: { en: "Settings", ko: "설정" },
  caffoldUpdateAvailable: {
    en: "Caffold update available",
    ko: "Caffold 업데이트 가능",
  },
  reloadUpdate: { en: "reload to update", ko: "새로고침하여 업데이트" },
  workspace: { en: "Workspace", ko: "작업 공간" },
  settingsNotices: { en: "Settings — {notices}", ko: "설정 — {notices}" },
  openLabel: { en: "Open {label}", ko: "{label} 열기" },
} satisfies Messages;
