// Margin marks on lines an AI agent wrote that nobody has reviewed yet.
//
// The host works out which lines those are (git blame and commit trailers,
// plus agent writes it saw happen; see src/host/aiReview.js) and sends
//
//   { type: "aiReview", lines: [{ line, agent, commit, subject }] }
//
// with 0-based lines. Each gets a purple bar in its own gutter, next to the
// Git change markers; hovering it says who wrote the line and in which
// commit. Clicking it opens a menu that marks the line, its section or the
// whole document as reviewed, which the editor reports as
//
//   { type: "markAiReviewed", scope: "line" | "section" | "document",
//     lines: [<0-based line>], texts: [<line text>] }
//
// The host records the texts as reviewed and sends the marks again. Until it
// does, marks follow their lines through edits, and the ones just reviewed
// are taken away at once.
import { MapMode, RangeSetBuilder, StateEffect, StateField } from "@codemirror/state";
import { EditorView, GutterMarker, gutter } from "@codemirror/view";
import { findSectionRange } from "../../domain/aiReviewLines.js";

const MENU_ITEMS = [
  { scope: "line", label: "Mark line as reviewed" },
  { scope: "section", label: "Mark section as reviewed" },
  { scope: "document", label: "Mark document as reviewed" },
];

export function describeAiReviewEntry(entry) {
  const agent = entry.agent || "an agent";
  if (entry.commit) {
    const subject = entry.subject ? ` “${entry.subject}”` : "";
    return `Written by ${agent} in ${entry.commit}${subject} — not reviewed yet`;
  }
  return `Written by ${agent}, not committed — not reviewed yet`;
}

export function createAiReviewGutter({ postMessage, isEnabled = () => true }) {
  const setAiReviewLines = StateEffect.define();
  const dropAiReviewLines = StateEffect.define();
  let menu = null;

  const aiReviewField = StateField.define({
    create(state) {
      return buildState(state, [], isEnabled());
    },

    update(value, transaction) {
      let entries = value.entries;
      let changed = false;
      if (transaction.docChanged) {
        entries = mapEntries(entries, transaction.changes, transaction.state.doc);
        changed = true;
      }
      for (const effect of transaction.effects) {
        if (effect.is(setAiReviewLines)) {
          entries = entriesFromLines(transaction.state.doc, effect.value);
          changed = true;
        } else if (effect.is(dropAiReviewLines)) {
          const dropped = new Set(effect.value);
          entries = entries.filter((entry) => !dropped.has(entry.from));
          changed = true;
        }
      }
      // The setting is read on every transaction, so turning it off in the
      // settings menu (which redraws the previews) hides the marks too.
      const enabled = isEnabled();
      return changed || enabled !== value.enabled
        ? buildState(transaction.state, entries, enabled)
        : value;
    },

    provide: (field) => [
      gutter({
        class: "cm-ai-review-gutter",
        renderEmptyElements: false,
        markers: (view) => view.state.field(field).markers,
        // A preview widget (table, diagram, front matter...) stands for
        // several lines; it carries one mark for all the agent lines it hides.
        widgetMarker: (view, _widget, block) => {
          const state = view.state.field(field);
          const entries = state.enabled ? entriesInBlock(state.entries, block) : [];
          return entries.length > 0 ? new AiReviewMarker(entries) : null;
        },
        lineMarkerChange: (update) =>
          update.transactions.some((transaction) =>
            transaction.effects.some(
              (effect) => effect.is(setAiReviewLines) || effect.is(dropAiReviewLines),
            ),
          ) || update.startState.field(field).enabled !== update.state.field(field).enabled,
        domEventHandlers: {
          mousedown(view, block, event) {
            const state = view.state.field(field);
            const entries = state.enabled ? entriesInBlock(state.entries, block) : [];
            if (entries.length === 0) {
              return false;
            }
            event.preventDefault();
            openMenu(view, entries, event);
            return true;
          },
        },
      }),
      aiReviewTheme,
    ],
  });

  function update(view, lines) {
    if (!view) return;
    view.dispatch({ effects: setAiReviewLines.of(normalizeAiReviewLines(lines)) });
  }

  function closeMenu() {
    if (!menu) return;
    menu.element.remove();
    document.removeEventListener("pointerdown", menu.onPointerDown, true);
    document.removeEventListener("keydown", menu.onKeyDown, true);
    menu = null;
  }

  function openMenu(view, entries, event) {
    closeMenu();
    const element = document.createElement("div");
    element.className = "cm-ai-review-menu";
    element.setAttribute("role", "menu");

    const description = document.createElement("div");
    description.className = "cm-ai-review-menu-description";
    description.textContent = describeAiReviewEntry(entries[0]);
    element.appendChild(description);

    for (const { scope, label } of MENU_ITEMS) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "cm-ai-review-menu-item";
      button.dataset.scope = scope;
      button.setAttribute("role", "menuitem");
      button.textContent = label;
      button.addEventListener("mousedown", (buttonEvent) => buttonEvent.preventDefault());
      button.addEventListener("click", (buttonEvent) => {
        buttonEvent.preventDefault();
        buttonEvent.stopPropagation();
        closeMenu();
        markReviewed(view, scope, entries);
      });
      element.appendChild(button);
    }

    const bounds = view.dom.getBoundingClientRect();
    element.style.left = `${Math.max(0, (event.clientX ?? bounds.left) - bounds.left + 8)}px`;
    element.style.top = `${Math.max(0, (event.clientY ?? bounds.top) - bounds.top + 4)}px`;
    view.dom.appendChild(element);

    const onPointerDown = (pointerEvent) => {
      if (!element.contains(pointerEvent.target)) {
        closeMenu();
      }
    };
    const onKeyDown = (keyEvent) => {
      if (keyEvent.key === "Escape") {
        keyEvent.preventDefault();
        keyEvent.stopPropagation();
        closeMenu();
        view.focus();
      }
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    menu = { element, onPointerDown, onKeyDown };
    element.querySelector("button")?.focus();
  }

  // Sends the lines a scope covers and takes their marks away until the host
  // answers with the new set.
  function markReviewed(view, scope, clickedEntries) {
    const state = view.state.field(aiReviewField);
    const doc = view.state.doc;
    let chosen;
    if (scope === "document") {
      chosen = state.entries;
    } else if (scope === "section") {
      const lineTexts = doc.toString().split("\n");
      const clickedLine = doc.lineAt(clickedEntries[0].from).number - 1;
      const range = findSectionRange(lineTexts, clickedLine);
      chosen = state.entries.filter((entry) => {
        const line = doc.lineAt(entry.from).number - 1;
        return line >= range.from && line < range.to;
      });
    } else {
      chosen = clickedEntries;
    }
    if (chosen.length === 0) {
      return;
    }
    const lines = chosen.map((entry) => doc.lineAt(entry.from));
    postMessage({
      type: "markAiReviewed",
      scope,
      lines: lines.map((line) => line.number - 1),
      texts: lines.map((line) => line.text),
    });
    view.dispatch({ effects: dropAiReviewLines.of(chosen.map((entry) => entry.from)) });
  }

  return {
    extension: aiReviewField,
    update,
    closeMenu,
    // For tests and the host command: the marks as the editor shows them now.
    entries(view) {
      if (!view) return [];
      const { entries } = view.state.field(aiReviewField);
      return entries.map((entry) => ({
        line: view.state.doc.lineAt(entry.from).number - 1,
        agent: entry.agent,
        commit: entry.commit,
        subject: entry.subject,
      }));
    },
  };
}

class AiReviewMarker extends GutterMarker {
  constructor(entries) {
    super();
    this.title =
      entries.length > 1
        ? `${describeAiReviewEntry(entries[0])} (${entries.length} lines)`
        : describeAiReviewEntry(entries[0]);
  }

  eq(other) {
    return other instanceof AiReviewMarker && other.title === this.title;
  }

  toDOM() {
    const element = document.createElement("span");
    element.className = "cm-ai-review-mark";
    element.title = this.title;
    element.setAttribute("aria-label", this.title);
    return element;
  }
}

AiReviewMarker.prototype.elementClass = "cm-ai-review-line";

function normalizeAiReviewLines(lines) {
  if (!Array.isArray(lines)) {
    return [];
  }
  return lines
    .filter((entry) => entry && Number.isInteger(entry.line) && entry.line >= 0)
    .map((entry) => ({
      line: entry.line,
      agent: typeof entry.agent === "string" && entry.agent ? entry.agent : "an agent",
      commit: typeof entry.commit === "string" && entry.commit ? entry.commit : null,
      subject: typeof entry.subject === "string" ? entry.subject : null,
    }));
}

function entriesFromLines(doc, lines) {
  const seen = new Set();
  const entries = [];
  for (const entry of lines) {
    if (entry.line >= doc.lines || seen.has(entry.line)) {
      continue;
    }
    seen.add(entry.line);
    const { line, ...info } = entry;
    entries.push({ ...info, from: doc.line(line + 1).from });
  }
  return entries.sort((left, right) => left.from - right.from);
}

// Keeps each mark on its line's start. A mark whose line was deleted goes.
function mapEntries(entries, changes, doc) {
  const seen = new Set();
  const mapped = [];
  for (const entry of entries) {
    const position = changes.mapPos(entry.from, -1, MapMode.TrackDel);
    if (position === null) {
      continue;
    }
    const from = doc.lineAt(position).from;
    if (!seen.has(from)) {
      seen.add(from);
      mapped.push({ ...entry, from });
    }
  }
  return mapped.sort((left, right) => left.from - right.from);
}

function entriesInBlock(entries, block) {
  return entries.filter((entry) => entry.from >= block.from && entry.from <= block.to);
}

function buildState(state, entries, enabled) {
  const builder = new RangeSetBuilder();
  if (enabled) {
    for (const entry of entries) {
      builder.add(entry.from, entry.from, new AiReviewMarker([entry]));
    }
  }
  return { entries, enabled, markers: builder.finish() };
}

const aiReviewPurple = "var(--vscode-charts-purple, #b180d7)";

const aiReviewTheme = EditorView.baseTheme({
  ".cm-gutter.cm-ai-review-gutter": {
    width: "10px",
    minWidth: "10px",
    borderRight: "0",
  },
  ".cm-ai-review-gutter .cm-gutterElement": {
    position: "relative",
    padding: "0",
  },
  ".cm-ai-review-mark": {
    position: "absolute",
    left: "2px",
    top: "3px",
    bottom: "3px",
    width: "5px",
    minHeight: "12px",
    borderRadius: "3px",
    cursor: "pointer",
    backgroundColor: `color-mix(in srgb, ${aiReviewPurple} 80%, transparent)`,
  },
  ".cm-ai-review-mark:hover": {
    backgroundColor: aiReviewPurple,
  },
  ".cm-ai-review-menu": {
    position: "absolute",
    zIndex: "500",
    display: "flex",
    flexDirection: "column",
    minWidth: "220px",
    maxWidth: "360px",
    padding: "4px",
    borderRadius: "6px",
    border: "1px solid var(--rip-border, var(--vscode-menu-border, #454545))",
    color: "var(--vscode-menu-foreground, var(--rip-fg))",
    backgroundColor: "var(--vscode-menu-background, var(--rip-bg))",
    boxShadow: "0 4px 16px rgba(0, 0, 0, 0.28)",
    fontFamily: "var(--vscode-font-family)",
    fontSize: "12px",
  },
  ".cm-ai-review-menu-description": {
    padding: "4px 8px 6px",
    borderBottom: `2px solid color-mix(in srgb, ${aiReviewPurple} 60%, transparent)`,
    marginBottom: "4px",
    opacity: "0.85",
  },
  ".cm-ai-review-menu-item": {
    textAlign: "left",
    padding: "4px 8px",
    border: "0",
    borderRadius: "4px",
    color: "inherit",
    background: "transparent",
    font: "inherit",
    cursor: "pointer",
  },
  ".cm-ai-review-menu-item:hover, .cm-ai-review-menu-item:focus": {
    outline: "none",
    color: "var(--vscode-menu-selectionForeground, inherit)",
    backgroundColor: "var(--vscode-menu-selectionBackground, var(--rip-hover))",
  },
});
