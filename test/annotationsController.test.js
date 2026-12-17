import { execFile } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { git, isGitAvailable } from "./helpers/agentRepository.js";

const require = createRequire(import.meta.url);
const {
  ANNOTATIONS_GLOB,
  createAnnotationsController,
} = require("../src/host/annotationsController.js");

const noGit = async () => {
  throw new Error("not a git repository");
};

function realGit(cwd, args) {
  return new Promise((resolve, reject) => {
    execFile("git", args, { cwd, encoding: "utf8" }, (error, stdout) =>
      error ? reject(error) : resolve(stdout),
    );
  });
}

// The parts of the VS Code API the controller uses: settings with change
// events, a workspace folder, file system watchers that the test fires by
// hand, window focus and commands.
function createFakeVsCode({ root, settings = {} }) {
  class Uri {
    constructor(scheme, uriPath) {
      this.scheme = scheme;
      this.path = uriPath;
      this.fsPath = uriPath;
    }
    static file(filePath) {
      return new Uri("file", filePath);
    }
    toString() {
      return `${this.scheme}://${this.path}`;
    }
  }
  class RelativePattern {
    constructor(base, pattern) {
      this.base = base;
      this.pattern = pattern;
    }
  }
  const handlers = {};
  const on = (name) => (handler) => {
    (handlers[name] ??= []).push(handler);
    return { dispose: () => handlers[name].splice(handlers[name].indexOf(handler), 1) };
  };
  const emit = (name, value) => (handlers[name] ?? []).slice().forEach((handler) => handler(value));
  const commands = new Map();
  const values = { "annotations.enabled": true, ...settings };
  const watchers = [];
  const updates = [];

  const vscode = {
    Uri,
    RelativePattern,
    ConfigurationTarget: { Global: 1, Workspace: 2 },
    workspace: {
      isTrusted: true,
      getConfiguration: () => ({
        get: (key, fallback) => (key in values ? values[key] : fallback),
        inspect: (key) => ({ globalValue: values[key] }),
        update: async (key, value, target) => {
          updates.push({ key, value, target });
          values[key] = value;
          emit("configuration", { affectsConfiguration: (section) => `richdown.${key}`.startsWith(section) });
        },
      }),
      getWorkspaceFolder: (uri) => (uri.fsPath.startsWith(root) ? { uri: Uri.file(root) } : undefined),
      onDidChangeConfiguration: on("configuration"),
      onDidGrantWorkspaceTrust: on("trust"),
      createFileSystemWatcher: (pattern) => {
        const watcher = {
          pattern,
          disposed: false,
          listeners: { create: [], change: [], delete: [] },
          onDidCreate: (listener) => watcher.listeners.create.push(listener),
          onDidChange: (listener) => watcher.listeners.change.push(listener),
          onDidDelete: (listener) => watcher.listeners.delete.push(listener),
          fire: (kind, filePath) => watcher.listeners[kind].forEach((listener) => listener(Uri.file(filePath))),
          dispose: () => {
            watcher.disposed = true;
          },
        };
        watchers.push(watcher);
        return watcher;
      },
    },
    window: {
      onDidChangeWindowState: on("windowState"),
    },
    commands: {
      registerCommand: (name, callback) => {
        commands.set(name, callback);
        return { dispose() {} };
      },
    },
  };

  return {
    vscode,
    commands,
    watchers,
    updates,
    emit,
    document: (filePath) => ({ uri: Uri.file(filePath), getText: () => "" }),
    setSetting(key, value) {
      values[key] = value;
      emit("configuration", { affectsConfiguration: (section) => `richdown.${key}`.startsWith(section) });
    },
  };
}

const STROKE = { color: "#e53935", width: 0.006, points: [0.1, 0.2, 0.5, 0.3, 0.2, 0.6] };

function annotationFile(annotations, name = "Yo") {
  return JSON.stringify({ version: 2, author: { id: "x", name }, annotations });
}

function ink(id, extra = {}) {
  return { id, anchor: { type: "Paragraph", text: "Hello", section: "", occurrence: 0 }, strokes: [STROKE], ...extra };
}

function write(filePath, text) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, text);
}

function annotationMessages(postMessage) {
  return postMessage.mock.calls.map(([message]) => message).filter((message) => message.type === "annotations");
}

function lastSets(postMessage) {
  return annotationMessages(postMessage).at(-1)?.sets;
}

const DEBOUNCE = 5;
let base;
let root;
let fake;
let controller;
let context;
let docPath;
let folder;

async function settle(ms = 80) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

beforeEach(() => {
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "richdown-annotations-controller-")));
  root = path.join(base, "work");
  docPath = path.join(root, "docs/a.md");
  folder = path.join(root, ".richdown/annotations/docs/a.md");
  write(docPath, "Hello\n");
  fake = createFakeVsCode({ root });
  controller = createAnnotationsController(fake.vscode, { runGit: noGit, debounceMs: DEBOUNCE });
  context = { subscriptions: [] };
  controller.register(context);
});

afterEach(() => {
  context.subscriptions.forEach((subscription) => subscription.dispose());
  fs.rmSync(base, { recursive: true, force: true });
});

describe("annotations controller", () => {
  it("sends every writer's annotations when attached and watches the root", async () => {
    write(path.join(folder, "aaaaaa11.json"), annotationFile([ink("y1")]));
    write(path.join(folder, "bbbbbb22.json"), annotationFile([ink("k1", { resolution: "Done" })], "Ken"));
    const postMessage = vi.fn();

    const session = controller.attach(fake.document(docPath), postMessage);
    await settle();

    expect(lastSets(postMessage)).toEqual([
      { author: { id: "aaaaaa11", name: "Yo" }, annotations: [expect.objectContaining({ id: "y1" })] },
      {
        author: { id: "bbbbbb22", name: "Ken" },
        annotations: [expect.objectContaining({ id: "k1", resolution: { status: "fixed", comment: "Done" } })],
      },
    ]);
    expect(fake.watchers).toHaveLength(1);
    expect(fake.watchers[0].pattern).toEqual(new fake.vscode.RelativePattern(root, ANNOTATIONS_GLOB));
    expect(ANNOTATIONS_GLOB).toBe(".richdown/annotations/**/*.json");

    session.dispose();
    expect(fake.watchers[0].disposed).toBe(true);
  });

  it("follows files created, changed and deleted under the root, including a folder made later", async () => {
    const postMessage = vi.fn();
    controller.attach(fake.document(docPath), postMessage);
    await settle();
    // No annotations folder yet: an empty set, and the root is watched anyway.
    expect(lastSets(postMessage)).toEqual([]);
    const [watcher] = fake.watchers;
    expect(watcher).toBeDefined();

    const file = path.join(folder, "aaaaaa11.json");
    write(file, annotationFile([ink("y1")]));
    watcher.fire("create", file);
    await settle();
    expect(lastSets(postMessage)[0].annotations[0]).not.toHaveProperty("resolution");

    // Someone resolves the note.
    write(file, annotationFile([ink("y1", { resolution: { status: "declined", comment: "Keep it", by: "Ken" } })]));
    watcher.fire("change", file);
    await settle();
    expect(lastSets(postMessage)[0].annotations[0].resolution).toEqual({
      status: "declined",
      comment: "Keep it",
      by: "Ken",
    });

    // …and reopens it.
    write(file, annotationFile([ink("y1", { resolution: { status: "open" } })]));
    watcher.fire("change", file);
    await settle();
    expect(lastSets(postMessage)[0].annotations[0]).not.toHaveProperty("resolution");

    fs.rmSync(file);
    watcher.fire("delete", file);
    await settle();
    expect(lastSets(postMessage)).toEqual([]);
  });

  it("debounces a burst of file events into one read", async () => {
    const postMessage = vi.fn();
    const load = vi.fn(async () => ({ location: { root, relativePath: "docs/a.md", git: false }, sets: [] }));
    controller = createAnnotationsController(fake.vscode, { debounceMs: 20, source: { load } });
    controller.attach(fake.document(docPath), postMessage);
    await settle();
    expect(load).toHaveBeenCalledTimes(1);

    const file = path.join(folder, "aaaaaa11.json");
    const watcher = fake.watchers.at(-1);
    watcher.fire("change", file);
    watcher.fire("change", file);
    watcher.fire("create", file);
    await settle(80);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("ignores files of other documents and files that are not a writer's", async () => {
    write(path.join(root, "docs/b.md"), "B\n");
    const postMessage = vi.fn();
    const load = vi.fn(async (filePath) => ({
      location: { root, relativePath: path.relative(root, filePath), git: false },
      sets: [],
    }));
    controller = createAnnotationsController(fake.vscode, { debounceMs: DEBOUNCE, source: { load } });
    controller.attach(fake.document(docPath), postMessage);
    await settle();
    const watcher = fake.watchers.at(-1);

    watcher.fire("change", path.join(root, ".richdown/annotations/docs/b.md/aaaaaa11.json"));
    watcher.fire("change", path.join(folder, "nope.json"));
    watcher.fire("change", path.join(root, "docs/a.md"));
    await settle();

    expect(load).toHaveBeenCalledTimes(1);
  });

  it("reads again when the window gets the focus back or the tab is shown again", async () => {
    const postMessage = vi.fn();
    let viewStateListener;
    const viewStateDisposable = { dispose: vi.fn() };
    const session = controller.attach(fake.document(docPath), postMessage, {
      onDidChangeViewState: (listener) => {
        viewStateListener = listener;
        return viewStateDisposable;
      },
    });
    await settle();
    expect(lastSets(postMessage)).toEqual([]);

    // Written while the window was in the background, with no watcher event.
    write(path.join(folder, "aaaaaa11.json"), annotationFile([ink("y1")]));
    fake.emit("windowState", { focused: false });
    await settle();
    expect(lastSets(postMessage)).toEqual([]);
    fake.emit("windowState", { focused: true });
    await settle();
    expect(lastSets(postMessage)).toHaveLength(1);

    write(path.join(folder, "aaaaaa11.json"), annotationFile([ink("y1", { resolution: true })]));
    viewStateListener({ webviewPanel: { visible: false } });
    await settle();
    expect(lastSets(postMessage)[0].annotations[0]).not.toHaveProperty("resolution");
    viewStateListener({ webviewPanel: { visible: true } });
    await settle();
    expect(lastSets(postMessage)[0].annotations[0].resolution).toEqual({ status: "fixed" });

    session.dispose();
    expect(viewStateDisposable.dispose).toHaveBeenCalled();
  });

  it("sends the same annotations again only to a webview that (re)loaded", async () => {
    write(path.join(folder, "aaaaaa11.json"), annotationFile([ink("y1")]));
    const postMessage = vi.fn();
    const session = controller.attach(fake.document(docPath), postMessage);
    await settle();
    expect(annotationMessages(postMessage)).toHaveLength(1);

    fake.emit("windowState", { focused: true });
    await settle();
    expect(annotationMessages(postMessage)).toHaveLength(1);

    expect(session.handleMessage({ type: "ready" })).toBe(false);
    expect(session.handleMessage({ type: "edit" })).toBe(false);
    await settle();
    expect(annotationMessages(postMessage)).toHaveLength(2);
  });

  it("sends nothing to show while the setting is off, and toggles it from the commands", async () => {
    write(path.join(folder, "aaaaaa11.json"), annotationFile([ink("y1")]));
    const postMessage = vi.fn();
    controller.attach(fake.document(docPath), postMessage);
    await settle();
    expect(lastSets(postMessage)).toHaveLength(1);

    await fake.commands.get("richdown.hideAnnotations")();
    await settle();
    expect(fake.updates.at(-1)).toEqual({ key: "annotations.enabled", value: false, target: 1 });
    expect(controller.isEnabled()).toBe(false);
    expect(lastSets(postMessage)).toEqual([]);

    await fake.commands.get("richdown.toggleAnnotations")();
    await settle();
    expect(fake.updates.at(-1).value).toBe(true);
    expect(lastSets(postMessage)).toHaveLength(1);

    await fake.commands.get("richdown.toggleAnnotations")();
    await fake.commands.get("richdown.showAnnotations")();
    await settle();
    expect(fake.updates.map((update) => update.value)).toEqual([false, true, false, true]);
    expect(lastSets(postMessage)).toHaveLength(1);
  });

  it("saves the setting where a workspace sets it", async () => {
    fake.vscode.workspace.getConfiguration = () => ({
      get: () => true,
      inspect: () => ({ workspaceValue: true }),
      update: vi.fn(async (key, value, target) => fake.updates.push({ key, value, target })),
    });
    await controller.setEnabled(false);
    expect(fake.updates.at(-1)).toEqual({ key: "annotations.enabled", value: false, target: 2 });
  });

  it("reads from the workspace folder without Git in an untrusted workspace", async () => {
    fake.vscode.workspace.isTrusted = false;
    const runGit = vi.fn(noGit);
    controller = createAnnotationsController(fake.vscode, { runGit, debounceMs: DEBOUNCE });
    write(path.join(folder, "aaaaaa11.json"), annotationFile([ink("y1")]));
    const postMessage = vi.fn();
    controller.attach(fake.document(docPath), postMessage);
    await settle();
    expect(runGit).not.toHaveBeenCalled();
    expect(lastSets(postMessage)).toHaveLength(1);
  });

  it("sends an empty set for documents that are not files, or when reading fails", async () => {
    const postMessage = vi.fn();
    controller.attach({ uri: { scheme: "untitled", fsPath: "Untitled-1", toString: () => "untitled:1" } }, postMessage);
    await settle();
    expect(lastSets(postMessage)).toEqual([]);

    const failing = createAnnotationsController(fake.vscode, {
      debounceMs: DEBOUNCE,
      source: { load: async () => Promise.reject(new Error("boom")) },
    });
    const failingPost = vi.fn();
    failing.attach(fake.document(docPath), failingPost);
    await settle();
    expect(lastSets(failingPost)).toEqual([]);
  });

  it("keeps one watcher per root while any of its editors is open", async () => {
    write(path.join(root, "docs/b.md"), "B\n");
    const first = controller.attach(fake.document(docPath), vi.fn());
    const second = controller.attach(fake.document(path.join(root, "docs/b.md")), vi.fn());
    await settle();
    expect(fake.watchers).toHaveLength(1);
    first.dispose();
    expect(fake.watchers[0].disposed).toBe(false);
    second.dispose();
    expect(fake.watchers[0].disposed).toBe(true);
  });

  it.skipIf(!isGitAvailable())("watches the repository's root and follows its files", async () => {
    const repo = path.join(base, "repo");
    const nested = path.join(repo, "site/docs/a.md");
    write(nested, "Hello\n");
    git(repo, ["init", "-q"]);
    fake = createFakeVsCode({ root: path.join(repo, "site") });
    controller = createAnnotationsController(fake.vscode, { runGit: realGit, debounceMs: DEBOUNCE });
    const postMessage = vi.fn();
    controller.attach(fake.document(nested), postMessage);
    await settle(200);
    expect(fake.watchers[0].pattern.base).toBe(repo);

    const file = path.join(repo, ".richdown/annotations/site/docs/a.md/aaaaaa11.json");
    write(file, annotationFile([ink("y1")]));
    fake.watchers[0].fire("create", file);
    await settle(200);
    expect(lastSets(postMessage)[0].annotations[0].id).toBe("y1");
  });
});
