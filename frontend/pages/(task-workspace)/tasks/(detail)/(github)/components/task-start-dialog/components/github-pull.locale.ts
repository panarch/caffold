import type { Messages } from "#app/localization.js";

export const copy = {
  pullRequestHead: {
    en: "Pull request head",
    ko: "풀 리퀘스트 헤드",
    ja: "プルリクエストヘッド",
    es: "Cabeza de pull request",
  },
  pullRequestBaseAndHeadRelationship: {
    en: "Pull request base and head relationship",
    ko: "풀 리퀘스트의 기준 및 헤드 관계",
    ja: "プルリクエストベースとヘッドの関係",
    es: "Base de la pull request y relación de cabeza",
  },
  base: { en: "Base", ko: "기준", ja: "ベース", es: "Base" },
  head: { en: "Head", ko: "헤드", ja: "HEAD", es: "HEAD" },
  taskStartsFromExactHeadCommitYourCurrentCheckout: {
    en: "The Task starts from this exact head commit. Your current checkout stays in place.",
    ko: "이 작업은 정확히 이 헤드 커밋에서 시작합니다. 현재 체크아웃은 그대로 유지됩니다.",
    ja: "タスクはこの正確なヘッドコミットから始まります。現在のチェックアウトはそのまま残ります。",
    es: "La tarea comienza desde este commit de cabeza exacto. Su compra actual se mantiene en su lugar.",
  },
  refreshing: {
    en: "Refreshing...",
    ko: "새로 고치는 중…",
    ja: "更新する…",
    es: "Refrescante…",
  },
  refreshPR: {
    en: "Refresh PR",
    ko: "PR 새로고침",
    ja: "PRを更新する",
    es: "Actualizar PR",
  },
  exactPullRequestHeadUnavailableRefreshPRDetailsAnd: {
    en: "The exact pull request head is unavailable. Refresh the PR details and try again.",
    ko: "풀 리퀘스트의 정확한 헤드를 사용할 수 없습니다. PR 상세 정보를 새로 고친 뒤 다시 시도하세요.",
    ja: "正確なプルリクエストヘッドは使用できません。PR詳細を更新してもう一度お試しください。",
    es: "La cabecera exacta de la pull request no está disponible. Actualice los detalles de la PR y vuelva a intentarlo.",
  },
  exactPullRequestHeadCouldNotBePrepared: {
    en: "The exact pull request head could not be prepared.",
    ko: "풀 리퀘스트의 정확한 헤드를 준비하지 못했습니다.",
    ja: "正確なプルリクエストヘッドを準備できませんでした。",
    es: "No se pudo preparar la cabecera exacta de la pull request.",
  },
  exactPullRequestHeadUnavailable: {
    en: "The exact pull request head is unavailable.",
    ko: "풀 리퀘스트의 정확한 헤드를 사용할 수 없습니다.",
    ja: "正確なプルリクエストヘッドは利用できません。",
    es: "La cabecera exacta de la pull request no está disponible.",
  },
  unavailable: {
    en: "Unavailable",
    ko: "사용 불가",
    ja: "利用できません",
    es: "No disponible",
  },
} satisfies Messages;
