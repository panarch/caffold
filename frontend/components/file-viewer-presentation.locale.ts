import type { Messages } from "#app/localization.js";

export const copy = {
  plainText: {
    en: "Plain Text",
    ko: "일반 텍스트",
    ja: "プレーンテキスト",
    es: "Texto sin formato",
  },
  file: { en: "File", ko: "파일", ja: "ファイル", es: "Archivo" },
  size: { en: "Size", ko: "크기", ja: "サイズ", es: "Tamaño" },
  modified: {
    en: "Modified",
    ko: "수정됨",
    ja: "更新日時",
    es: "Última modificación",
  },
  unknown: { en: "Unknown", ko: "알 수 없음", ja: "不明", es: "Desconocido" },
  path: { en: "Path", ko: "경로", ja: "パス", es: "Ruta" },
  repository: {
    en: "Repository",
    ko: "저장소",
    ja: "リポジトリ",
    es: "Repositorio",
  },
  diff: { en: "Diff", ko: "Diff", ja: "Diff", es: "Diff" },
  versusRef: {
    en: "vs {ref}",
    ko: "{ref} 대비",
    ja: "{ref} と比較",
    es: "respecto a {ref}",
  },
  commitFact: {
    en: "commit {sha}",
    ko: "커밋 {sha}",
    ja: "コミット{sha}",
    es: "commit {sha}",
  },
  commitSha: {
    en: "Commit {sha}",
    ko: "커밋 {sha}",
    ja: "コミット{sha}",
    es: "Commit {sha}",
  },
} satisfies Messages;
