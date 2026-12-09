import assert from "node:assert/strict";
import test from "node:test";

import { formatJson } from "./formatted-json.js";

test("indents a JSON object or array two spaces a level, as the tool input reads", () => {
  for (const value of [
    { noteId: "n-1", contentVersion: 1 },
    [1, "two", null, true, false, -3.5e-7],
    { notes: [], directories: {}, nested: { list: [{ id: 1 }, []] } },
  ]) {
    assert.equal(formatJson(JSON.stringify(value)), JSON.stringify(value, null, 2));
  }
});

test("rewrites only the whitespace outside strings", () => {
  assert.equal(
    formatJson(' \n\t{ "a" :\r\n[1 ,2],"b":{ } }  \n'),
    '{\n  "a": [\n    1,\n    2\n  ],\n  "b": {}\n}',
  );
  assert.equal(
    formatJson(String.raw`{"text":"{ [a, b]: c }","quote":"say \"hi\", then go","slash":"C:\\{dir}\\","spaces":"a  b"}`),
    [
      "{",
      String.raw`  "text": "{ [a, b]: c }",`,
      String.raw`  "quote": "say \"hi\", then go",`,
      String.raw`  "slash": "C:\\{dir}\\",`,
      '  "spaces": "a  b"',
      "}",
    ].join("\n"),
  );
});

test("keeps numbers, repeated keys, key order, and escapes as written", () => {
  assert.equal(
    formatJson(String.raw`{"b":1,"10":2,"2":3,"id":12345678901234567890,"b":1.50,"e":"\u00e9\n"}`),
    [
      "{",
      '  "b": 1,',
      '  "10": 2,',
      '  "2": 3,',
      '  "id": 12345678901234567890,',
      '  "b": 1.50,',
      String.raw`  "e": "\u00e9\n"`,
      "}",
    ].join("\n"),
  );
});

test("leaves JSON already indented this way as it is", () => {
  const indented = JSON.stringify({ name: "Note", tags: ["a"], empty: [] }, null, 2);
  assert.equal(formatJson(indented), null);
  assert.equal(formatJson(`${indented}\n`), null);
  assert.equal(formatJson(indented.replaceAll("\n", "\r\n")), null);
  assert.equal(formatJson("{}"), null);
  assert.equal(formatJson("[]\n"), null);
  assert.equal(
    formatJson(JSON.stringify({ name: "Note" }, null, 4)),
    '{\n  "name": "Note"\n}',
  );
});

test("indents each JSON Lines record and leaves a blank line between them", () => {
  assert.equal(
    formatJson('{"level":"info","id":1}\n\n[1,2]\r\n  {"level":"warn","id":2}  \n'),
    [
      "{",
      '  "level": "info",',
      '  "id": 1',
      "}",
      "",
      "[",
      "  1,",
      "  2",
      "]",
      "",
      "{",
      '  "level": "warn",',
      '  "id": 2',
      "}",
    ].join("\n"),
  );
  assert.equal(formatJson('\n{"only":1}\n'), '{\n  "only": 1\n}');
});

test("leaves text that is not wholly JSON or JSON Lines as it is", () => {
  for (const text of [
    "",
    "123",
    '"{\\"a\\":1}"',
    "true",
    "null",
    '[package]\nname = "caffold"\n',
    "[INFO] starting\n[INFO] done\n",
    '{\n  // the note\n  "a": 1\n}',
    '{"a": 1,}',
    '{"a":1}\n{"b":2}\nDone.',
    '{"a":1}\n2\n',
    'Fetched 2 notes\n{"notes":[]}',
    '{"notes":[]} trailing',
    '{"unterminated": "',
  ]) {
    assert.equal(formatJson(text), null, JSON.stringify(text));
  }
});
