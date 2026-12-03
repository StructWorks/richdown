// @vitest-environment jsdom
import { markdown } from "@codemirror/lang-markdown";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { GFM } from "@lezer/markdown";
import { afterEach, describe, expect, it } from "vitest";

import {
  collectReferences,
  findReferenceSpans,
  normalizeReferenceLabel,
} from "../src/markdown/references.js";
import { createMarkdownRenderer } from "../src/rich-diff/presentation/markdownRenderer.js";
import { findLinkAtClick } from "../src/rich-editor/presentation/codemirror/links.js";
import {
  footnoteTarget,
  referenceIndexField,
} from "../src/rich-editor/presentation/codemirror/referenceLinks.js";
import { createInlineMarkdownSupport } from "../src/rich-editor/presentation/markdown/inlineMarkdown.js";
import { createPreviewHarness } from "./helpers/previewHarness.js";

const DOC = [
  "Reference: [Richdown][repo] and [the docs][] and [Guide].",
  "Footnote: text[^1] and again[^note] and inline^[an aside].",
  "Missing: [^nope] and [nothing][here] and [plain].",
  "",
  "```",
  "[x][repo] [^1]",
  "```",
  "",
  "[repo]: https://github.com/StructWorks/richdown",
  "[The   Docs]: docs/readme.md 'Read me'",
  "[guide]: <guide.md>",
  "[^1]: The first note.",
  "[^note]: A second note",
  "    that continues.",
  "[^unused]: Never referenced.",
].join("\n");

const lines = DOC.split("\n");

describe("collectReferences", () => {
  const references = collectReferences(lines);

  it("collects link definitions with CommonMark label matching", () => {
    expect([...references.links.keys()]).toEqual(["repo", "the docs", "guide"]);
    expect(references.links.get("the docs")).toMatchObject({
      url: "docs/readme.md",
      title: "Read me",
      line: 9,
    });
    expect(references.links.get("guide").url).toBe("guide.md");
    expect(normalizeReferenceLabel("  The \t Docs ")).toBe("the docs");
  });

  it("collects footnote definitions with their continuation lines", () => {
    expect(references.footnotes.get("note")).toMatchObject({
      text: "A second note that continues.",
      line: 12,
    });
    expect(references.footnotes.get("1").markerTo).toBe(5);
  });

  it("numbers footnotes in the order they are first referenced", () => {
    expect(references.numbers.get("1")).toBe(1);
    expect(references.numbers.get("note")).toBe(2);
    // Inline footnotes share the sequence; unreferenced ones get no number.
    expect(references.inlineFootnotes).toEqual([
      { number: 3, text: "an aside", line: 1, from: lines[1].indexOf("^[") },
    ]);
    expect(references.numbers.has("unused")).toBe(false);
    expect(references.firstReference.get("1")).toEqual({ line: 1, from: lines[1].indexOf("[^1]") });
  });

  it("ignores code blocks", () => {
    expect(references.code.has(5)).toBe(true);
    expect(references.firstReference.get("1").line).toBe(1);
  });
});

describe("findReferenceSpans", () => {
  const references = collectReferences(lines);
  const kinds = (text) =>
    findReferenceSpans(text, references).map((span) => [span.kind, text.slice(span.from, span.to)]);

  it("finds the three reference link forms when they are defined", () => {
    expect(findReferenceSpans(lines[0], references).map((span) => [span.form, span.href])).toEqual([
      ["full", "https://github.com/StructWorks/richdown"],
      ["collapsed", "docs/readme.md"],
      ["shortcut", "guide.md"],
    ]);
  });

  it("finds footnote references, defined or not, and inline footnotes", () => {
    expect(kinds(lines[1])).toEqual([
      ["footnote", "[^1]"],
      ["footnote", "[^note]"],
      ["inlineFootnote", "^[an aside]"],
    ]);
    expect(findReferenceSpans(lines[2], references)).toEqual([
      expect.objectContaining({ kind: "footnote", label: "nope", defined: false }),
    ]);
  });

  it("finds a footnote definition's marker", () => {
    expect(kinds("[^1]: The first note.")).toEqual([["footnoteDefinition", "[^1]:"]]);
  });

  it("leaves inline links, images, wikilinks, code, callouts and definitions alone", () => {
    expect(kinds("[repo](x.md) ![repo][repo] [[repo]] `[repo]` > [!repo]")).toEqual([]);
    expect(kinds("[repo]: https://example.com")).toEqual([]);
    expect(kinds("- [ ] task")).toEqual([]);
  });

  it("follows CommonMark when the second label is not defined", () => {
    // [text][label] links with the label's definition, whatever the text.
    expect(kinds("[missing][repo]")).toEqual([["link", "[missing][repo]"]]);
    // [repo] followed by a label is not a shortcut link of its own.
    expect(kinds("[repo][missing]")).toEqual([]);
    expect(kinds("[x][missing][repo]")).toEqual([["link", "[missing][repo]"]]);
  });
});

describe("reference links and footnotes in the editor", () => {
  let harness;
  afterEach(() => harness?.destroy());

  // On the blank line before the code block, away from every reference.
  const caretAtEnd = () => ({ anchor: DOC.indexOf("\n\n") + 1 });

  it("draws defined reference links as links and hides their labels", () => {
    harness = createPreviewHarness({ doc: DOC, selection: caretAtEnd() });
    const links = harness.entries().filter((entry) => entry.className?.includes("cm-reference-link"));
    expect(links.map((entry) => harness.view.state.sliceDoc(entry.from, entry.to))).toEqual([
      "Richdown",
      "the docs",
      "Guide",
    ]);
    expect(links[0].spec.attributes.title).toBe("https://github.com/StructWorks/richdown");
  });

  it("leaves brackets without a definition as plain text", () => {
    harness = createPreviewHarness({ doc: DOC, selection: caretAtEnd() });
    const line = harness.view.state.doc.line(3);
    const styled = harness
      .entries()
      .filter((entry) => entry.from >= line.from && entry.to <= line.to)
      .map((entry) => entry.className);
    expect(styled).not.toContain("cm-link");
    expect(styled).not.toContain("cm-markdown-marker");
    expect(styled).toContain("cm-footnote-missing");
  });

  it("draws footnote references as numbers and definitions with a way back", () => {
    harness = createPreviewHarness({ doc: DOC, selection: caretAtEnd() });
    const refs = harness.entries().filter((entry) => entry.name === "FootnoteRefWidget");
    expect(refs.map((entry) => entry.widget.number)).toEqual(["1", "2", "3"]);
    expect(refs[0].widget.text).toBe("The first note.");
    expect(refs[2].widget.text).toBe("an aside");

    const labels = harness.entries().filter((entry) => entry.name === "FootnoteLabelWidget");
    expect(labels.map((entry) => entry.widget.number)).toEqual(["1", "2", "unused"]);
    expect(harness.widgetNames().filter((name) => name === "FootnoteBackrefWidget")).toHaveLength(2);
    expect(harness.lineClasses()).toContain("cm-footnote-definition-line");
  });

  it("shows the Markdown on the caret's line", () => {
    harness = createPreviewHarness({ doc: DOC, selection: { anchor: DOC.indexOf("Footnote") } });
    const line = harness.view.state.doc.line(2);
    const onLine = harness.entries().filter((entry) => entry.from >= line.from && entry.to <= line.to);
    expect(onLine.some((entry) => entry.name === "FootnoteRefWidget")).toBe(false);
    expect(onLine.filter((entry) => entry.className === "cm-footnote-source")).toHaveLength(3);
  });

  it("moves between a footnote reference and its definition", () => {
    harness = createPreviewHarness({ doc: DOC, selection: caretAtEnd(), attach: true });
    const { view } = harness;
    const widget = harness.entries().find((entry) => entry.name === "FootnoteRefWidget").widget;
    widget.toDOM(view).click();
    expect(view.state.selection.main.head).toBe(view.state.doc.line(12).from);

    // The caret's line shows its Markdown, so leave it first.
    view.dispatch({ selection: caretAtEnd() });
    const back = harness.entries().find((entry) => entry.name === "FootnoteBackrefWidget").widget;
    back.toDOM(view).click();
    expect(view.state.selection.main.head).toBe(DOC.indexOf("[^1]"));
  });

  it("opens an inline footnote's text in place", () => {
    harness = createPreviewHarness({ doc: DOC, selection: caretAtEnd() });
    const widget = harness.entries().filter((entry) => entry.name === "FootnoteRefWidget")[2].widget;
    const dom = widget.toDOM(harness.view);
    dom.click();
    expect(dom.querySelector(".cm-footnote-popover").textContent).toBe("an aside");
    dom.click();
    expect(dom.querySelector(".cm-footnote-popover")).toBeNull();
  });

  it("updates numbers when references change", () => {
    harness = createPreviewHarness({ doc: DOC, selection: caretAtEnd() });
    const { view } = harness;
    view.dispatch({ changes: { from: 0, insert: "First[^note] " } });
    const refs = harness.entries().filter((entry) => entry.name === "FootnoteRefWidget");
    expect(refs.map((entry) => entry.widget.number)).toEqual(["1", "2", "1", "3"]);
    // Typing plain text keeps the index as it was.
    const before = view.state.field(referenceIndexField);
    view.dispatch({ changes: { from: view.state.doc.line(4).from, insert: "abc" } });
    expect(view.state.field(referenceIndexField)).toBe(before);
  });

  it("lists footnotes at the end of an export", () => {
    harness = createPreviewHarness({ doc: DOC, readOnly: true, exportMode: true });
    const section = harness.entries().find((entry) => entry.name === "FootnoteSectionWidget");
    const dom = section.widget.toDOM();
    expect([...dom.querySelectorAll("li")].map((item) => [item.value, item.textContent])).toEqual([
      [1, "The first note."],
      [2, "A second note that continues."],
      [3, "an aside"],
    ]);
    const hidden = harness.entries().filter((entry) => entry.spec.block && !entry.widget);
    expect(hidden.map((entry) => harness.view.state.sliceDoc(entry.from, entry.to))).toEqual([
      "[^1]: The first note.",
      "[^note]: A second note\n    that continues.",
      "[^unused]: Never referenced.",
    ]);
  });
});

describe("clicking reference links and footnotes", () => {
  const views = [];
  afterEach(() => views.splice(0).forEach((view) => view.destroy()));

  function viewAt(doc, position, caret = doc.length) {
    const view = new EditorView({
      state: EditorState.create({
        doc,
        selection: { anchor: caret },
        extensions: [markdown({ extensions: GFM }), referenceIndexField],
      }),
    });
    views.push(view);
    view.posAtCoords = () => position;
    view.coordsAtPos = (pos) => ({ left: pos, right: pos + 1, top: 0, bottom: 10 });
    return view;
  }

  const click = (view, position) =>
    findLinkAtClick(view, { clientX: position, clientY: 5, target: document.createElement("span") });

  it("opens the defined URL of a reference link", () => {
    const position = DOC.indexOf("Richdown");
    expect(click(viewAt(DOC, position), position)).toEqual({
      href: "https://github.com/StructWorks/richdown",
      position,
    });
    const guide = DOC.indexOf("Guide");
    expect(click(viewAt(DOC, guide), guide).href).toBe("guide.md");
  });

  it("does nothing for brackets without a definition or inside code", () => {
    const plain = DOC.indexOf("plain");
    expect(click(viewAt(DOC, plain), plain)).toBeNull();
    const code = DOC.indexOf("[x][repo]") + 1;
    expect(click(viewAt(DOC, code), code)).toBeNull();
  });

  it("goes from a footnote to its definition and back", () => {
    const reference = DOC.indexOf("[^1]");
    const view = viewAt(DOC, reference);
    expect(click(view, reference).footnote).toBe(view.state.doc.line(12).from);
    const definition = view.state.doc.line(12).from + 1;
    expect(click(viewAt(DOC, definition), definition).footnote).toBe(reference);
    expect(footnoteTarget(view.state, "nope", false)).toBeNull();
  });

  it("only follows the label of a link on a line without the caret", () => {
    const label = DOC.indexOf("[repo]") + 1;
    expect(click(viewAt(DOC, label), label)).toBeNull();
    // On the caret's line the whole source is the link.
    expect(click(viewAt(DOC, label, 0), label).href).toBe("https://github.com/StructWorks/richdown");
  });
});

describe("references in table cells and callouts", () => {
  it("renders reference links and footnotes with the document's definitions", () => {
    const references = collectReferences(lines);
    const messages = [];
    const revealed = [];
    const { appendInlineMarkdown } = createInlineMarkdownSupport({
      postMessage: (message) => messages.push(message),
      requestEditorMeasure: () => {},
      getReferenceIndex: () => references,
      revealFootnote: (key) => revealed.push(key),
    });
    const cell = document.createElement("td");
    appendInlineMarkdown(cell, "See [Richdown][repo], [x][nothing], note[^1] and ^[an aside].");
    expect(cell.querySelector("a").textContent).toBe("Richdown");
    expect(cell.textContent).toContain("[x][nothing]");
    const sups = [...cell.querySelectorAll("sup")];
    expect(sups.map((sup) => sup.textContent)).toEqual(["1", "3"]);
    cell.querySelector("a").click();
    sups[0].click();
    expect(messages).toEqual([{ type: "openLink", href: "https://github.com/StructWorks/richdown" }]);
    expect(revealed).toEqual(["1"]);
  });
});

describe("references in Richdown Diff", () => {
  const { analyzeMarkdownLines, renderMarkdownLine } = createMarkdownRenderer({
    hljs: { getLanguage: () => false },
    registerCopyPayload: () => "0",
  });
  const meta = analyzeMarkdownLines(lines);
  const render = (index) => renderMarkdownLine(lines[index], meta.get(index + 1), meta.references);

  it("links reference links and numbers footnotes", () => {
    expect(render(0)).toContain(
      '<a href="#" data-href="https://github.com/StructWorks/richdown" title="https://github.com/StructWorks/richdown">Richdown</a>',
    );
    expect(render(1)).toContain('<sup class="rdiff-footnote" title="The first note.">1</sup>');
    expect(render(1)).toContain('<sup class="rdiff-footnote" title="an aside">3</sup>');
    expect(render(2)).toContain("[^nope]");
    expect(render(2)).toContain("[plain]");
  });

  it("draws footnote definitions with their number", () => {
    expect(render(11)).toBe(
      '<div class="rdiff-footnote-definition"><span class="rdiff-footnote-label">1.</span> The first note.</div>',
    );
  });
});
