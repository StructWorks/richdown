export const richThemes = [
  "default",
  "midnight",
  "graphite",
  "forest",
  "carbon",
  "rose",
  "amethyst",
  "abyss",
  "mocha",
  "ivory",
  "paper",
  "solar",
  "ink",
  "sakura",
  "lavender",
  "sage",
  "mist",
];
export const mermaidPreviewSizes = ["source", "readable", "large"];
export const previewWidths = ["default", "wide"];
// How a pasted or dropped image is linked once the host has saved it:
// ![](assets/x.png) or ![[x.png]].
export const attachmentLinkFormats = ["markdown", "wikilink"];

export function normalizeRichEditorSettings(nextSettings = {}) {
  return {
    richTheme: nextSettings.richTheme || "default",
    richTablePreview: nextSettings.richTablePreview !== false,
    mermaidPreview: nextSettings.mermaidPreview !== false,
    mermaidColorized: nextSettings.mermaidColorized !== false,
    mermaidPreviewSize: normalizeMermaidPreviewSize(
      nextSettings.mermaidPreviewSize,
    ),
    gherkinPreview: nextSettings.gherkinPreview !== false,
    previewWidth: normalizePreviewWidth(nextSettings.previewWidth),
    mathPreview: nextSettings.mathPreview !== false,
    // Off unless turned on: the marks are a writing aid, not the look.
    showWhitespace: nextSettings.showWhitespace === true,
    attachmentLinkFormat: normalizeAttachmentLinkFormat(
      nextSettings.attachmentLinkFormat,
    ),
    aiReviewMarks: nextSettings.aiReviewMarks !== false,
    // Red-pen notes and comments from Richdown on the web and the iPad.
    annotationsVisible: nextSettings.annotationsVisible !== false,
  };
}

export function normalizeMermaidPreviewSize(value) {
  return mermaidPreviewSizes.includes(value) ? value : "readable";
}

export function normalizePreviewWidth(value) {
  return previewWidths.includes(value) ? value : "default";
}

export function normalizeAttachmentLinkFormat(value) {
  return attachmentLinkFormats.includes(value) ? value : "markdown";
}

export function hasPreviewSettingChanged(previousSettings, nextSettings) {
  return (
    previousSettings.richTablePreview !== nextSettings.richTablePreview ||
    previousSettings.mermaidPreview !== nextSettings.mermaidPreview ||
    previousSettings.mermaidColorized !== nextSettings.mermaidColorized ||
    previousSettings.mermaidPreviewSize !== nextSettings.mermaidPreviewSize ||
    previousSettings.gherkinPreview !== nextSettings.gherkinPreview ||
    previousSettings.mathPreview !== nextSettings.mathPreview ||
    previousSettings.showWhitespace !== nextSettings.showWhitespace ||
    previousSettings.aiReviewMarks !== nextSettings.aiReviewMarks
  );
}
