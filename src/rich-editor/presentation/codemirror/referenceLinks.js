// Reference links and footnotes in the rich editor (#42, #50).
//
// The document's definitions are kept in a state field (rebuilt when an edit
// could change them), so drawing a line or following a click never scans the
// whole document. On a line without the caret:
//
//   [text][ref], [text][], [ref]  show "text" as a link to the defined URL;
//                                 without a definition they stay as written
//   text[^1]                      a superscript number; hover shows the note,
//                                 a click moves to its definition
//   text^[note]                   a superscript number; a click shows the note
//   [^1]: note                    "1." and a ↩ back to the first reference
//
// The caret's line shows the Markdown; Cmd/Ctrl+click follows it there.
// Exports list the footnotes at the end of the document, as GitHub does.
import { StateField } from "@codemirror/state";
import { Decoration, EditorView, WidgetType } from "@codemirror/view";
import {
  collectReferences,
  findReferenceSpans,
  footnoteNumber,
} from "../../../markdown/references.js";

// Characters an edit must touch to change what is defined or referenced. An
// edit without them (and without a new or removed line) keeps the index.
const REFERENCE_CHARACTERS = /[[\]^`~\\\n]/;

export const referenceIndexField = StateField.define({
  create(state) {
    return buildIndex(state.doc);
  },
  update(index, transaction) {
    if (!transaction.docChanged) {
      return index;
    }
    let relevant = transaction.startState.doc.lines !== transaction.state.doc.lines;
    transaction.changes.iterChanges((fromA, toA, fromB, toB, inserted) => {
      if (relevant) {
        return;
      }
      const before = transaction.startState.doc;
      const removed = before.sliceString(fromA, toA);
      // A changed line may now (or no longer) be a definition even when the
      // typed text is plain, e.g. a definition's URL or a footnote's text.
      const lineBefore = before.lineAt(fromA).text;
      const lineAfter = transaction.state.doc.lineAt(fromB).text;
      relevant =
        REFERENCE_CHARACTERS.test(removed) ||
        REFERENCE_CHARACTERS.test(inserted.toString()) ||
        /^ {0,3}\[/.test(lineBefore) ||
        /^ {0,3}\[/.test(lineAfter) ||
        /^(?: {4}|\t)/.test(lineAfter);
    });
    return relevant ? buildIndex(transaction.state.doc) : index;
  },
});

function buildIndex(doc) {
  const lines = [];
  for (let number = 1; number <= doc.lines; number += 1) {
    lines.push(doc.line(number).text);
  }
  return collectReferences(lines);
}

export function getReferenceIndex(state) {
  return state.field(referenceIndexField, false) ?? null;
}

// The reference spans of a document line, or none inside code.
export function referenceSpansOnLine(state, line) {
  const index = getReferenceIndex(state);
  if (!index || index.code?.has(line.number - 1)) {
    return [];
  }
  return findReferenceSpans(line.text, index);
}

// Where a click on a footnote leads: the definition for a reference, the
// first reference for a definition. A document position or null.
export function footnoteTarget(state, key, fromDefinition) {
  const index = getReferenceIndex(state);
  if (!index) {
    return null;
  }
  const place = fromDefinition ? index.firstReference.get(key) : index.footnotes.get(key);
  if (!place || place.line + 1 > state.doc.lines) {
    return null;
  }
  const line = state.doc.line(place.line + 1);
  return Math.min(line.from + (fromDefinition ? place.from : 0), line.to);
}

export function revealFootnote(view, position) {
  if (position === null || position === undefined) {
    return false;
  }
  view.dispatch({
    selection: { anchor: position },
    effects: EditorView.scrollIntoView(position, { y: "center" }),
    userEvent: "select.footnote",
  });
  view.focus();
  return true;
}

const markerMark = Decoration.mark({ class: "cm-markdown-marker" });
const footnoteDefinitionLine = Decoration.line({ class: "cm-footnote-definition-line" });

// Adds the decorations of one line's reference links and footnotes to
// `ranges`, and their extents to `ownedRanges` so the syntax tree pass leaves
// those brackets to them.
export function addReferenceDecorations(state, line, lineFocused, ranges, ownedRanges) {
  const index = getReferenceIndex(state);
  for (const span of referenceSpansOnLine(state, line)) {
    const from = line.from + span.from;
    const to = line.from + span.to;
    ownedRanges.push({ from, to });
    if (span.kind === "link") {
      ranges.push(
        { from, to: line.from + span.textFrom, decoration: markerMark },
        {
          from: line.from + span.textFrom,
          to: line.from + span.textTo,
          decoration: Decoration.mark({
            class: "cm-link cm-reference-link",
            attributes: { title: span.title || span.href },
          }),
        },
        { from: line.from + span.textTo, to, decoration: markerMark },
      );
      continue;
    }
    if (span.kind === "footnote" && !span.defined) {
      ranges.push({
        from,
        to,
        decoration: Decoration.mark({
          class: "cm-footnote-missing",
          attributes: { title: `No footnote [^${span.label}] is defined` },
        }),
      });
      continue;
    }
    const number = footnoteNumber(index, span, line.number - 1);
    if (span.kind === "footnoteDefinition") {
      ranges.push({ from: line.from, to: line.from, decoration: footnoteDefinitionLine });
      if (lineFocused) {
        ranges.push({ from, to, decoration: Decoration.mark({ class: "cm-footnote-source" }) });
        continue;
      }
      ranges.push({
        from,
        to,
        decoration: Decoration.replace({
          widget: new FootnoteLabelWidget(span.key, number ?? span.label),
        }),
      });
      if (number !== null) {
        ranges.push({
          from: line.to,
          to: line.to,
          decoration: Decoration.widget({ side: 1, widget: new FootnoteBackrefWidget(span.key) }),
        });
      }
      continue;
    }
    if (lineFocused) {
      ranges.push({ from, to, decoration: Decoration.mark({ class: "cm-footnote-source" }) });
      continue;
    }
    const text =
      span.kind === "inlineFootnote" ? span.text : index?.footnotes.get(span.key)?.text ?? "";
    ranges.push({
      from,
      to,
      decoration: Decoration.replace({
        widget: new FootnoteRefWidget({
          key: span.kind === "footnote" ? span.key : null,
          number: number ?? span.label,
          text,
        }),
      }),
    });
  }
}

// The reference link or footnote at `offset` of `line`, for a click:
// { href } for a link, { footnote: position } for a footnote.
export function findReferenceAtOffset(state, line, offset, lineFocused) {
  for (const span of referenceSpansOnLine(state, line)) {
    const hitFrom = !lineFocused && span.kind === "link" ? span.textFrom : span.from;
    const hitTo = !lineFocused && span.kind === "link" ? span.textTo : span.to;
    if (offset < hitFrom || offset > hitTo) {
      continue;
    }
    if (span.kind === "link") {
      return { href: span.href, hitFrom, hitTo };
    }
    if (span.kind === "footnote" && span.defined) {
      return { footnote: footnoteTarget(state, span.key, false), hitFrom, hitTo };
    }
    if (span.kind === "footnoteDefinition") {
      const target = footnoteTarget(state, span.key, true);
      if (target !== null) {
        return { footnote: target, hitFrom, hitTo };
      }
    }
  }
  return null;
}

class FootnoteRefWidget extends WidgetType {
  constructor({ key, number, text }) {
    super();
    this.key = key;
    this.number = String(number);
    this.text = text;
  }

  eq(other) {
    return other.key === this.key && other.number === this.number && other.text === this.text;
  }

  toDOM(view) {
    const sup = document.createElement("sup");
    sup.className = this.key ? "cm-footnote-ref" : "cm-footnote-ref cm-footnote-inline";
    sup.textContent = this.number;
    sup.title = this.text;
    sup.setAttribute("role", "link");
    sup.addEventListener("mousedown", (event) => event.preventDefault());
    sup.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (this.key) {
        revealFootnote(view, footnoteTarget(view.state, this.key, false));
        return;
      }
      // An inline footnote has nowhere to go: show its text in place, which
      // also works where there is no hover (touch screens).
      const open = sup.querySelector(".cm-footnote-popover");
      if (open) {
        open.remove();
        return;
      }
      const popover = document.createElement("span");
      popover.className = "cm-footnote-popover";
      popover.textContent = this.text;
      sup.appendChild(popover);
    });
    return sup;
  }

  ignoreEvent() {
    return true;
  }
}

class FootnoteLabelWidget extends WidgetType {
  constructor(key, number) {
    super();
    this.key = key;
    this.number = String(number);
  }

  eq(other) {
    return other.key === this.key && other.number === this.number;
  }

  toDOM(view) {
    const label = document.createElement("span");
    label.className = "cm-footnote-label";
    label.textContent = `${this.number}.`;
    label.addEventListener("mousedown", (event) => event.preventDefault());
    label.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      revealFootnote(view, footnoteTarget(view.state, this.key, true));
    });
    return label;
  }

  ignoreEvent() {
    return true;
  }
}

class FootnoteBackrefWidget extends WidgetType {
  constructor(key) {
    super();
    this.key = key;
  }

  eq(other) {
    return other.key === this.key;
  }

  toDOM(view) {
    const link = document.createElement("span");
    link.className = "cm-footnote-backref";
    link.textContent = "↩";
    link.title = "Back to the reference";
    link.setAttribute("role", "link");
    link.addEventListener("mousedown", (event) => event.preventDefault());
    link.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      revealFootnote(view, footnoteTarget(view.state, this.key, true));
    });
    return link;
  }

  ignoreEvent() {
    return true;
  }
}

// Exports list the footnotes after the text, in number order, the way
// GitHub and markdown-it-footnote render them, and leave the definitions out
// of the text.
export function createFootnoteSectionField({ appendInlineMarkdown }) {
  return StateField.define({
    create(state) {
      return buildFootnoteSection(state, appendInlineMarkdown);
    },
    update(value, transaction) {
      return transaction.docChanged
        ? buildFootnoteSection(transaction.state, appendInlineMarkdown)
        : value;
    },
    provide: (field) => EditorView.decorations.from(field),
  });
}

function buildFootnoteSection(state, appendInlineMarkdown) {
  const index = getReferenceIndex(state);
  if (!index || (index.footnotes.size === 0 && index.inlineFootnotes.length === 0)) {
    return Decoration.none;
  }
  const ranges = [];
  for (const footnote of index.footnotes.values()) {
    const first = state.doc.line(footnote.line + 1);
    let last = first;
    while (last.number < state.doc.lines && /^(?: {4}|\t)\S/.test(state.doc.line(last.number + 1).text)) {
      last = state.doc.line(last.number + 1);
    }
    ranges.push(Decoration.replace({ block: true }).range(first.from, last.to));
  }
  const notes = [
    ...[...index.numbers.entries()].map(([key, number]) => ({
      number,
      text: index.footnotes.get(key)?.text ?? "",
    })),
    ...index.inlineFootnotes.map(({ number, text }) => ({ number, text })),
  ].sort((left, right) => left.number - right.number);
  if (notes.length > 0) {
    ranges.push(
      Decoration.widget({
        block: true,
        side: 1,
        widget: new FootnoteSectionWidget(notes, appendInlineMarkdown),
      }).range(state.doc.length),
    );
  }
  return Decoration.set(ranges, true);
}

class FootnoteSectionWidget extends WidgetType {
  constructor(notes, appendInlineMarkdown) {
    super();
    this.notes = notes;
    this.appendInlineMarkdown = appendInlineMarkdown;
  }

  eq(other) {
    return JSON.stringify(other.notes) === JSON.stringify(this.notes);
  }

  toDOM() {
    const section = document.createElement("section");
    section.className = "cm-footnotes";
    const list = document.createElement("ol");
    for (const note of this.notes) {
      const item = document.createElement("li");
      item.value = note.number;
      this.appendInlineMarkdown(item, note.text);
      list.appendChild(item);
    }
    section.appendChild(list);
    return section;
  }
}
