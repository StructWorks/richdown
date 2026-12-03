// Math in the rich editor (#38), drawn with KaTeX when the `mathPreview`
// setting is on (it is by default).
//
//   $...$, $`...`$          drawn in the line; the caret's line shows the TeX
//   $$ ... $$, ```math      drawn as a block; the block the caret is in shows
//                           its source, like callouts
//
// Read-only views and exports always draw. Blocks are found for the whole
// document in a state field, rebuilt only when an edit could change them.
import { syntaxTree } from "@codemirror/language";
import { StateField } from "@codemirror/state";
import { Decoration, EditorView, WidgetType } from "@codemirror/view";
import { findInlineMath, findMathBlocks } from "../../../markdown/math.js";
import { getFocusSelection } from "../codemirror/pointerSelectionFocus.js";

const MATH_CHARACTERS = /[$`~\n]/;
const CODE_NODES = new Set(["InlineCode", "FencedCode", "CodeBlock", "CodeText", "HTMLBlock", "CommentBlock"]);

export function createMathPreview({
  renderer,
  isEnabled,
  isRefresh,
  requestEditorMeasure,
}) {
  class InlineMathWidget extends WidgetType {
    constructor(tex, source) {
      super();
      this.tex = tex;
      this.source = source;
    }

    eq(other) {
      return other.tex === this.tex;
    }

    toDOM(view) {
      const element = document.createElement("span");
      element.className = "cm-math cm-math-inline";
      renderer.render(element, this.tex, {
        displayMode: false,
        source: this.source,
        onRendered: () => requestEditorMeasure(view),
      });
      return element;
    }

    ignoreEvent() {
      return false;
    }
  }

  class MathBlockWidget extends WidgetType {
    constructor(block) {
      super();
      this.block = block;
    }

    eq(other) {
      return other.block.tex === this.block.tex && other.block.from === this.block.from;
    }

    get estimatedHeight() {
      return 56 + Math.max(0, this.block.tex.split("\n").length - 1) * 22;
    }

    toDOM(view) {
      const element = document.createElement("div");
      element.className = "cm-math cm-math-block";
      renderer.render(element, this.block.tex, {
        displayMode: true,
        source: view.state.sliceDoc(this.block.from, this.block.to),
        onRendered: () => requestEditorMeasure(view),
      });
      element.addEventListener("mousedown", (event) => event.preventDefault());
      element.addEventListener("click", (event) => {
        event.preventDefault();
        if (view.state.readOnly) {
          return;
        }
        // Into the source: the first line inside the block.
        const { doc } = view.state;
        const first = doc.lineAt(this.block.from);
        const target =
          this.block.fromLine === this.block.toLine ? first : doc.line(Math.min(first.number + 1, doc.lines));
        view.dispatch({ selection: { anchor: target.from }, scrollIntoView: true });
        view.focus();
      });
      return element;
    }

    ignoreEvent() {
      return false;
    }
  }

  const mathBlockField = StateField.define({
    create(state) {
      const blocks = findBlocks(state.doc);
      return { blocks, decorations: buildBlockDecorations(state, blocks) };
    },
    update(value, transaction) {
      let { blocks } = value;
      if (transaction.docChanged) {
        blocks = mayChangeMath(transaction)
          ? findBlocks(transaction.state.doc)
          : blocks.map((block) => ({
              ...block,
              from: transaction.changes.mapPos(block.from, 1),
              to: transaction.changes.mapPos(block.to, -1),
            }));
      }
      if (
        !transaction.docChanged &&
        !transaction.selection &&
        !transaction.effects.length &&
        !isRefresh(transaction)
      ) {
        return value;
      }
      return { blocks, decorations: buildBlockDecorations(transaction.state, blocks) };
    },
    provide: (field) => EditorView.decorations.from(field, (value) => value.decorations),
  });

  function findBlocks(doc) {
    // Most documents have no math; skip the line split for them.
    const text = doc.toString();
    if (!text.includes("$$") && !/^ {0,3}(`{3,}|~{3,})\s*math\b/im.test(text)) {
      return [];
    }
    const lines = text.split("\n");
    return findMathBlocks(lines).map((block) => ({
      ...block,
      from: doc.line(block.fromLine + 1).from,
      to: doc.line(block.toLine + 1).to,
    }));
  }

  function mayChangeMath(transaction) {
    if (transaction.startState.doc.lines !== transaction.state.doc.lines) {
      return true;
    }
    let relevant = false;
    transaction.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
      relevant ||=
        MATH_CHARACTERS.test(transaction.startState.doc.sliceString(fromA, toA)) ||
        MATH_CHARACTERS.test(inserted.toString()) ||
        // Typing inside a block changes its TeX.
        transaction.startState.field(mathBlockField).blocks.some(
          (block) => fromA <= block.to && toA >= block.from,
        );
    });
    return relevant;
  }

  // The blocks drawn as formulas: all of them in read-only views, the rest
  // when the caret is outside.
  function previewedBlocks(state) {
    if (!isEnabled()) {
      return [];
    }
    const blocks = state.field(mathBlockField, false)?.blocks ?? [];
    if (state.readOnly) {
      return blocks;
    }
    const heads = getFocusSelection(state).ranges.map((range) => range.head);
    return blocks.filter((block) => !heads.some((head) => head >= block.from && head <= block.to));
  }

  function buildBlockDecorations(state, blocks) {
    if (!isEnabled() || blocks.length === 0) {
      return Decoration.none;
    }
    const heads = state.readOnly ? [] : getFocusSelection(state).ranges.map((range) => range.head);
    const ranges = [];
    for (const block of blocks) {
      if (heads.some((head) => head >= block.from && head <= block.to)) {
        continue;
      }
      ranges.push(
        Decoration.replace({ block: true, widget: new MathBlockWidget(block) }).range(
          block.from,
          block.to,
        ),
      );
    }
    return Decoration.set(ranges, true);
  }

  // Inline math of one line: drawn off the caret's line, the TeX marked on it.
  function addInlineMathDecorations(state, line, lineFocused, ranges) {
    if (!isEnabled() || !line.text.includes("$")) {
      return;
    }
    const blocks = state.field(mathBlockField, false)?.blocks ?? [];
    if (blocks.some((block) => line.from >= block.from && line.to <= block.to)) {
      return;
    }
    for (const math of findInlineMath(line.text)) {
      const from = line.from + math.from;
      const to = line.from + math.to;
      if (isInsideCode(state, from)) {
        continue;
      }
      ranges.push({
        from,
        to,
        decoration: lineFocused
          ? Decoration.mark({ class: "cm-math-source" })
          : Decoration.replace({
              widget: new InlineMathWidget(math.tex, line.text.slice(math.from, math.to)),
            }),
      });
    }
  }

  // Up/Down from the line next to a drawn block step into its source.
  function findBlockEntry(state, neighbor, forward) {
    const block = previewedBlocks(state).find((candidate) =>
      forward ? candidate.from === neighbor.from : candidate.to === neighbor.to,
    );
    if (!block) {
      return null;
    }
    const first = state.doc.lineAt(block.from).number;
    const last = state.doc.lineAt(block.to).number;
    return {
      lineNumber: forward ? Math.min(first + 1, last) : Math.max(last - 1, first),
      effects: [],
    };
  }

  return {
    mathBlockField,
    previewedBlocks,
    addInlineMathDecorations,
    findBlockEntry,
  };
}

function isInsideCode(state, position) {
  for (let node = syntaxTree(state).resolveInner(position, 1); node; node = node.parent) {
    if (CODE_NODES.has(node.name)) {
      return true;
    }
  }
  return false;
}
