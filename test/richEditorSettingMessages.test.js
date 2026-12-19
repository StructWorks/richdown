import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const packageJson = require("../package.json");
const {
  createRichEditorSettingMessages,
  saveRichEditorSettingMessage,
} = require("../src/host/richEditorSettingMessages.js");
const { createAnnotationsController } = require("../src/host/annotationsController.js");

const GLOBAL = 1;
const WORKSPACE = 2;

// The settings the extension saves: `richdown.*` values by where they are set,
// and every update with its target.
function createFakeVsCode({ workspace = {}, global = {} } = {}) {
  const updates = [];
  const scopes = { [GLOBAL]: { ...global }, [WORKSPACE]: { ...workspace } };
  const vscode = {
    ConfigurationTarget: { Global: GLOBAL, Workspace: WORKSPACE },
    workspace: {
      getConfiguration: (section) => {
        expect(section).toBe("richdown");
        return {
          get: (key, fallback) => scopes[WORKSPACE][key] ?? scopes[GLOBAL][key] ?? fallback,
          inspect: (key) => ({ globalValue: scopes[GLOBAL][key], workspaceValue: scopes[WORKSPACE][key] }),
          update: async (key, value, target) => {
            updates.push({ key, value, target });
            scopes[target][key] = value;
          },
        };
      },
    },
  };
  return { vscode, updates, effective: (key) => vscode.workspace.getConfiguration("richdown").get(key) };
}

// As extension.js wires them: the annotations switch goes through the
// annotations controller.
function wire(fake) {
  const annotations = createAnnotationsController(fake.vscode, { runGit: vi.fn() });
  return createRichEditorSettingMessages({ setAnnotationsEnabled: (value) => annotations.setEnabled(value) });
}

describe("rich editor setting messages", () => {
  it("save the annotations switch to the workspace when the workspace sets it, so the menu can turn it off", async () => {
    const fake = createFakeVsCode({ workspace: { "annotations.enabled": true } });
    const messages = wire(fake);
    expect(await saveRichEditorSettingMessage(fake.vscode, messages, { type: "setAnnotationsVisible", value: false })).toBe(true);
    expect(fake.updates).toEqual([{ key: "annotations.enabled", value: false, target: WORKSPACE }]);
    expect(fake.effective("annotations.enabled")).toBe(false);

    await saveRichEditorSettingMessage(fake.vscode, messages, { type: "setAnnotationsVisible", value: true });
    expect(fake.updates.at(-1)).toEqual({ key: "annotations.enabled", value: true, target: WORKSPACE });
    expect(fake.effective("annotations.enabled")).toBe(true);
  });

  it("save the annotations switch to the user's settings when no workspace sets it", async () => {
    const fake = createFakeVsCode();
    await saveRichEditorSettingMessage(fake.vscode, wire(fake), { type: "setAnnotationsVisible", value: false });
    expect(fake.updates).toEqual([{ key: "annotations.enabled", value: false, target: GLOBAL }]);
    expect(fake.effective("annotations.enabled")).toBe(false);
  });

  it("save the other settings to the user's settings", async () => {
    const fake = createFakeVsCode({ workspace: { mathPreview: true } });
    const messages = wire(fake);
    await saveRichEditorSettingMessage(fake.vscode, messages, { type: "setMathPreview", value: false });
    await saveRichEditorSettingMessage(fake.vscode, messages, { type: "setShowWhitespace", value: true });
    await saveRichEditorSettingMessage(fake.vscode, messages, { type: "setAiReviewMarks", value: false });
    await saveRichEditorSettingMessage(fake.vscode, messages, { type: "setAttachmentLinkFormat", value: "wikilink" });
    expect(fake.updates).toEqual([
      { key: "mathPreview", value: false, target: GLOBAL },
      { key: "showWhitespace", value: true, target: GLOBAL },
      { key: "aiReview.enabled", value: false, target: GLOBAL },
      { key: "attachments.linkFormat", value: "wikilink", target: GLOBAL },
    ]);
  });

  it("ignore values a setting does not accept, and leave other messages to the caller", async () => {
    const fake = createFakeVsCode();
    const setAnnotationsEnabled = vi.fn();
    const messages = createRichEditorSettingMessages({ setAnnotationsEnabled });
    expect(await saveRichEditorSettingMessage(fake.vscode, messages, { type: "setAnnotationsVisible", value: "no" })).toBe(true);
    expect(await saveRichEditorSettingMessage(fake.vscode, messages, { type: "setAttachmentLinkFormat", value: "html" })).toBe(true);
    expect(await saveRichEditorSettingMessage(fake.vscode, messages, { type: "ready" })).toBe(false);
    expect(await saveRichEditorSettingMessage(fake.vscode, messages, { type: "toString", value: true })).toBe(false);
    expect(await saveRichEditorSettingMessage(fake.vscode, messages, undefined)).toBe(false);
    expect(setAnnotationsEnabled).not.toHaveBeenCalled();
    expect(fake.updates).toEqual([]);
  });

  it("describe the editor's settings: key, setting and default", () => {
    const messages = createRichEditorSettingMessages({ setAnnotationsEnabled: vi.fn() });
    expect(
      Object.fromEntries(Object.values(messages).map((setting) => [setting.editorKey, [setting.configKey, setting.defaultValue]])),
    ).toEqual({
      mathPreview: ["mathPreview", true],
      showWhitespace: ["showWhitespace", false],
      aiReviewMarks: ["aiReview.enabled", true],
      annotationsVisible: ["annotations.enabled", true],
      attachmentLinkFormat: ["attachments.linkFormat", "markdown"],
    });
  });
});

// extension.js needs the VS Code API to load, so how it wires the messages is
// read from its source.
describe("extension.js", () => {
  const source = readFileSync(
    path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "extension.js"),
    "utf8",
  );

  // The theme picked in the settings menu is saved only when the host knows
  // it, so the host's list must match the contributed setting (STR-83).
  it("accepts every contributed theme from the settings menu", () => {
    const list = source.match(/const richThemeValues = \[([^\]]*)\];/)[1];
    const values = [...list.matchAll(/'([^']+)'/g)].map((match) => match[1]);
    expect(values).toEqual(packageJson.contributes.configuration.properties["richdown.richTheme"].enum);
  });

  it("saves the annotations switch from the settings menu with annotations.setEnabled", () => {
    expect(source).toMatch(
      /createRichEditorSettingMessages\(\{\s*setAnnotationsEnabled: value => annotations\.setEnabled\(value\)\s*\}\)/,
    );
    expect(source).toContain("await saveRichEditorSettingMessage(vscode, richEditorSettingMessages, event);");
    // No setting from the table is saved to the user's settings by hand.
    expect(source).not.toMatch(/\.update\(setting\.configKey/);
  });
});
