import type { Messages } from "#app/localization.js";

export const copy = {
  details: {
    en: "Note details",
    ko: "노트 상세 정보",
    ja: "ノートの詳細",
    es: "Detalles de la nota",
  },
  updated: {
    en: "Updated",
    ko: "수정일",
    ja: "更新日時",
    es: "Última actualización",
  },
  created: {
    en: "Created",
    ko: "작성일",
    ja: "作成日時",
    es: "Fecha de creación",
  },
  createdIn: {
    en: "Created in",
    ko: "작성한 작업",
    ja: "作成元",
    es: "Creada en",
  },
  changedIn: {
    en: "Changed in",
    ko: "수정한 작업",
    ja: "更新元",
    es: "Modificada en",
  },
  deletedTask: {
    en: "a deleted task",
    ko: "삭제된 작업",
    ja: "削除されたタスク",
    es: "Una tarea eliminada",
  },
  archivedTask: {
    en: "{name} (archived)",
    ko: "{name} (보관됨)",
    ja: "{name}（アーカイブ済み）",
    es: "{name} (archivado)",
  },
} satisfies Messages;
