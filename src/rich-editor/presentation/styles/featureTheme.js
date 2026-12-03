// Editor styles for the Markdown features added in 0.14: whitespace marks,
// math, footnotes and reference links, Obsidian highlights, comments, tags
// and block ids, note embeds, attachment placeholders and AI review marks.
// Kept apart from editorTheme.js, which styles the core Markdown preview.
import { EditorView } from "@codemirror/view";

export function createFeatureThemeExtension() {
  return EditorView.theme({
    // Whitespace marks (setting "Show whitespace"). Derived from each theme's
    // muted text color so they stay faint on every theme.
    "&": {
      "--rip-whitespace": "color-mix(in srgb, var(--rip-muted) 62%, transparent)",
    },
    ".cm-ws-tab": {
      position: "relative",
    },
    ".cm-ws-tab::before": {
      content: '"→"',
      position: "absolute",
      left: "0.15em",
      top: "0",
      color: "var(--rip-whitespace)",
      pointerEvents: "none",
    },
    ".cm-ws-ideographic": {
      boxShadow: "inset 0 0 0 1px var(--rip-whitespace)",
      borderRadius: "2px",
    },
    ".cm-ws-trailing": {
      backgroundColor: "color-mix(in srgb, var(--rip-danger) 16%, transparent)",
      borderRadius: "2px",
    },
    ".cm-ws-hardbreak": {
      backgroundColor: "color-mix(in srgb, var(--rip-accent) 18%, transparent)",
    },
    ".cm-ws-hardbreak::after": {
      content: '"↵"',
      marginLeft: "1px",
      color: "var(--rip-whitespace)",
      pointerEvents: "none",
    },
  });
}
