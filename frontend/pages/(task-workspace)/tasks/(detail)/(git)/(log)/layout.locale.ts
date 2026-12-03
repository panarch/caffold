import type { Messages } from "#app/localization.js";

export const copy = {
  oneCommit: {
    en: "{count} commit",
    ko: "커밋 {count}개",
    ja: "{count}コミット",
    es: "{count} commit",
  },
  commits: {
    en: "{count} commits",
    ko: "커밋 {count}개",
    ja: "{count}コミット",
    es: "{count} commits",
  },
  remoteUnavailable: {
    en: "Remote unavailable",
    ko: "원격 연결 불가",
    ja: "リモート不可",
    es: "El mando a distancia no está disponible",
  },
  remoteDefault: {
    en: "remote default",
    ko: "원격 기본값",
    ja: "リモート既定",
    es: "Presupuesto predeterminado remoto",
  },
  upDateWithBranch: {
    en: "Up to date with {branch}",
    ko: "{branch}와 같은 최신 상태",
    ja: "{branch}の最新情報",
    es: "Actualizado con {branch}",
  },
  aheadAheadBehindBehindBranch: {
    en: "{ahead} ahead, {behind} behind {branch}",
    ko: "{branch}보다 {ahead}개 앞서고 {behind}개 뒤처짐",
    ja: "{ahead}先頭、{behind}後方、{branch}",
    es: "{ahead} delante, {behind} detrás de {branch}",
  },
  aheadAheadBranch: {
    en: "{ahead} ahead of {branch}",
    ko: "{branch}보다 {ahead}개 앞섬",
    ja: "{ahead}は{branch}より先です",
    es: "{ahead} por delante de {branch}",
  },
  behindBehindBranch: {
    en: "{behind} behind {branch}",
    ko: "{branch}보다 {behind}개 뒤처짐",
    ja: "{behind}は{branch}の後ろにあります",
    es: "{behind} detrás de {branch}",
  },
} satisfies Messages;
