export function taskIdOf(
  task: { threadId?: string | null; id?: string | null } | null | undefined,
) {
  return `${task?.threadId ?? task?.id ?? ""}`;
}

// The Task a Task detail answers for.
export function taskDetailId(
  detail:
    | {
        threadId?: string | null;
        task?: { threadId?: string | null } | null;
      }
    | null
    | undefined,
) {
  return `${detail?.threadId ?? taskIdOf(detail?.task)}`;
}
