// Text the editor draws itself: button labels, tooltips, and messages.
//
// A host translates them by passing `uiStrings` in its initial state (see
// adapters/editorHost.js): an object from these keys to text, where `{name}`
// stands for a value the editor fills in. Keys it leaves out, or gives no
// text, stay in English.
export const defaultUiStrings = Object.freeze({
  "code.copy": "Copy",
  "code.copied": "Copied",
  "code.copyTitle": "Copy code",

  "image.notFound": "Image not found: {src}",

  "mermaid.zoomOut": "Zoom out",
  "mermaid.zoomIn": "Zoom in",
  "mermaid.fit": "Fit",
  "mermaid.fitTitle": "Fit diagram",
  "mermaid.open": "Open diagram",
  "mermaid.edit": "Edit diagram",
  "mermaid.modalTitle": "Mermaid diagram",
  "mermaid.moveLeft": "Move left",
  "mermaid.moveUp": "Move up",
  "mermaid.moveDown": "Move down",
  "mermaid.moveRight": "Move right",
  "mermaid.close": "Close",

  "table.label": "Markdown table",
  "table.editableLabel": "Editable Markdown table",
  "table.editCells": "Edit table cells",
  "table.hint": "Enter: edit · Arrow keys: move · Shift+F10: actions",
  "table.addRow": "Add row",
  "table.row": "Row",
  "table.addColumn": "Add column",
  "table.column": "Column",
  "table.addColumnLeft": "Add column left",
  "table.addColumnRight": "Add column right",
  "table.deleteColumn": "Delete column",
  "table.addRowAbove": "Add row above",
  "table.addRowBelow": "Add row below",
  "table.deleteRow": "Delete row",
  "table.editAsMarkdown": "Edit as Markdown",

  "attachment.saving": "Saving {name}…",
  "attachment.savingUnnamed": "Saving image…",
  "attachment.tooLarge": "{name} is larger than {size} MB.",
  "attachment.tooLargeUnnamed": "The image is larger than {size} MB.",
  "attachment.readFailed": "The image could not be read.",
  "attachment.timedOut": "Saving the image timed out.",
  "attachment.saveFailed": "The image could not be saved.",
});

let uiStrings = defaultUiStrings;

// Replaces the host's translations. Unknown keys and values that are not
// text are ignored, so a host written for another version cannot blank a
// label.
export function setUiStrings(strings) {
  const next = { ...defaultUiStrings };
  if (strings && typeof strings === "object") {
    for (const [key, value] of Object.entries(strings)) {
      if (Object.hasOwn(defaultUiStrings, key) && typeof value === "string" && value) {
        next[key] = value;
      }
    }
  }
  uiStrings = Object.freeze(next);
}

export function t(key, params = {}) {
  const template = uiStrings[key] ?? key;
  return template.replace(/\{(\w+)\}/g, (placeholder, name) =>
    Object.hasOwn(params, name) ? String(params[name]) : placeholder,
  );
}
