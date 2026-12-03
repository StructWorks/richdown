// Shows whitespace that is easy to miss: full-width spaces (U+3000), tabs,
// and spaces at the end of a line. Two or more spaces at the end of a line
// followed by more text are a Markdown line break, which gets its own mark.
//
// Off unless the `showWhitespace` setting is on. Only the look changes: the
// marks wrap the characters themselves, so the text and the caret are as
// before, and the Japanese lint rule that reports full-width spaces keeps its
// underline (these marks use a box and a background instead).
import { syntaxTree } from "@codemirror/language";
import { Decoration, ViewPlugin } from "@codemirror/view";

const tabMark = Decoration.mark({ class: "cm-ws-tab" });
const ideographicMark = Decoration.mark({ class: "cm-ws-ideographic" });
const trailingMark = Decoration.mark({ class: "cm-ws-trailing" });
const hardBreakMark = Decoration.mark({
  class: "cm-ws-trailing cm-ws-hardbreak",
  attributes: { title: "Line break (two spaces at the end of the line)" },
});

const CODE_NODES = new Set(["FencedCode", "CodeBlock", "CodeText", "HTMLBlock", "CommentBlock"]);

export function createWhitespaceMarkers({ isEnabled, isRefresh }) {
  return ViewPlugin.fromClass(
    class {
      constructor(view) {
        this.decorations = build(view);
      }

      update(update) {
        if (
          update.docChanged ||
          update.viewportChanged ||
          update.transactions.some(isRefresh)
        ) {
          this.decorations = build(update.view);
        }
      }
    },
    { decorations: (plugin) => plugin.decorations },
  );

  function build(view) {
    if (!isEnabled()) {
      return Decoration.none;
    }
    const ranges = [];
    const { doc } = view.state;
    for (const { from, to } of view.visibleRanges) {
      for (let position = from; position <= to; ) {
        const line = doc.lineAt(position);
        for (const mark of findWhitespaceMarks(line.text, {
          nextLineBlank: line.number >= doc.lines || !doc.line(line.number + 1).text.trim(),
          inCode: () => isInsideCode(view.state, line.from),
        })) {
          ranges.push(mark.decoration.range(line.from + mark.from, line.from + mark.to));
        }
        position = line.to + 1;
      }
    }
    return Decoration.set(ranges, true);
  }
}

// The marks of one line: { from, to, decoration }. `nextLineBlank` and
// `inCode()` decide whether trailing spaces are a Markdown line break.
export function findWhitespaceMarks(text, { nextLineBlank = false, inCode = () => false } = {}) {
  const marks = [];
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === "\t") {
      marks.push({ from: index, to: index + 1, decoration: tabMark, kind: "tab" });
    } else if (text[index] === "\u3000") {
      marks.push({ from: index, to: index + 1, decoration: ideographicMark, kind: "ideographic" });
    }
  }
  const trailing = /[ \t\u3000]+$/.exec(text);
  if (trailing) {
    const from = trailing.index;
    const hardBreak =
      from > 0 && / {2,}$/.test(trailing[0]) && !nextLineBlank && !inCode();
    marks.push({
      from,
      to: text.length,
      decoration: hardBreak ? hardBreakMark : trailingMark,
      kind: hardBreak ? "hardbreak" : "trailing",
    });
  }
  return marks;
}

function isInsideCode(state, position) {
  for (let node = syntaxTree(state).resolveInner(position, 1); node; node = node.parent) {
    if (CODE_NODES.has(node.name)) {
      return true;
    }
  }
  return false;
}
