import { describe, expect, it } from "vitest";

import {
  attachmentLinkFormats,
  hasPreviewSettingChanged,
  normalizeAttachmentLinkFormat,
  mermaidPreviewSizes,
  normalizeMermaidPreviewSize,
  normalizePreviewWidth,
  normalizeRichEditorSettings,
  previewWidths,
  richThemes,
} from "../src/rich-editor/domain/settingsModel.js";
import { addedThemeNames } from "./helpers/addedThemePalettes.js";

const defaults = {
  richTheme: "default",
  richTablePreview: true,
  mermaidPreview: true,
  mermaidColorized: true,
  mermaidPreviewSize: "readable",
  gherkinPreview: true,
  previewWidth: "default",
  mathPreview: true,
  showWhitespace: false,
  attachmentLinkFormat: "markdown",
  aiReviewMarks: true,
  annotationsVisible: true,
};

describe("normalizeRichEditorSettings", () => {
  // Settings arrive from the extension host, from persisted webview state and
  // from the export shell, so every path is normalized before use.
  it("falls back to the package.json defaults without input", () => {
    expect(normalizeRichEditorSettings()).toEqual(defaults);
    expect(normalizeRichEditorSettings({})).toEqual(defaults);
  });

  it("passes explicit settings through unchanged", () => {
    const explicit = {
      richTheme: "midnight",
      richTablePreview: false,
      mermaidPreview: false,
      mermaidColorized: false,
      mermaidPreviewSize: "large",
      gherkinPreview: false,
      previewWidth: "wide",
      mathPreview: false,
      showWhitespace: true,
      attachmentLinkFormat: "wikilink",
      aiReviewMarks: false,
      annotationsVisible: false,
    };
    expect(normalizeRichEditorSettings(explicit)).toEqual(explicit);
  });

  it("only treats a strict false as disabling a preview toggle", () => {
    expect(
      normalizeRichEditorSettings({
        richTablePreview: 0,
        mermaidPreview: null,
        mermaidColorized: undefined,
        gherkinPreview: "false",
        mathPreview: "false",
        aiReviewMarks: 0,
        annotationsVisible: "false",
      }),
    ).toEqual(defaults);
  });

  it("only turns whitespace marks on for a strict true", () => {
    expect(normalizeRichEditorSettings({ showWhitespace: "true" }).showWhitespace).toBe(false);
    expect(normalizeRichEditorSettings({ showWhitespace: true }).showWhitespace).toBe(true);
  });

  it("falls back to following the VS Code theme for an empty theme name", () => {
    expect(normalizeRichEditorSettings({ richTheme: "" }).richTheme).toBe(
      "default",
    );
  });
});

describe("enum settings", () => {
  it("matches the contributed enums in package.json", () => {
    expect(mermaidPreviewSizes).toEqual(["source", "readable", "large"]);
    expect(previewWidths).toEqual(["default", "wide"]);
    expect(attachmentLinkFormats).toEqual(["markdown", "wikilink"]);
  });

  it.each([["wikilink", "wikilink"], ["markdown", "markdown"], ["html", "markdown"], [undefined, "markdown"]])(
    "normalizes the attachment link format %j",
    (value, expected) => {
      expect(normalizeAttachmentLinkFormat(value)).toBe(expected);
    },
  );

  it.each(mermaidPreviewSizes)("keeps the valid mermaid size %s", (size) => {
    expect(normalizeMermaidPreviewSize(size)).toBe(size);
  });

  it.each([["huge"], [""], [null], [undefined], [2], ["READABLE"]])(
    "falls back to readable for the invalid mermaid size %j",
    (value) => {
      expect(normalizeMermaidPreviewSize(value)).toBe("readable");
    },
  );

  it.each(previewWidths)("keeps the valid preview width %s", (width) => {
    expect(normalizePreviewWidth(width)).toBe(width);
  });

  it.each([["full"], [""], [null], [undefined], ["WIDE"]])(
    "falls back to default for the invalid preview width %j",
    (value) => {
      expect(normalizePreviewWidth(value)).toBe("default");
    },
  );
});

describe("hasPreviewSettingChanged", () => {
  it("requires no rebuild for identical settings", () => {
    expect(
      hasPreviewSettingChanged(defaults, normalizeRichEditorSettings()),
    ).toBe(false);
  });

  it.each([
    ["richTablePreview", false],
    ["mermaidPreview", false],
    ["mermaidColorized", false],
    ["mermaidPreviewSize", "large"],
    ["gherkinPreview", false],
    ["mathPreview", false],
    ["showWhitespace", true],
    ["aiReviewMarks", false],
  ])("rebuilds previews when %s changes", (key, value) => {
    expect(
      hasPreviewSettingChanged(
        defaults,
        normalizeRichEditorSettings({ ...defaults, [key]: value }),
      ),
    ).toBe(true);
  });

  // Theme and content width are pure styling, applied without rebuilding the
  // preview decorations.
  it.each([
    ["richTheme", "forest"],
    ["previewWidth", "wide"],
    ["attachmentLinkFormat", "wikilink"],
  ])("does not rebuild previews when %s changes", (key, value) => {
    expect(
      hasPreviewSettingChanged(
        defaults,
        normalizeRichEditorSettings({ ...defaults, [key]: value }),
      ),
    ).toBe(false);
  });
});

// STR-83: five light and five dark themes added beside the original seven.
describe("added themes", () => {
  it("are known theme values", () => {
    for (const name of addedThemeNames) {
      expect(richThemes).toContain(name);
    }
    expect(new Set(richThemes).size).toBe(richThemes.length);
    expect(richThemes).toHaveLength(17);
  });

  it.each(addedThemeNames)("keeps %s through normalization", (name) => {
    expect(normalizeRichEditorSettings({ richTheme: name })).toEqual({
      ...defaults,
      richTheme: name,
    });
  });

  it.each(addedThemeNames)("does not rebuild previews when switching to %s", (name) => {
    expect(
      hasPreviewSettingChanged(
        defaults,
        normalizeRichEditorSettings({ ...defaults, richTheme: name }),
      ),
    ).toBe(false);
  });
});
