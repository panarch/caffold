import type { Messages } from "#app/localization.js";

export const copy = {
  liveSubscriptionDidNotProvideLifecycleHandle: {
    en: "Live subscription did not provide a lifecycle handle.",
    ko: "실시간 구독에서 수명 주기 핸들을 받지 못했습니다.",
    ja: "ライブサブスクリプションにはライフサイクルハンドルが提供されていません。",
    es: "La suscripción en vivo no proporcionó un identificador de ciclo de vida.",
  },
  taskStreamReconciliationFailed: {
    en: "Task stream reconciliation failed.",
    ko: "작업 스트림을 동기화하지 못했습니다.",
    ja: "タスクストリームの照合に失敗しました。",
    es: "La reconciliación del flujo de tareas falló.",
  },
} satisfies Messages;
