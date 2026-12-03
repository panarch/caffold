import type { Messages } from "#app/localization.js";

export const copy = {
  loadingCompare: {
    en: "Loading compare...",
    ko: "비교 불러오는 중…",
    ja: "比較を読み込んでいます…",
  },
  noFilesChanged: {
    en: "No files changed.",
    ko: "변경된 파일이 없습니다.",
    ja: "変更されたファイルはありません。",
  },
  compareWithBaseRef: {
    en: "Compare with {baseRef}",
    ko: "{baseRef}와 비교",
    ja: "{baseRef}と比較する",
  },
  chooseComparisonBaseCurrentValue: {
    en: "Choose comparison base (current {value})",
    ko: "비교 기준 선택(현재 {value})",
    ja: "比較元を選択（現在: {value}）",
  },
  chooseComparisonBase: {
    en: "Choose comparison base",
    ko: "비교 기준 선택",
    ja: "比較元を選択",
  },
  baseBaseRef: {
    en: "Base {baseRef}",
    ko: "기준 {baseRef}",
    ja: "ベース: {baseRef}",
  },
  base: { en: "Base", ko: "기준", ja: "ベース" },
  oneFile: {
    en: "{count} file",
    ko: "파일 {count}개",
    ja: "ファイル {count} 件",
  },
  fileCount: {
    en: "{count} files",
    ko: "파일 {count}개",
    ja: "ファイル {count} 件",
  },
  compare: { en: "Compare", ko: "비교", ja: "比較" },
  files: { en: "Files", ko: "파일", ja: "ファイル" },
  vs: { en: "vs", ko: "대비", ja: "対" },
  baseRef: { en: "Base ref", ko: "기준 참조", ja: "ベースの参照" },
  branchComparisonBase: {
    en: "Branch comparison base",
    ko: "브랜치 비교 기준",
    ja: "ブランチの比較元",
  },
  headHeadRef: {
    en: "Head {headRef}",
    ko: "헤드 {headRef}",
    ja: "HEAD: {headRef}",
  },
  head: { en: "Head", ko: "헤드", ja: "HEAD" },
  headRef: { en: "Head ref", ko: "헤드 참조", ja: "HEAD の参照" },
  comparedFiles: {
    en: "Compared files",
    ko: "비교한 파일",
    ja: "比較したファイル",
  },
  chooseNameRefCurrentRef: {
    en: "Choose {name} ref (current {ref})",
    ko: "{name} 참조 선택(현재 {ref})",
    ja: "{name}の参照を選択（現在: {ref}）",
  },
  chooseNameRef: {
    en: "Choose {name} ref",
    ko: "{name} 참조 선택",
    ja: "{name}の参照を選択",
  },
  current: { en: "Current", ko: "현재", ja: "現在" },
  remote: { en: "Remote", ko: "원격", ja: "リモート" },
  local: { en: "Local", ko: "로컬", ja: "ローカル" },
  showCompareDiffForRepoRelativePath: {
    en: "Show compare diff for {repoRelativePath}",
    ko: "{repoRelativePath}의 비교 결과를 Diff로 보기",
    ja: "{repoRelativePath}の比較 Diff を表示",
  },
} satisfies Messages;
