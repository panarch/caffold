import type { Messages } from "#app/localization.js";

export const copy = {
  plainText: { en: "Plain Text", ko: "일반 텍스트" },
  file: { en: "File", ko: "파일" },
  size: { en: "Size", ko: "크기" },
  modified: { en: "Modified", ko: "수정됨" },
  unknown: { en: "Unknown", ko: "알 수 없음" },
  path: { en: "Path", ko: "경로" },
  repository: { en: "Repository", ko: "저장소" },
  diff: { en: "Diff", ko: "Diff" },
  versusRef: { en: "vs {ref}", ko: "{ref} 대비" },
  commitFact: { en: "commit {sha}", ko: "커밋 {sha}" },
  commitSha: { en: "Commit {sha}", ko: "커밋 {sha}" },
} satisfies Messages;
