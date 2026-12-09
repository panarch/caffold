// JSON a code block shows re-indented: a whole JSON object or array, or JSON
// Lines of two or more. The browser's parser only decides whether the text is
// JSON, and only text it accepts is re-indented. The text keeps its own
// characters and only the whitespace outside its strings is rewritten, so
// numbers too large for JavaScript, repeated keys, key order, and escapes read
// as written.

const INDENT = "  ";

// `text` re-indented two spaces to a level, its JSON Lines records apart by a
// blank line. Null when it is neither, or when re-indenting changes nothing.
export function formatJson(text: string): string | null {
  const source = text.trim();
  if (!startsJsonContainer(source)) {
    return null;
  }
  let formatted: string;
  if (isJsonContainer(source)) {
    formatted = reindent(source);
  } else {
    const records = jsonLinesRecords(source);
    if (!records) {
      return null;
    }
    formatted = records.map(reindent).join("\n\n");
  }
  return formatted === source.replaceAll("\r\n", "\n") ? null : formatted;
}

// Two or more lines, blank ones aside, each a JSON object or array.
function jsonLinesRecords(source: string) {
  const lines = source
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  return lines.length > 1 && lines.every(isJsonContainer) ? lines : null;
}

// JSON text that starts with `{` or `[` is an object or an array.
function isJsonContainer(source: string) {
  if (!startsJsonContainer(source)) {
    return false;
  }
  try {
    JSON.parse(source);
    return true;
  } catch {
    return false;
  }
}

function startsJsonContainer(source: string) {
  return source.startsWith("{") || source.startsWith("[");
}

// After an opening bracket or a comma, the next token starts a line of its
// own; a closing bracket right after its opening one stays beside it.
function reindent(json: string) {
  const out: string[] = [];
  let depth = 0;
  let breakPending = false;
  let at = 0;
  while (at < json.length) {
    const char = json[at];
    if (char === " " || char === "\t" || char === "\n" || char === "\r") {
      at += 1;
      continue;
    }
    if (char === "}" || char === "]") {
      depth -= 1;
      if (!breakPending) {
        out.push("\n", INDENT.repeat(depth));
      }
      breakPending = false;
      out.push(char);
      at += 1;
      continue;
    }
    if (breakPending) {
      out.push("\n", INDENT.repeat(depth));
      breakPending = false;
    }
    if (char === '"') {
      const end = stringEnd(json, at);
      out.push(json.slice(at, end));
      at = end;
      continue;
    }
    if (char === "{" || char === "[") {
      depth += 1;
      breakPending = true;
    } else if (char === ",") {
      breakPending = true;
    }
    out.push(char === ":" ? ": " : char);
    at += 1;
  }
  return out.join("");
}

// Where the string opening at `start` ends, past its closing quote.
function stringEnd(json: string, start: number) {
  let at = start + 1;
  while (json[at] !== '"') {
    at += json[at] === "\\" ? 2 : 1;
  }
  return at + 1;
}
