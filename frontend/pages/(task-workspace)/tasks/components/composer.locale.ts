import type { Messages } from "#app/localization.js";

export const copy = {
  attachUpMAXATTACHMENTSFiles: {
    en: "Attach up to {MAX_ATTACHMENTS} files.",
    ko: "파일을 최대 {MAX_ATTACHMENTS}개까지 첨부할 수 있습니다.",
  },
  taskPrompt: { en: "Task prompt", ko: "작업 프롬프트" },
  sendPrompt: { en: "Send prompt", ko: "프롬프트 보내기" },
  caffoldServerReconnecting: {
    en: "Caffold server is reconnecting.",
    ko: "Caffold 서버에 다시 연결하고 있습니다.",
  },
  sendingPrompt: { en: "Sending prompt", ko: "프롬프트 전송 중" },
  stopCurrentTurn: { en: "Stop current turn", ko: "현재 턴 중지" },
  finishVoiceInputAndSend: {
    en: "Finish voice input and send",
    ko: "음성 입력을 마치고 보내기",
  },
  cancelUpload: { en: "Cancel upload", ko: "업로드 취소" },
  stoppingCurrentTurn: { en: "Stopping current turn", ko: "현재 턴 중지 중" },
  editNewTaskPrompt: {
    en: "Edit new task prompt",
    ko: "새 작업 프롬프트 편집",
  },
  editFollowUpPrompt: { en: "Edit follow-up prompt", ko: "후속 프롬프트 편집" },
  startingTask: { en: "Starting the task...", ko: "작업 시작 중…" },
  attachFiles: { en: "Attach files", ko: "파일 첨부" },
  cancel: { en: "Cancel", ko: "취소" },
  recordingDurationDuration: {
    en: "Recording duration {duration}",
    ko: "녹음 시간 {duration}",
  },
  cancelVoiceInput: { en: "Cancel voice input", ko: "음성 입력 취소" },
  foldersCannotBeAttached: {
    en: "Folders cannot be attached.",
    ko: "폴더는 첨부할 수 없습니다.",
  },
  nameLargerThan5GB: {
    en: "{name} is larger than 5 GB.",
    ko: "{name} 파일이 5GB를 초과합니다.",
  },
  couldNotReadName: {
    en: "Could not read {name}.",
    ko: "{name} 파일을 읽지 못했습니다.",
  },
  stopRecording: { en: "Stop recording", ko: "녹음 중지" },
  transcribingRecording: {
    en: "Transcribing recording",
    ko: "녹음을 텍스트로 변환하는 중",
  },
  waitingForMicrophoneAccess: {
    en: "Waiting for microphone access",
    ko: "마이크 접근 대기 중",
  },
  checkingVoiceInput: { en: "Checking voice input", ko: "음성 입력 확인 중" },
  voiceInputUnavailable: {
    en: "Voice input unavailable",
    ko: "음성 입력을 사용할 수 없음",
  },
  startVoiceInput: { en: "Start voice input", ko: "음성 입력 시작" },
  setUpVoiceInput: { en: "Set up voice input", ko: "음성 입력 설정" },
  voiceInputUnavailable2: {
    en: "Voice input is unavailable.",
    ko: "음성 입력을 사용할 수 없습니다.",
  },
  couldNotReadImage: {
    en: "Could not read image",
    ko: "이미지를 읽지 못했습니다",
  },
  unnamedFileLargerThan5GB: {
    en: "A file is larger than 5 GB.",
    ko: "파일 하나가 5GB를 초과합니다.",
  },
} satisfies Messages;
