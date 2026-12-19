// @vitest-environment jsdom
import { createRequire } from "node:module";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { beforeEach, describe, expect, it } from "vitest";

import {
  applyPreviewWidth,
  applyTheme,
  getMermaidSizeOptions,
  getPreviewWidthOptions,
  getThemeOptions,
} from "../src/rich-editor/presentation/settings/themeController.js";
import { createEditorThemeExtension } from "../src/rich-editor/presentation/styles/editorTheme.js";
import { injectStyles } from "../src/rich-editor/presentation/styles/globalStyles.js";
import {
  addedDarkThemeNames,
  addedLightThemes,
  addedThemeNames,
  addedThemes,
  cssVariable,
  derivedPaletteKeys,
  fixedPalette,
} from "./helpers/addedThemePalettes.js";

const require = createRequire(import.meta.url);
const packageJson = require("../package.json");
const orcaManifest = require("../orca/orca-plugin.json");
const contributed = packageJson.contributes.configuration.properties;

beforeEach(() => {
  document.documentElement.removeAttribute("style");
  delete document.documentElement.dataset.richTheme;
  delete document.documentElement.dataset.previewWidth;
});

describe("applyTheme", () => {
  it("records the theme name and writes the palette as CSS variables", () => {
    applyTheme("midnight");
    const root = document.documentElement;

    expect(root.dataset.richTheme).toBe("midnight");
    expect(root.style.getPropertyValue("--rip-bg")).not.toBe("");
    expect(root.style.getPropertyValue("--rip-fg")).not.toBe("");
  });

  it("converts camelCase palette keys to dashed variable names", () => {
    applyTheme("midnight");
    expect(
      document.documentElement.style.getPropertyValue("--rip-input-bg"),
    ).not.toBe("");
    expect(document.documentElement.style.getPropertyValue("--rip-inputBg")).toBe(
      "",
    );
  });

  it("falls back to the VS Code theme variables for the default theme", () => {
    applyTheme("default");
    expect(document.documentElement.style.getPropertyValue("--rip-bg")).toBe(
      "var(--vscode-editor-background)",
    );
  });

  it("treats an unknown or missing theme name as the default theme", () => {
    applyTheme("midnight");
    const midnightBackground =
      document.documentElement.style.getPropertyValue("--rip-bg");

    applyTheme(undefined);
    expect(document.documentElement.dataset.richTheme).toBe("default");
    expect(document.documentElement.style.getPropertyValue("--rip-bg")).toBe(
      "var(--vscode-editor-background)",
    );
    expect(
      document.documentElement.style.getPropertyValue("--rip-bg"),
    ).not.toBe(midnightBackground);
  });

  it("replaces the previous palette when the theme switches", () => {
    applyTheme("midnight");
    const midnight = document.documentElement.style.getPropertyValue("--rip-bg");
    applyTheme("paper");
    expect(document.documentElement.style.getPropertyValue("--rip-bg")).not.toBe(
      midnight,
    );
  });
});

describe("applyPreviewWidth", () => {
  it("uses the writing width by default", () => {
    applyPreviewWidth("default");
    expect(document.documentElement.dataset.previewWidth).toBe("default");
    expect(
      document.documentElement.style.getPropertyValue("--rip-content-max-width"),
    ).toBe("960px");
  });

  it("removes the width cap in wide mode", () => {
    applyPreviewWidth("wide");
    expect(document.documentElement.dataset.previewWidth).toBe("wide");
    expect(
      document.documentElement.style.getPropertyValue("--rip-content-max-width"),
    ).toBe("none");
  });

  it("normalizes an unknown width to the default", () => {
    applyPreviewWidth("full");
    expect(document.documentElement.dataset.previewWidth).toBe("default");
    expect(
      document.documentElement.style.getPropertyValue("--rip-content-max-width"),
    ).toBe("960px");
  });
});

// The settings menu is built from these lists, so they must stay in step with
// the enums contributed in package.json.
describe("settings menu options", () => {
  it.each([
    ["richdown.richTheme", getThemeOptions],
    ["richdown.mermaidPreviewSize", getMermaidSizeOptions],
    ["richdown.previewWidth", getPreviewWidthOptions],
  ])("matches the contributed enum for %s", (setting, getOptions) => {
    expect(getOptions().map((option) => option.value)).toEqual(
      contributed[setting].enum,
    );
  });

  it("labels every option", () => {
    for (const getOptions of [
      getThemeOptions,
      getMermaidSizeOptions,
      getPreviewWidthOptions,
    ]) {
      for (const option of getOptions()) {
        expect(option.label).toBeTruthy();
      }
    }
  });
});

// STR-83: five light and five dark themes added beside the original seven.
describe("added themes", () => {
  it.each(addedThemeNames)("writes the fixed palette of %s as CSS variables", (name) => {
    applyTheme(name);
    const root = document.documentElement;

    expect(root.dataset.richTheme).toBe(name);
    for (const [key, value] of Object.entries(fixedPalette(name))) {
      expect(root.style.getPropertyValue(cssVariable(key)), key).toBe(value);
    }
  });

  it.each(addedThemeNames)("fills in every palette variable for %s", (name) => {
    const ripVariables = () =>
      [...document.documentElement.style]
        .filter((property) => property.startsWith("--rip-"))
        .sort();
    applyTheme("default");
    const defaultVariables = ripVariables();
    document.documentElement.removeAttribute("style");

    // The same 22 colors as the original themes, so nothing is left over from
    // the previous theme when switching.
    applyTheme(name);
    expect(ripVariables()).toEqual(defaultVariables);
    expect(ripVariables()).toHaveLength(22);

    for (const key of derivedPaletteKeys) {
      expect(
        document.documentElement.style.getPropertyValue(cssVariable(key)),
        key,
      ).toMatch(/^(#[0-9a-f]{6}|color-mix\(in srgb, #[0-9a-f]{6} \d+%, #[0-9a-f]{6}\))$/);
    }
    // The selection is the theme's accent laid over its own background.
    expect(
      document.documentElement.style.getPropertyValue("--rip-selection"),
    ).toMatch(
      new RegExp(`^color-mix\\(in srgb, ${addedThemes[name].accent} \\d+%, ${addedThemes[name].bg}\\)$`),
    );
  });

  it("writes text and code colors that differ from the background", () => {
    for (const name of addedThemeNames) {
      applyTheme(name);
      const style = document.documentElement.style;
      for (const key of ["fg", "syntaxPurple", "syntaxOrange", "syntaxGreen", "syntaxBlue", "danger"]) {
        expect(style.getPropertyValue(cssVariable(key)), `${name} ${key}`).not.toBe(
          style.getPropertyValue("--rip-bg"),
        );
      }
    }
  });

  it("lists every added theme in the settings menu with its name", () => {
    const options = getThemeOptions();
    for (const name of addedThemeNames) {
      expect(options).toContainEqual({ value: name, label: addedThemes[name].label });
    }
    expect(new Set(options.map((option) => option.value)).size).toBe(options.length);
    expect(options).toHaveLength(17);
  });

  it("contributes every added theme to the VS Code setting with a description", () => {
    const setting = contributed["richdown.richTheme"];
    for (const name of addedThemeNames) {
      expect(setting.enum).toContain(name);
    }
    expect(setting.enumDescriptions).toHaveLength(setting.enum.length);
    for (const description of setting.enumDescriptions) {
      expect(description).toBeTruthy();
    }
    expect(new Set(setting.enumDescriptions).size).toBe(setting.enumDescriptions.length);
  });

  it("offers the same themes in the Orca plugin setting", () => {
    const setting = orcaManifest.contributes.settings.find(
      (entry) => entry.key === "richTheme",
    );
    expect(setting.enum).toEqual(contributed["richdown.richTheme"].enum);
    expect(setting.enumLabels).toHaveLength(setting.enum.length);
    for (const name of addedThemeNames) {
      expect(setting.enumLabels[setting.enum.indexOf(name)]).toBe(addedThemes[name].label);
    }
  });

  it("paints the Mermaid dropdowns dark in the added dark themes only", () => {
    document.querySelector("#richdown-global-styles")?.remove();
    injectStyles();
    const css = document.querySelector("#richdown-global-styles").textContent;
    const darkRule = css.match(/([^{}]*)\{\s*color-scheme: dark;\s*\}/)[1];

    for (const name of addedDarkThemeNames) {
      expect(darkRule).toContain(`:root[data-rich-theme="${name}"] .cm-mermaid-surface-select`);
      expect(darkRule).toContain(`:root[data-rich-theme="${name}"] select.cm-mermaid-table-input`);
    }
    for (const name of Object.keys(addedLightThemes)) {
      expect(darkRule).not.toContain(`"${name}"`);
    }
  });
});

describe("editor panels", () => {
  // CodeMirror's base theme paints panels light (#f5f5f5) unless the theme is
  // registered as dark, which left Vim's "-- NORMAL --" line white on dark
  // themes.
  function panelRules() {
    const view = new EditorView({
      parent: document.body,
      state: EditorState.create({ extensions: [createEditorThemeExtension()] }),
    });
    const css = [...document.querySelectorAll("style")].map((style) => style.textContent).join("\n");
    view.destroy();
    return css;
  }

  it("take the theme's background and border", () => {
    const css = panelRules();
    expect(css).toMatch(/\.cm-panels\s*\{[^}]*background-color:\s*var\(--rip-panel, var\(--rip-bg\)\)/);
    expect(css).toMatch(/\.cm-panels\.cm-panels-bottom\s*\{[^}]*border-top:\s*1px solid var\(--rip-border\)/);
  });

  it("leave the floating find widget's row transparent", () => {
    expect(panelRules()).toMatch(/\.cm-panels\.cm-panels-top\s*\{[^}]*background-color:\s*transparent/);
  });
});
