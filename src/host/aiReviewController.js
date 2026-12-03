// AI review marks in VS Code: which lines of a Richdown document an AI agent
// wrote and nobody has reviewed yet (see ./aiReview.js for the rules and the
// review file, ./aiReviewSource.js for the Git side).
//
// Every Richdown editor attaches here. The marks are computed again shortly
// after an edit, right after a save, when the webview (re)loads, when the
// `richdown.aiReview.*` settings change and when a repository's HEAD moves (a
// commit, checkout or pull); a result for text that has changed since is
// dropped in favor of the newer one, as the Git change markers do.
//
// Uncommitted agent lines come from Copilot chat editing: while VS Code holds
// the pre-edit text of a file (./chatEditing.js), the lines the file gained
// since are remembered, by text hash, as written by Copilot. They stay marked
// until reviewed or committed; after a commit, blame and the commit's
// trailers decide. Typing in the file while the edits are pending counts as
// Copilot's too, since VS Code does not tell the two apart.
const path = require("path");
const { isChatEditingOriginalUri } = require("./chatEditing");
const { normalizeToLf } = require("./lineEndings");
const { createAgentLineMemory, hashLine, isBlankLine } = require("./aiReview");
const { createAiReviewSource } = require("./aiReviewSource");
const { readFileInsideRoot, writeFileInsideRoot } = require("./safeFiles");

const CHAT_EDITING_AGENT = "Copilot";
const defaultEditDelayMs = 600;

function createAiReviewController(
  vscode,
  {
    runGit,
    getGitApi = async () => undefined,
    editDelayMs = defaultEditDelayMs,
    source = createAiReviewSource({
      runGit,
      readTextFile: (filePath, root) => readFileInsideRoot(root, filePath),
      writeTextFile: (filePath, text, root) => writeFileInsideRoot(root, filePath, text),
    }),
  },
) {
  // uri key -> attached Richdown editor.
  const sessions = new Map();
  // uri key -> agent line memory (uncommitted Copilot lines).
  const memories = new Map();
  // uri key -> hashes reviewed where no review file could be written (a file
  // outside every workspace folder and repository).
  const unsavedReviews = new Map();

  function readSettings() {
    const config = vscode.workspace.getConfiguration("richdown");
    const trailers = config.get("aiReview.trailers", []);
    return {
      // Git runs commands a repository configures (core.fsmonitor and the
      // like), so nothing runs in a workspace the user has not trusted.
      enabled: config.get("aiReview.enabled", true) !== false && vscode.workspace.isTrusted !== false,
      trailers: Array.isArray(trailers) ? trailers : [],
    };
  }

  function memoryFor(uriKey) {
    let memory = memories.get(uriKey);
    if (!memory) {
      memory = createAgentLineMemory();
      memories.set(uriKey, memory);
    }
    return memory;
  }

  function fallbackRootFor(uri) {
    const folder = vscode.workspace.getWorkspaceFolder(uri);
    return folder?.uri?.scheme === "file" ? folder.uri.fsPath : null;
  }

  // -> [{ line, agent, commit, subject, hash, text }]
  async function computeLines(document) {
    const settings = readSettings();
    if (!settings.enabled || document?.uri?.scheme !== "file") {
      return [];
    }
    const uriKey = document.uri.toString();
    const text = document.getText();
    const { lines } = await source.computeLines({
      filePath: document.uri.fsPath,
      text,
      agentLines: memoryFor(uriKey).agents,
      extraAgentNames: settings.trailers,
      fallbackRoot: fallbackRootFor(document.uri),
      extraReviewed: unsavedReviews.get(uriKey) ?? new Set(),
    });
    const documentLines = normalizeToLf(text).split("\n");
    return lines.map((entry) => ({ ...entry, text: documentLines[entry.line] ?? "" }));
  }

  async function markReviewed(document, lineTexts) {
    const texts = (Array.isArray(lineTexts) ? lineTexts : []).filter(
      (text) => typeof text === "string" && !isBlankLine(text),
    );
    // The same gate as computing the marks: off, or an untrusted workspace,
    // writes nothing.
    if (texts.length === 0 || document?.uri?.scheme !== "file" || !readSettings().enabled) {
      return 0;
    }
    const uriKey = document.uri.toString();
    let result;
    try {
      result = await source.markReviewed({
        filePath: document.uri.fsPath,
        text: normalizeToLf(document.getText()),
        lineTexts: texts,
        fallbackRoot: fallbackRootFor(document.uri),
      });
    } catch (error) {
      vscode.window.showWarningMessage(
        `Richdown could not save the review of ${path.basename(document.uri.fsPath)}: ${error?.message || error}`,
      );
      result = { hashes: texts.map(hashLine), written: false };
    }
    if (!result.written) {
      // Nowhere to keep it: remembered for this window only.
      const reviewed = unsavedReviews.get(uriKey) ?? new Set();
      result.hashes.forEach((hash) => reviewed.add(hash));
      unsavedReviews.set(uriKey, reviewed);
    }
    sessions.get(uriKey)?.refresh(0);
    return result.hashes.length;
  }

  function attach(document, postMessage) {
    const uriKey = document.uri.toString();
    let timer;
    let sequence = 0;
    let disposed = false;

    const run = async () => {
      const current = ++sequence;
      let lines;
      try {
        lines = await computeLines(document);
      } catch (error) {
        lines = [];
      }
      if (disposed || current !== sequence) {
        return;
      }
      postMessage({
        type: "aiReview",
        lines: lines.map(({ line, agent, commit, subject }) => ({ line, agent, commit, subject })),
      });
    };
    const refresh = (delay = editDelayMs) => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        timer = undefined;
        void run();
      }, delay);
    };

    const subscriptions = [
      vscode.workspace.onDidChangeTextDocument((event) => {
        if (event.document.uri.toString() === uriKey && event.contentChanges.length > 0) {
          refresh();
        }
      }),
      vscode.workspace.onDidSaveTextDocument((saved) => {
        if (saved.uri.toString() === uriKey) {
          refresh(0);
        }
      }),
    ];

    const session = {
      refresh,
      // Returns true for the messages it answers; "ready" is also the
      // extension's, so it only starts a refresh.
      handleMessage(event) {
        if (event?.type === "ready") {
          refresh(0);
          return false;
        }
        if (event?.type === "markAiReviewed") {
          void markReviewed(document, event.texts);
          return true;
        }
        return false;
      },
      dispose() {
        disposed = true;
        clearTimeout(timer);
        subscriptions.forEach((subscription) => subscription.dispose());
        if (sessions.get(uriKey) === session) {
          sessions.delete(uriKey);
        }
      },
    };
    sessions.set(uriKey, session);
    refresh(0);
    return session;
  }

  // Remembers the lines Copilot's pending edits added to `document`.
  function recordChatEdits(document) {
    if (document?.uri?.scheme !== "file" || !/\.(?:md|markdown)$/i.test(document.uri.path)) {
      return false;
    }
    const original = vscode.workspace.textDocuments.find(
      (candidate) =>
        isChatEditingOriginalUri(candidate.uri) && candidate.uri.path === document.uri.path,
    );
    if (!original) {
      return false;
    }
    const before = normalizeToLf(original.getText());
    const after = normalizeToLf(document.getText());
    if (before === after) {
      return false;
    }
    return memoryFor(document.uri.toString()).record(before, after, CHAT_EDITING_AGENT) > 0;
  }

  function handleChatEditingChange(changed) {
    const documents = isChatEditingOriginalUri(changed.uri)
      ? vscode.workspace.textDocuments.filter(
          (candidate) => candidate.uri.scheme === "file" && candidate.uri.path === changed.uri.path,
        )
      : [changed];
    for (const document of documents) {
      if (recordChatEdits(document)) {
        sessions.get(document.uri.toString())?.refresh();
      }
    }
  }

  function resolveTargetUri(resource) {
    if (resource instanceof vscode.Uri) {
      return resource;
    }
    const input = vscode.window.tabGroups?.activeTabGroup?.activeTab?.input;
    return input?.uri ?? vscode.window.activeTextEditor?.document?.uri;
  }

  async function markDocumentReviewed(resource) {
    const uri = resolveTargetUri(resource);
    if (!uri) {
      vscode.window.showInformationMessage("Open a Markdown file to mark its AI-written lines as reviewed.");
      return;
    }
    const document =
      vscode.workspace.textDocuments.find((candidate) => candidate.uri.toString() === uri.toString()) ??
      (await vscode.workspace.openTextDocument(uri));
    const name = path.basename(document.uri.fsPath || document.uri.path);
    if (!readSettings().enabled) {
      vscode.window.showInformationMessage("AI review marks are turned off (richdown.aiReview.enabled).");
      return;
    }
    let lines;
    try {
      lines = await computeLines(document);
    } catch (error) {
      lines = [];
    }
    if (lines.length === 0) {
      vscode.window.showInformationMessage(`No AI-written lines in ${name} are waiting for review.`);
      return;
    }
    const count = await markReviewed(document, lines.map((entry) => entry.text));
    vscode.window.showInformationMessage(
      `Marked ${count} AI-written line${count === 1 ? "" : "s"} in ${name} as reviewed.`,
    );
  }

  function refreshAll(delay = 0) {
    sessions.forEach((session) => session.refresh(delay));
  }

  // A commit, checkout, reset or pull moves HEAD and changes what blame says.
  async function watchHeads(context) {
    const gitApi = await getGitApi();
    if (!gitApi?.onDidOpenRepository) {
      return;
    }
    const watchers = new Map();
    const watch = (repository) => {
      if (watchers.has(repository)) {
        return;
      }
      let head = repository.state?.HEAD?.commit;
      const subscription = repository.state?.onDidChange?.(() => {
        const nextHead = repository.state.HEAD?.commit;
        if (nextHead !== head) {
          head = nextHead;
          refreshAll();
        }
      });
      if (subscription) {
        watchers.set(repository, subscription);
      }
    };
    gitApi.repositories.forEach(watch);
    context.subscriptions.push(
      gitApi.onDidOpenRepository(watch),
      gitApi.onDidCloseRepository((repository) => {
        watchers.get(repository)?.dispose();
        watchers.delete(repository);
      }),
      { dispose: () => watchers.forEach((subscription) => subscription.dispose()) },
    );
  }

  function register(context) {
    context.subscriptions.push(
      vscode.commands.registerCommand("richdown.markAiReviewed", markDocumentReviewed),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration("richdown.aiReview")) {
          refreshAll();
        }
      }),
      ...(vscode.workspace.onDidGrantWorkspaceTrust
        ? [vscode.workspace.onDidGrantWorkspaceTrust(() => refreshAll())]
        : []),
      vscode.workspace.onDidOpenTextDocument(handleChatEditingChange),
      vscode.workspace.onDidChangeTextDocument((event) => handleChatEditingChange(event.document)),
      vscode.workspace.onDidCloseTextDocument((document) => {
        const uriKey = document.uri.toString();
        if (!sessions.has(uriKey)) {
          unsavedReviews.delete(uriKey);
        }
      }),
    );
    void watchHeads(context);
  }

  return {
    attach,
    computeLines,
    markDocumentReviewed,
    markReviewed,
    recordChatEdits,
    register,
  };
}

module.exports = {
  CHAT_EDITING_AGENT,
  createAiReviewController,
};
