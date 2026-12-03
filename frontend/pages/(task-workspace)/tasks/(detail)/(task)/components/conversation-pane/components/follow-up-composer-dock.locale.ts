import type { Messages } from "#app/localization.js";

export const copy = {
  sendAnotherPromptTask: {
    en: "Send another prompt to this task",
    ko: "이 작업에 후속 프롬프트 보내기",
    ja: "このタスクに別のプロンプトを送信する",
    es: "Enviar otro mensaje a esta tarea",
    "zh-Hans": "向这个任务发送另一个提示",
    "zh-Hant": "向這個任務傳送另一個提示",
  },
  sendPrompt: {
    en: "Send prompt",
    ko: "프롬프트 보내기",
    ja: "プロンプトを送信する",
    es: "Enviar mensaje urgente",
    "zh-Hans": "发送提示",
    "zh-Hant": "傳送提示",
  },
  openCurrentWorkspaceOwner: {
    en: "Open the current workspace owner",
    ko: "현재 작업 공간의 소유 화면 열기",
    ja: "ワークスペースを使用中のタスクを開く",
    es: "Abrir al propietario del espacio de trabajo actual",
    "zh-Hans": "打开当前工作区所有者",
    "zh-Hant": "開啟當前工作區所有者",
  },
  openCurrentTask: {
    en: "Open the current Task",
    ko: "현재 작업 열기",
    ja: "現在のタスクを開きます。",
    es: "Abrir la tarea actual",
    "zh-Hans": "打开当前的任务",
    "zh-Hant": "開啟當前的任務",
  },
  followUpPrompt: {
    en: "Follow-up prompt",
    ko: "후속 프롬프트",
    ja: "フォローアップのプロンプト",
    es: "Solicitud de seguimiento",
    "zh-Hans": "后续提示",
    "zh-Hant": "跟進提示",
  },
  readOnlyWorktree: {
    en: "This worktree belongs to another Task. You can read this conversation.",
    ko: "이 워크트리는 다른 작업에서 사용 중입니다. 이 대화는 읽을 수 있습니다.",
    ja: "このワークツリーは別のタスクが使用しています。この会話は閲覧できます。",
    es: "Este árbol de trabajo pertenece a otra tarea. Puedes leer esta conversación.",
    "zh-Hans": "这个工作树属于另一个任务。你可以阅读这个对话。",
    "zh-Hant": "這個工作樹屬於另一個任務。你可以閱讀這段對話。",
  },
} satisfies Messages;
