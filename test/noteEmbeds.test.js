// @vitest-environment jsdom
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { EditorState, Text } from "@codemirror/state";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createRichdownWorker } from "../src/orca-worker/richdownWorker.js";
import { createWorkspaceFileIndex } from "../src/orca-worker/workspaceFiles.js";
import { createNoteEmbeds, embedContext } from "../src/rich-editor/presentation/embeds/noteEmbeds.js";
import { resolveRevealRange } from "../src/rich-editor/presentation/reveal/revealTarget.js";
import { createPreviewHarness } from "./helpers/previewHarness.js";

const require = createRequire(import.meta.url);
const {
  extractEmbedSection,
  findBlockIdLine,
  rebaseRelativeLinks,
} = require("../src/host/embedSections.js");

const NOTE = [
  "---",
  "tags: [x]",
  "---",
  "# Title",
  "",
  "Intro paragraph",
  "that continues. ^intro",
  "",
  "## Setup",
  "",
  "Install it.",
  "",
  "### Details",
  "",
  "More.",
  "",
  "## Usage",
  "",
  "- first",
  "- second ^item",
  "  - nested",
  "- third",
  "",
  "| a | b |",
  "| - | - |",
  "| 1 | 2 |",
  "",
  "^table",
  "",
  "```",
  "## Not a heading ^code",
  "```",
].join("\n");

describe("extractEmbedSection", () => {
  const section = (subpath) => extractEmbedSection(NOTE, subpath);

  it("gives the whole note without its front matter", () => {
    expect(section("").markdown.startsWith("# Title")).toBe(true);
  });

  it("cuts a heading's section, nested headings included", () => {
    expect(section("Setup").markdown).toBe("## Setup\n\nInstall it.\n\n### Details\n\nMore.");
    expect(section("setup#details").markdown).toBe("### Details\n\nMore.");
    expect(section("Usage").markdown.split("\n")[0]).toBe("## Usage");
    expect(section("Not a heading")).toEqual({ found: false, markdown: "" });
  });

  it("cuts the block a ^id marks, without the marker", () => {
    expect(section("^intro").markdown).toBe("Intro paragraph\nthat continues.");
    expect(section("^item").markdown).toBe("- second\n  - nested");
    expect(section("^table").markdown).toBe("| a | b |\n| - | - |\n| 1 | 2 |");
    expect(section("^code").found).toBe(false);
    expect(section("^missing").found).toBe(false);
  });

  it("finds the line of a block id", () => {
    expect(findBlockIdLine(NOTE, "item")).toBe(19);
    expect(findBlockIdLine(NOTE, "^intro")).toBe(6);
    expect(findBlockIdLine(NOTE, "code")).toBe(-1);
  });
});

describe("rebaseRelativeLinks", () => {
  it("rewrites relative targets to work from the embedding document", () => {
    const markdown = "![img](img/a.png) [doc](../x.md) [web](https://a.b) [top](#h) ![s](<my file.png>)";
    expect(rebaseRelativeLinks(markdown, "/ws/notes/sub", "/ws/docs")).toBe(
      "![img](../notes/sub/img/a.png) [doc](../notes/x.md) [web](https://a.b) [top](#h) ![s](<../notes/sub/my file.png>)",
    );
    expect(rebaseRelativeLinks(markdown, "/ws", "/ws")).toBe(markdown);
  });
});

describe("note embeds in the editor", () => {
  let harness;
  afterEach(() => harness?.destroy());

  function setup(doc = "![[Other]]\n\n![[pic.png]]\n\ntext", options = {}) {
    const messages = [];
    const created = [];
    const embeds = createNoteEmbeds({
      postMessage: (message) => messages.push(message),
      createEmbeddedView: (spec) => {
        created.push(spec);
        return { destroy: vi.fn() };
      },
      requestEditorMeasure: () => {},
      timeoutMs: 50,
    });
    harness = createPreviewHarness({
      doc,
      selection: { anchor: doc.length },
      noteEmbeds: embeds,
      ...options,
    });
    return { embeds, messages, created };
  }

  const embedWidgets = () => harness.entries().filter((entry) => entry.name === "NoteEmbedWidget");

  it("asks the host for the note and draws it in a nested view", async () => {
    const { embeds, messages, created } = setup();
    const [entry] = embedWidgets();
    expect(entry.widget).toMatchObject({ target: "Other", subpath: "", depth: 0 });
    const dom = entry.widget.toDOM(harness.view);
    expect(messages).toEqual([
      { type: "readEmbed", requestId: expect.any(String), target: "Other", subpath: "", chain: [] },
    ]);
    embeds.handleResolved({
      type: "embedResolved",
      requestId: messages[0].requestId,
      found: true,
      path: "/ws/Other.md",
      markdown: "# Other",
    });
    // The editor draws the widget too; both share the one request.
    await vi.waitFor(() => expect(created.length).toBeGreaterThan(0));
    expect(created.every((spec) => spec.doc === "# Other")).toBe(true);
    const context = EditorState.create({ extensions: created[0].extensions }).facet(embedContext);
    expect(context).toEqual({ depth: 1, chain: ["/ws/Other.md"] });
    expect(dom.querySelector(".cm-embed-title").textContent).toBe("Other");
    // The image embed stays an image.
    expect(harness.widgetNames()).toContain("ImagePreviewWidget");
  });

  it("opens the note from the embed's title", () => {
    const { messages } = setup("![[Other#Setup|Set it up]]\n\nx");
    const dom = embedWidgets()[0].widget.toDOM(harness.view);
    const title = dom.querySelector(".cm-embed-title");
    expect(title.textContent).toBe("Set it up");
    title.click();
    expect(messages.at(-1)).toEqual({ type: "openWikilink", href: "Other#Setup" });
  });

  it("shows missing notes, missing sections, cycles and host-drawn files", async () => {
    const { embeds, messages } = setup("![[A]] \n\n![[B#Nope]]\n\n![[C]]\n\n![[D.canvas]]\n\nx");
    const doms = embedWidgets().map((entry) => entry.widget.toDOM(harness.view));
    const answers = [
      { found: false },
      { found: false, missingSection: true },
      { found: true, cycle: true },
      { found: true, html: "<b>canvas</b>" },
    ];
    answers.forEach((answer, index) => embeds.handleResolved({ requestId: messages[index].requestId, ...answer }));
    await vi.waitFor(() => expect(doms[3].querySelector("iframe")).not.toBeNull());
    expect(doms[0].classList.contains("cm-embed-missing")).toBe(true);
    expect(doms[0].textContent).toContain("No note named “A”");
    expect(doms[1].textContent).toContain("“Nope” is not in B.");
    expect(doms[2].textContent).toContain("embeds itself");
    const frame = doms[3].querySelector("iframe");
    expect(frame.getAttribute("sandbox")).toBe("");
    expect(frame.srcdoc).toBe("<b>canvas</b>");
  });

  it("gives up on a host that does not answer", async () => {
    setup();
    const dom = embedWidgets()[0].widget.toDOM(harness.view);
    await vi.waitFor(() => expect(dom.classList.contains("cm-embed-missing")).toBe(true));
  });

  it("shows the Markdown on the caret's line and links past the nesting limit", () => {
    setup("![[Other]]\n\nx", { selection: { anchor: 2 } });
    expect(embedWidgets()).toHaveLength(0);
    harness.destroy();
    setup("![[Other]]\n\nx", { extraExtensions: [embedContext.of({ depth: 2, chain: [] })] });
    expect(embedWidgets()).toHaveLength(0);
    expect(harness.lineClasses()).toContain("cm-link cm-wikilink");
  });

  it("reads embeds again when the host says files changed", () => {
    const { embeds } = setup();
    const before = embedWidgets()[0].widget;
    embeds.invalidate();
    harness.preview.refreshInline(harness.view);
    const after = embedWidgets()[0].widget;
    expect(after.eq(before)).toBe(false);
  });

  it("fades block ids", () => {
    setup("A paragraph ^block-1\n\n`code ^x`\n\nend");
    const marked = harness
      .entries()
      .filter((entry) => entry.className === "cm-block-id")
      .map((entry) => harness.view.state.sliceDoc(entry.from, entry.to));
    expect(marked).toEqual(["^block-1"]);
  });
});

describe("revealing a block id", () => {
  it("selects the line a [[#^id]] link points to", () => {
    const doc = Text.of(["# T", "", "Some text ^abc", "more"]);
    expect(resolveRevealRange(doc, { anchor: "^abc" })).toEqual({
      anchor: doc.line(3).from,
      head: doc.line(3).from,
      from: doc.line(3).from,
      to: doc.line(3).to,
      heading: false,
    });
    expect(resolveRevealRange(doc, { anchor: "^nope" })).toBeNull();
  });
});

describe("note embeds in the Orca worker", () => {
  let base;
  let workspace;
  let host;

  beforeEach(() => {
    base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "richdown-embed-")));
    workspace = path.join(base, "ws");
    fs.mkdirSync(path.join(workspace, "notes", "img"), { recursive: true });
    fs.writeFileSync(path.join(workspace, "doc.md"), "![[Other]]\n");
    fs.writeFileSync(path.join(workspace, "notes", "Other.md"), "# Other\n\n## Part\n\n![a](img/a.png) ^p\n");
    host = {
      call: vi.fn(async (method) => {
        if (method === "workspace.list") {
          return { workspaces: [{ id: "w1", kind: "folder", name: "ws", path: workspace, branch: "main", hostId: "local" }] };
        }
        if (method === "editor.open") {
          return { opened: true };
        }
        return { workspaceId: "w1" };
      }),
    };
  });
  afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

  const worker = () =>
    createRichdownWorker({ host, listFiles: createWorkspaceFileIndex({ ttlMs: 0 }).list });
  const input = (overrides) => ({
    documentPaths: [path.join(workspace, "doc.md")],
    workspaceRoot: workspace,
    target: "Other",
    subpath: "",
    chain: [],
    ...overrides,
  });

  it("reads a note's section with links rebased to the document", async () => {
    expect(await worker().readEmbed(input({ subpath: "^p" }))).toEqual({
      found: true,
      path: path.join(workspace, "notes", "Other.md"),
      title: "Other",
      markdown: "![a](notes/img/a.png)",
    });
    expect(await worker().readEmbed(input({ subpath: "Nope" }))).toMatchObject({ found: false, missingSection: true });
    expect(await worker().readEmbed(input({ target: "Missing" }))).toEqual({ found: false });
    expect(await worker().readEmbed(input({ target: "doc" }))).toMatchObject({ found: true, cycle: true });
    expect(await worker().readEmbed(input({ documentPaths: ["/etc/doc.md"] }))).toEqual({ found: false });
  });

  it("opens a note in an Orca editor tab", async () => {
    expect(await worker().openNote(input({}))).toEqual({ opened: true });
    expect(host.call).toHaveBeenCalledWith("editor.open", {
      workspaceId: "w1",
      path: path.join(workspace, "notes", "Other.md"),
    });
    expect(await worker().openNote(input({ target: "Missing" }))).toEqual({ opened: false });
  });
});
