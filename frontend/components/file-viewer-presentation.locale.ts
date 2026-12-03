import type { Messages } from "#app/localization.js";

export const copy = {
  plainText: { en: "Plain Text", ko: "일반 텍스트", ja: "プレーンテキスト" },
  file: { en: "File", ko: "파일", ja: "ファイル" },
  size: { en: "Size", ko: "크기", ja: "サイズ" },
  modified: { en: "Modified", ko: "수정됨", ja: "更新日時" },
  unknown: { en: "Unknown", ko: "알 수 없음", ja: "不明" },
  path: { en: "Path", ko: "경로", ja: "パス" },
  repository: { en: "Repository", ko: "저장소", ja: "リポジトリ" },
  diff: { en: "Diff", ko: "Diff", ja: "Diff" },
  versusRef: { en: "vs {ref}", ko: "{ref} 대비", ja: "{ref} と比較" },
  commitFact: { en: "commit {sha}", ko: "커밋 {sha}", ja: "コミット{sha}" },
  commitSha: { en: "Commit {sha}", ko: "커밋 {sha}", ja: "コミット{sha}" },
} satisfies Messages;
