// @vitest-environment jsdom
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createAttachmentSupport } from "../src/rich-editor/presentation/codemirror/attachments.js";
import { CodeCopyButtonWidget } from "../src/rich-editor/presentation/codemirror/widgets.js";
import {
  defaultUiStrings,
  setUiStrings,
  t,
} from "../src/rich-editor/presentation/i18n/uiStrings.js";
import { createInlineMarkdownSupport } from "../src/rich-editor/presentation/markdown/inlineMarkdown.js";
import { closeTableContextMenu } from "../src/rich-editor/presentation/table/tablePreview.js";
import { createPreviewHarness } from "./helpers/previewHarness.js";

let harness;
const views = [];

afterEach(() => {
  setUiStrings(undefined);
  closeTableContextMenu();
  harness?.destroy();
  harness = null;
  views.splice(0).forEach((view) => view.destroy());
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("UI strings", () => {
  it("are English when the host gives none", () => {
    expect(t("code.copy")).toBe("Copy");
    expect(t("image.notFound", { src: "a.png" })).toBe("Image not found: a.png");
  });

  it("take the host's text and fill in its placeholders", () => {
    setUiStrings({ "code.copy": "コピー", "image.notFound": "画像が見つかりません: {src}" });
    expect(t("code.copy")).toBe("コピー");
    expect(t("image.notFound", { src: "a.png" })).toBe("画像が見つかりません: a.png");
    // Keys the host leaves out stay in English.
    expect(t("code.copied")).toBe("Copied");
  });

  it("ignore unknown keys and values that are not text", () => {
    setUiStrings({ "code.copy": "", "code.copied": 3, "no.such.key": "x", toString: "y" });
    expect(t("code.copy")).toBe("Copy");
    expect(t("code.copied")).toBe("Copied");
    expect(t("no.such.key")).toBe("no.such.key");
  });

  it("leave placeholders without a value as written, and do not fill in values twice", () => {
    setUiStrings({ "attachment.saving": "{name} を保存中 ({missing})" });
    expect(t("attachment.saving", { name: "{missing}" })).toBe("{missing} を保存中 ({missing})");
  });

  it("go back to English when the host clears them", () => {
    setUiStrings({ "code.copy": "コピー" });
    setUiStrings(null);
    expect(t("code.copy")).toBe(defaultUiStrings["code.copy"]);
  });
});

describe("translated labels in the editor", () => {
  it("label the code block copy button", async () => {
    setUiStrings({ "code.copy": "コピー", "code.copied": "コピーしました", "code.copyTitle": "コードをコピー" });
    vi.stubGlobal("navigator", { clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } });
    const button = new CodeCopyButtonWidget("x", vi.fn()).toDOM().querySelector("button");
    expect(button.textContent).toBe("コピー");
    expect(button.title).toBe("コードをコピー");
    button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await vi.waitFor(() => expect(button.textContent).toBe("コピーしました"));
  });

  it("name the missing image", async () => {
    setUiStrings({ "image.notFound": "画像が見つかりません: {src}" });
    const { ImagePreviewWidget } = createInlineMarkdownSupport({
      postMessage: vi.fn(),
      requestEditorMeasure: vi.fn(),
      resolveImageSource: () => Promise.reject(new Error("missing")),
    });
    const view = new EditorView({ state: EditorState.create({ doc: "" }) });
    views.push(view);
    const dom = new ImagePreviewWidget("gone.png", "", 0).toDOM(view);
    await vi.waitFor(() =>
      expect(dom.querySelector(".cm-image-preview-error").textContent).toBe(
        "画像が見つかりません: gone.png",
      ),
    );
  });

  it("title the table tools and fill its context menu", () => {
    setUiStrings({
      "table.editCells": "セルを編集",
      "table.addRow": "行を追加",
      "table.row": "行",
      "table.addColumn": "列を追加",
      "table.column": "列",
      "table.addRowBelow": "下に行を追加",
    });
    harness = createPreviewHarness({
      doc: ["intro", "", "| A | B |", "| --- | --- |", "| 1 | 2 |", ""].join("\n"),
      selection: { anchor: 0 },
    });
    const dom = harness.widget("TablePreviewWidget").toDOM(harness.view);
    document.body.appendChild(dom);

    expect(dom.title).toBe("セルを編集");
    const actions = [...dom.querySelectorAll(".cm-rich-table-action")];
    expect(actions.map((button) => [button.title, button.textContent])).toEqual([
      ["行を追加", "+行"],
      ["列を追加", "+列"],
    ]);

    dom
      .querySelector('.cm-rich-table-cell-editor[data-row-index="1"][data-column-index="0"]')
      .closest(".cm-rich-table-cell")
      .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
    const items = [...document.querySelectorAll(".cm-table-context-menu-item")].map(
      (item) => item.textContent,
    );
    expect(items).toContain("下に行を追加");
    expect(items).toContain("Delete row");
  });

  it("show the saving placeholder and the save error", async () => {
    setUiStrings({
      "attachment.saving": "{name} を保存しています…",
      "attachment.saveFailed": "画像を保存できませんでした。",
    });
    const messages = [];
    const errors = [];
    const support = createAttachmentSupport({
      postMessage: (message) => messages.push(message),
      canSave: () => true,
      getLinkFormat: () => "markdown",
      showError: (text) => errors.push(text),
    });
    const view = new EditorView({
      parent: document.body,
      state: EditorState.create({ doc: "ab", selection: { anchor: 1 }, extensions: [support.extension] }),
    });
    views.push(view);
    const event = new Event("paste", { bubbles: true, cancelable: true });
    event.clipboardData = {
      files: [new File(["x"], "shot.png", { type: "image/png" })],
      getData: () => "",
      types: [],
    };
    view.contentDOM.dispatchEvent(event);
    await vi.waitFor(() => expect(messages).toHaveLength(1));

    expect(view.dom.querySelector(".cm-attachment-placeholder").textContent).toBe(
      "shot.png を保存しています…",
    );
    support.handleSaved({ requestId: messages[0].requestId });
    expect(errors).toEqual(["画像を保存できませんでした。"]);
  });
});
