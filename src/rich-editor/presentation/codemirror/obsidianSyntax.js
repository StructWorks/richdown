// Obsidian's inline syntax in the rich editor (#49):
//
//   ==highlight==   drawn with a highlighter background, "==" hidden
//   %%comment%%     faded while editing; left out of read-only views and
//                   exports, as Obsidian leaves it out of reading view
//   #tag #a/b       a tag chip; a click asks the host to open the tag
//                   ("openTag"), Cmd/Ctrl+click on the caret's line
//   text ^block-id  the block id faded (#51)
//
// Comments may run over several lines, so they are found for the whole
// document in a state field (rebuilt only when an edit could change them).
import { syntaxTree } from "@codemirror/language";
import { StateField } from "@codemirror/state";
import { Decoration, EditorView } from "@codemirror/view";
import { findComments, findHighlights, findTags } from "../../../markdown/obsidian.js";

const COMMENT_CHARACTERS = /[%`~\n]/;
const CODE_NODES = new Set(["InlineCode", "FencedCode", "CodeBlock", "CodeText", "HTMLBlock", "CommentBlock"]);

const markerMark = Decoration.mark({ class: "cm-markdown-marker" });
const blockIdMark = Decoration.mark({ class: "cm-block-id" });
// An Obsidian block id ("^id") at the end of a line, which [[note#^id]]
// links and embeds point to.
const BLOCK_ID = /(?:^|\s)(\^[A-Za-z0-9-]+)\s*$/;
const highlightMark = Decoration.mark({ class: "cm-highlight" });
const commentMark = Decoration.mark({ class: "cm-obsidian-comment" });

export const obsidianCommentField = StateField.define({
  create(state) {
    return buildComments(state);
  },
  update(value, transaction) {
    if (!transaction.docChanged) {
      return value;
    }
    let relevant = transaction.startState.doc.lines !== transaction.state.doc.lines;
    transaction.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
      relevant ||=
        COMMENT_CHARACTERS.test(transaction.startState.doc.sliceString(fromA, toA)) ||
        COMMENT_CHARACTERS.test(inserted.toString());
    });
    if (relevant) {
      return buildComments(transaction.state);
    }
    const ranges = value.ranges.map((range) => ({
      from: transaction.changes.mapPos(range.from, 1),
      to: transaction.changes.mapPos(range.to, -1),
    }));
    return { ranges, hidden: buildHidden(transaction.state, ranges) };
  },
  provide: (field) => EditorView.decorations.from(field, (value) => value.hidden),
});

function buildComments(state) {
  const { doc } = state;
  // Most documents have no comments; skip the line split for them.
  const ranges = [];
  if (doc.toString().includes("%%")) {
    const lines = [];
    for (let number = 1; number <= doc.lines; number += 1) {
      lines.push(doc.line(number).text);
    }
    for (const comment of findComments(lines)) {
      ranges.push({
        from: doc.line(comment.fromLine + 1).from + comment.fromColumn,
        to: doc.line(comment.toLine + 1).from + comment.toColumn,
      });
    }
  }
  return { ranges, hidden: buildHidden(state, ranges) };
}

// Read-only views and exports leave comments out. A comment that fills its
// lines takes the lines with it.
function buildHidden(state, ranges) {
  if (!state.readOnly || ranges.length === 0) {
    return Decoration.none;
  }
  const { doc } = state;
  const hidden = [];
  for (const { from, to } of ranges) {
    const first = doc.lineAt(from);
    const last = doc.lineAt(to);
    const wholeLines =
      !first.text.slice(0, from - first.from).trim() && !last.text.slice(to - last.from).trim();
    hidden.push(
      wholeLines
        ? Decoration.replace({ block: true }).range(first.from, last.to)
        : Decoration.replace({}).range(from, to),
    );
  }
  return Decoration.set(hidden, true);
}

export function getObsidianComments(state) {
  return state.field(obsidianCommentField, false)?.ranges ?? [];
}

// Highlights, tags and (while editing) comments of one line.
export function addObsidianDecorations(state, line, ranges) {
  for (const range of getObsidianComments(state)) {
    if (range.to < line.from || range.from > line.to) {
      continue;
    }
    if (!state.readOnly) {
      const from = Math.max(range.from, line.from);
      const to = Math.min(range.to, line.to);
      if (from < to) {
        ranges.push({ from, to, decoration: commentMark });
      }
    }
  }
  const blockId = line.text.includes("^") ? BLOCK_ID.exec(line.text) : null;
  if (blockId) {
    const from = line.from + blockId.index + blockId[0].indexOf("^");
    if (!isInsideCode(state, from)) {
      ranges.push({ from, to: from + blockId[1].length, decoration: blockIdMark });
    }
  }
  if (!line.text.includes("==") && !line.text.includes("#")) {
    return;
  }
  const inComment = (position) =>
    getObsidianComments(state).some((range) => position >= range.from && position < range.to);
  for (const highlight of findHighlights(line.text)) {
    const from = line.from + highlight.from;
    if (isInsideCode(state, from) || inComment(from)) {
      continue;
    }
    ranges.push(
      { from, to: line.from + highlight.textFrom, decoration: markerMark },
      { from: line.from + highlight.textFrom, to: line.from + highlight.textTo, decoration: highlightMark },
      { from: line.from + highlight.textTo, to: line.from + highlight.to, decoration: markerMark },
    );
  }
  for (const tag of findTagsOnLine(state, line)) {
    ranges.push({
      from: line.from + tag.from,
      to: line.from + tag.to,
      decoration: Decoration.mark({
        class: "cm-tag",
        attributes: { "data-tag": tag.tag, title: `#${tag.tag}` },
      }),
    });
  }
}

// The tags of a line outside code and comments.
export function findTagsOnLine(state, line) {
  if (!line.text.includes("#")) {
    return [];
  }
  const comments = getObsidianComments(state);
  return findTags(line.text).filter((tag) => {
    const position = line.from + tag.from;
    return (
      !isInsideCode(state, position) &&
      !isHeadingMark(state, position) &&
      !comments.some((range) => position >= range.from && position < range.to)
    );
  });
}

function isHeadingMark(state, position) {
  return syntaxTree(state).resolveInner(position, 1).name === "HeaderMark";
}

function isInsideCode(state, position) {
  for (let node = syntaxTree(state).resolveInner(position, 1); node; node = node.parent) {
    if (CODE_NODES.has(node.name)) {
      return true;
    }
  }
  return false;
}
