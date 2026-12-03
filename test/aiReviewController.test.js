import { execFile } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAgentRepository, git, isGitAvailable } from "./helpers/agentRepository.js";

const require = createRequire(import.meta.url);
const { createAiReviewController } = require("../src/host/aiReviewController.js");
const { hashLine } = require("../src/host/aiReview.js");

function runGit(cwd, args, { input = "" } = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile("git", args, { cwd, encoding: "utf8" }, (error, stdout) =>
      error ? reject(error) : resolve(stdout),
    );
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

// The parts of the VS Code API the controller uses: text documents with
// change events, settings, a workspace folder, messages and commands.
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
  const handlers = {};
  const on = (name) => (handler) => {
    (handlers[name] ??= []).push(handler);
    return { dispose: () => handlers[name].splice(handlers[name].indexOf(handler), 1) };
  };
  const emit = (name, value) => (handlers[name] ?? []).slice().forEach((handler) => handler(value));
  const commands = new Map();
  const values = { "aiReview.enabled": true, "aiReview.trailers": [], ...settings };

  const vscode = {
    Uri,
    workspace: {
      textDocuments: [],
      getConfiguration: () => ({ get: (key, fallback) => (key in values ? values[key] : fallback) }),
      getWorkspaceFolder: (uri) => (uri.fsPath.startsWith(root) ? { uri: Uri.file(root) } : undefined),
      openTextDocument: vi.fn(async (uri) => vscode.workspace.textDocuments.find((doc) => doc.uri.toString() === uri.toString())),
      onDidChangeTextDocument: on("change"),
      onDidSaveTextDocument: on("save"),
      onDidOpenTextDocument: on("open"),
      onDidCloseTextDocument: on("close"),
      onDidChangeConfiguration: on("configuration"),
    },
    window: {
      showInformationMessage: vi.fn(),
      showWarningMessage: vi.fn(),
      activeTextEditor: undefined,
      tabGroups: { activeTabGroup: { activeTab: undefined } },
    },
    commands: {
      registerCommand: (name, callback) => {
        commands.set(name, callback);
        return { dispose() {} };
      },
    },
  };

  function addDocument(uri, text) {
    const document = {
      uri,
      text,
      getText: () => document.text,
    };
    vscode.workspace.textDocuments.push(document);
    return document;
  }

  return {
    vscode,
    commands,
    addDocument,
    edit(document, text) {
      document.text = text;
      emit("change", { document, contentChanges: [{ text }] });
    },
    open(document) {
      emit("open", document);
    },
    close(document) {
      emit("close", document);
    },
    save(document) {
      emit("save", document);
    },
    setSetting(key, value) {
      values[key] = value;
      emit("configuration", { affectsConfiguration: (section) => `richdown.${key}`.startsWith(section) });
    },
  };
}

let base;
let repo;
let fake;
let controller;
let context;

function lastMarks(postMessage) {
  const calls = postMessage.mock.calls.filter(([message]) => message.type === "aiReview");
  return calls.at(-1)?.[0].lines;
}

beforeEach(() => {
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "richdown-ai-controller-")));
});

afterEach(() => {
  context?.subscriptions.forEach((subscription) => subscription.dispose?.());
  fs.rmSync(base, { recursive: true, force: true });
});

describe.skipIf(!isGitAvailable())("AI review marks in VS Code", () => {
  let gitApi;

  beforeEach(() => {
    repo = createAgentRepository(base);
    fake = createFakeVsCode({ root: repo });
    const stateHandlers = [];
    gitApi = {
      repositories: [
        {
          state: {
            HEAD: { commit: "one" },
            onDidChange: (handler) => {
              stateHandlers.push(handler);
              return { dispose() {} };
            },
          },
        },
      ],
      moveHead(commit) {
        this.repositories[0].state.HEAD = { commit };
        stateHandlers.forEach((handler) => handler());
      },
      onDidOpenRepository: () => ({ dispose() {} }),
      onDidCloseRepository: () => ({ dispose() {} }),
    };
    controller = createAiReviewController(fake.vscode, {
      runGit,
      getGitApi: async () => gitApi,
      editDelayMs: 5,
    });
    context = { subscriptions: [] };
    controller.register(context);
  });

  function openGuide() {
    const filePath = path.join(repo, "docs/guide.md");
    const document = fake.addDocument(fake.vscode.Uri.file(filePath), fs.readFileSync(filePath, "utf8"));
    const postMessage = vi.fn();
    const session = controller.attach(document, postMessage);
    return { document, postMessage, session, filePath };
  }

  it("sends the agent lines when the editor opens and after edits", async () => {
    const { document, postMessage, session } = openGuide();

    await vi.waitFor(() => expect(lastMarks(postMessage)).toHaveLength(2));
    expect(lastMarks(postMessage)[0]).toEqual({
      line: 3,
      agent: "Claude Opus 5.5",
      commit: expect.stringMatching(/^[0-9a-f]{7}$/),
      subject: "Add the agent lines",
    });

    fake.edit(document, `new top line\n${document.text}`);
    await vi.waitFor(() => expect(lastMarks(postMessage)?.map((entry) => entry.line)).toEqual([4, 5]));

    expect(session.handleMessage({ type: "ready" })).toBe(false);
    expect(session.handleMessage({ type: "edit" })).toBe(false);
    session.dispose();
  });

  it("saves reviews the editor sends and marks the rest again", async () => {
    const { postMessage, session } = openGuide();
    await vi.waitFor(() => expect(lastMarks(postMessage)).toHaveLength(2));

    expect(session.handleMessage({ type: "markAiReviewed", scope: "line", lines: [3], texts: ["claude line"] })).toBe(true);

    await vi.waitFor(() => expect(lastMarks(postMessage)?.map((entry) => entry.line)).toEqual([4]));
    const review = JSON.parse(fs.readFileSync(path.join(repo, ".richdown/reviews/docs/guide.md.json"), "utf8"));
    expect(review.reviewed.map((entry) => entry.hash)).toEqual([hashLine("claude line")]);
  });

  it("marks lines Copilot's pending chat edits added as Copilot's until reviewed", async () => {
    const { document, postMessage, filePath } = openGuide();
    await vi.waitFor(() => expect(lastMarks(postMessage)).toHaveLength(2));
    const original = fake.addDocument(
      { scheme: "chat-editing-text-model", path: filePath, toString: () => `chat:${filePath}` },
      document.text,
    );
    fake.open(original);

    fake.edit(document, `${document.text}copilot wrote this\n`);
    await vi.waitFor(() => expect(lastMarks(postMessage)).toHaveLength(3));
    expect(lastMarks(postMessage)[2]).toEqual({ line: 5, agent: "Copilot", commit: null, subject: null });

    // Copilot's edits are kept: the lines stay marked until reviewed.
    original.text = document.text;
    fake.edit(original, original.text);
    fake.save(document);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(lastMarks(postMessage)).toHaveLength(3);
  });

  it("marks a whole document from the command and reports when nothing is left", async () => {
    const { document, postMessage } = openGuide();
    await vi.waitFor(() => expect(lastMarks(postMessage)).toHaveLength(2));
    fake.vscode.window.activeTextEditor = { document };

    await fake.commands.get("richdown.markAiReviewed")();

    expect(fake.vscode.window.showInformationMessage).toHaveBeenLastCalledWith(
      "Marked 2 AI-written lines in guide.md as reviewed.",
    );
    await vi.waitFor(() => expect(lastMarks(postMessage)).toEqual([]));

    await fake.commands.get("richdown.markAiReviewed")(document.uri);
    expect(fake.vscode.window.showInformationMessage).toHaveBeenLastCalledWith(
      "No AI-written lines in guide.md are waiting for review.",
    );

    fake.vscode.window.activeTextEditor = undefined;
    await fake.commands.get("richdown.markAiReviewed")();
    expect(fake.vscode.window.showInformationMessage).toHaveBeenLastCalledWith(
      "Open a Markdown file to mark its AI-written lines as reviewed.",
    );
  });

  it("sends no marks while the setting is off and refreshes when it changes", async () => {
    const { postMessage, document } = openGuide();
    await vi.waitFor(() => expect(lastMarks(postMessage)).toHaveLength(2));

    fake.setSetting("aiReview.enabled", false);
    await vi.waitFor(() => expect(lastMarks(postMessage)).toEqual([]));
    await fake.commands.get("richdown.markAiReviewed")(document.uri);
    expect(fake.vscode.window.showInformationMessage).toHaveBeenLastCalledWith(
      "AI review marks are turned off (richdown.aiReview.enabled).",
    );

    fake.setSetting("aiReview.enabled", true);
    await vi.waitFor(() => expect(lastMarks(postMessage)).toHaveLength(2));
  });

  it("runs no Git and writes no reviews in a workspace that is not trusted", async () => {
    fake.vscode.workspace.isTrusted = false;
    const { postMessage, document } = openGuide();
    await vi.waitFor(() => expect(lastMarks(postMessage)).toEqual([]));
    await fake.commands.get("richdown.markAiReviewed")(document.uri);
    expect(fs.existsSync(path.join(repo, ".richdown"))).toBe(false);
  });

  it("reads extra agent names from the settings and refreshes when HEAD moves", async () => {
    const filePath = path.join(repo, "docs/guide.md");
    fs.appendFileSync(filePath, "kiro line\n");
    git(repo, ["commit", "-q", "-a", "-m", "Kiro\n\nCo-authored-by: Kiro <kiro@example.com>"]);
    const { postMessage } = openGuide();
    await vi.waitFor(() => expect(lastMarks(postMessage)).toHaveLength(2));

    fake.setSetting("aiReview.trailers", ["Kiro"]);
    await vi.waitFor(() => expect(lastMarks(postMessage)).toHaveLength(3));

    postMessage.mockClear();
    gitApi.moveHead("two");
    await vi.waitFor(() => expect(lastMarks(postMessage)).toHaveLength(3));
  });

  it("keeps reviews in memory for a file outside every root", async () => {
    const outside = path.join(base, "loose.md");
    fs.writeFileSync(outside, "agent line\n");
    const document = fake.addDocument(fake.vscode.Uri.file(outside), "agent line\n");
    const original = fake.addDocument(
      { scheme: "chat-editing-text-model", path: outside, toString: () => `chat:${outside}` },
      "",
    );
    const postMessage = vi.fn();
    controller.attach(document, postMessage);
    fake.open(original);
    await vi.waitFor(() => expect(lastMarks(postMessage)).toHaveLength(1));

    await controller.markReviewed(document, ["agent line"]);
    await vi.waitFor(() => expect(lastMarks(postMessage)).toEqual([]));
    expect(fs.existsSync(path.join(base, ".richdown"))).toBe(false);
    expect(await controller.markReviewed(document, ["  "])).toBe(0);
  });

  it("ignores documents that are not files", async () => {
    const document = fake.addDocument({ scheme: "untitled", path: "Untitled-1", fsPath: "", toString: () => "untitled:1" }, "x");
    expect(await controller.computeLines(document)).toEqual([]);
    expect(await controller.markReviewed(document, ["x"])).toBe(0);
    expect(controller.recordChatEdits(document)).toBe(false);
  });
});
