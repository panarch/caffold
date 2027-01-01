import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

// `button.css` draws a text action, which has an icon before its label. CSS
// cannot require the icon, so each button the style is applied to must call
// `inlineIcon()`, or a helper named `...Icon()`, between its own tags. An icon
// made elsewhere and passed in does not count.

const frontendRoot = fileURLToPath(new URL("../../", import.meta.url));
const config = ts.getParsedCommandLineOfConfigFile(
  `${frontendRoot}tsconfig.json`,
  {},
  { ...ts.sys, onUnRecoverableConfigFileDiagnostic() {} },
);

test("every button drawn with the shared style calls for its icon", () => {
  const styled = config.fileNames.flatMap(styledButtons);

  assert.ok(styled.length > 0);
  assert.deepEqual(styled.filter(({ buttons }) => !buttons.length).map(({ target }) => target), []);
  assert.deepEqual(styled.flatMap(({ buttons }) => buttons.filter(({ icon }) => !icon).map(({ place }) => place)), []);
});

// Each class a module applies the style to, with the buttons of that class.
function styledButtons(fileName) {
  const text = readFileSync(fileName, "utf8");
  if (!text.includes("component-styles/button.css.js")) return [];

  const file = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true);
  const path = relative(frontendRoot, fileName).split("\\").join("/");
  const classes = [];
  const templates = [];
  const icons = [];
  const style = file.statements
    .find((node) => ts.isImportDeclaration(node) && node.moduleSpecifier.text.endsWith("component-styles/button.css.js"))
    .importClause.name.text;

  const visit = (node) => {
    if (ts.isCallExpression(node)) {
      const name = node.expression.getText();
      if (name === "scopedStyle" && node.arguments[0].getText() === style) classes.push(node.arguments[1].text.slice(1));
      if (name.endsWith("Icon")) icons.push(node.getStart());
    }
    if (ts.isTaggedTemplateExpression(node) && node.tag.getText() === "html") templates.push(node.template);
    ts.forEachChild(node, visit);
  };
  visit(file);

  const elements = templates.flatMap(elementsOf);
  return classes.map((name) => ({
    target: `${path} .${name}`,
    buttons: elements
      .filter((element) => element.classes.includes(name))
      .map(({ start, end }) => ({
        place: `${path}:${file.getLineAndCharacterOfPosition(start).line + 1} .${name}`,
        icon: icons.some((at) => at > start && at < end),
      })),
  }));
}

// The elements in a template's own markup, by their place in the file. The
// expressions are blanked first: what they hold is not this template's markup.
function elementsOf(template) {
  const source = template.getSourceFile().text;
  const offset = template.getStart();
  const markup = (template.templateSpans ?? []).reduce((text, { expression, literal }) => {
    const from = expression.pos - offset;
    const to = literal.getStart() - offset;
    return text.slice(0, from) + "_".repeat(to - from) + text.slice(to);
  }, template.getText());

  return [...markup.matchAll(/<([a-z][\w-]*)(?:"[^"]*"|[^">])*>/g)].map((tag) => {
    const list = tag[0].match(/\sclass=(?:"[^"]*"|[^\s>]+)/d)?.indices[0];
    const start = offset + tag.index;
    return {
      classes: list ? source.slice(start + list[0], start + list[1]).match(/[\w-]+/g) : [],
      start: start + tag[0].length,
      end: offset + markup.indexOf(`</${tag[1]}>`, tag.index),
    };
  });
}
