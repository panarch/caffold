export function taskIdOf(
  task: { taskId?: string | null; id?: string | null } | null | undefined,
) {
  return `${task?.taskId ?? task?.id ?? ""}`;
}

// The Task a Task detail answers for.
export function taskDetailId(
  detail:
    | {
        taskId?: string | null;
        task?: { taskId?: string | null } | null;
      }
    | null
    | undefined,
) {
  return `${detail?.taskId ?? taskIdOf(detail?.task)}`;
}
