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
    // Pasted and dropped images while the host saves them.
    ".cm-attachment-placeholder": {
      display: "inline-block",
      padding: "0 0.5em",
      border: "1px dashed var(--rip-border)",
      borderRadius: "4px",
      color: "var(--rip-muted)",
      fontSize: "0.88em",
    },
    // Math (KaTeX).
    ".cm-math-inline": {
      padding: "0 0.06em",
    },
    ".cm-math-block": {
      display: "block",
      padding: "0.35em 0",
      overflowX: "auto",
      overflowY: "hidden",
      textAlign: "center",
      cursor: "text",
    },
    ".cm-math-block .katex-display": {
      margin: "0.2em 0",
    },
    ".cm-math-source": {
      color: "var(--rip-syntax-purple)",
    },
    ".cm-math-pending": {
      color: "var(--rip-muted)",
      fontFamily: "var(--vscode-editor-font-family, monospace)",
    },
    ".cm-math-error": {
      color: "var(--rip-danger)",
      fontFamily: "var(--vscode-editor-font-family, monospace)",
      textDecorationLine: "underline",
      textDecorationStyle: "wavy",
      textDecorationColor: "var(--rip-danger)",
    },
    // Obsidian highlights, comments and tags.
    ".cm-highlight": {
      borderRadius: "3px",
      padding: "0 0.08em",
      color: "inherit",
      backgroundColor: "color-mix(in srgb, #f5d90a 42%, transparent)",
    },
    ".cm-obsidian-comment": {
      color: "var(--rip-muted)",
      opacity: "0.62",
    },
    ".cm-tag": {
      borderRadius: "999px",
      padding: "0 0.42em",
      color: "var(--rip-link)",
      backgroundColor: "color-mix(in srgb, var(--rip-link) 13%, transparent)",
      fontSize: "0.92em",
    },
    ".cm-line:not(.cm-activeLine) .cm-tag, .cm-table-preview .cm-tag, .cm-callout-preview .cm-tag": {
      cursor: "pointer",
    },
    ".cm-block-id": {
      color: "var(--rip-muted)",
      opacity: "0.55",
      fontSize: "0.85em",
    },
    // Note embeds (![[note]]).
    ".cm-embed": {
      display: "block",
      margin: "0.3em 0",
      border: "1px solid var(--rip-border)",
      borderLeft: "3px solid var(--rip-link)",
      borderRadius: "6px",
      padding: "0.35em 0.9em 0.5em",
      backgroundColor: "color-mix(in srgb, var(--rip-panel) 55%, transparent)",
      whiteSpace: "normal",
    },
    ".cm-embed-title": {
      display: "inline-block",
      marginBottom: "0.2em",
      color: "var(--rip-link)",
      fontSize: "0.86em",
      fontWeight: "650",
      textDecoration: "none",
      cursor: "pointer",
    },
    ".cm-embed-title:hover": {
      textDecoration: "underline",
    },
    ".cm-embed-note, .cm-embed-loading": {
      color: "var(--rip-muted)",
      fontSize: "0.9em",
    },
    ".cm-embed.cm-embed-missing": {
      borderStyle: "dashed",
      opacity: "0.7",
    },
    ".cm-embed-frame": {
      width: "100%",
      minHeight: "240px",
      border: "0",
    },
    // Footnotes and reference links. "[text]" without a definition is text.
    ".cm-literal-brackets, .cm-literal-brackets *": {
      color: "var(--rip-fg) !important",
      textDecoration: "none !important",
    },
    ".cm-footnote-ref": {
      position: "relative",
      padding: "0 0.12em",
      color: "var(--rip-link)",
      fontSize: "0.72em",
      lineHeight: "1",
      verticalAlign: "super",
      cursor: "pointer",
    },
    ".cm-footnote-ref:hover": {
      textDecoration: "underline",
    },
    ".cm-footnote-popover": {
      position: "absolute",
      top: "1.6em",
      left: "0",
      zIndex: "20",
      width: "max-content",
      maxWidth: "min(26rem, 70vw)",
      padding: "6px 9px",
      border: "1px solid var(--rip-border)",
      borderRadius: "6px",
      color: "var(--rip-fg)",
      backgroundColor: "var(--rip-panel)",
      boxShadow: "0 6px 18px rgba(0, 0, 0, 0.18)",
      fontSize: "0.86rem",
      lineHeight: "1.5",
      whiteSpace: "normal",
      cursor: "default",
    },
    ".cm-footnote-missing": {
      textDecorationLine: "underline",
      textDecorationStyle: "dotted",
      textDecorationColor: "var(--rip-danger)",
    },
    ".cm-footnote-source": {
      color: "var(--rip-link)",
    },
    ".cm-line.cm-footnote-definition-line": {
      color: "var(--rip-muted)",
      fontSize: "0.92em",
    },
    ".cm-footnote-label": {
      marginRight: "0.4em",
      color: "var(--rip-link)",
      fontWeight: "650",
      cursor: "pointer",
    },
    ".cm-footnote-backref": {
      marginLeft: "0.4em",
      color: "var(--rip-link)",
      cursor: "pointer",
    },
    ".cm-footnotes": {
      marginTop: "1.4em",
      paddingTop: "0.6em",
      borderTop: "1px solid var(--rip-border)",
      color: "var(--rip-muted)",
      fontSize: "0.92em",
    },
    ".cm-footnotes ol": {
      margin: "0",
      paddingLeft: "1.6em",
    },
  });
}
