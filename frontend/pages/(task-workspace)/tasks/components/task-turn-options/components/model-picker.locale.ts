import type { Messages } from "#app/localization.js";

export const copy = {
  modelOptions: {
    en: "Model options",
    ko: "모델 옵션",
    ja: "モデルオプション",
    es: "Opciones de modelos",
  },
  model: { en: "Model", ko: "모델", ja: "モデル", es: "Modelo" },
  reasoning: { en: "Reasoning", ko: "추론", ja: "論拠", es: "Razonamiento" },
  chooseChosen: {
    en: "Choose {chosen}",
    ko: "{chosen} 선택",
    ja: "{chosen}を選択してください",
    es: "Elija {chosen}",
  },
  initialRestOptions: {
    en: "{initial}{rest} options",
    ko: "{initial}{rest} 옵션",
    ja: "{initial}{rest}オプション",
    es: "Opciones {initial}{rest}",
  },
  modelReasoningAndSpeedCanBeChangedAfterActive: {
    en: "Model, reasoning, and speed can be changed after the active turn finishes.",
    ko: "활성 턴이 끝나면 모델, 추론 수준, 속도를 바꿀 수 있습니다.",
    ja: "アクティブターンが終了した後、モデル、推論、速度を変更できます。",
    es: "El modelo, el razonamiento y la velocidad se pueden cambiar después de que termine la turno activa.",
  },
  loadingModels: {
    en: "Loading models",
    ko: "모델 불러오는 중",
    ja: "モデルを読み込み中",
    es: "Cargando modelos",
  },
  modelsCouldNotBeLoadedUnavailableReason: {
    en: "Models could not be loaded. {unavailableReason}",
    ko: "모델을 불러오지 못했습니다. {unavailableReason}",
    ja: "モデルを読み込めませんでした。{unavailableReason}",
    es: "No se pudieron cargar los modelos. {unavailableReason}",
  },
  providers: {
    en: "Providers",
    ko: "제공자",
    ja: "プロバイダー",
    es: "Proveedores",
  },
  provider: { en: "Provider", ko: "제공자", ja: "プロバイダ", es: "Proveedor" },
  continueWithLabel: {
    en: "Continue with {label}",
    ko: "{label}로 계속",
    ja: "{label}で続行します",
    es: "Continuar con {label}",
  },
  startNewTaskInSameDirectoryLabelReadsConversation: {
    en: "Start a new Task in the same directory. {label} reads this conversation and the current files, then summarizes the situation.",
    ko: "같은 디렉터리에서 새 작업을 시작합니다. {label} 에이전트가 이 대화와 현재 파일을 읽고 상황을 요약합니다.",
    ja: "同じディレクトリで新しいタスクを開始します。{label}はこの会話と現在のファイルを読み取り、状況を要約します。",
    es: "Inicie una nueva tarea en el mismo directorio. {label} lee esta conversación y los archivos actuales, luego resume la situación.",
  },
  models: { en: "Models", ko: "모델", ja: "モデル", es: "Modelos" },
  unavailable: {
    en: "Unavailable",
    ko: "사용 불가",
    ja: "利用できません",
    es: "No disponible",
  },
  reasoningLevel: {
    en: "Reasoning level",
    ko: "추론 수준",
    ja: "推論レベル",
    es: "Nivel de razonamiento",
  },
  speed: { en: "Speed", ko: "속도", ja: "スピード", es: "Velocidad" },
  normal: { en: "Normal", ko: "보통", ja: "ノルマル", es: "Normal" },
  loadingModels2: {
    en: "Loading models...",
    ko: "모델 불러오는 중…",
    ja: "モデルを読み込んでいます…",
    es: "Cargando modelos…",
  },
  modelsCouldNotBeLoadedReasonReloadPageTry: {
    en: "Models could not be loaded. {reason} Reload the page to try again.",
    ko: "모델을 불러오지 못했습니다. {reason} 다시 시도하려면 페이지를 새로고침하세요.",
    ja: "モデルを読み込めませんでした。{reason}ページを再読み込みしてもう一度試してください。",
    es: "No se pudieron cargar los modelos. {reason} Recargue la página para volver a intentarlo.",
  },
} satisfies Messages;
