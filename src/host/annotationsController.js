// Red-pen annotations and typed comments in VS Code: reads the
// `.richdown/annotations/<file>/<writer>.json` files of each document a
// Richdown editor shows (see ./annotations.js) and sends them to the editor
// as
//
//   { type: "annotations", sets: [{ author: { id, name }, annotations }] }
//
// which draws them over the text (annotationLayer.js in the webview). They
// are read again when the webview (re)loads, when a file under the root's
// `.richdown/annotations/` is created, changed or deleted (written by
// Richdown on the web or the iPad, or pulled with Git), when the window gets
// the focus back and when the editor's tab is shown again, and when the
// `richdown.annotations.enabled` setting changes. The editor never writes
// them.
//
// The setting shows or hides them in every Richdown editor at once; it has
// a command (`richdown.toggleAnnotations`) and a pair of buttons in the
// editor's title bar, one shown while they are on and one while they are
// off.
const path = require("path");
const { createAnnotationsSource, parseAnnotationFilePath } = require("./annotations");
const { listFilesInsideRoot, readFileStrictlyInsideRoot } = require("./safeFiles");

const ANNOTATIONS_GLOB = ".richdown/annotations/**/*.json";
const defaultDebounceMs = 150;

function createAnnotationsController(
  vscode,
  {
    runGit,
    debounceMs = defaultDebounceMs,
    source = createAnnotationsSource({
      runGit,
      listFiles: (folder, root) => listFilesInsideRoot(root, folder),
      readTextFile: (filePath, root) => readFileStrictlyInsideRoot(root, filePath),
    }),
  } = {},
) {
  const sessions = new Set();
  // root -> { watcher, subscriptions }: one watcher per root an open
  // document keeps its annotations under. It watches from the root, so a
  // `.richdown/annotations/` made after the editor opened is seen too.
  const watchers = new Map();

  function isEnabled() {
    return vscode.workspace.getConfiguration("richdown").get("annotations.enabled", true) !== false;
  }

  function fallbackRootFor(uri) {
    const folder = vscode.workspace.getWorkspaceFolder(uri);
    return folder?.uri?.scheme === "file" ? folder.uri.fsPath : null;
  }

  function watchRoot(root) {
    if (watchers.has(root) || typeof vscode.workspace.createFileSystemWatcher !== "function") {
      return;
    }
    const watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(root, ANNOTATIONS_GLOB),
    );
    const onEvent = (uri) => handleFileEvent(root, uri);
    watchers.set(root, {
      watcher,
      subscriptions: [watcher.onDidCreate(onEvent), watcher.onDidChange(onEvent), watcher.onDidDelete(onEvent)],
    });
  }

  function unwatchUnusedRoots() {
    for (const [root, entry] of watchers) {
      if (![...sessions].some((session) => session.location?.root === root)) {
        entry.subscriptions.forEach((subscription) => subscription?.dispose?.());
        entry.watcher.dispose();
        watchers.delete(root);
      }
    }
  }

  // A writer's file of some document under `root` changed: the editors of
  // that document read theirs again.
  function handleFileEvent(root, uri) {
    const filePath = uri?.fsPath;
    if (typeof filePath !== "string") {
      return;
    }
    const target = parseAnnotationFilePath(path.relative(root, filePath));
    if (!target) {
      return;
    }
    for (const session of sessions) {
      if (session.location?.root === root && session.location.relativePath === target.documentPath) {
        session.refresh();
      }
    }
  }

  async function loadSets(document) {
    if (!isEnabled() || document?.uri?.scheme !== "file") {
      return { location: null, sets: [] };
    }
    return source.load(document.uri.fsPath, {
      fallbackRoot: fallbackRootFor(document.uri),
      // Git runs commands a repository configures, so an untrusted
      // workspace is read from its folder without asking Git.
      trusted: vscode.workspace.isTrusted !== false,
    });
  }

  function attach(document, postMessage, { onDidChangeViewState } = {}) {
    let timer;
    let sequence = 0;
    let disposed = false;
    // What was sent last, so a refresh that finds nothing new sends nothing.
    let lastSent;

    const run = async () => {
      const current = ++sequence;
      let result;
      try {
        result = await loadSets(document);
      } catch {
        result = { location: session.location, sets: [] };
      }
      if (disposed || current !== sequence) {
        return;
      }
      if (result.location) {
        session.location = result.location;
        watchRoot(result.location.root);
      }
      const key = JSON.stringify(result.sets);
      if (key === lastSent) {
        return;
      }
      lastSent = key;
      postMessage({ type: "annotations", sets: result.sets });
    };

    const refresh = (delay = debounceMs) => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        timer = undefined;
        void run();
      }, delay);
    };

    const subscriptions = [];
    if (typeof onDidChangeViewState === "function") {
      subscriptions.push(
        onDidChangeViewState((event) => {
          if (event?.webviewPanel?.visible !== false) {
            refresh(0);
          }
        }),
      );
    }

    const session = {
      location: null,
      refresh,
      // "ready" is also the extension's: a (re)loaded webview has none, so
      // they are sent again, and false lets the extension handle it too.
      handleMessage(event) {
        if (event?.type === "ready") {
          lastSent = undefined;
          refresh(0);
        }
        return false;
      },
      dispose() {
        disposed = true;
        clearTimeout(timer);
        subscriptions.forEach((subscription) => subscription?.dispose?.());
        sessions.delete(session);
        unwatchUnusedRoots();
      },
    };
    sessions.add(session);
    refresh(0);
    return session;
  }

  function refreshAll(delay = 0) {
    sessions.forEach((session) => session.refresh(delay));
  }

  // Where to save the setting: where it is set now, so a workspace value
  // does not keep overriding the change.
  async function setEnabled(value) {
    const config = vscode.workspace.getConfiguration("richdown");
    const inspected = config.inspect?.("annotations.enabled");
    const target =
      inspected?.workspaceValue !== undefined
        ? vscode.ConfigurationTarget.Workspace
        : vscode.ConfigurationTarget.Global;
    await config.update("annotations.enabled", value, target);
  }

  function register(context) {
    context.subscriptions.push(
      vscode.commands.registerCommand("richdown.toggleAnnotations", () => setEnabled(!isEnabled())),
      vscode.commands.registerCommand("richdown.showAnnotations", () => setEnabled(true)),
      vscode.commands.registerCommand("richdown.hideAnnotations", () => setEnabled(false)),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration("richdown.annotations")) {
          refreshAll();
        }
      }),
      vscode.window.onDidChangeWindowState((state) => {
        if (state?.focused) {
          refreshAll();
        }
      }),
      ...(vscode.workspace.onDidGrantWorkspaceTrust
        ? [vscode.workspace.onDidGrantWorkspaceTrust(() => refreshAll())]
        : []),
      {
        dispose() {
          for (const entry of watchers.values()) {
            entry.subscriptions.forEach((subscription) => subscription?.dispose?.());
            entry.watcher.dispose();
          }
          watchers.clear();
        },
      },
    );
  }

  return { attach, isEnabled, refreshAll, register, setEnabled };
}

module.exports = {
  ANNOTATIONS_GLOB,
  createAnnotationsController,
};
