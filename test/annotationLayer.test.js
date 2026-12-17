// @vitest-environment jsdom
import { markdown } from "@codemirror/lang-markdown";
import { yamlFrontmatter } from "@codemirror/lang-yaml";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { GFM } from "@lezer/markdown";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createAnnotationLayer,
  inkLabelPosition,
  placePopover,
} from "../src/rich-editor/presentation/codemirror/annotationLayer.js";
import { codeLanguages } from "../src/rich-editor/presentation/codemirror/language.js";
import { createSettingsMenuController } from "../src/rich-editor/presentation/settings/settingsMenu.js";
import { normalizeRichEditorSettings } from "../src/rich-editor/domain/settingsModel.js";

const DOC = [
  "---",
  "title: Notes",
  "---",
  "# Intro",
  "",
  "The first words are very long.",
  "",
  "Say it very soon, before the meeting starts on Monday.",
  "",
  "Ask Ken about the plan.",
  "",
].join("\n");

const RED = "#e53935";
const STROKE = { color: RED, width: 0.006, points: [0.1, 0.02, 0.5, 0.4, 0.03, 0.7, 0.6, 0.02, 0.4] };
const anchor = (text, extra = {}) => ({ type: "Paragraph", text, section: "# Intro", occurrence: 0, ...extra });

const YO = {
  author: { id: "aaaaaa11", name: "Yo" },
  annotations: [
    { id: "ink-open", anchor: anchor("The first words are very long."), note: "shorter", strokes: [STROKE] },
    {
      id: "ink-done",
      anchor: anchor("Say it very soon, before the meeting starts on Monday."),
      resolution: { status: "fixed", comment: "Removed “very”.", by: "Ken" },
      strokes: [{ ...STROKE, color: "#1e88e5" }],
    },
    {
      id: "ink-lost",
      anchor: anchor("A paragraph that was deleted long ago and is gone."),
      note: "why?",
      strokes: [STROKE],
    },
  ],
};

const LONG_COMMENT = `Say how soon. ${"More detail. ".repeat(20)}End.`;
const KEN = {
  author: { id: "bbbbbb22", name: "Ken" },
  annotations: [
    {
      id: "comment-open",
      kind: "comment",
      anchor: anchor("Say it very soon, before the meeting starts on Monday."),
      marks: [{ kind: "comment", exact: "very soon", prefix: "Say it ", suffix: ", before" }],
      note: LONG_COMMENT,
      strokes: [],
    },
    {
      id: "comment-done",
      kind: "comment",
      anchor: anchor("Ask Ken about the plan."),
      marks: [{ kind: "comment", exact: "the plan", prefix: "about ", suffix: "." }],
      note: "Which plan?",
      resolution: { status: "declined", comment: "It is clear." },
      strokes: [],
    },
    {
      id: "comment-lost",
      kind: "comment",
      anchor: anchor("Gone completely, nothing like it here at all!"),
      marks: [{ kind: "comment", exact: "Gone" }],
      note: "Lost comment",
      strokes: [],
    },
  ],
};

const views = [];
// The layer of each mounted view, for the steps that draw after a click.
const layers = new WeakMap();
const viewsLayer = (view) => layers.get(view);

// jsdom has no layout: the text is given a box 600px wide at the top left.
function stubLayout(view) {
  const box = { left: 0, top: 0, right: 600, bottom: 800, width: 600, height: 800, x: 0, y: 0 };
  view.contentDOM.getBoundingClientRect = () => box;
  view.scrollDOM.getBoundingClientRect = () => box;
  view.dom.getBoundingClientRect = () => box;
}

function mount({ sets = [YO, KEN], visible = { value: true } } = {}) {
  const layer = createAnnotationLayer({ isVisible: () => visible.value });
  const view = new EditorView({
    state: EditorState.create({
      doc: DOC,
      extensions: [
        yamlFrontmatter({ content: markdown({ extensions: GFM, codeLanguages }) }),
        layer.extension,
      ],
    }),
    parent: document.body,
  });
  views.push(view);
  layers.set(view, layer);
  stubLayout(view);
  layer.update(view, sets);
  layer.drawNow(view);
  return { view, layer, visible };
}

const paths = (view) => [...view.scrollDOM.querySelectorAll(".cm-annotations svg path")];
const labels = (view) => [...view.scrollDOM.querySelectorAll(".cm-annotations svg text.cm-annotation-name")];
const highlights = (view) => [...view.contentDOM.querySelectorAll(".cm-annotation-commented")];
const pills = (view) => [...view.contentDOM.querySelectorAll(".cm-annotation-comment")];
const bar = (view) => view.dom.querySelector(".cm-annotation-writers");
const orphanPanel = (view) => view.dom.querySelector(".cm-annotation-orphans");

afterEach(() => {
  views.splice(0).forEach((view) => view.destroy());
  document.body.replaceChildren();
});

describe("annotation layer", () => {
  it("draws ink over an editable editor, in the block's width, with nothing in the way of the pointer", () => {
    const { view } = mount();
    expect(view.state.readOnly).toBe(false);
    expect(view.contentDOM.getAttribute("contenteditable")).toBe("true");

    const layer = view.scrollDOM.querySelector(".cm-annotations");
    expect(layer.getAttribute("aria-hidden")).toBe("true");
    const drawn = paths(view);
    expect(drawn.map((path) => path.dataset.annotation)).toEqual(["ink-open", "ink-done"]);
    expect(drawn[0].getAttribute("fill")).toBe(RED);
    expect(drawn[0].getAttribute("d")).toMatch(/^M.+Z$/);
    // Scaled by the 600px text width: the stroke starts near x = 0.1 × 600.
    const startX = Number(/^M([\d.]+)/.exec(drawn[0].getAttribute("d"))[1]);
    expect(startX).toBeGreaterThan(50);
    expect(startX).toBeLessThan(70);
  });

  it("fades a resolved note and labels it with its writer and what was done", () => {
    const { view } = mount();
    const [open, done] = paths(view);
    expect(open.hasAttribute("fill-opacity")).toBe(false);
    expect(done.getAttribute("fill-opacity")).toBe("0.3");

    const [openLabel, doneLabel] = labels(view);
    expect(openLabel.textContent).toBe("Yo");
    expect(doneLabel.textContent).toBe("Yo · ✓ Fixed: Removed “very”.");
    expect(doneLabel.getAttribute("class")).toContain("is-resolved");
    expect(doneLabel.getAttribute("fill")).toBe("#1e88e5");
  });

  it("highlights each comment's passage and puts a pill after it", () => {
    const { view } = mount();
    const marked = highlights(view);
    expect(marked.map((element) => element.textContent)).toEqual(["very soon", "the plan"]);
    expect(marked[0].classList.contains("is-resolved")).toBe(false);
    expect(marked[1].classList.contains("is-resolved")).toBe(true);

    const [open, done] = pills(view);
    expect(open.querySelector("strong").textContent).toBe("Ken");
    expect(open.querySelector(".cm-annotation-comment-text").textContent).toMatch(/^Say how soon\. .+…$/);
    expect(open.querySelector(".cm-annotation-comment-text").textContent.length).toBeLessThan(LONG_COMMENT.length);
    expect(open.classList.contains("is-resolved")).toBe(false);
    expect(done.classList.contains("is-resolved")).toBe(true);
    expect(done.querySelector(".cm-annotation-comment-status").textContent).toBe("✕ Declined: It is clear.");
    expect(done.title).toContain("Ken: Which plan?");
  });

  it("shows the whole comment when its pill is clicked", () => {
    const { view } = mount();
    pills(view)[0].dispatchEvent(new MouseEvent("click", { bubbles: true }));
    const popover = view.dom.querySelector(".cm-annotation-popover");
    expect(popover).not.toBeNull();
    expect(popover.querySelector(".cm-annotation-popover-note").textContent).toBe(LONG_COMMENT);
    expect(popover.querySelector(".cm-annotation-popover-quote").textContent).toBe("very soon");

    pills(view)[1].dispatchEvent(new MouseEvent("click", { bubbles: true }));
    const next = view.dom.querySelectorAll(".cm-annotation-popover");
    expect(next).toHaveLength(1);
    expect(next[0].querySelector(".cm-annotation-popover-status").textContent).toBe("✕ Declined: It is clear.");

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(view.dom.querySelector(".cm-annotation-popover")).toBeNull();

    pills(view)[0].dispatchEvent(new MouseEvent("click", { bubbles: true }));
    view.dom.querySelector(".cm-annotation-popover-close").dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(view.dom.querySelector(".cm-annotation-popover")).toBeNull();
  });

  it("lists the notes without a place, read only, from a chip in the bar", () => {
    const { view } = mount();
    const chips = [...bar(view).querySelectorAll("button")];
    expect(bar(view).hidden).toBe(false);
    expect(chips.map((chip) => chip.textContent)).toEqual(["Yo", "Ken", "Without a place (2)"]);
    expect(orphanPanel(view).hidden).toBe(true);

    chips[2].dispatchEvent(new MouseEvent("click", { bubbles: true }));
    // The chip asks for a measure; draw it now.
    viewsLayer(view).drawNow(view);
    expect(orphanPanel(view).hidden).toBe(false);
    const items = [...orphanPanel(view).querySelectorAll("li")];
    expect(items.map((item) => item.dataset.annotation)).toEqual(["ink-lost", "comment-lost"]);
    expect(items[0].textContent).toContain("Was on “A paragraph that was deleted");
    // The handwriting as read is not shown for ink, as on the ink itself.
    expect(items[0].textContent).not.toContain("why?");
    expect(items[0].querySelector(".cm-annotation-orphan-note")).toBeNull();
    expect(items[0].querySelector("svg path")).not.toBeNull();
    expect(items[1].querySelector(".cm-annotation-orphan-comment").textContent).toBe("Lost comment");
    // Read only: nothing to delete or change.
    expect(orphanPanel(view).querySelectorAll("button")).toHaveLength(0);
  });

  it("shows or hides each writer's annotations from their chip", () => {
    const { view } = mount();
    const kenChip = () => bar(view).querySelector('[data-writer="bbbbbb22"]');
    kenChip().dispatchEvent(new MouseEvent("click", { bubbles: true }));
    viewsLayer(view).drawNow(view);
    expect(kenChip().getAttribute("aria-pressed")).toBe("false");
    expect(highlights(view)).toHaveLength(0);
    expect(pills(view)).toHaveLength(0);
    expect(paths(view)).toHaveLength(2);
    expect(bar(view).querySelector(".cm-annotation-orphan-chip").textContent).toBe("Without a place (1)");

    kenChip().dispatchEvent(new MouseEvent("click", { bubbles: true }));
    viewsLayer(view).drawNow(view);
    expect(kenChip().getAttribute("aria-pressed")).toBe("true");
    expect(pills(view)).toHaveLength(2);
  });

  it("hides ink, comments, the bar and the panels while annotationsVisible is off", () => {
    const { view, layer, visible } = mount();
    bar(view).querySelector(".cm-annotation-orphan-chip").dispatchEvent(new MouseEvent("click", { bubbles: true }));
    layer.drawNow(view);
    pills(view)[0].dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(orphanPanel(view).hidden).toBe(false);

    visible.value = false;
    layer.refresh(view);
    layer.drawNow(view);
    expect(paths(view)).toHaveLength(0);
    expect(labels(view)).toHaveLength(0);
    expect(highlights(view)).toHaveLength(0);
    expect(pills(view)).toHaveLength(0);
    expect(bar(view).hidden).toBe(true);
    expect(orphanPanel(view).hidden).toBe(true);
    expect(view.dom.querySelector(".cm-annotation-popover")).toBeNull();

    visible.value = true;
    layer.refresh(view);
    layer.drawNow(view);
    expect(paths(view)).toHaveLength(2);
    expect(pills(view)).toHaveLength(2);
    expect(bar(view).hidden).toBe(false);
  });

  it("shows nothing at all without annotations", () => {
    const { view, layer } = mount({ sets: [] });
    expect(paths(view)).toHaveLength(0);
    expect(pills(view)).toHaveLength(0);
    expect(bar(view).hidden).toBe(true);
    expect(orphanPanel(view).hidden).toBe(true);

    layer.update(view, [YO]);
    layer.drawNow(view);
    expect(paths(view)).toHaveLength(2);
    layer.update(view, [{ author: { id: "cccccc33", name: "" }, annotations: [] }]);
    layer.drawNow(view);
    expect(paths(view)).toHaveLength(0);
    expect(bar(view).hidden).toBe(true);
    expect(layer.sets(view)).toEqual([]);
  });

  it("follows edits: comments move with their text and are looked for again", async () => {
    vi.useFakeTimers();
    try {
      const { view, layer } = mount();
      const at = view.state.doc.toString().indexOf("Say it");
      view.dispatch({ changes: { from: at, insert: "Well, " } });
      expect(highlights(view)[0].textContent).toBe("very soon");

      // The passage is edited away: once typing pauses, its pill stays at
      // the end of the block's first line, marked as lost.
      const quote = view.state.doc.toString().indexOf("very soon");
      view.dispatch({ changes: { from: quote, to: quote + "very soon".length, insert: "now" } });
      vi.advanceTimersByTime(300);
      layer.drawNow(view);
      expect(highlights(view).map((element) => element.textContent)).toEqual(["the plan"]);
      const lost = pills(view).find((pill) => pill.dataset.comment === "comment-open");
      expect(lost.classList.contains("is-lost")).toBe(true);
      expect(lost.title).toContain("The text this was on was changed.");
      // The edited paragraph is still alike enough for the ink to stay on it.
      expect(paths(view).map((path) => path.dataset.annotation)).toEqual(["ink-open", "ink-done"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("draws nothing while the editor can't be measured, and cleans up when destroyed", () => {
    const { view } = mount();
    view.contentDOM.getBoundingClientRect = () => ({ left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 });
    viewsLayer(view).refresh(view);
    viewsLayer(view).drawNow(view);
    expect(paths(view)).toHaveLength(0);
    // Comments are text decorations, so they need no measuring.
    expect(pills(view)).toHaveLength(2);

    view.destroy();
    views.splice(views.indexOf(view), 1);
    expect(view.scrollDOM.querySelector(".cm-annotations")).toBeNull();
    expect(view.dom.querySelector(".cm-annotation-writers")).toBeNull();
  });
});

// The top of a block in the layer's coordinates (the stubbed scroller sits at
// 0, 0 and is not scrolled).
const blockTop = (view, text) => view.documentTop + view.lineBlockAt(view.state.doc.toString().indexOf(text)).top;
const labelFor = (view, id) => labels(view).find((label) => label.dataset.annotation === id);

describe("ink labels", () => {
  it("show the writer and what was done, never the handwriting as read", () => {
    const { view } = mount();
    const shown = labels(view).map((label) => label.textContent);
    expect(shown).toEqual(["Yo", "Yo · ✓ Fixed: Removed “very”."]);
    expect(shown.join(" ")).not.toContain("shorter");
    expect(view.scrollDOM.querySelector(".cm-annotations").textContent).not.toContain("shorter");
  });

  it("leave out the handwriting of ink without a place, and keep the text of comments", () => {
    const { view } = mount();
    bar(view).querySelector(".cm-annotation-orphan-chip").dispatchEvent(new MouseEvent("click", { bubbles: true }));
    viewsLayer(view).drawNow(view);
    const [ink, comment] = [...orphanPanel(view).querySelectorAll("li")];
    expect(ink.textContent).not.toContain("why?");
    expect(ink.querySelector(".cm-annotation-orphan-note")).toBeNull();
    expect(ink.querySelector("strong").textContent).toBe("Yo");
    expect(comment.textContent).toContain("Lost comment");
  });

  it("sit above an underline, clear of the text's first line", () => {
    const underline = { color: RED, width: 0.006, points: [0.05, 0.035, 0.5, 0.6, 0.036, 0.5] };
    const { view } = mount({
      sets: [{ author: { id: "aaaaaa11", name: "Yo" }, annotations: [
        { id: "under", anchor: anchor("Ask Ken about the plan."), note: "OCR noise", strokes: [underline] },
      ] }],
    });
    const top = blockTop(view, "Ask Ken about the plan.");
    const label = labelFor(view, "under");
    const y = Number(label.getAttribute("y"));
    // The underline is 21px down the block (0.035 × 600): the label used to
    // sit 8px above its start, on the text itself.
    expect(y).toBeLessThanOrEqual(Math.round(top - 4));
    expect(y).toBeLessThan(top);
    expect(y).toBeLessThan(top + 0.035 * 600 - 6);
    expect(Number(label.getAttribute("x"))).toBe(Math.round(0.05 * 600));
    expect(label.textContent).toBe("Yo");
  });

  it("sit above ink that starts above its block", () => {
    const circle = { color: RED, width: 0.006, points: [0.3, 0.02, 0.5, 0.1, -0.02, 0.5, 0.2, 0.05, 0.5] };
    const { view } = mount({
      sets: [{ author: { id: "aaaaaa11", name: "Yo" }, annotations: [
        { id: "circle", anchor: anchor("Ask Ken about the plan."), strokes: [circle] },
      ] }],
    });
    const top = blockTop(view, "Ask Ken about the plan.");
    const y = Number(labelFor(view, "circle").getAttribute("y"));
    expect(y).toBe(Math.round(top - 0.02 * 600 - 6));
    // From the leftmost point of the ink, not where the pen went down.
    expect(Number(labelFor(view, "circle").getAttribute("x"))).toBe(Math.round(0.1 * 600));
  });

  it("are placed above both the block's top and the highest point of the ink", () => {
    const points = [
      { x: 40, y: 130 },
      { x: 20, y: 131 },
      { x: 300, y: 129 },
    ];
    expect(inkLabelPosition({ top: 110, points })).toEqual({ x: 20, y: 106 });
    expect(inkLabelPosition({ top: 110, points: [{ x: 50, y: 100 }] })).toEqual({ x: 50, y: 94 });
    expect(inkLabelPosition({ top: 110, points: [] })).toEqual({ x: 0, y: 106 });
  });
});

describe("measuring", () => {
  it("is not done again on scroll: the layer scrolls with the text by itself", () => {
    const { view, layer } = mount();
    const requestMeasure = vi.spyOn(view, "requestMeasure");
    const layerRequests = () => requestMeasure.mock.calls.filter(([request]) => request?.read && request?.write);

    view.scrollDOM.dispatchEvent(new Event("scroll"));
    view.scrollDOM.dispatchEvent(new Event("scroll"));
    expect(layerRequests()).toHaveLength(0);

    // Edits, new annotations and the setting still place everything again.
    view.dispatch({ changes: { from: view.state.doc.length, insert: "More.\n" } });
    expect(layerRequests()).toHaveLength(1);
    layer.update(view, [YO]);
    expect(layerRequests()).toHaveLength(2);
    layer.refresh(view);
    expect(layerRequests()).toHaveLength(3);
  });

  it("is done again when CodeMirror reports a change of geometry or viewport", () => {
    const { view, layer } = mount();
    // The layer's view plugin, given what CodeMirror would report.
    const plugin = layer.extension.map((extension) => view.plugin(extension)).find(Boolean);
    const requestMeasure = vi.spyOn(view, "requestMeasure");
    const layerRequests = () => requestMeasure.mock.calls.filter(([request]) => request?.read && request?.write);
    plugin.update({ view, state: view.state, startState: view.state, transactions: [], docChanged: false, geometryChanged: true, viewportChanged: false });
    expect(layerRequests()).toHaveLength(1);
    plugin.update({ view, state: view.state, startState: view.state, transactions: [], docChanged: false, geometryChanged: false, viewportChanged: true });
    expect(layerRequests()).toHaveLength(2);
    plugin.update({ view, state: view.state, startState: view.state, transactions: [], docChanged: false, geometryChanged: false, viewportChanged: false });
    expect(layerRequests()).toHaveLength(2);
  });
});

describe("comment popover", () => {
  // jsdom has no layout: the popover is given a size, the pill a place.
  function stubPopoverSize(width, height) {
    const original = HTMLElement.prototype.getBoundingClientRect;
    return vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function () {
      if (this.classList?.contains("cm-annotation-popover")) {
        return { left: 0, top: 0, right: width, bottom: height, width, height, x: 0, y: 0 };
      }
      return original.call(this);
    });
  }
  const placePill = (pill, left, top, height = 20) => {
    pill.getBoundingClientRect = () => ({ left, top, right: left + 80, bottom: top + height, width: 80, height, x: left, y: top });
  };
  const popover = (view) => view.dom.querySelector(".cm-annotation-popover");
  const px = (value) => Number.parseFloat(value);

  afterEach(() => vi.restoreAllMocks());

  it("opens under its pill when there is room", () => {
    stubPopoverSize(360, 200);
    const { view } = mount();
    const pill = pills(view)[0];
    placePill(pill, 40, 100);
    pill.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(px(popover(view).style.left)).toBe(40);
    expect(px(popover(view).style.top)).toBe(126);
  });

  it("is kept inside the editor for a pill at its right or bottom edge", () => {
    stubPopoverSize(360, 200);
    const { view } = mount();
    const pill = pills(view)[0];
    // The editor is 600 × 800.
    placePill(pill, 560, 770);
    pill.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    const left = px(popover(view).style.left);
    const top = px(popover(view).style.top);
    expect(left).toBe(600 - 360 - 8);
    expect(left + 360).toBeLessThanOrEqual(600 - 8);
    // No room below the pill: above it instead.
    expect(top).toBe(770 - 6 - 200);
    expect(top + 200).toBeLessThanOrEqual(800 - 8);
  });

  it("is pinned to the top left, 8px in, when the editor is smaller than it", () => {
    stubPopoverSize(700, 900);
    const { view } = mount();
    const pill = pills(view)[0];
    placePill(pill, 300, 10);
    pill.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(px(popover(view).style.left)).toBe(8);
    expect(px(popover(view).style.top)).toBe(8);
  });

  it("is placed by placePopover inside the area with a margin", () => {
    const area = { width: 600, height: 800 };
    const size = { width: 360, height: 200 };
    expect(placePopover({ target: { left: 40, top: 100, bottom: 120 }, size, area })).toEqual({ left: 40, top: 126 });
    expect(placePopover({ target: { left: -30, top: 100, bottom: 120 }, size, area })).toEqual({ left: 8, top: 126 });
    expect(placePopover({ target: { left: 560, top: 770, bottom: 790 }, size, area })).toEqual({ left: 232, top: 564 });
    // Room neither below nor above: as low as it fits.
    expect(placePopover({ target: { left: 0, top: 150, bottom: 700 }, size, area })).toEqual({ left: 8, top: 592 });
  });

  it("closes when its writer is hidden from the bar", () => {
    const { view } = mount();
    pills(view)[0].dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(popover(view)).not.toBeNull();
    bar(view).querySelector('[data-writer="bbbbbb22"]').dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(popover(view)).toBeNull();
    expect(pills(view)).toHaveLength(0);
  });

  it("closes when the host's annotations no longer have its comment, and stays while they do", () => {
    const { view, layer } = mount();
    pills(view)[0].dispatchEvent(new MouseEvent("click", { bubbles: true }));
    layer.update(view, [YO, KEN]);
    expect(popover(view)).not.toBeNull();
    view.dispatch({ changes: { from: 0, insert: "\n" } });
    expect(popover(view)).not.toBeNull();

    layer.update(view, [YO]);
    expect(popover(view)).toBeNull();
  });
});

describe("annotations switch in the settings menu", () => {
  it("is in the Writing section for hosts that send annotations, and saves the setting", () => {
    let settings = normalizeRichEditorSettings();
    const postMessage = vi.fn();
    const refreshDecorations = vi.fn();
    const menu = createSettingsMenuController({
      getSettings: () => settings,
      postMessage,
      refreshDecorations,
      hasAnnotations: () => true,
    });
    menu.render();
    const item = document.querySelector('[data-toggle-setting="annotationsVisible"]');
    expect(item.textContent).toBe("AnnotationsOn");
    expect(item.closest(".cm-settings-section").querySelector(".cm-settings-menu-title").textContent).toBe("Writing");

    item.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(settings.annotationsVisible).toBe(false);
    expect(refreshDecorations).toHaveBeenCalled();
    expect(postMessage).toHaveBeenCalledWith({ type: "setAnnotationsVisible", value: false });

    // The host's setting comes back on.
    settings = { ...settings, annotationsVisible: true };
    menu.update();
    expect(document.querySelector('[data-toggle-setting="annotationsVisible"]').textContent).toBe("AnnotationsOn");
  });

  it("is left out for hosts without annotations", () => {
    const menu = createSettingsMenuController({
      getSettings: () => normalizeRichEditorSettings(),
      postMessage: vi.fn(),
      refreshDecorations: vi.fn(),
    });
    menu.render();
    expect(document.querySelector('[data-toggle-setting="annotationsVisible"]')).toBeNull();
    expect(document.querySelector('[data-toggle-setting="aiReviewMarks"]')).not.toBeNull();
  });
});
