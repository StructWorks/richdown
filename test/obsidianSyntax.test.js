// @vitest-environment jsdom
import { createRequire } from "node:module";
import { currentCompletions, startCompletion } from "@codemirror/autocomplete";
import { markdown } from "@codemirror/lang-markdown";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { GFM } from "@lezer/markdown";
import { afterEach, describe, expect, it, vi } from "vitest";

import { findComments, findHighlights } from "../src/markdown/obsidian.js";
import { createMarkdownRenderer } from "../src/rich-diff/presentation/markdownRenderer.js";
import { createMarkdownCompletion } from "../src/rich-editor/presentation/codemirror/completions.js";
import { findLinkAtClick } from "../src/rich-editor/presentation/codemirror/links.js";
import { obsidianCommentField } from "../src/rich-editor/presentation/codemirror/obsidianSyntax.js";
import { createInlineMarkdownSupport } from "../src/rich-editor/presentation/markdown/inlineMarkdown.js";
import { createPreviewHarness } from "./helpers/previewHarness.js";

const require = createRequire(import.meta.url);
const { documentTags, findTags } = require("../src/host/obsidianTags.js");
const { createTagIndex, tagSearchQuery } = require("../src/host/tagIndex.js");

const views = [];
let harness;
afterEach(() => {
  views.splice(0).forEach((view) => view.destroy());
  harness?.destroy();
  harness = null;
});

describe("findTags", () => {
  const tags = (text) => findTags(text).map((tag) => tag.tag);

  it("finds tags and nested tags after whitespace or at the start", () => {
    expect(tags("#tag and #親/子 and #with-dash_and/slash")).toEqual([
      "tag",
      "親/子",
      "with-dash_and/slash",
    ]);
    expect(findTags("a #tag")).toEqual([{ from: 2, to: 6, tag: "tag" }]);
  });

  it("does not take headings, URLs, entities, numbers or code for tags", () => {
    expect(tags("# Heading")).toEqual([]);
    expect(tags("https://example.com/#anchor x#y &#123;")).toEqual([]);
    expect(tags("#2024 #123/456")).toEqual([]);
    expect(tags("`#code` and #real")).toEqual(["real"]);
  });

  it("drops a trailing slash", () => {
    expect(tags("#parent/")).toEqual(["parent"]);
  });
});

describe("documentTags", () => {
  it("collects text tags and front matter tags, but not code", () => {
    const text = [
      "---",
      "tags: [one, \"#two\"]",
      "---",
      "#three in text",
      "```",
      "#not-a-tag",
      "```",
    ].join("\n");
    expect(documentTags(text)).toEqual(["one", "two", "three"]);
    expect(documentTags("---\ntags:\n  - alpha\n  - beta\n---\n")).toEqual(["alpha", "beta"]);
    expect(documentTags("---\ntag: solo\n---\n")).toEqual(["solo"]);
  });
});

describe("findHighlights and findComments", () => {
  it("finds ==highlights== outside inline code", () => {
    expect(findHighlights("a ==mark== b `==no==` ==x==")).toEqual([
      { from: 2, to: 10, textFrom: 4, textTo: 8 },
      { from: 22, to: 27, textFrom: 24, textTo: 25 },
    ]);
    expect(findHighlights("== spaced ==")).toEqual([]);
  });

  it("pairs %% over lines and skips code and unclosed comments", () => {
    const lines = ["a %%one%% b", "%%", "two", "%%", "```", "%%", "```", "%% open"];
    expect(findComments(lines)).toEqual([
      { fromLine: 0, fromColumn: 2, toLine: 0, toColumn: 9 },
      { fromLine: 1, fromColumn: 0, toLine: 3, toColumn: 2 },
    ]);
  });
});

const DOC = [
  "Some ==marked== text with #tag and `#code`.",
  "%%",
  "a hidden comment",
  "%%",
  "## Heading #inheading",
  "inline %%note%% here",
].join("\n");

describe("Obsidian syntax in the editor", () => {
  const caret = { anchor: DOC.length };

  it("draws highlights with hidden markers, tags as chips and faded comments", () => {
    harness = createPreviewHarness({ doc: DOC, selection: caret });
    const entries = harness.entries();
    const sliced = (className) =>
      entries
        .filter((entry) => entry.className === className)
        .map((entry) => harness.view.state.sliceDoc(entry.from, entry.to));
    expect(sliced("cm-highlight")).toEqual(["marked"]);
    expect(sliced("cm-tag")).toEqual(["#tag", "#inheading"]);
    expect(sliced("cm-obsidian-comment")).toEqual(["%%", "a hidden comment", "%%", "%%note%%"]);
    const tag = entries.find((entry) => entry.className === "cm-tag");
    expect(tag.spec.attributes["data-tag"]).toBe("tag");
    const markers = entries
      .filter((entry) => entry.className === "cm-markdown-marker")
      .map((entry) => harness.view.state.sliceDoc(entry.from, entry.to));
    expect(markers.filter((text) => text === "==")).toHaveLength(2);
  });

  it("leaves comments out of read-only views", () => {
    harness = createPreviewHarness({ doc: DOC, readOnly: true });
    const hidden = harness
      .entries()
      .filter((entry) => entry.spec.block === true || (entry.widget === null && !entry.className && entry.from < entry.to));
    expect(hidden.map((entry) => harness.view.state.sliceDoc(entry.from, entry.to))).toEqual([
      "%%\na hidden comment\n%%",
      "%%note%%",
    ]);
    expect(harness.lineClasses()).not.toContain("cm-obsidian-comment");
  });

  it("keeps comment ranges in step with edits", () => {
    harness = createPreviewHarness({ doc: DOC, selection: caret });
    const { view } = harness;
    view.dispatch({ changes: { from: 0, insert: "abc" } });
    const ranges = view.state.field(obsidianCommentField).ranges;
    expect(view.state.sliceDoc(ranges[0].from, ranges[0].to)).toBe("%%\na hidden comment\n%%");
    view.dispatch({ changes: { from: view.state.doc.length, insert: " %%x%%" } });
    expect(view.state.field(obsidianCommentField).ranges).toHaveLength(3);
  });
});

describe("clicking a tag", () => {
  function viewAt(doc, position, caret = doc.length) {
    const view = new EditorView({
      state: EditorState.create({
        doc,
        selection: { anchor: caret },
        extensions: [markdown({ extensions: GFM }), obsidianCommentField],
      }),
    });
    views.push(view);
    view.posAtCoords = () => position;
    view.coordsAtPos = (pos) => ({ left: pos, right: pos + 1, top: 0, bottom: 10 });
    return view;
  }
  const click = (view, position) =>
    findLinkAtClick(view, { clientX: position, clientY: 5, target: document.createElement("span") });

  it("finds the tag under the pointer, but not in code", () => {
    const doc = "see #tag and `#code`\n";
    const tag = doc.indexOf("#tag") + 2;
    expect(click(viewAt(doc, tag), tag)).toEqual({ tag: "tag", position: tag });
    const code = doc.indexOf("#code") + 2;
    expect(click(viewAt(doc, code), code)).toBeNull();
  });
});

describe("tag completion", () => {
  function mount(doc) {
    const postMessage = vi.fn();
    const completion = createMarkdownCompletion({ postMessage });
    const view = new EditorView({
      parent: document.body,
      state: EditorState.create({
        doc,
        selection: { anchor: doc.length },
        extensions: [markdown({ extensions: GFM }), completion.extension],
      }),
    });
    views.push(view);
    return { completion, postMessage, view };
  }
  const labels = (view) => currentCompletions(view.state).map((option) => option.label);
  const lastRequest = (postMessage) =>
    postMessage.mock.calls.map(([message]) => message).findLast((message) => message.type === "requestTagCompletions");

  it("offers the workspace's tags and this document's after #", async () => {
    const { completion, postMessage, view } = mount("#local here\n\nwrite #");
    startCompletion(view);
    await vi.waitFor(() => expect(lastRequest(postMessage)).toBeTruthy());
    completion.handleTagCompletions({
      requestId: lastRequest(postMessage).requestId,
      items: [{ label: "project", detail: "3 files" }],
    });
    await vi.waitFor(() => expect(labels(view)).toEqual(["local", "project"]));
  });

  it("stays quiet for a heading being typed and in code", async () => {
    const heading = mount("#");
    startCompletion(heading.view);
    const code = mount("```\n#");
    startCompletion(code.view);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(lastRequest(heading.postMessage)).toBeUndefined();
    expect(lastRequest(code.postMessage)).toBeUndefined();
  });
});

describe("Obsidian syntax in tables, callouts and the diff", () => {
  it("renders highlights, comments and clickable tags inline", () => {
    const messages = [];
    const { appendInlineMarkdown } = createInlineMarkdownSupport({
      postMessage: (message) => messages.push(message),
      requestEditorMeasure: () => {},
    });
    const cell = document.createElement("td");
    appendInlineMarkdown(cell, "**b** ==hi== %%c%% #tag x#no");
    expect(cell.querySelector("mark").textContent).toBe("hi");
    expect(cell.querySelector(".cm-obsidian-comment").textContent).toBe("%%c%%");
    const chips = [...cell.querySelectorAll(".cm-tag")];
    expect(chips.map((chip) => chip.textContent)).toEqual(["#tag"]);
    chips[0].click();
    expect(messages).toEqual([{ type: "openTag", tag: "tag" }]);
  });

  it("renders them in Richdown Diff", () => {
    const { analyzeMarkdownLines, renderMarkdownLine } = createMarkdownRenderer({
      hljs: { getLanguage: () => false },
      registerCopyPayload: () => "0",
    });
    const lines = ["a ==hi== %%c%% #tag", "%%", "hidden", "%%"];
    const meta = analyzeMarkdownLines(lines);
    expect(renderMarkdownLine(lines[0], meta.get(1), meta.references)).toBe(
      'a <mark class="rdiff-highlight">hi</mark> <span class="rdiff-comment">%%c%%</span> <span class="rdiff-tag">#tag</span>',
    );
    expect(renderMarkdownLine(lines[2], meta.get(3), meta.references)).toBe(
      '<span class="rdiff-comment">hidden</span>',
    );
  });
});

describe("createTagIndex", () => {
  it("counts tags per file and reads a file again only when it changes", async () => {
    const files = { "/a.md": "#one #two", "/b.md": "#one" };
    const mtimes = { "/a.md": 1, "/b.md": 1 };
    const readText = vi.fn(async (file) => files[file]);
    const index = createTagIndex({
      listMarkdownFiles: async () => Object.keys(files),
      readText,
      statMtime: async (file) => {
        if (!(file in mtimes)) {
          throw new Error("gone");
        }
        return mtimes[file];
      },
    });
    expect(await index.collect()).toEqual([
      { label: "one", detail: "2 files" },
      { label: "two", detail: "1 file" },
    ]);
    await index.collect();
    expect(readText).toHaveBeenCalledTimes(2);
    files["/b.md"] = "#three";
    mtimes["/b.md"] = 2;
    expect((await index.collect()).map((item) => item.label)).toEqual(["one", "three", "two"]);
    expect(readText).toHaveBeenCalledTimes(3);
  });

  it("searches for a tag and its nested tags", () => {
    const query = new RegExp(tagSearchQuery("a.b"), "u");
    expect(query.test("see #a.b here")).toBe(true);
    expect(query.test("#a.b/child")).toBe(true);
    expect(query.test("#a.bc")).toBe(false);
    expect(query.test("#aXb")).toBe(false);
  });
});
