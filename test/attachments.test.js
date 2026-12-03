// @vitest-environment jsdom
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createRichdownWorker } from "../src/orca-worker/richdownWorker.js";
import { createWorkspaceFileIndex } from "../src/orca-worker/workspaceFiles.js";
import { createAttachmentSupport } from "../src/rich-editor/presentation/codemirror/attachments.js";

const require = createRequire(import.meta.url);
const {
  attachmentFileName,
  attachmentFolder,
  attachmentLinkPath,
  decodeAttachment,
  normalizeAttachmentSettings,
  pastedImageName,
  sanitizeAttachmentName,
  uniqueAttachmentName,
} = require("../src/host/attachments.js");

const PNG = Buffer.from("89504e470d0a1a0a", "hex");

describe("attachment helpers", () => {
  it("names pasted images like Obsidian", () => {
    expect(pastedImageName(new Date(2026, 11, 3, 9, 30, 5), "image/png")).toBe(
      "Pasted image 20261203093005.png",
    );
    expect(pastedImageName(new Date(2026, 0, 1), "image/jpeg")).toBe("Pasted image 20260101000000.jpg");
    expect(
      attachmentFileName({ name: "x.png", mimeType: "image/png", source: "paste", now: new Date(2026, 0, 2) }),
    ).toBe("Pasted image 20260102000000.png");
    expect(attachmentFileName({ name: "Diagram 1.png", mimeType: "image/png", source: "drop" })).toBe(
      "Diagram 1.png",
    );
  });

  it("keeps dropped names safe", () => {
    expect(sanitizeAttachmentName("../../etc/x:y?.png", "image/png")).toBe("x-y-.png");
    expect(sanitizeAttachmentName("photo", "image/webp")).toBe("photo.webp");
    expect(sanitizeAttachmentName("...", "image/gif")).toBe("image.gif");
    // The extension follows the image type.
    expect(sanitizeAttachmentName("page.html", "image/png")).toBe("page.png");
    expect(sanitizeAttachmentName("photo.JPEG", "image/jpeg")).toBe("photo.JPEG");
    expect(sanitizeAttachmentName("photo.png", "image/jpeg")).toBe("photo.jpg");
  });

  it("numbers names that are taken", async () => {
    const taken = new Set(["a.png", "a 1.png"]);
    expect(await uniqueAttachmentName("a.png", (name) => taken.has(name))).toBe("a 2.png");
    expect(await uniqueAttachmentName("b.png", () => false)).toBe("b.png");
  });

  it("picks the folder the settings name, never outside its base", () => {
    const base = { documentFolder: "/ws/docs", workspaceRoot: "/ws" };
    expect(attachmentFolder({ ...base, settings: {} })).toBe("/ws/docs/assets");
    expect(attachmentFolder({ ...base, settings: { location: "documentFolder" } })).toBe("/ws/docs");
    expect(attachmentFolder({ ...base, settings: { location: "subfolder", subfolder: "../../img" } })).toBe(
      "/ws/docs/img",
    );
    expect(attachmentFolder({ ...base, settings: { location: "workspaceFolder" } })).toBe("/ws/attachments");
    expect(
      attachmentFolder({ documentFolder: "/ws/docs", workspaceRoot: null, settings: { location: "workspaceFolder" } }),
    ).toBe("/ws/docs/assets");
    expect(normalizeAttachmentSettings({ location: "nowhere", subfolder: "" })).toEqual({
      location: "subfolder",
      subfolder: "assets",
      workspaceFolder: "attachments",
    });
  });

  it("links the saved file relative to the document", () => {
    expect(attachmentLinkPath("/ws/docs", "/ws/docs/assets/Pasted image 1.png")).toBe(
      "assets/Pasted%20image%201.png",
    );
    expect(attachmentLinkPath("/ws/docs", "/ws/attachments/a (1).png")).toBe("../attachments/a%20%281%29.png");
    expect(attachmentLinkPath("C:\\ws\\docs", "C:\\ws\\docs\\x.png")).toBe("x.png");
  });

  it("accepts only images within the size limit", () => {
    expect(decodeAttachment({ data: PNG.toString("base64"), mimeType: "image/PNG" })).toMatchObject({
      mimeType: "image/png",
    });
    expect(() => decodeAttachment({ data: "aaaa", mimeType: "text/html" })).toThrow(/Only images/);
    expect(() => decodeAttachment({ data: "", mimeType: "image/png" })).toThrow(/empty/);
    expect(() => decodeAttachment({ data: "A".repeat(30 * 1024 * 1024), mimeType: "image/png" })).toThrow(
      /larger/,
    );
  });
});

describe("pasting and dropping images in the editor", () => {
  const views = [];
  afterEach(() => views.splice(0).forEach((view) => view.destroy()));

  function mount({ canSave = true, linkFormat = "markdown", doc = "ab" } = {}) {
    const messages = [];
    const errors = [];
    const support = createAttachmentSupport({
      postMessage: (message) => messages.push(message),
      canSave: () => canSave,
      getLinkFormat: () => linkFormat,
      showError: (text) => errors.push(text),
    });
    const view = new EditorView({
      parent: document.body,
      state: EditorState.create({ doc, selection: { anchor: 1 }, extensions: [support.extension] }),
    });
    views.push(view);
    return { messages, errors, support, view };
  }

  function paste(view, files) {
    const event = new Event("paste", { bubbles: true, cancelable: true });
    // CodeMirror reads the text of pastes it handles itself.
    event.clipboardData = { files, getData: () => "", types: [] };
    view.contentDOM.dispatchEvent(event);
    return event;
  }

  const image = (name = "shot.png", type = "image/png") => new File([PNG], name, { type });

  it("sends a pasted image to the host and links the saved file", async () => {
    const { messages, support, view } = mount();
    const event = paste(view, [image()]);
    expect(event.defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(messages).toHaveLength(1));
    expect(messages[0]).toMatchObject({
      type: "saveAttachment",
      mimeType: "image/png",
      source: "paste",
      data: PNG.toString("base64"),
    });
    expect(view.dom.querySelector(".cm-attachment-placeholder")).not.toBeNull();
    // Typing before the placeholder moves it along.
    view.dispatch({ changes: { from: 0, insert: "xx" } });
    expect(
      support.handleSaved({ type: "attachmentSaved", requestId: messages[0].requestId, path: "assets/a.png", name: "a.png" }),
    ).toBe(true);
    expect(view.state.doc.toString()).toBe("xxa![](assets/a.png)b");
    expect(view.dom.querySelector(".cm-attachment-placeholder")).toBeNull();
  });

  it("links with an Obsidian embed when that format is set", async () => {
    const { messages, support, view } = mount({ linkFormat: "wikilink" });
    paste(view, [image()]);
    await vi.waitFor(() => expect(messages).toHaveLength(1));
    support.handleSaved({ requestId: messages[0].requestId, path: "assets/a%20b.png", name: "a b.png" });
    expect(view.state.doc.toString()).toBe("a![[a b.png]]b");
  });

  it("removes the placeholder and shows the error when saving fails", async () => {
    const { messages, errors, support, view } = mount();
    paste(view, [image()]);
    await vi.waitFor(() => expect(messages).toHaveLength(1));
    support.handleSaved({ requestId: messages[0].requestId, error: "disk full" });
    expect(view.state.doc.toString()).toBe("ab");
    expect(view.dom.querySelector(".cm-attachment-placeholder")).toBeNull();
    expect(errors).toEqual(["disk full"]);
    expect(support.handleSaved({ requestId: "unknown" })).toBe(false);
  });

  it("leaves pastes alone when the host cannot save or nothing is an image", () => {
    // CodeMirror's own paste handling takes over.
    const off = mount({ canSave: false });
    paste(off.view, [image()]);
    const text = mount();
    paste(text.view, [new File(["x"], "a.txt", { type: "text/plain" })]);
    expect(off.messages).toEqual([]);
    expect(text.messages).toEqual([]);
    expect(off.view.dom.querySelector(".cm-attachment-placeholder")).toBeNull();
  });

  it("saves dropped images under their own names", async () => {
    const { messages, view } = mount();
    view.posAtCoords = () => 2;
    const event = new Event("drop", { bubbles: true, cancelable: true });
    event.dataTransfer = {
      files: [image("diagram.png"), image("photo.jpg", "image/jpeg")],
      getData: () => "",
      types: ["Files"],
    };
    view.contentDOM.dispatchEvent(event);
    await vi.waitFor(() => expect(messages).toHaveLength(2));
    expect(messages.map((message) => [message.name, message.source])).toEqual([
      ["diagram.png", "drop"],
      ["photo.jpg", "drop"],
    ]);
  });
});

describe("richdown.saveAttachment in the Orca worker", () => {
  let base;
  let workspace;

  beforeEach(() => {
    base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "richdown-attach-")));
    workspace = path.join(base, "ws");
    fs.mkdirSync(path.join(workspace, "docs"), { recursive: true });
    fs.writeFileSync(path.join(workspace, "docs", "note.md"), "# Note\n");
  });
  afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

  function createWorker() {
    return createRichdownWorker({
      host: {
        call: vi.fn(async (method) =>
          method === "workspace.list"
            ? { workspaces: [{ id: "ws", kind: "folder", name: "ws", path: workspace, branch: "main", hostId: "local" }] }
            : { workspaceId: "ws" },
        ),
      },
      listFiles: createWorkspaceFileIndex({ ttlMs: 0 }).list,
    });
  }

  const request = (overrides = {}) => ({
    documentPaths: [path.join(workspace, "docs", "note.md")],
    workspaceRoot: workspace,
    name: "shot.png",
    mimeType: "image/png",
    data: PNG.toString("base64"),
    source: "drop",
    settings: {},
    ...overrides,
  });

  it("saves beside the document and numbers taken names", async () => {
    const worker = createWorker();
    expect(await worker.saveAttachment(request())).toEqual({ path: "assets/shot.png", name: "shot.png" });
    expect(await worker.saveAttachment(request())).toEqual({ path: "assets/shot%201.png", name: "shot 1.png" });
    expect(fs.readFileSync(path.join(workspace, "docs", "assets", "shot 1.png"))).toEqual(PNG);
    expect(
      await worker.saveAttachment(request({ settings: { location: "workspaceFolder", workspaceFolder: "files" } })),
    ).toEqual({ path: "../files/shot.png", name: "shot.png" });
  });

  it("refuses documents outside the workspaces and things that are not images", async () => {
    const worker = createWorker();
    expect(await worker.saveAttachment(request({ documentPaths: ["/etc/note.md"] }))).toHaveProperty("error");
    expect(await worker.saveAttachment(request({ mimeType: "text/html" }))).toEqual({
      error: "Only images can be pasted or dropped.",
    });
  });
});
