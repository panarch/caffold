import type { Messages } from "#app/localization.js";

export const copy = {
  tasks: { en: "Tasks", ko: "작업", ja: "タスク", es: "Tareas" },
  notes: { en: "Notes", ko: "노트", ja: "ノート", es: "Notas" },
  settings: { en: "Settings", ko: "설정", ja: "設定", es: "Configuración" },
  caffoldUpdateAvailable: {
    en: "Caffold update available",
    ko: "Caffold 업데이트 가능",
    ja: "Caffoldのアップデートが利用可能です",
    es: "Actualización Caffold disponible",
  },
  reloadUpdate: {
    en: "reload to update",
    ko: "새로고침하여 업데이트",
    ja: "更新するには再読み込みしてください",
    es: "Recargar para actualizar",
  },
  workspace: {
    en: "Workspace",
    ko: "작업 공간",
    ja: "ワークスペース",
    es: "Espacio de trabajo",
  },
  settingsNotices: {
    en: "Settings — {notices}",
    ko: "설정 — {notices}",
    ja: "設定 — {notices}",
    es: "Configuración — {notices}",
  },
  openLabel: {
    en: "Open {label}",
    ko: "{label} 열기",
    ja: "{label}を開く",
    es: "Abrir {label}",
  },
} satisfies Messages;
