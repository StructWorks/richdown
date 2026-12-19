// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { getSearchQuery, openSearchPanel, setSearchQuery, SearchQuery } from "@codemirror/search";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";

import hljs from "highlight.js";

import { applySettingsPatch } from "../src/rich-editor/application/settingsUseCases.js";
import { createVsCodeWebviewPort } from "../src/rich-editor/adapters/vscodeWebviewPort.js";
import { findLinkAtClick } from "../src/rich-editor/presentation/codemirror/links.js";
import {
  createSearchExtensions,
  getSearchKeymap,
  installSearchShortcut,
} from "../src/rich-editor/presentation/search/searchExtensions.js";
import {
  applyTheme as applyDiffTheme,
  normalizeSettings as normalizeDiffSettings,
} from "../src/rich-diff/presentation/theme.js";
import { tomlLanguage } from "../src/rich-diff/presentation/highlight/tomlLanguage.js";
import { defaultPreviewSettings } from "./helpers/previewHarness.js";
import {
  addedThemeNames,
  cssVariable,
  derivedPaletteKeys,
  diffOnlyOmits,
  fixedPalette,
} from "./helpers/addedThemePalettes.js";
import {
  applyTheme as applyEditorTheme,
  getThemeOptions,
} from "../src/rich-editor/presentation/settings/themeController.js";

const views = [];

function mountView(doc, extensions = [], { attach = true } = {}) {
  const view = new EditorView({
    state: EditorState.create({ doc, extensions }),
    ...(attach ? { parent: document.body } : {}),
  });
  views.push(view);
  return view;
}

afterEach(() => {
  for (const view of views.splice(0)) {
    view.destroy();
  }
  document.body.replaceChildren();
  document.documentElement.removeAttribute("style");
  delete document.documentElement.dataset.richTheme;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("vscode webview port", () => {
  it("forwards messages to the host when one is available", () => {
    const postMessage = vi.fn();
    createVsCodeWebviewPort({ postMessage }).postMessage({ type: "edit" });

    expect(postMessage).toHaveBeenCalledWith({ type: "edit" });
  });

  it("opens links in a new tab when there is no host (HTML export)", () => {
    const open = vi.fn();
    vi.stubGlobal("open", open);

    createVsCodeWebviewPort(null).postMessage({
      type: "openLink",
      href: "https://example.com",
    });

    expect(open).toHaveBeenCalledWith(
      "https://example.com",
      "_blank",
      "noopener,noreferrer",
    );
  });

  it("drops other messages when there is no host", () => {
    const open = vi.fn();
    vi.stubGlobal("open", open);

    const port = createVsCodeWebviewPort(undefined);
    port.postMessage({ type: "edit", text: "x" });
    port.postMessage({ type: "openLink" });

    expect(open).not.toHaveBeenCalled();
  });

  it("ignores a host object without postMessage", () => {
    const open = vi.fn();
    vi.stubGlobal("open", open);

    createVsCodeWebviewPort({}).postMessage({
      type: "openLink",
      href: "https://example.com",
    });

    expect(open).toHaveBeenCalled();
  });
});

describe("applySettingsPatch", () => {
  it("merges a patch over the current settings", () => {
    const { settings } = applySettingsPatch(defaultPreviewSettings, {
      richTheme: "forest",
    });

    expect(settings.richTheme).toBe("forest");
    expect(settings.richTablePreview).toBe(true);
  });

  it("reports that previews must be rebuilt for a preview toggle", () => {
    const { previewChanged } = applySettingsPatch(defaultPreviewSettings, {
      mermaidPreview: false,
    });
    expect(previewChanged).toBe(true);
  });

  it("reports no rebuild for a styling-only change", () => {
    expect(
      applySettingsPatch(defaultPreviewSettings, { richTheme: "paper" })
        .previewChanged,
    ).toBe(false);
    expect(
      applySettingsPatch(defaultPreviewSettings, { previewWidth: "wide" })
        .previewChanged,
    ).toBe(false);
  });

  it("normalizes unknown values in the patch", () => {
    const { settings } = applySettingsPatch(defaultPreviewSettings, {
      mermaidPreviewSize: "gigantic",
      previewWidth: "full",
    });

    expect(settings.mermaidPreviewSize).toBe("readable");
    expect(settings.previewWidth).toBe("default");
  });

  it("returns the current settings for an empty patch", () => {
    const { settings, previewChanged } = applySettingsPatch(
      defaultPreviewSettings,
    );

    expect(settings).toEqual(defaultPreviewSettings);
    expect(previewChanged).toBe(false);
  });
});

describe("rich diff theme", () => {
  // STR-83: the diff accepts and paints every theme the editor offers.
  it("knows every theme the editor offers", () => {
    for (const { value } of getThemeOptions()) {
      expect(normalizeDiffSettings({ richTheme: value })).toEqual({ richTheme: value });
    }
  });

  it.each(addedThemeNames)("keeps the added theme %s", (name) => {
    expect(normalizeDiffSettings({ richTheme: name })).toEqual({ richTheme: name });
  });

  it.each(addedThemeNames)("writes the fixed palette of %s as CSS variables", (name) => {
    document.documentElement.removeAttribute("style");
    applyDiffTheme(name);
    const style = document.documentElement.style;

    expect(document.documentElement.dataset.richTheme).toBe(name);
    for (const [key, value] of Object.entries(fixedPalette(name))) {
      if (diffOnlyOmits.includes(key)) {
        continue;
      }
      expect(style.getPropertyValue(cssVariable(key)), key).toBe(value);
    }
    for (const key of derivedPaletteKeys.filter((key) => !diffOnlyOmits.includes(key))) {
      expect(style.getPropertyValue(cssVariable(key)), key).toMatch(/^#[0-9a-f]{6}$/);
    }
  });

  it.each(addedThemeNames)("paints the same %s colors as the editor", (name) => {
    document.documentElement.removeAttribute("style");
    applyEditorTheme(name);
    const editorValues = Object.fromEntries(
      [...document.documentElement.style].map((property) => [
        property,
        document.documentElement.style.getPropertyValue(property),
      ]),
    );
    document.documentElement.removeAttribute("style");
    applyDiffTheme(name);
    const diffProperties = [...document.documentElement.style];

    // The editor's 22 colors less selection, caret and alternate rows.
    expect(diffProperties).toHaveLength(19);
    for (const property of diffProperties) {
      expect(document.documentElement.style.getPropertyValue(property), property).toBe(
        editorValues[property],
      );
    }
  });

  it("keeps a known theme and rejects anything else", () => {
    expect(normalizeDiffSettings({ richTheme: "midnight" })).toEqual({
      richTheme: "midnight",
    });
    expect(normalizeDiffSettings({ richTheme: "neon" })).toEqual({
      richTheme: "default",
    });
    expect(normalizeDiffSettings()).toEqual({ richTheme: "default" });
  });

  it("writes the palette as CSS variables", () => {
    applyDiffTheme("forest");

    expect(document.documentElement.dataset.richTheme).toBe("forest");
    expect(
      document.documentElement.style.getPropertyValue("--rip-bg"),
    ).not.toBe("");
    expect(
      document.documentElement.style.getPropertyValue("--rip-input-bg"),
    ).not.toBe("");
  });

  it("falls back to the VS Code palette for the default theme", () => {
    applyDiffTheme(undefined);

    expect(document.documentElement.dataset.richTheme).toBe("default");
    expect(document.documentElement.style.getPropertyValue("--rip-bg")).toBe(
      "var(--vscode-editor-background)",
    );
  });
});

describe("toml highlight definition", () => {
  // The rich diff registers this grammar with the real highlight.js, so the
  // definition is exercised through highlight.js itself.
  const language = hljs.getLanguage("richdown-toml")
    ? undefined
    : hljs.registerLanguage("richdown-toml", tomlLanguage);

  function highlight(code) {
    return hljs.highlight(code, {
      language: "richdown-toml",
      ignoreIllegals: true,
    }).value;
  }

  it("names itself TOML and answers to the toml alias", () => {
    const definition = tomlLanguage(hljs);
    expect(definition.name).toBe("TOML");
    expect(definition.aliases).toContain("toml");
  });

  it("highlights a table header", () => {
    expect(highlight("[server.http]")).toContain("hljs-section");
  });

  it("highlights keys and string values", () => {
    const html = highlight('name = "richdown"');
    expect(html).toContain("hljs-attr");
    expect(html).toContain("hljs-string");
  });

  it("highlights numbers, booleans and comments", () => {
    expect(highlight("port = 8080")).toContain("hljs-number");
    expect(highlight("debug = true")).toContain("hljs-literal");
    expect(highlight("# a comment")).toContain("hljs-comment");
  });

  it("highlights a quoted and dotted key", () => {
    expect(highlight('"quoted key" = 1')).toContain("hljs-attr");
    expect(highlight("a.b.c = 1")).toContain("hljs-attr");
  });

  it("leaves plain text unhighlighted", () => {
    expect(highlight("just words")).not.toContain("hljs-");
    expect(language).toBeUndefined();
  });
});

describe("search extensions", () => {
  it("provides the CodeMirror search keymap", () => {
    expect(Array.isArray(getSearchKeymap())).toBe(true);
    expect(getSearchKeymap().length).toBeGreaterThan(0);
  });

  it("highlights every match of the active query", () => {
    const view = mountView("alpha beta alpha\nalpha\n", createSearchExtensions());
    view.dispatch({
      effects: setSearchQuery.of(new SearchQuery({ search: "alpha" })),
    });

    expect(
      view.dom.querySelectorAll(".cm-richdown-search-match").length,
    ).toBeGreaterThan(0);
  });

  it("highlights nothing without a query", () => {
    const view = mountView("alpha beta\n", createSearchExtensions());
    expect(view.dom.querySelectorAll(".cm-richdown-search-match")).toHaveLength(0);
  });

  it("opens the search panel on the platform shortcut", () => {
    const view = mountView("text", createSearchExtensions());
    const closeSlashCommandMenu = vi.fn();
    const closeTableContextMenu = vi.fn();
    installSearchShortcut({
      getView: () => view,
      closeSlashCommandMenu,
      closeTableContextMenu,
    });

    const event = new KeyboardEvent("keydown", {
      key: "f",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    window.dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect(closeSlashCommandMenu).toHaveBeenCalled();
    expect(closeTableContextMenu).toHaveBeenCalled();
    expect(view.dom.querySelector(".cm-search")).toBeTruthy();
  });

  it("finds through a compact find widget with a match count", () => {
    const view = mountView("alpha beta alpha Alpha\n", createSearchExtensions());
    openSearchPanel(view);
    const panel = view.dom.querySelector(".cm-richdown-search");
    const field = panel.querySelector("input[name=search]");
    field.value = "alpha";
    field.dispatchEvent(new Event("input"));
    expect(panel.querySelector(".cm-richdown-search-count").textContent).toBe("? of 3");

    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(panel.querySelector(".cm-richdown-search-count").textContent).toBe("1 of 3");

    panel.querySelector("button[name=case]").click();
    expect(getSearchQuery(view.state).caseSensitive).toBe(true);
    expect(panel.querySelector(".cm-richdown-search-count").textContent).toBe("1 of 2");

    field.value = "zzz";
    field.dispatchEvent(new Event("input"));
    expect(panel.querySelector(".cm-richdown-search-count").textContent).toBe("No results");
    expect(panel.classList).toContain("has-no-results");
  });

  it("folds the replace row away until it is asked for", () => {
    const view = mountView("one two one\n", createSearchExtensions());
    openSearchPanel(view);
    const panel = view.dom.querySelector(".cm-richdown-search");
    expect(panel.classList).not.toContain("is-replace-open");
    panel.querySelector("button[name=toggle-replace]").click();
    expect(panel.classList).toContain("is-replace-open");

    panel.querySelector("input[name=search]").value = "one";
    const replace = panel.querySelector("input[name=replace]");
    replace.value = "1";
    replace.dispatchEvent(new Event("input"));
    panel.querySelector("button[name=replaceAll]").click();
    expect(view.state.doc.toString()).toBe("1 two 1\n");
  });

  it("ignores the shortcut with extra modifiers or without a view", () => {
    const view = mountView("text", createSearchExtensions());
    const closeSlashCommandMenu = vi.fn();
    installSearchShortcut({
      getView: () => null,
      closeSlashCommandMenu,
      closeTableContextMenu: vi.fn(),
    });
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "f", ctrlKey: true, bubbles: true }),
    );
    expect(closeSlashCommandMenu).not.toHaveBeenCalled();

    const withShift = vi.fn();
    installSearchShortcut({
      getView: () => view,
      closeSlashCommandMenu: withShift,
      closeTableContextMenu: vi.fn(),
    });
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "f",
        ctrlKey: true,
        shiftKey: true,
        bubbles: true,
      }),
    );
    expect(withShift).not.toHaveBeenCalled();
  });
});

describe("findLinkAtClick", () => {
  // jsdom has no layout, so the view is given deterministic coordinates: the
  // click always lands inside the range the test targets.
  // One document character is modelled as one horizontal pixel, so a click at
  // x = offset lands on that character.
  function viewFor(doc, position) {
    const view = mountView(doc, [], { attach: false });
    view.posAtCoords = () => position;
    view.coordsAtPos = (pos) => ({
      left: pos,
      right: pos + 1,
      top: 0,
      bottom: 10,
    });
    return view;
  }

  function clickAt(view, position, target = document.createElement("span")) {
    return findLinkAtClick(view, {
      clientX: position,
      clientY: 5,
      target,
    });
  }

  it("finds an inline link by its visible label", () => {
    const doc = "see [docs](https://example.com/a) here";
    const position = doc.indexOf("docs");
    const view = viewFor(doc, position);

    expect(clickAt(view, position)).toEqual({
      href: "https://example.com/a",
      position,
    });
  });

  it("finds a bare URL", () => {
    const doc = "read https://example.com/x now";
    const position = doc.indexOf("https");
    const view = viewFor(doc, position);

    expect(clickAt(view, position).href).toBe("https://example.com/x");
  });

  it("ignores an image", () => {
    const doc = "![alt](img.png)";
    const position = doc.indexOf("alt");

    expect(clickAt(viewFor(doc, position), position)).toBeNull();
  });

  it("ignores a click outside any link", () => {
    const doc = "plain text with no links";

    expect(clickAt(viewFor(doc, 3), 3)).toBeNull();
  });

  it("ignores a click on an image preview widget", () => {
    const doc = "see [docs](https://example.com/a)";
    const position = doc.indexOf("docs");
    const view = viewFor(doc, position);
    const wrapper = document.createElement("span");
    wrapper.className = "cm-image-preview";
    const target = document.createElement("img");
    wrapper.appendChild(target);
    document.body.appendChild(wrapper);

    expect(clickAt(view, position, target)).toBeNull();
  });

  it("returns nothing when the position cannot be resolved", () => {
    const view = mountView("see [docs](https://example.com/a)", [], {
      attach: false,
    });
    view.posAtCoords = () => null;

    expect(clickAt(view, 5)).toBeNull();
  });

  it("uses the source range when the caret is on the link's line", () => {
    // With the line focused the whole "[docs](url)" text is clickable, including
    // the target, because the markers stay visible while editing.
    const doc = "see [docs](https://example.com/a)";
    const position = doc.indexOf("https");
    const view = viewFor(doc, position);
    view.dispatch({ selection: { anchor: 1 } });

    expect(clickAt(view, position).href).toBe("https://example.com/a");
  });

  it("does not hit the hidden link target while the line is unfocused", () => {
    // An unfocused line hides the "(target)" part, so only the label is clickable.
    const doc = ["see [docs](notes.md)", "", "second line"].join("\n");
    const position = doc.indexOf("notes.md");
    const view = viewFor(doc, position);
    view.dispatch({ selection: { anchor: doc.length } });

    expect(clickAt(view, position)).toBeNull();
  });

  it("hits a link by its label on the caret's line in read-only mode", () => {
    // The viewer conceals the Markdown on every line, the caret's too.
    const doc = "see [docs](notes.md)";
    const view = mountView(doc, [EditorState.readOnly.of(true)], { attach: false });
    view.posAtCoords = () => doc.indexOf("notes.md");
    view.coordsAtPos = (pos) => ({ left: pos, right: pos + 1, top: 0, bottom: 10 });
    view.dispatch({ selection: { anchor: 1 } });

    expect(clickAt(view, doc.indexOf("notes.md"))).toBeNull();
    view.posAtCoords = () => doc.indexOf("docs");
    expect(clickAt(view, doc.indexOf("docs")).href).toBe("notes.md");
  });

  describe("a link wrapped onto two rows", () => {
    // "see [a long link label](notes.md)" wraps before "link": row one holds
    // columns 0-11 and row two the rest, ten pixels per character.
    const doc = ["see [a long link label](notes.md)", "", "other"].join("\n");
    const wrapAt = doc.indexOf("link");
    const labelFrom = doc.indexOf("a long");
    const labelTo = doc.indexOf("](");

    function wrappedView(position) {
      const view = mountView(doc, [], { attach: false });
      view.dispatch({ selection: { anchor: doc.length } });
      view.posAtCoords = () => position;
      view.coordsAtPos = (pos, side = 1) => {
        const firstRow = pos < wrapAt || (pos === wrapAt && side < 0);
        return firstRow
          ? { left: pos * 10, right: pos * 10 + 10, top: 0, bottom: 10 }
          : { left: (pos - wrapAt) * 10, right: (pos - wrapAt) * 10 + 10, top: 10, bottom: 20 };
      };
      return view;
    }

    function clickRow(view, x, row) {
      return findLinkAtClick(view, {
        clientX: x,
        clientY: row === 1 ? 5 : 15,
        target: document.createElement("span"),
      });
    }

    it("opens from the first row, right of where the link ends", () => {
      const position = wrapAt - 1;
      expect(clickRow(wrappedView(position), position * 10, 1)?.href).toBe("notes.md");
    });

    it("opens from the second row, left of where the link ends", () => {
      const position = doc.indexOf("link") + 1;
      expect(clickRow(wrappedView(position), (position - wrapAt) * 10, 2)?.href).toBe("notes.md");
    });

    it("does not open from beside the link on either row", () => {
      // Before the label on the first row, and past its end on the second,
      // where the nearest position is still the label's edge.
      expect(clickRow(wrappedView(labelFrom), labelFrom * 10 - 30, 1)).toBeNull();
      expect(clickRow(wrappedView(labelTo), (labelTo - wrapAt) * 10 + 40, 2)).toBeNull();
    });
  });

  it("finds a link that has a title", () => {
    const doc = 'jump to [setup](#setup "Setup section") now';
    const position = doc.indexOf("setup");
    const view = viewFor(doc, position);

    expect(clickAt(view, position).href).toBe("#setup");
  });

  it("finds a link whose target is wrapped in angle brackets", () => {
    const doc = "open [notes](<my notes.md> 'Notes') now";
    const position = doc.indexOf("notes");
    const view = viewFor(doc, position);

    expect(clickAt(view, position).href).toBe("my notes.md");
  });

  it("hits the link target once the line is focused", () => {
    const doc = ["see [docs](notes.md)", "", "second line"].join("\n");
    const position = doc.indexOf("notes.md");
    const view = viewFor(doc, position);
    view.dispatch({ selection: { anchor: 1 } });

    expect(clickAt(view, position).href).toBe("notes.md");
  });
});
