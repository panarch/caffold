import type { Messages } from "#app/localization.js";

export const copy = {
  workDetails: {
    en: "Work details",
    ko: "작업 상세 정보",
    ja: "作業の詳細",
    es: "Detalles del trabajo",
  },
  collapse: { en: "Collapse", ko: "접기", ja: "折りたたむ", es: "Contraer" },
  expand: { en: "Expand", ko: "펼치기", ja: "展開", es: "Expandir" },
  collapsed: { en: "Collapsed", ko: "접힘", ja: "崩壊した", es: "Colapsado" },
  expanded: { en: "Expanded", ko: "펼쳐짐", ja: "拡大された", es: "Ampliado" },
  count1Update: {
    en: "1 update",
    ko: "업데이트 1개",
    ja: "1 アップデート",
    es: "1 actualización",
  },
  countUpdates: {
    en: "{count} updates",
    ko: "업데이트 {count}개",
    ja: "{count}のアップデート",
    es: "Actualizaciones de {count}",
  },
  labelOutputOutput: {
    en: "{label} output {output}",
    ko: "{label} 출력 {output}",
    ja: "{label}出力{output}",
    es: "Salida {label} {output}",
  },
  filesChanged: {
    en: "Files changed",
    ko: "변경된 파일",
    ja: "ファイルが変更されました",
    es: "Archivos cambiados",
  },
  thinking: { en: "Thinking", ko: "생각 중", ja: "思考中", es: "Razonando" },
  plan: { en: "Plan", ko: "플랜", ja: "プラン", es: "Plan" },
  error: { en: "Error", ko: "오류", ja: "エラー", es: "Error informático" },
  latestStatusStatus: {
    en: "Latest status: {status}",
    ko: "최근 상태: {status}",
    ja: "最新状況：{status}",
    es: "Último estado: {status}",
  },
  count1FileChangeUpdate: {
    en: "1 file change update",
    ko: "파일 변경 업데이트 1개",
    ja: "1つのファイルの変更更新",
    es: "1 actualización de cambios de archivos",
  },
  lengthFileChangeUpdates: {
    en: "{length} file change updates",
    ko: "파일 변경 업데이트 {length}개",
    ja: "{length}ファイルの変更更新",
    es: "Actualizaciones de cambios de archivo {length}",
  },
  latestChangedFile: {
    en: "Latest: 1 changed file",
    ko: "최근 변경된 파일 1개",
    ja: "最新：1件のファイルが変更されました",
    es: "Último: 1 archivo cambiado",
  },
  latestChangedFiles: {
    en: "Latest: {count} changed files",
    ko: "최근 변경된 파일 {count}개",
    ja: "最新：{count}はファイルを変更しました",
    es: "Último: {count} cambió archivos",
  },
} satisfies Messages;
