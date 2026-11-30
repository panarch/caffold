import { requestJson } from "./request.js";

// A terminal belongs to one Task or one Section. Starts the subject's shell at
// the given size.
export async function openTerminal({
  subject,
  cwd,
  cols,
  rows,
}: {
  subject: TerminalSubject;
  cwd: string;
  cols: number;
  rows: number;
}) {
  return requestJson(
    "/api/terminal",
    {},
    {
      method: "POST",
      body: { ...terminalSubjectFields(subject), cwd, cols, rows },
      expectJson: false,
    },
  );
}

export async function killTerminal(subject: TerminalSubject) {
  return requestJson("/api/terminal", terminalSubjectFields(subject), {
    method: "DELETE",
    expectJson: false,
  });
}

// Where a screen attaches to the subject's terminal: `take` to be its one
// screen, `resume` only if it already was; `tab` names the browser tab.
export function terminalSocketUrl(
  subject: TerminalSubject,
  {
    mode,
    tab,
    cols,
    rows,
  }: { mode: string; tab: string; cols: number; rows: number },
) {
  const url = new URL("/api/terminal/socket", window.location.origin);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  for (const [key, value] of Object.entries({
    ...terminalSubjectFields(subject),
    mode,
    tab,
    cols,
    rows,
  })) {
    url.searchParams.set(key, `${value}`);
  }
  return url.href;
}

// A terminal belongs to one Task or one Section.
export interface TerminalSubject {
  kind: "task" | "section";
  id: string;
}

function terminalSubjectFields(subject: TerminalSubject | null | undefined) {
  return subject?.kind === "section"
    ? { section: `${subject.id ?? ""}` }
    : { task: `${subject?.id ?? ""}` };
}
