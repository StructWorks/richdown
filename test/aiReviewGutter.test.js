// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import {
  createAiReviewGutter,
  describeAiReviewEntry,
} from "../src/rich-editor/presentation/codemirror/aiReviewGutter.js";
import { createPreviewHarness } from "./helpers/previewHarness.js";

const DOC = [
  "# One", //        0
  "agent a", //      1
  "human", //        2
  "## Two", //       3
  "agent b", //      4
  "# Three", //      5
  "agent c", //      6
].join("\n");

const LINES = [
  { line: 1, agent: "Claude Opus 5.5", commit: "abc1234", subject: "Write one" },
  { line: 4, agent: "Copilot", commit: null, subject: null },
  { line: 6, agent: "Claude Opus 5.5", commit: "abc1234", subject: "Write one" },
];

const views = [];

function mount({ lines = LINES, enabled = { value: true } } = {}) {
  const postMessage = vi.fn();
  const gutter = createAiReviewGutter({ postMessage, isEnabled: () => enabled.value });
  const view = new EditorView({
    state: EditorState.create({ doc: DOC, extensions: [gutter.extension] }),
    parent: document.body,
  });
  views.push({ view, gutter });
  gutter.update(view, lines);
  return { gutter, view, postMessage, enabled };
}

function marks(view) {
  return [...view.dom.querySelectorAll(".cm-ai-review-gutter .cm-ai-review-mark")];
}

// jsdom has no layout, so the gutter's click is pinned to a line.
function clickMark(view, lineIndex) {
  view.lineBlockAtHeight = () => view.lineBlockAt(view.state.doc.line(lineIndex + 1).from);
  const element = marks(view)[0];
  element.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, clientX: 5, clientY: 5 }));
  return view.dom.querySelector(".cm-ai-review-menu");
}

function chooseScope(menu, scope) {
  menu.querySelector(`[data-scope="${scope}"]`).dispatchEvent(
    new MouseEvent("click", { bubbles: true }),
  );
}

afterEach(() => {
  for (const { view, gutter } of views.splice(0)) {
    gutter.closeMenu();
    view.destroy();
  }
  document.body.replaceChildren();
});

describe("AI review gutter", () => {
  it("describes who wrote a line and whether it is committed", () => {
    expect(describeAiReviewEntry(LINES[0])).toBe(
      "Written by Claude Opus 5.5 in abc1234 “Write one” — not reviewed yet",
    );
    expect(describeAiReviewEntry(LINES[1])).toBe(
      "Written by Copilot, not committed — not reviewed yet",
    );
    expect(describeAiReviewEntry({ commit: "abc1234" })).toBe(
      "Written by an agent in abc1234 — not reviewed yet",
    );
  });

  it("marks the lines the host sends, with the description as hover text", () => {
    const { view, gutter } = mount();

    expect(marks(view).map((mark) => mark.title)).toEqual(
      LINES.map(describeAiReviewEntry),
    );
    expect(view.dom.querySelectorAll(".cm-ai-review-line")).toHaveLength(3);
    expect(gutter.entries(view).map((entry) => entry.line)).toEqual([1, 4, 6]);
  });

  it("drops malformed lines, duplicates and lines past the end", () => {
    const { view, gutter } = mount({
      lines: [
        { line: 2, agent: "" },
        { line: 2, agent: "Codex" },
        { line: 99, agent: "Codex" },
        { line: -1, agent: "Codex" },
        { line: "3", agent: "Codex" },
        null,
      ],
    });

    expect(gutter.entries(view)).toEqual([
      { line: 2, agent: "an agent", commit: null, subject: null },
    ]);
    gutter.update(view, "not a list");
    expect(marks(view)).toHaveLength(0);
    expect(() => gutter.update(null, LINES)).not.toThrow();
    expect(gutter.entries(null)).toEqual([]);
  });

  it("keeps marks on their lines through edits and drops deleted lines", () => {
    const { view, gutter } = mount();

    view.dispatch({ changes: { from: 0, insert: "new first line\n" } });
    expect(gutter.entries(view).map((entry) => entry.line)).toEqual([2, 5, 7]);

    const line = view.state.doc.line(3);
    view.dispatch({ changes: { from: line.from - 1, to: line.to } });
    expect(gutter.entries(view).map((entry) => entry.line)).toEqual([4, 6]);
  });

  it("hides the marks while the setting is off", () => {
    const { view, enabled } = mount();

    enabled.value = false;
    view.dispatch({});
    expect(marks(view)).toHaveLength(0);

    enabled.value = true;
    view.dispatch({});
    expect(marks(view)).toHaveLength(3);
  });

  it("marks a line as reviewed from the mark's menu", () => {
    const { view, gutter, postMessage } = mount();

    const menu = clickMark(view, 4);
    expect(menu.querySelector(".cm-ai-review-menu-description").textContent).toBe(
      describeAiReviewEntry(LINES[1]),
    );
    expect([...menu.querySelectorAll("button")].map((button) => button.textContent)).toEqual([
      "Mark line as reviewed",
      "Mark section as reviewed",
      "Mark document as reviewed",
    ]);

    chooseScope(menu, "line");

    expect(postMessage).toHaveBeenCalledWith({
      type: "markAiReviewed",
      scope: "line",
      lines: [4],
      texts: ["agent b"],
    });
    expect(view.dom.querySelector(".cm-ai-review-menu")).toBeNull();
    expect(gutter.entries(view).map((entry) => entry.line)).toEqual([1, 6]);
  });

  it("marks the clicked line's section as reviewed", () => {
    const { view, gutter, postMessage } = mount();

    chooseScope(clickMark(view, 1), "section");

    // "# One" runs until "# Three", so it takes in "## Two" as well.
    expect(postMessage).toHaveBeenCalledWith({
      type: "markAiReviewed",
      scope: "section",
      lines: [1, 4],
      texts: ["agent a", "agent b"],
    });
    expect(gutter.entries(view).map((entry) => entry.line)).toEqual([6]);
  });

  it("marks the whole document as reviewed", () => {
    const { view, postMessage } = mount();

    chooseScope(clickMark(view, 6), "document");

    expect(postMessage).toHaveBeenCalledWith({
      type: "markAiReviewed",
      scope: "document",
      lines: [1, 4, 6],
      texts: ["agent a", "agent b", "agent c"],
    });
    expect(marks(view)).toHaveLength(0);
  });

  it("closes the menu on Escape or a click elsewhere", () => {
    const { view, postMessage } = mount();

    clickMark(view, 1);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(view.dom.querySelector(".cm-ai-review-menu")).toBeNull();

    clickMark(view, 1);
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(view.dom.querySelector(".cm-ai-review-menu")).toBeNull();

    clickMark(view, 1);
    view.dom.querySelector(".cm-ai-review-menu").dispatchEvent(
      new Event("pointerdown", { bubbles: true }),
    );
    expect(view.dom.querySelector(".cm-ai-review-menu")).not.toBeNull();
    expect(postMessage).not.toHaveBeenCalled();
  });

  it("opens no menu on a line without a mark or while the setting is off", () => {
    const { view, enabled } = mount();

    expect(clickMark(view, 2)).toBeNull();
    enabled.value = false;
    view.dispatch({});
    view.lineBlockAtHeight = () => view.lineBlockAt(view.state.doc.line(2).from);
    view.dom
      .querySelector(".cm-ai-review-gutter")
      .dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    expect(view.dom.querySelector(".cm-ai-review-menu")).toBeNull();
  });
});

describe("AI review gutter inside previewed blocks", () => {
  let harness;

  afterEach(() => {
    harness?.destroy();
    harness = null;
  });

  it("gives a rich table one mark for the agent lines it hides", () => {
    const postMessage = vi.fn();
    const gutter = createAiReviewGutter({ postMessage });
    harness = createPreviewHarness({
      doc: ["intro", "", "| A | B |", "| --- | --- |", "| 1 | 2 |", "| 3 | 4 |", "", "tail"].join("\n"),
      attach: true,
      extraExtensions: gutter.extension,
    });
    const { view } = harness;
    gutter.update(view, [
      { line: 4, agent: "Codex", commit: "abc1234", subject: "Rows" },
      { line: 5, agent: "Codex", commit: "abc1234", subject: "Rows" },
    ]);

    expect(view.dom.querySelector(".cm-rich-table-preview")).toBeTruthy();
    expect(marks(view).map((mark) => mark.title)).toEqual([
      "Written by Codex in abc1234 “Rows” — not reviewed yet (2 lines)",
    ]);

    // "Mark line" on the table covers every agent line it hides.
    const table = view.state.doc.line(3);
    view.lineBlockAtHeight = () => view.lineBlockAt(table.from);
    marks(view)[0].dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    chooseScope(view.dom.querySelector(".cm-ai-review-menu"), "line");
    gutter.closeMenu();
    expect(postMessage).toHaveBeenCalledWith({
      type: "markAiReviewed",
      scope: "line",
      lines: [4, 5],
      texts: ["| 1 | 2 |", "| 3 | 4 |"],
    });
  });
});
