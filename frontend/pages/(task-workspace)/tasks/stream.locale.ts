import type { Messages } from "#app/localization.js";

export const copy = {
  liveSubscriptionDidNotProvideLifecycleHandle: {
    en: "Live subscription did not provide a lifecycle handle.",
    ko: "실시간 구독에서 수명 주기 핸들을 받지 못했습니다.",
    ja: "ライブサブスクリプションにはライフサイクルハンドルが提供されていません。",
    es: "La suscripción en vivo no proporcionó un identificador de ciclo de vida.",
    "zh-Hans": "实时订阅没有提供生命周期手柄。",
    "zh-Hant": "實時訂閱沒有提供生命週期控制。",
  },
  taskStreamReconciliationFailed: {
    en: "Task stream reconciliation failed.",
    ko: "작업 스트림을 동기화하지 못했습니다.",
    ja: "タスクストリームの照合に失敗しました。",
    es: "La reconciliación del flujo de tareas falló.",
    "zh-Hans": "任务流核对失败。",
    "zh-Hant": "任務流對賬失敗。",
  },
} satisfies Messages;
