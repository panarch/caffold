import type { Messages } from "#app/localization.js";

export const copy = {
  loadingCompare: { en: "Loading compare...", ko: "비교 불러오는 중…" },
  noFilesChanged: { en: "No files changed.", ko: "변경된 파일이 없습니다." },
  compareWithBaseRef: { en: "Compare with {baseRef}", ko: "{baseRef}와 비교" },
  chooseComparisonBaseCurrentValue: {
    en: "Choose comparison base (current {value})",
    ko: "비교 기준 선택(현재 {value})",
  },
  chooseComparisonBase: { en: "Choose comparison base", ko: "비교 기준 선택" },
  baseBaseRef: { en: "Base {baseRef}", ko: "기준 {baseRef}" },
  base: { en: "Base", ko: "기준" },
  oneFile: { en: "{count} file", ko: "파일 {count}개" },
  fileCount: { en: "{count} files", ko: "파일 {count}개" },
  compare: { en: "Compare", ko: "비교" },
  files: { en: "Files", ko: "파일" },
  vs: { en: "vs", ko: "대비" },
  baseRef: { en: "Base ref", ko: "기준 참조" },
  branchComparisonBase: {
    en: "Branch comparison base",
    ko: "브랜치 비교 기준",
  },
  headHeadRef: { en: "Head {headRef}", ko: "헤드 {headRef}" },
  head: { en: "Head", ko: "헤드" },
  headRef: { en: "Head ref", ko: "헤드 참조" },
  comparedFiles: { en: "Compared files", ko: "비교한 파일" },
  chooseNameRefCurrentRef: {
    en: "Choose {name} ref (current {ref})",
    ko: "{name} 참조 선택(현재 {ref})",
  },
  chooseNameRef: { en: "Choose {name} ref", ko: "{name} 참조 선택" },
  current: { en: "Current", ko: "현재" },
  remote: { en: "Remote", ko: "원격" },
  local: { en: "Local", ko: "로컬" },
  showCompareDiffForRepoRelativePath: {
    en: "Show compare diff for {repoRelativePath}",
    ko: "{repoRelativePath}의 비교 결과를 Diff로 보기",
  },
} satisfies Messages;
