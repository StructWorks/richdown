// Obsidian's inline syntax: ==highlights== and %%comments%% (tags are in
// host/obsidianTags.js, which the extension host also uses).
//
//   ==marked text==        a highlight
//   %%not shown%%          a comment, on one line or over several:
//   %%
//   not shown either
//   %%
//
// Code (fenced blocks and inline code) is left alone. DOM-free, so the rich
// editor and the Richdown diff share it.
import { findCodeLineIndexes } from "./references.js";

export { findTags } from "../host/obsidianTags.js";

const HIGHLIGHT = /==([^=\s](?:[^=\n]*?[^=\s])?)==/g;

// Inline code spans blanked out, keeping the length.
export function maskInlineCode(text) {
  return String(text ?? "").replace(/(`+)[^`]*?\1/g, (match) => " ".repeat(match.length));
}

// The highlights on a line: [{ from, to, textFrom, textTo }].
export function findHighlights(text) {
  const highlights = [];
  for (const match of maskInlineCode(text).matchAll(HIGHLIGHT)) {
    highlights.push({
      from: match.index,
      to: match.index + match[0].length,
      textFrom: match.index + 2,
      textTo: match.index + match[0].length - 2,
    });
  }
  return highlights;
}

// Every closed comment of a document, from its lines:
// [{ fromLine, fromColumn, toLine, toColumn }], where the end is just after
// the closing "%%". An unclosed "%%" is shown as written.
export function findComments(lines) {
  const comments = [];
  const code = findCodeLineIndexes(lines);
  let open = null;
  for (let index = 0; index < lines.length; index += 1) {
    if (code.has(index)) {
      continue;
    }
    const text = maskInlineCode(lines[index]);
    let column = text.indexOf("%%");
    while (column >= 0) {
      if (open) {
        comments.push({ ...open, toLine: index, toColumn: column + 2 });
        open = null;
      } else {
        open = { fromLine: index, fromColumn: column };
      }
      column = text.indexOf("%%", column + 2);
    }
  }
  return comments;
}
