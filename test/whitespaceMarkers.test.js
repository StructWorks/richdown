// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";

import { findWhitespaceMarks } from "../src/rich-editor/presentation/codemirror/whitespaceMarkers.js";
import { createPreviewHarness } from "./helpers/previewHarness.js";

let harness;

afterEach(() => {
  harness?.destroy();
  harness = null;
});

const kinds = (text, options) =>
  findWhitespaceMarks(text, options).map(({ from, to, kind }) => ({ from, to, kind }));

describe("findWhitespaceMarks", () => {
  it("marks tabs and full-width spaces anywhere on the line", () => {
    expect(kinds("a\tb　c")).toEqual([
      { from: 1, to: 2, kind: "tab" },
      { from: 3, to: 4, kind: "ideographic" },
    ]);
  });

  it("marks spaces at the end of a line", () => {
    expect(kinds("text ", { nextLineBlank: true })).toEqual([
      { from: 4, to: 5, kind: "trailing" },
    ]);
    expect(kinds("   ", { nextLineBlank: false })).toEqual([
      { from: 0, to: 3, kind: "trailing" },
    ]);
  });

  it("tells a Markdown line break (two spaces before more text) apart", () => {
    expect(kinds("first  ", { nextLineBlank: false })).toEqual([
      { from: 5, to: 7, kind: "hardbreak" },
    ]);
    // The end of a paragraph and code are not line breaks.
    expect(kinds("last  ", { nextLineBlank: true })[0].kind).toBe("trailing");
    expect(kinds("code  ", { nextLineBlank: false, inCode: () => true })[0].kind).toBe("trailing");
    // A tab at the end does not make a line break.
    expect(kinds("tab \t", { nextLineBlank: false }).map((mark) => mark.kind)).toEqual([
      "tab",
      "trailing",
    ]);
  });

  it("finds nothing on ordinary text", () => {
    expect(kinds("plain text")).toEqual([]);
  });
});

describe("whitespace marks in the editor", () => {
  const doc = ["one  ", "two　three", "```", "\tcode  ", "```"].join("\n");
  const classes = () =>
    harness
      .entries()
      .map((entry) => entry.className)
      .filter((name) => name?.startsWith("cm-ws-"));

  it("draws nothing while the setting is off", () => {
    harness = createPreviewHarness({ doc });
    expect(classes()).toEqual([]);
  });

  it("draws the marks when the setting is on, also inside code blocks", () => {
    harness = createPreviewHarness({ doc, settings: { showWhitespace: true } });
    expect(classes()).toEqual([
      "cm-ws-trailing cm-ws-hardbreak",
      "cm-ws-ideographic",
      "cm-ws-tab",
      "cm-ws-trailing",
    ]);
  });

  it("redraws when the setting changes", () => {
    harness = createPreviewHarness({ doc });
    harness.setSettings({ showWhitespace: true });
    harness.preview.refresh(harness.view);
    expect(classes()).toContain("cm-ws-tab");
  });
});
