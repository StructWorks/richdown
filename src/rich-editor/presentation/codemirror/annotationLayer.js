// Red-pen annotations and typed comments over the Rich Editor.
//
// The host reads `.richdown/annotations/<file>/<writer>.json` (written by
// Richdown on the web and the iPad; see src/host/annotations.js) and sends
//
//   { type: "annotations", sets: [{ author: { id, name }, annotations }] }
//
// Each annotation is placed on its block (domain/annotations.js) and drawn:
//
// - ink: an SVG layer over the scroller (it lets every pointer through),
//   each stroke measured in the block's width from its top-left corner, so
//   it follows the block when the text wraps or moves. A note somebody has
//   dealt with (`resolution`) is faded, and a label with the writer's name
//   and what was done sits above it, clear of the text's first line. The
//   handwriting as read (`note`) is not shown, as in richdown-web: what the
//   iPad reads from handwriting is too often wrong to be put on the page;
// - typed comments (`kind: "comment"`): their passage highlighted, followed
//   by a pill with the writer, the comment and its state; clicking the pill
//   shows the whole comment;
// - a bar at the bottom left: a chip per writer, to show or hide theirs, and
//   one for notes whose block can't be found any more (orphans), which opens
//   a list of them (ink as a small picture, comments with their text). Nothing
//   is dropped and nothing can be changed here.
//
// The Rich Editor is always editable, so unlike richdown-web's reading view
// the overlay is shown while editing, whenever the `annotationsVisible`
// setting (richdown.annotations.enabled) is on; it is worked out again on
// every edit, change of geometry or viewport, new set of annotations and
// change of setting. Not on scroll: the ink layer sits in the scroller, so it
// scrolls with the text by itself, and CodeMirror reports any height it learns
// while scrolling as a change of geometry.
// With the setting off, or no annotations, none of it is shown.
import { StateEffect, StateField } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType } from "@codemirror/view";
import {
  describeResolution,
  documentBlocks,
  findQuote,
  isComment,
  normalizeAnnotationSets,
  placeAnnotations,
  strokeOutline,
  strokeWidth,
} from "../../domain/annotations.js";

const SVG_NS = "http://www.w3.org/2000/svg";
// The longest comment shown in its pill; the rest is a click away.
const SHOWN_COMMENT = 140;
// How long after typing the comments are looked for again from their quotes
// (until then their highlights move with the text).
const REPLACE_DELAY_MS = 250;
const SOMEONE = "Someone";
// Room kept between an ink label's baseline and the block's top or the
// highest point of the ink.
const LABEL_ABOVE_BLOCK = 4;
const LABEL_ABOVE_INK = 6;
// Room kept between a comment's popover and the editor's edges.
const POPOVER_MARGIN = 8;

// Where an ink label goes, in the layer's coordinates: above both the top of
// its block and the highest point of the ink, so it never sits on the text's
// first line (an underline or a strike-through starts in the middle of it),
// from the leftmost point of the ink.
export function inkLabelPosition({ top, points }) {
  let minX = Infinity;
  let minY = Infinity;
  for (const point of points) {
    if (point.x < minX) minX = point.x;
    if (point.y < minY) minY = point.y;
  }
  if (!Number.isFinite(minY)) return { x: 0, y: top - LABEL_ABOVE_BLOCK };
  return { x: minX, y: Math.min(top - LABEL_ABOVE_BLOCK, minY - LABEL_ABOVE_INK) };
}

// Where a popover of the given size goes in an area of the given size: under
// its target, above it when there is no room below, and always inside the
// area with `margin` to spare (pinned to the top left when it can't fit).
export function placePopover({ target, size, area, margin = POPOVER_MARGIN }) {
  const fits = (value, extent, length) =>
    Math.max(margin, Math.min(value, extent - length - margin));
  let top = target.bottom + 6;
  if (top + size.height > area.height - margin) {
    const above = target.top - 6 - size.height;
    if (above >= margin) top = above;
  }
  return {
    left: fits(target.left, area.width, size.width),
    top: fits(top, area.height, size.height),
  };
}

export function createAnnotationLayer({ isVisible = () => true } = {}) {
  const setAnnotationSets = StateEffect.define();
  // The setting or the hidden writers changed: everything is placed again.
  const refreshAnnotations = StateEffect.define();
  // Writers whose annotations are hidden, by id (for this editor).
  const hidden = new Set();

  const setsField = StateField.define({
    create: () => [],
    update(value, transaction) {
      for (const effect of transaction.effects) {
        if (effect.is(setAnnotationSets)) return effect.value;
      }
      return value;
    },
  });

  // The sets shown now: none while hidden by the setting, and not those of
  // writers hidden in the bar.
  function shownSets(state) {
    if (!isVisible()) return [];
    return (state.field(setsField, false) ?? []).filter((set) => !hidden.has(set.author.id));
  }

  // Every comment shown, placed: its block and its passage (null when the
  // passage itself has gone).
  function placedComments(state) {
    const comments = shownSets(state).flatMap((set) =>
      set.annotations.filter(isComment).map((annotation) => ({ set, annotation })),
    );
    if (!comments.length) return [];
    const blocks = documentBlocks(state);
    const places = placeAnnotations(
      blocks,
      comments.map((comment) => comment.annotation),
    );
    return comments.flatMap((comment, index) => {
      const place = places[index];
      if (place === null || place === undefined) return [];
      const block = blocks[place];
      const range = findQuote(state.doc, block, comment.annotation.marks?.[0]);
      return [{ ...comment, block, range }];
    });
  }

  function commentDecorations(state) {
    const decorations = [];
    for (const { set, annotation, block, range } of placedComments(state)) {
      const resolved = Boolean(annotation.resolution);
      if (range) {
        decorations.push(
          Decoration.mark({
            class: `cm-annotation-commented${resolved ? " is-resolved" : ""}`,
            attributes: { "data-comment": annotation.id },
          }).range(range.from, range.to),
        );
      }
      // After the passage; at the end of its block's first line when the
      // passage has gone.
      const at = range ? range.to : state.doc.lineAt(block.from).to;
      decorations.push(
        Decoration.widget({
          widget: new CommentWidget({
            id: annotation.id,
            name: set.author.name || SOMEONE,
            note: annotation.note ?? "",
            quote: annotation.marks?.[0]?.exact ?? "",
            resolution: annotation.resolution ?? null,
            lost: !range,
          }),
          side: 1,
        }).range(at),
      );
    }
    return Decoration.set(decorations, true);
  }

  const commentsField = StateField.define({
    create: (state) => commentDecorations(state),
    update(value, transaction) {
      const changed = transaction.effects.some(
        (effect) => effect.is(setAnnotationSets) || effect.is(refreshAnnotations),
      );
      if (changed) return commentDecorations(transaction.state);
      return transaction.docChanged ? value.map(transaction.changes) : value;
    },
    provide: (field) => EditorView.decorations.from(field),
  });

  class CommentWidget extends WidgetType {
    constructor(comment) {
      super();
      this.comment = comment;
    }

    eq(other) {
      return JSON.stringify(other.comment) === JSON.stringify(this.comment);
    }

    toDOM(view) {
      const { id, name, note, resolution, lost } = this.comment;
      const pill = document.createElement("button");
      pill.type = "button";
      pill.className = `cm-annotation-comment${resolution ? " is-resolved" : ""}${lost ? " is-lost" : ""}`;
      pill.dataset.comment = id;
      const done = describeResolution(resolution, { max: 60 });
      pill.title = [
        `${name}: ${note}`,
        lost ? "The text this was on was changed." : "",
        done,
      ]
        .filter(Boolean)
        .join("\n");
      pill.setAttribute("aria-label", `Comment by ${name}: ${note}`);
      const writer = document.createElement("strong");
      writer.textContent = name;
      const text = document.createElement("span");
      text.className = "cm-annotation-comment-text";
      text.textContent =
        note.length > SHOWN_COMMENT ? `${note.slice(0, SHOWN_COMMENT).trimEnd()}…` : note;
      pill.append(writer, text);
      if (done) {
        const status = document.createElement("span");
        status.className = "cm-annotation-comment-status";
        status.textContent = done;
        pill.append(status);
      }
      pill.addEventListener("mousedown", (event) => event.preventDefault());
      pill.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        view.plugin(layerPlugin)?.openComment(this.comment, pill);
      });
      return pill;
    }

    ignoreEvent() {
      return true;
    }
  }

  const layerPlugin = ViewPlugin.fromClass(
    class {
      constructor(view) {
        this.view = view;
        this.layer = document.createElement("div");
        this.layer.className = "cm-annotations";
        this.layer.setAttribute("aria-hidden", "true");
        view.scrollDOM.append(this.layer);
        this.bar = document.createElement("div");
        this.bar.className = "cm-annotation-writers";
        this.bar.setAttribute("role", "group");
        this.bar.setAttribute("aria-label", "Annotations by writer");
        this.bar.hidden = true;
        view.dom.append(this.bar);
        this.showOrphans = false;
        this.orphans = document.createElement("div");
        this.orphans.className = "cm-annotation-orphans";
        this.orphans.setAttribute("role", "dialog");
        this.orphans.setAttribute("aria-label", "Annotations without a place");
        this.orphans.hidden = true;
        view.dom.append(this.orphans);
        this.popover = null;
        this.drawn = "";
        this.barKey = "";
        this.replaceTimer = undefined;
        this.measure = {
          read: (v) => this.read(v),
          write: (measured) => this.write(measured),
          key: this,
        };
        view.requestMeasure(this.measure);
      }

      update(update) {
        if (update.docChanged) {
          // The comments' quotes are looked for again once typing pauses.
          clearTimeout(this.replaceTimer);
          this.replaceTimer = setTimeout(() => {
            this.replaceTimer = undefined;
            if ((update.view.state.field(setsField, false) ?? []).length) {
              update.view.dispatch({ effects: refreshAnnotations.of(null) });
            }
          }, REPLACE_DELAY_MS);
        }
        if (
          update.docChanged ||
          update.geometryChanged ||
          update.viewportChanged ||
          update.startState.field(setsField, false) !== update.state.field(setsField, false) ||
          update.transactions.some((transaction) =>
            transaction.effects.some((effect) => effect.is(refreshAnnotations)),
          )
        ) {
          this.view.requestMeasure(this.measure);
        }
        // A comment that is no longer shown (its writer hidden, the setting
        // off, the host's annotations changed) takes its popover with it.
        if (this.popover && !this.isCommentShown(update.state, this.popover.comment)) {
          this.closePopover();
        }
      }

      isCommentShown(state, id) {
        let shown = false;
        state.field(commentsField, false)?.between(0, state.doc.length, (from, to, value) => {
          if (value.spec.widget?.comment?.id === id) {
            shown = true;
            return false;
          }
          return undefined;
        });
        return shown;
      }

      read(view) {
        const all = isVisible() ? (view.state.field(setsField, false) ?? []) : [];
        const empty = { shapes: [], labels: [], writers: all, orphans: [] };
        const sets = all.filter((set) => !hidden.has(set.author.id));
        if (!sets.length) return empty;
        const blocks = documentBlocks(view.state);
        const geometry = measureGeometry(view);
        const shapes = [];
        const labels = [];
        const orphans = [];
        for (const set of sets) {
          const name = set.author.name || SOMEONE;
          const places = placeAnnotations(blocks, set.annotations);
          set.annotations.forEach((annotation, index) => {
            const place = places[index];
            if (place === null || place === undefined) {
              orphans.push({ annotation, name });
              return;
            }
            if (isComment(annotation) || !geometry || !annotation.strokes.length) return;
            const top = geometry.blockTop(blocks[place]);
            const toLayer = (x, y) => ({
              x: geometry.left + x * geometry.width,
              y: top + y * geometry.width,
            });
            const faded = Boolean(annotation.resolution);
            const inked = [];
            for (const stroke of annotation.strokes) {
              const points = [];
              for (let i = 0; i + 2 < stroke.points.length; i += 3) {
                const point = toLayer(stroke.points[i], stroke.points[i + 1]);
                points.push({
                  ...point,
                  width: strokeWidth(stroke.width * geometry.width, stroke.points[i + 2]),
                });
              }
              shapes.push({ color: stroke.color, d: strokeOutline(points), faded, id: annotation.id });
              inked.push(...points);
            }
            // The writer and what was done; never the handwriting as read.
            const label = [name, describeResolution(annotation.resolution, { max: 48 })]
              .filter(Boolean)
              .join(" · ");
            labels.push({
              name: label,
              color: annotation.strokes[0].color,
              ...inkLabelPosition({ top, points: inked }),
              faded,
              id: annotation.id,
            });
          });
        }
        return { shapes, labels, writers: all, orphans };
      }

      write({ shapes, labels, writers, orphans }) {
        this.renderBar(writers, orphans);
        const key = JSON.stringify([shapes, labels]);
        if (key === this.drawn) return;
        this.drawn = key;
        if (!shapes.length && !labels.length) {
          this.layer.replaceChildren();
          return;
        }
        const svg = document.createElementNS(SVG_NS, "svg");
        svg.setAttribute("class", "cm-annotations-svg");
        for (const { color, d, faded, id } of shapes) {
          const path = document.createElementNS(SVG_NS, "path");
          path.setAttribute("d", d);
          path.setAttribute("fill", color);
          path.setAttribute("data-annotation", id);
          if (faded) path.setAttribute("fill-opacity", "0.3");
          svg.append(path);
        }
        for (const { name, color, x, y, faded, id } of labels) {
          const text = document.createElementNS(SVG_NS, "text");
          text.setAttribute("class", `cm-annotation-name${faded ? " is-resolved" : ""}`);
          text.setAttribute("x", String(Math.round(x)));
          text.setAttribute("y", String(Math.round(y)));
          text.setAttribute("fill", color);
          text.setAttribute("data-annotation", id);
          text.textContent = name;
          svg.append(text);
        }
        this.layer.replaceChildren(svg);
      }

      // A chip per writer (showing or hiding theirs), and one for the notes
      // without a place, if any.
      renderBar(writers, orphans) {
        const key = JSON.stringify([
          writers.map((set) => [set.author.id, set.author.name, hidden.has(set.author.id)]),
          orphans.map(({ annotation, name }) => [annotation.id, name, annotation.note, annotation.resolution]),
          this.showOrphans,
        ]);
        if (key === this.barKey) return;
        this.barKey = key;
        if (!orphans.length) this.showOrphans = false;
        this.bar.hidden = writers.length === 0;
        if (this.bar.hidden) this.closePopover();
        const chips = writers.map(({ author, annotations }) => {
          const chip = document.createElement("button");
          chip.type = "button";
          chip.className = "cm-annotation-writer";
          chip.dataset.writer = author.id;
          const shown = !hidden.has(author.id);
          const name = author.name || SOMEONE;
          chip.setAttribute("aria-pressed", String(shown));
          chip.title = shown ? `Hide what ${name} wrote` : `Show what ${name} wrote`;
          const color = annotations.find((annotation) => annotation.strokes?.[0])?.strokes[0].color;
          chip.style.setProperty("--writer", color ?? "#e6a000");
          chip.textContent = name;
          chip.addEventListener("mousedown", (event) => event.preventDefault());
          chip.addEventListener("click", () => {
            if (hidden.has(author.id)) hidden.delete(author.id);
            else hidden.add(author.id);
            this.closePopover();
            this.view.dispatch({ effects: refreshAnnotations.of(null) });
          });
          return chip;
        });
        if (orphans.length) {
          const chip = document.createElement("button");
          chip.type = "button";
          chip.className = "cm-annotation-writer cm-annotation-orphan-chip";
          chip.setAttribute("aria-expanded", String(this.showOrphans));
          chip.title = "Notes whose text was changed or removed";
          chip.textContent = `Without a place (${orphans.length})`;
          chip.addEventListener("mousedown", (event) => event.preventDefault());
          chip.addEventListener("click", () => {
            this.showOrphans = !this.showOrphans;
            this.barKey = "";
            this.view.requestMeasure(this.measure);
          });
          chips.push(chip);
        }
        this.bar.replaceChildren(...chips);
        this.renderOrphans(orphans);
      }

      // Each note without a place, with the text it was on. Read only.
      renderOrphans(orphans) {
        this.orphans.hidden = !this.showOrphans || !orphans.length;
        if (this.orphans.hidden) {
          this.orphans.replaceChildren();
          return;
        }
        const title = document.createElement("p");
        title.className = "cm-annotation-orphans-title";
        title.textContent = "The text these were written on was changed or removed.";
        const list = document.createElement("ul");
        for (const { annotation, name } of orphans) {
          const item = document.createElement("li");
          item.dataset.annotation = annotation.id;
          const preview = isComment(annotation)
            ? commentPreview(annotation)
            : strokesPreview(annotation.strokes);
          const text = document.createElement("div");
          text.className = "cm-annotation-orphan-text";
          const who = document.createElement("strong");
          who.textContent = name;
          const was = document.createElement("span");
          const anchorText = annotation.anchor?.text ?? "";
          const excerpt = anchorText.length > 60 ? `${anchorText.slice(0, 60)}…` : anchorText;
          const done = describeResolution(annotation.resolution, { max: 60 });
          was.textContent = `Was on “${excerpt}”${done ? ` · ${done}` : ""}`;
          // Ink is shown as its picture only: the handwriting as read
          // (`note`) is left out, as on the ink itself.
          text.append(who, was);
          item.append(preview, text);
          list.append(item);
        }
        this.orphans.replaceChildren(title, list);
      }

      // The whole of a comment that was clicked.
      openComment(comment, target) {
        this.closePopover();
        const popover = document.createElement("div");
        popover.className = "cm-annotation-popover";
        popover.setAttribute("role", "dialog");
        popover.setAttribute("aria-label", `Comment by ${comment.name}`);
        const header = document.createElement("div");
        header.className = "cm-annotation-popover-header";
        const who = document.createElement("strong");
        who.textContent = comment.name;
        const close = document.createElement("button");
        close.type = "button";
        close.className = "cm-annotation-popover-close";
        close.setAttribute("aria-label", "Close");
        close.textContent = "×";
        close.addEventListener("click", (event) => {
          event.preventDefault();
          event.stopPropagation();
          this.closePopover();
        });
        header.append(who, close);
        popover.append(header);
        if (comment.quote) {
          const quote = document.createElement("blockquote");
          quote.className = "cm-annotation-popover-quote";
          quote.textContent = comment.quote;
          popover.append(quote);
        }
        const body = document.createElement("p");
        body.className = "cm-annotation-popover-note";
        body.textContent = comment.note;
        popover.append(body);
        if (comment.lost) {
          const lost = document.createElement("p");
          lost.className = "cm-annotation-popover-meta";
          lost.textContent = "The text this was on was changed.";
          popover.append(lost);
        }
        if (comment.resolution) {
          const status = document.createElement("p");
          status.className = "cm-annotation-popover-status";
          status.textContent = [
            describeResolution(comment.resolution),
            comment.resolution.by ? `— ${comment.resolution.by}` : "",
          ]
            .filter(Boolean)
            .join(" ");
          popover.append(status);
        }
        popover.addEventListener("mousedown", (event) => event.stopPropagation());
        // Added first, so its own size is known, then kept inside the editor
        // (a pill at the right or bottom edge would push it out of sight).
        popover.style.left = `${POPOVER_MARGIN}px`;
        popover.style.top = `${POPOVER_MARGIN}px`;
        this.view.dom.append(popover);
        const bounds = this.view.dom.getBoundingClientRect();
        const rect = target?.getBoundingClientRect?.() ?? bounds;
        const size = popover.getBoundingClientRect();
        const place = placePopover({
          target: {
            left: rect.left - bounds.left,
            top: rect.top - bounds.top,
            bottom: rect.bottom - bounds.top,
          },
          size: { width: size.width, height: size.height },
          area: { width: bounds.width, height: bounds.height },
        });
        popover.style.left = `${Math.round(place.left)}px`;
        popover.style.top = `${Math.round(place.top)}px`;
        const onPointerDown = (event) => {
          if (!popover.contains(event.target) && event.target !== target) this.closePopover();
        };
        const onKeyDown = (event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            this.closePopover();
          }
        };
        document.addEventListener("pointerdown", onPointerDown, true);
        document.addEventListener("keydown", onKeyDown, true);
        this.popover = { element: popover, comment: comment.id, onPointerDown, onKeyDown };
      }

      closePopover() {
        if (!this.popover) return;
        this.popover.element.remove();
        document.removeEventListener("pointerdown", this.popover.onPointerDown, true);
        document.removeEventListener("keydown", this.popover.onKeyDown, true);
        this.popover = null;
      }

      destroy() {
        clearTimeout(this.replaceTimer);
        this.closePopover();
        this.layer.remove();
        this.bar.remove();
        this.orphans.remove();
      }
    },
  );

  return {
    extension: [setsField, commentsField, layerPlugin, layerTheme],
    // Replaces the annotations shown with the host's.
    update(view, sets) {
      if (!view) return;
      view.dispatch({ effects: setAnnotationSets.of(normalizeAnnotationSets(sets)) });
    },
    // Places everything again (the setting changed).
    refresh(view) {
      if (!view) return;
      view.dispatch({ effects: refreshAnnotations.of(null) });
    },
    // Draws now rather than at the next measure: for tests.
    drawNow(view) {
      const plugin = view?.plugin(layerPlugin);
      if (plugin) plugin.write(plugin.read(view));
    },
    sets(view) {
      return view?.state.field(setsField, false) ?? [];
    },
  };
}

// Where the text is, in the scroller's own coordinates (which scroll with
// the text): its left edge and width, and the top of a block. Null while
// the editor can't be measured.
function measureGeometry(view) {
  const content = view.contentDOM;
  const rect = content.getBoundingClientRect();
  const style = getComputedStyle(content);
  const paddingLeft = parseFloat(style.paddingLeft || "0") || 0;
  const paddingRight = parseFloat(style.paddingRight || "0") || 0;
  const width = rect.width - paddingLeft - paddingRight;
  if (!(width > 0)) return null;
  const scroller = view.scrollDOM.getBoundingClientRect();
  const offsetX = view.scrollDOM.scrollLeft - scroller.left;
  const offsetY = view.scrollDOM.scrollTop - scroller.top;
  return {
    left: rect.left + paddingLeft + offsetX,
    width,
    blockTop: (block) => view.documentTop + view.lineBlockAt(block.from).top + offsetY,
  };
}

// A comment without a place, in a box the size of a strokes preview.
function commentPreview(annotation) {
  const box = document.createElement("div");
  box.className = "cm-annotation-orphan-preview cm-annotation-orphan-comment";
  box.textContent = annotation.note ?? "";
  return box;
}

// A small picture of some strokes, fitted into 120 × 64.
const PREVIEW = { width: 120, height: 64, pad: 6 };

function strokesPreview(strokes) {
  const xs = [];
  const ys = [];
  for (const stroke of strokes) {
    for (let i = 0; i + 2 < stroke.points.length; i += 3) {
      xs.push(stroke.points[i]);
      ys.push(stroke.points[i + 1]);
    }
  }
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "cm-annotation-orphan-preview");
  svg.setAttribute("viewBox", `0 0 ${PREVIEW.width} ${PREVIEW.height}`);
  svg.setAttribute("aria-hidden", "true");
  if (!xs.length) return svg;
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  const spanX = Math.max(Math.max(...xs) - minX, 1e-3);
  const spanY = Math.max(Math.max(...ys) - minY, 1e-3);
  const scale = Math.min(
    (PREVIEW.width - PREVIEW.pad * 2) / spanX,
    (PREVIEW.height - PREVIEW.pad * 2) / spanY,
    400,
  );
  const offsetX = (PREVIEW.width - spanX * scale) / 2;
  const offsetY = (PREVIEW.height - spanY * scale) / 2;
  for (const stroke of strokes) {
    const points = [];
    for (let i = 0; i + 2 < stroke.points.length; i += 3) {
      points.push({
        x: offsetX + (stroke.points[i] - minX) * scale,
        y: offsetY + (stroke.points[i + 1] - minY) * scale,
        width: Math.max(strokeWidth(stroke.width * scale, stroke.points[i + 2]), 1),
      });
    }
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", strokeOutline(points));
    path.setAttribute("fill", stroke.color);
    svg.append(path);
  }
  return svg;
}

const panel = "var(--vscode-editorWidget-background, var(--rip-bg, #202224))";
const border = "var(--rip-border, var(--vscode-editorWidget-border, #454545))";
const muted = "var(--vscode-descriptionForeground, #9b9891)";
const font = "var(--vscode-font-family, system-ui, sans-serif)";

const layerTheme = EditorView.baseTheme({
  ".cm-annotations": {
    position: "absolute",
    top: "0",
    left: "0",
    width: "0",
    height: "0",
    overflow: "visible",
    pointerEvents: "none",
    zIndex: "3",
  },
  ".cm-annotations-svg": {
    position: "absolute",
    top: "0",
    left: "0",
    width: "1px",
    height: "1px",
    overflow: "visible",
    pointerEvents: "none",
  },
  ".cm-annotation-name": {
    font: `600 11px ${font}`,
    paintOrder: "stroke",
    stroke: "var(--rip-bg, var(--vscode-editor-background, #151617))",
    strokeWidth: "3px",
  },
  ".cm-annotation-name.is-resolved": { opacity: "0.75" },
  ".cm-annotation-writers": {
    position: "absolute",
    left: "14px",
    bottom: "14px",
    zIndex: "5",
    display: "flex",
    flexWrap: "wrap",
    gap: "6px",
    maxWidth: "calc(100% - 120px)",
    opacity: "0.85",
  },
  ".cm-annotation-writers:hover": { opacity: "1" },
  ".cm-annotation-writers[hidden], .cm-annotation-orphans[hidden]": { display: "none" },
  ".cm-annotation-writer": {
    display: "inline-flex",
    alignItems: "center",
    gap: "6px",
    padding: "3px 9px",
    border: `1px solid ${border}`,
    borderRadius: "999px",
    background: panel,
    color: "inherit",
    font: `500 11px ${font}`,
    cursor: "pointer",
  },
  ".cm-annotation-writer::before": {
    content: '""',
    width: "8px",
    height: "8px",
    borderRadius: "50%",
    background: "var(--writer)",
  },
  ".cm-annotation-writer[aria-pressed=false]": { opacity: "0.5", textDecoration: "line-through" },
  ".cm-annotation-orphan-chip::before": { background: muted },
  ".cm-annotation-orphans": {
    position: "absolute",
    left: "14px",
    bottom: "48px",
    zIndex: "6",
    width: "min(360px, calc(100% - 28px))",
    maxHeight: "50%",
    overflowY: "auto",
    padding: "10px",
    borderRadius: "10px",
    border: `1px solid ${border}`,
    background: panel,
    boxShadow: "0 12px 32px -12px rgba(0, 0, 0, 0.55)",
    font: `12px ${font}`,
  },
  ".cm-annotation-orphans-title": { margin: "2px 4px 8px", color: muted },
  ".cm-annotation-orphans ul": { listStyle: "none", margin: "0", padding: "0", display: "grid", gap: "8px" },
  ".cm-annotation-orphans li": { display: "flex", alignItems: "center", gap: "10px" },
  ".cm-annotation-orphan-preview": {
    flex: "0 0 auto",
    width: "120px",
    height: "64px",
    borderRadius: "6px",
    background: "var(--rip-bg, var(--vscode-editor-background, #151617))",
    border: `1px solid ${border}`,
  },
  ".cm-annotation-orphan-comment": {
    boxSizing: "border-box",
    padding: "6px 8px",
    overflow: "hidden",
    lineHeight: "1.35",
  },
  ".cm-annotation-orphan-text": { flex: "1", minWidth: "0", display: "grid", gap: "2px" },
  ".cm-annotation-orphan-text span": { color: muted, overflowWrap: "anywhere" },
  ".cm-annotation-commented": {
    backgroundColor: "rgba(255, 196, 0, 0.28)",
    borderBottom: "2px solid rgba(230, 160, 0, 0.85)",
  },
  ".cm-annotation-commented.is-resolved": {
    backgroundColor: "rgba(255, 196, 0, 0.1)",
    borderBottomColor: "rgba(230, 160, 0, 0.35)",
  },
  ".cm-annotation-comment": {
    display: "inline-flex",
    alignItems: "baseline",
    flexWrap: "wrap",
    gap: "0 6px",
    maxWidth: "min(36em, 100%)",
    margin: "0 2px 0 6px",
    padding: "1px 8px",
    border: "1px solid rgba(230, 160, 0, 0.6)",
    borderRadius: "10px",
    background: "rgba(255, 196, 0, 0.14)",
    color: "inherit",
    font: `500 0.8em/1.45 ${font}`,
    textAlign: "left",
    verticalAlign: "baseline",
    whiteSpace: "normal",
    cursor: "pointer",
  },
  ".cm-annotation-comment strong": { fontWeight: "700" },
  ".cm-annotation-comment-text": { overflowWrap: "anywhere" },
  ".cm-annotation-comment-status": { color: muted },
  ".cm-annotation-comment.is-resolved": { opacity: "0.6" },
  ".cm-annotation-comment.is-lost": { borderStyle: "dashed" },
  ".cm-annotation-popover": {
    position: "absolute",
    zIndex: "500",
    width: "min(360px, calc(100% - 16px))",
    maxHeight: "50vh",
    overflowY: "auto",
    padding: "8px 10px",
    borderRadius: "8px",
    border: `1px solid ${border}`,
    background: panel,
    boxShadow: "0 8px 24px rgba(0, 0, 0, 0.3)",
    font: `12px/1.5 ${font}`,
  },
  ".cm-annotation-popover-header": {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "8px",
  },
  ".cm-annotation-popover-close": {
    border: "0",
    background: "transparent",
    color: "inherit",
    font: "inherit",
    fontSize: "16px",
    cursor: "pointer",
  },
  ".cm-annotation-popover-quote": {
    margin: "6px 0",
    padding: "0 0 0 8px",
    borderLeft: "3px solid rgba(230, 160, 0, 0.85)",
    color: muted,
    whiteSpace: "pre-wrap",
  },
  ".cm-annotation-popover-note": { margin: "6px 0", whiteSpace: "pre-wrap", overflowWrap: "anywhere" },
  ".cm-annotation-popover-meta, .cm-annotation-popover-status": { margin: "4px 0 0", color: muted },
});
