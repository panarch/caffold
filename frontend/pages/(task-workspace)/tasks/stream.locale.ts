import type { Messages } from "#app/localization.js";

export const copy = {
  liveSubscriptionDidNotProvideLifecycleHandle: {
    en: "Live subscription did not provide a lifecycle handle.",
    ko: "실시간 구독에서 수명 주기 핸들을 받지 못했습니다.",
    ja: "ライブサブスクリプションにはライフサイクルハンドルが提供されていません。",
    es: "La suscripción en vivo no proporcionó un identificador de ciclo de vida.",
    "zh-Hans": "实时订阅没有提供生命周期手柄。",
    "zh-Hant": "實時訂閱沒有提供生命週期控制。",
    pt: "A assinatura ao vivo não forneceu uma alça do ciclo de vida.",
    fr: "L'abonnement en direct n'a pas fourni de poignée de cycle de vie.",
    de: "Das Live-Abonnement bot keinen Lifecycle-Handle.",
    it: "L'abbonamento live non ha fornito una maniglia del ciclo di vita.",
    ru: "Прямая подписка не обеспечивала ручку жизненного цикла.",
    ar: "ولم توفر الاشتراكات الحية معالجة لدورة الحياة.",
  },
  taskStreamReconciliationFailed: {
    en: "Task stream reconciliation failed.",
    ko: "작업 스트림을 동기화하지 못했습니다.",
    ja: "タスクストリームの照合に失敗しました。",
    es: "La reconciliación del flujo de tareas falló.",
    "zh-Hans": "任务流核对失败。",
    "zh-Hant": "任務流對賬失敗。",
    pt: "A reconciliação do fluxo de tarefas falhou.",
    fr: "La réconciliation des flux de tâches a échoué.",
    de: "Taskstream-Versöhnung fehlgeschlagen.",
    it: "La riconciliazione del flusso di lavoro è fallita.",
    ru: "Примирение целевого потока провалилось.",
    ar: "فشل تسوية تدفق المهام.",
  },
} satisfies Messages;
