const vscode = require('vscode');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { execFile } = require('child_process');
const {
  containsMathSyntax,
  containsMermaidBlocks,
  createExportImageMap,
  createHtmlExport,
  writePdfExport
} = require('./src/export/markdownExport');
const { CRLF, LF, normalizeToLf } = require('./src/host/lineEndings');
const { hasPendingChatEdits, isChatEditingOriginalUri } = require('./src/host/chatEditing');
const { createMarkdownEditorRouter, createTabKey } = require('./src/host/markdownEditorRouter');
const { createSelectionRevealTarget, parseLinkFragment } = require('./src/host/revealTarget');
const { createMarkdownQuality } = require('./src/host/markdownQuality');
const { createWebviewDocumentSync } = require('./src/host/webviewDocumentSync');
const { getMinimalTextEdit } = require('./src/host/minimalTextEdit');
const { createGitHeadTextCache } = require('./src/host/gitHeadTextCache');
const {
  createCommitComparison,
  createGitCommitDiffSource,
  formatRelativeTime,
  loadMarkdownFileDiff
} = require('./src/host/gitCommitDiff');
const { createCommitDiffTree } = require('./src/host/commitDiffTree');
const { createWikilinkFileIndex } = require('./src/host/wikilinkFileIndex');
const {
  resolveWikilinkTarget,
  splitWikilinkHref,
  wikilinkCompletionItems
} = require('./src/host/wikilinks');
const { scanMarkdown } = require('./src/host/markdownStructure');
const { createTagIndex, tagSearchQuery } = require('./src/host/tagIndex');
const { extractEmbedSection, rebaseRelativeLinks } = require('./src/host/embedSections');
const {
  attachmentFileName,
  attachmentFolder,
  attachmentLinkPath,
  decodeAttachment,
  uniqueAttachmentName
} = require('./src/host/attachments');
const { createAiReviewController } = require('./src/host/aiReviewController');
const { createAnnotationsController } = require('./src/host/annotationsController');

const richEditorViewType = 'richdown.richEditor';
const legacyMarkdownEditorAssociationPatterns = ['*.md', '*.markdown'];
// VS Code matches editor-association globs that contain a path separator against
// `${resource.scheme}:${resource.path}`, so a scheme-qualified pattern only applies
// to that scheme. Local files use `file:`; WSL, SSH, Dev Containers, and Codespaces
// use `vscode-remote:`; web/virtual workspaces use `vscode-vfs:`. Covering the remote
// schemes keeps "open by default" working when connected to WSL and other remotes,
// while still excluding Source Control diff resources (which use the `git:` scheme).
const markdownFileEditorAssociationSchemes = ['file', 'vscode-remote', 'vscode-vfs'];
const markdownFileEditorAssociationExtensions = ['md', 'markdown'];
const markdownFileEditorAssociationPatterns = markdownFileEditorAssociationSchemes.flatMap(
  scheme => markdownFileEditorAssociationExtensions.map(extension => `${scheme}:/**/*.${extension}`)
);
const markdownDiffEditorAssociationPatterns = ['*.md', '*.markdown'];
const richThemeValues = ['default', 'midnight', 'graphite', 'forest', 'ivory', 'paper', 'solar'];
const mermaidPreviewSizeValues = ['source', 'readable', 'large'];
const previewWidthValues = ['default', 'wide'];
// Rich editor settings added after the first ones, by the message the editor's
// settings menu sends: the `richdown.*` setting it saves and the values it
// accepts. getRichEditorSettings() reads the same keys.
const richEditorSettingMessages = {
  setMathPreview: { editorKey: 'mathPreview', configKey: 'mathPreview', defaultValue: true, accepts: isBoolean },
  setShowWhitespace: { editorKey: 'showWhitespace', configKey: 'showWhitespace', defaultValue: false, accepts: isBoolean },
  setAiReviewMarks: { editorKey: 'aiReviewMarks', configKey: 'aiReview.enabled', defaultValue: true, accepts: isBoolean },
  setAnnotationsVisible: {
    editorKey: 'annotationsVisible',
    configKey: 'annotations.enabled',
    defaultValue: true,
    accepts: isBoolean
  },
  setAttachmentLinkFormat: {
    editorKey: 'attachmentLinkFormat',
    configKey: 'attachments.linkFormat',
    defaultValue: 'markdown',
    accepts: value => value === 'markdown' || value === 'wikilink'
  }
};

function isBoolean(value) {
  return typeof value === 'boolean';
}

// Richdown editors by document uri, so the host can reach a webview that is
// already open when another editor or a link targets its document.
const richEditorSessions = new Map();
// uri -> { target, time }: positions to reveal once the Richdown webview for
// that document is ready.
const pendingReveals = new Map();
const pendingRevealLifetimeMs = 10000;
// Uris reopened in the text editor to review Copilot's pending edits; they
// return to Richdown once every edit is kept or undone.
const chatEditReviewUris = new Set();
let chatEditRefreshTimer;
// Hands new Markdown text editors over to Richdown with their position (see
// src/host/markdownEditorRouter.js).
const markdownEditorRouter = createMarkdownEditorRouter();
let markdownEditorRoutingTimer;
// Claude Code opens a file with showTextDocument and only then sets the
// selection, so a text editor that arrives without one waits this long.
const lateSelectionWaitMs = 150;
// Formatter and linter (see src/host/markdownQuality.js). Lint results also go
// to the Richdown editor showing the document.
const markdownQuality = createMarkdownQuality(vscode, {
  onDiagnostics: (uriKey, diagnostics) => {
    const session = richEditorSessions.get(uriKey);
    if (session?.ready) {
      session.postLintDiagnostics(diagnostics);
    }
  },
  resolveMarkdownUri: resource => getMarkdownResourceUri(resource)
});
// Margin marks on lines AI agents wrote that nobody has reviewed yet (see
// src/host/aiReviewController.js).
const aiReviewMarks = createAiReviewController(vscode, {
  runGit: async (cwd, args, options) =>
    runGitCommand((await getGitApi())?.git?.path || 'git', cwd, args, options),
  getGitApi
});
// Red-pen annotations and typed comments from Richdown on the web and the
// iPad, shown over the editor (see src/host/annotationsController.js).
const annotations = createAnnotationsController(vscode, {
  runGit: async (cwd, args, options) =>
    runGitCommand((await getGitApi())?.git?.path || 'git', cwd, args, options)
});

function activate(context) {
  context.subscriptions.push(vscode.commands.registerCommand('richdown.toggle', toggleMarkdownOpenMode));
  context.subscriptions.push(vscode.commands.registerCommand('richdown.openGitDiff', openGitDiff));
  context.subscriptions.push(vscode.commands.registerCommand('richdown.openRichDiff', resource => openRichDiff(context, resource)));
  context.subscriptions.push(vscode.commands.registerCommand('richdown.openCommitDiff', resource => openCommitDiff(context, resource)));
  context.subscriptions.push(vscode.commands.registerCommand('richdown.exportHtml', resource => exportMarkdown(context, resource, 'html')));
  context.subscriptions.push(vscode.commands.registerCommand('richdown.exportPdf', resource => exportMarkdown(context, resource, 'pdf')));
  context.subscriptions.push(vscode.window.registerCustomEditorProvider(
    richEditorViewType,
    new RichdownEditorProvider(context),
    {
      webviewOptions: {
        retainContextWhenHidden: true
      },
      supportsMultipleEditorsPerDocument: false
    }
  ));

  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration(event => {
      if (
        event.affectsConfiguration('richdown.openMarkdownAsRichEditor') ||
        event.affectsConfiguration('richdown.jumpToOpenedPosition')
      ) {
        void syncMarkdownEditorAssociations();
      }
    })
  );
  registerMarkdownEditorRouting(context);
  registerChatEditTracking(context);
  registerWikilinkFileIndex(context);
  registerEmbedWatching(context);
  registerCommitDiffView(context);
  markdownQuality.register(context);
  aiReviewMarks.register(context);
  annotations.register(context);
  void syncMarkdownEditorAssociations();
}

function deactivate() {
  clearTimeout(chatEditRefreshTimer);
  clearTimeout(markdownEditorRoutingTimer);
}

function isJumpToOpenedPositionEnabled(useRichEditor) {
  const config = vscode.workspace.getConfiguration('richdown');
  const richEditorEnabled = typeof useRichEditor === 'boolean'
    ? useRichEditor
    : config.get('openMarkdownAsRichEditor', true);
  return richEditorEnabled && config.get('jumpToOpenedPosition', false);
}

function registerMarkdownEditorRouting(context) {
  // Tabs are tracked even while Richdown is off, so turning it on does not
  // hand over text tabs that were already open.
  markdownEditorRouter.seed(collectMarkdownTextTabs());
  context.subscriptions.push(
    vscode.window.tabGroups.onDidChangeTabs(event => {
      markdownEditorRouter.noteRichTabsClosed(
        event.closed.map(getRichdownTabKey).filter(Boolean)
      );
      void routeActiveMarkdownEditor();
    }),
    vscode.window.onDidChangeActiveTextEditor(() => {
      void routeActiveMarkdownEditor();
    })
  );
}

// Every frame the text editor stays visible shows as flicker, so a new text
// tab is handed over as soon as both its tab and its editor have arrived.
async function routeActiveMarkdownEditor({ settled = false } = {}) {
  clearTimeout(markdownEditorRoutingTimer);
  markdownEditorRoutingTimer = undefined;
  markdownEditorRouter.sync(collectMarkdownTextTabs());

  const editor = vscode.window.activeTextEditor;
  const tab = vscode.window.tabGroups.activeTabGroup?.activeTab;
  if (!editor || !isTextTab(tab) || !isSameUri(tab.input.uri, editor.document.uri)) {
    return;
  }
  const uri = tab.input.uri;
  if (!isRichEditorScheme(uri) || !isMarkdownUri(uri)) {
    return;
  }

  const uriKey = uri.toString();
  // A Richdown tab for this file in the same group may be the one a
  // "Reopen Editor With > Text Editor" is replacing, and its close can be
  // reported just after the new text editor. Decide once tab events settle.
  // Without such a tab the open cannot be a reopen and is handed over now.
  if (
    !settled &&
    tab.group.tabs.some(candidate => isRichdownTab(candidate) && isSameUri(candidate.input.uri, uri))
  ) {
    markdownEditorRoutingTimer = setTimeout(() => {
      void routeActiveMarkdownEditor({ settled: true });
    }, 50);
    return;
  }

  const handOver = markdownEditorRouter.shouldHandOver(
    { key: createTabKey(tab.group.viewColumn, uriKey), uri: uriKey },
    {
      enabled: vscode.workspace.getConfiguration('richdown').get('openMarkdownAsRichEditor', true)
    }
  );
  if (!handOver) {
    return;
  }

  // With the editor association a text editor only appears when an extension
  // asked for one, typically to show a position it may set just after
  // opening. Without the association every plain open arrives here, and those
  // must not wait.
  const target = createSelectionRevealTarget(editor.selection) ??
    (isJumpToOpenedPositionEnabled() ? undefined : await waitForLateSelection(editor));
  const textTab = findTextTab(tab.group.viewColumn, uri);
  if (!textTab) {
    // Closed while waiting for its selection.
    return;
  }
  if (target) {
    queueReveal(uriKey, target);
  }
  try {
    await replaceTextTabWithRichdown(textTab, uri);
  } catch (error) {
    pendingReveals.delete(uriKey);
    console.warn(`[Richdown] Could not open ${uriKey} in Richdown: ${error?.message || error}`);
    return;
  }
  deliverPendingReveal(uriKey);
}

function waitForLateSelection(editor) {
  return new Promise(resolve => {
    const subscription = vscode.window.onDidChangeTextEditorSelection(event => {
      if (event.textEditor !== editor) {
        return;
      }
      const target = createSelectionRevealTarget(event.selections[0]);
      if (target) {
        finish(target);
      }
    });
    const timer = setTimeout(() => finish(undefined), lateSelectionWaitMs);
    function finish(target) {
      clearTimeout(timer);
      subscription.dispose();
      resolve(target);
    }
  });
}

async function replaceTextTabWithRichdown(tab, uri) {
  const group = tab.group;
  const hasRichdownTabInGroup = group.tabs.some(candidate =>
    isRichdownTab(candidate) && isSameUri(candidate.input.uri, uri)
  );
  if (!hasRichdownTabInGroup && group.isActive && tab.isActive) {
    try {
      // Replaces the text tab in place, keeping its position and preview state.
      await vscode.commands.executeCommand('reopenActiveEditorWith', richEditorViewType);
      return;
    } catch (error) {
      // Fall back to opening Richdown and closing the text tab below.
    }
  }

  // Open Richdown first so the document always keeps an editor and closing a
  // dirty text tab does not prompt.
  await vscode.commands.executeCommand('vscode.openWith', uri, richEditorViewType, {
    viewColumn: group.viewColumn,
    preserveFocus: true,
    preview: tab.isPreview
  });
  const textTab = findTextTab(group.viewColumn, uri);
  if (textTab) {
    await vscode.window.tabGroups.close(textTab, true);
  }
}

function findTextTab(viewColumn, uri) {
  return vscode.window.tabGroups.all
    .find(candidate => candidate.viewColumn === viewColumn)
    ?.tabs.find(candidate => isTextTab(candidate) && isSameUri(candidate.input.uri, uri));
}

function collectMarkdownTextTabs() {
  const tabs = [];
  for (const group of vscode.window.tabGroups.all) {
    for (const tab of group.tabs) {
      if (isTextTab(tab) && isRichEditorScheme(tab.input.uri) && isMarkdownUri(tab.input.uri)) {
        const uri = tab.input.uri.toString();
        tabs.push({ key: createTabKey(group.viewColumn, uri), uri });
      }
    }
  }
  return tabs;
}

function getRichdownTabKey(tab) {
  return isRichdownTab(tab)
    ? createTabKey(tab.group.viewColumn, tab.input.uri.toString())
    : undefined;
}

function isRichEditorScheme(uri) {
  return markdownFileEditorAssociationSchemes.includes(uri?.scheme);
}

function registerChatEditTracking(context) {
  context.subscriptions.push(
    vscode.workspace.onDidOpenTextDocument(document => {
      if (isChatEditingOriginalUri(document.uri)) {
        scheduleChatEditRefresh();
      }
    }),
    vscode.workspace.onDidCloseTextDocument(document => {
      if (isChatEditingOriginalUri(document.uri)) {
        scheduleChatEditRefresh();
      }
    }),
    vscode.workspace.onDidChangeTextDocument(event => {
      if (isChatEditingOriginalUri(event.document.uri) || isMarkdownUri(event.document.uri)) {
        scheduleChatEditRefresh();
      }
    })
  );
}

function isTextTab(tab) {
  return Boolean(
    typeof vscode.TabInputText === 'function' &&
    tab?.input instanceof vscode.TabInputText
  );
}

function isRichdownTab(tab) {
  return Boolean(
    typeof vscode.TabInputCustom === 'function' &&
    tab?.input instanceof vscode.TabInputCustom &&
    tab.input.viewType === richEditorViewType
  );
}

function shouldOpenWithRichdown(uri) {
  return isMarkdownUri(uri) &&
    isRichEditorScheme(uri) &&
    vscode.workspace.getConfiguration('richdown').get('openMarkdownAsRichEditor', true);
}

function queueReveal(uriKey, target) {
  pendingReveals.set(uriKey, { target, time: Date.now() });
}

function deliverPendingReveal(uriKey) {
  const session = richEditorSessions.get(uriKey);
  if (!session?.ready) {
    // A new webview takes it in its initial HTML; a reloading one asks with
    // its "ready" message.
    return;
  }
  const target = takePendingReveal(uriKey);
  if (target) {
    session.postMessage({ type: 'reveal', target });
  }
}

function takePendingReveal(uriKey) {
  const pending = pendingReveals.get(uriKey);
  pendingReveals.delete(uriKey);
  return pending && Date.now() - pending.time <= pendingRevealLifetimeMs
    ? pending.target
    : undefined;
}

function scheduleChatEditRefresh() {
  clearTimeout(chatEditRefreshTimer);
  chatEditRefreshTimer = setTimeout(() => {
    chatEditRefreshTimer = undefined;
    for (const session of richEditorSessions.values()) {
      session.refreshChatEdits();
    }
    void returnFinishedReviewsToRichdown();
  }, 100);
}

async function returnFinishedReviewsToRichdown() {
  for (const uriKey of [...chatEditReviewUris]) {
    if (isUriWithPendingChatEdits(uriKey)) {
      continue;
    }
    chatEditReviewUris.delete(uriKey);

    // Only switch the text editor the reader is looking at; a review tab in
    // the background stays as it is.
    const editor = vscode.window.activeTextEditor;
    const tab = vscode.window.tabGroups.activeTabGroup?.activeTab;
    if (
      !editor ||
      editor.document.uri.toString() !== uriKey ||
      !isTextTab(tab) ||
      tab.input.uri.toString() !== uriKey
    ) {
      continue;
    }
    const target = createSelectionRevealTarget(editor.selection);
    if (target) {
      queueReveal(uriKey, target);
    }
    try {
      await vscode.commands.executeCommand('reopenActiveEditorWith', richEditorViewType);
      deliverPendingReveal(uriKey);
    } catch (error) {
      pendingReveals.delete(uriKey);
    }
  }
}

function isUriWithPendingChatEdits(uriKey) {
  const document = vscode.workspace.textDocuments.find(candidate =>
    candidate.uri.toString() === uriKey
  );
  return Boolean(document) && hasPendingChatEdits(vscode.workspace.textDocuments, document);
}

async function runChatEditAction(document, action) {
  if (action === 'review') {
    // Copilot's inline diff and Keep/Undo controls exist only in the text
    // editor. Richdown takes the file back once every edit is kept or undone.
    chatEditReviewUris.add(document.uri.toString());
    await openInTextEditor(document.uri);
    return;
  }

  const command = action === 'keep'
    ? 'chatEditing.acceptFile'
    : action === 'undo'
      ? 'chatEditing.discardFile'
      : undefined;
  if (!command) {
    return;
  }
  try {
    await vscode.commands.executeCommand(command, document.uri);
  } catch (error) {
    // Reported below: the edits are still pending.
  }
  await new Promise(resolve => setTimeout(resolve, 300));
  if (hasPendingChatEdits(vscode.workspace.textDocuments, document)) {
    const review = await vscode.window.showWarningMessage(
      `Richdown could not ${action} the Copilot edits for this file. Review them in the text editor instead.`,
      'Review Changes'
    );
    if (review) {
      await runChatEditAction(document, 'review');
    }
  }
}

async function openInTextEditor(uri) {
  markdownEditorRouter.expectTextTab(uri.toString());
  const activeTab = vscode.window.tabGroups.activeTabGroup?.activeTab;
  if (isRichdownTab(activeTab) && isSameUri(activeTab.input.uri, uri)) {
    try {
      await vscode.commands.executeCommand('reopenActiveEditorWith', 'default');
      return;
    } catch (error) {
      // Fall back to opening the text editor explicitly.
    }
  }
  await vscode.commands.executeCommand('vscode.openWith', uri, 'default');
}

async function toggleMarkdownOpenMode(resource) {
  const config = vscode.workspace.getConfiguration('richdown');
  const useRichEditor = config.get('openMarkdownAsRichEditor', true);
  const nextValue = !useRichEditor;
  await config.update('openMarkdownAsRichEditor', nextValue, vscode.ConfigurationTarget.Global);
  await syncMarkdownEditorAssociations(nextValue);
  await reopenMarkdownResource(resource, nextValue);
  vscode.window.showInformationMessage(
    nextValue
      ? 'Markdown files will open with Richdown by default.'
      : 'Markdown files will open with the standard VS Code text editor by default.'
  );
}

async function openGitDiff(resource) {
  const uri = getMarkdownResourceUri(resource);
  if (!uri) {
    vscode.window.showWarningMessage('Open a Markdown file to view its Git diff.');
    return;
  }
  if (uri.scheme !== 'file') {
    vscode.window.showWarningMessage('Git diff is only available for local Markdown files.');
    return;
  }

  try {
    const headUri = uri.with({
      scheme: 'git',
      path: uri.path,
      query: JSON.stringify({ path: uri.fsPath, ref: 'HEAD' })
    });
    await vscode.commands.executeCommand(
      'vscode.diff',
      headUri,
      uri,
      `${path.basename(uri.fsPath)} (HEAD <-> Working Tree)`,
      { preview: false }
    );
    return;
  } catch (error) {
    // Fall back to the Git extension command for unusual repository states.
  }

  try {
    await vscode.commands.executeCommand('git.openChange', uri);
  } catch (error) {
    vscode.window.showWarningMessage(
      'Git diff is not available for this Markdown file. Make sure it belongs to a Git repository and has changes.'
    );
  }
}

async function openRichDiff(context, resource) {
  const uri = getMarkdownResourceUri(resource);
  if (!uri) {
    vscode.window.showWarningMessage('Open a Markdown file to view its Richdown diff.');
    return;
  }
  if (uri.scheme !== 'file') {
    vscode.window.showWarningMessage('Richdown diff is only available for local Markdown files.');
    return;
  }

  let leftText;
  let leftLabel = 'HEAD';
  const rightLabel = 'Working Tree';
  const headUri = createGitHeadUri(uri);
  try {
    leftText = await readUriText(headUri);
  } catch (error) {
    leftText = '';
    leftLabel = 'HEAD (not available)';
  }

  let rightText;
  try {
    rightText = await readUriText(uri);
  } catch (error) {
    vscode.window.showWarningMessage('Richdown could not read this Markdown file.');
    return;
  }

  createRichDiffPanel(context, uri, {
    leftText,
    rightText,
    leftLabel,
    rightLabel
  });
}

async function exportMarkdown(context, resource, format) {
  const uri = getMarkdownResourceUri(resource);
  const label = format === 'pdf' ? 'PDF' : 'HTML';
  if (!uri) {
    vscode.window.showWarningMessage(`Open a Markdown file to export ${label}.`);
    return;
  }
  if (uri.scheme !== 'file') {
    vscode.window.showWarningMessage(`Richdown ${label} export is only available for local Markdown files.`);
    return;
  }

  const targetUri = await pickExportTargetUri(uri, format);
  if (!targetUri) {
    return;
  }
  if (targetUri.scheme !== 'file') {
    vscode.window.showWarningMessage(`Richdown ${label} export can only write local files.`);
    return;
  }

  try {
    await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: `Exporting ${path.basename(uri.fsPath)} to ${label}...`,
        cancellable: false
      },
      async () => {
        const markdown = await readMarkdownTextForExport(uri);
        const title = getExportTitle(markdown, path.basename(uri.fsPath, path.extname(uri.fsPath)));
        const allowedRoots = getExportAllowedRoots(uri);
        const settings = getExportRichEditorSettings();
        const imageMap = await createExportImageMap({
          markdown,
          sourcePath: uri.fsPath,
          allowedRoots,
          resolveWikilinkPath: name => findWikilinkFile({ uri }, name)
        });
        const includeMermaid = containsMermaidBlocks(markdown);
        const includeKatex = containsMathSyntax(markdown);

        if (format === 'html') {
          const assets = await copyRichdownExportAssets(context, targetUri, { includeMermaid, includeKatex });
          const html = createHtmlExport({
            markdown,
            title,
            settings,
            richEditorScriptHref: assets.richEditorScriptHref,
            mermaidScriptHref: assets.mermaidScriptHref,
            katexScriptHref: assets.katexScriptHref,
            imageMap,
            colorThemeKind: 'light'
          });
          await vscode.workspace.fs.writeFile(targetUri, Buffer.from(html, 'utf8'));
        } else {
          const tempDirectory = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'richdown-export-'));
          try {
            const tempHtmlPath = path.join(tempDirectory, `${sanitizeExportAssetName(title)}.html`);
            const tempHtmlUri = vscode.Uri.file(tempHtmlPath);
            const assets = await copyRichdownExportAssets(context, tempHtmlUri, { includeMermaid, includeKatex });
            const html = createHtmlExport({
              markdown,
              title,
              settings,
              richEditorScriptHref: assets.richEditorScriptHref,
              mermaidScriptHref: assets.mermaidScriptHref,
              katexScriptHref: assets.katexScriptHref,
              imageMap,
              colorThemeKind: 'light'
            });
            await fs.promises.writeFile(tempHtmlPath, html, 'utf8');
            await writePdfExport({
              htmlPath: tempHtmlPath,
              outputPath: targetUri.fsPath
            });
          } finally {
            await fs.promises.rm(tempDirectory, { recursive: true, force: true });
          }
        }
      }
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    vscode.window.showErrorMessage(`Richdown ${label} export failed: ${message}`);
    return;
  }

  const openAction = await vscode.window.showInformationMessage(
    `Exported ${label}: ${path.basename(targetUri.fsPath)}`,
    'Open'
  );
  if (openAction === 'Open') {
    await vscode.commands.executeCommand('vscode.open', targetUri);
  }
}

async function pickExportTargetUri(sourceUri, format) {
  const extension = format === 'pdf' ? 'pdf' : 'html';
  const label = format === 'pdf' ? 'PDF' : 'HTML';
  const baseName = path.basename(sourceUri.fsPath, path.extname(sourceUri.fsPath));
  return vscode.window.showSaveDialog({
    defaultUri: vscode.Uri.file(path.join(path.dirname(sourceUri.fsPath), `${baseName}.${extension}`)),
    filters: {
      [label]: [extension]
    },
    saveLabel: `Export ${label}`
  });
}

async function readMarkdownTextForExport(uri) {
  const openDocument = vscode.workspace.textDocuments.find(document =>
    document.uri.toString() === uri.toString()
  );
  if (openDocument) {
    return openDocument.getText();
  }
  return readUriText(uri);
}

function getExportTitle(markdown, fallback) {
  const heading = String(markdown || "").match(/^\s{0,3}#\s+(.+)$/m);
  return heading ? heading[1].trim() : fallback;
}

function getExportAllowedRoots(uri) {
  const roots = new Set([path.dirname(uri.fsPath)]);
  for (const folder of vscode.workspace.workspaceFolders || []) {
    if (folder?.uri?.fsPath) {
      roots.add(folder.uri.fsPath);
    }
  }
  return [...roots];
}

function getExportRichEditorSettings() {
  return {
    ...getRichEditorSettings(),
    richTheme: 'paper'
  };
}

async function copyRichdownExportAssets(context, targetUri, { includeMermaid, includeKatex = false }) {
  const assetDirectoryName = `${sanitizeExportAssetName(
    path.basename(targetUri.fsPath, path.extname(targetUri.fsPath))
  )}_assets`;
  const assetDirectory = path.join(path.dirname(targetUri.fsPath), assetDirectoryName);
  await fs.promises.mkdir(assetDirectory, { recursive: true });

  await fs.promises.copyFile(
    path.join(context.extensionPath, 'media', 'richEditor.js'),
    path.join(assetDirectory, 'richEditor.js')
  );

  let mermaidScriptHref = '';
  if (includeMermaid) {
    await fs.promises.copyFile(
      path.join(context.extensionPath, 'media', 'mermaid.js'),
      path.join(assetDirectory, 'mermaid.js')
    );
    mermaidScriptHref = `${encodeURIComponent(assetDirectoryName)}/mermaid.js`;
  }

  let katexScriptHref = '';
  if (includeKatex) {
    await fs.promises.copyFile(
      path.join(context.extensionPath, 'media', 'katex.js'),
      path.join(assetDirectory, 'katex.js')
    );
    katexScriptHref = `${encodeURIComponent(assetDirectoryName)}/katex.js`;
  }

  return {
    richEditorScriptHref: `${encodeURIComponent(assetDirectoryName)}/richEditor.js`,
    mermaidScriptHref,
    katexScriptHref
  };
}

function sanitizeExportAssetName(name) {
  return String(name || 'richdown-export')
    // Control characters are illegal in file names on every supported platform.
    // eslint-disable-next-line no-control-regex
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '-')
    .replace(/\s+/g, '-')
    .replace(/^-+|-+$/g, '')
    || 'richdown-export';
}

function createGitHeadUri(uri) {
  return uri.with({
    scheme: 'git',
    path: uri.path,
    query: JSON.stringify({ path: uri.fsPath, ref: 'HEAD' })
  });
}

async function readUriText(uri) {
  const content = await vscode.workspace.fs.readFile(uri);
  return Buffer.from(content).toString('utf8');
}

function createRichDiffPanel(context, documentUri, diffData) {
  const workspaceRoots = vscode.workspace.workspaceFolders
    ? vscode.workspace.workspaceFolders.map(folder => folder.uri)
    : [];
  const panel = vscode.window.createWebviewPanel(
    'richdown.richDiff',
    `${path.basename(documentUri.fsPath)} Rich Diff`,
    vscode.ViewColumn.Active,
    {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [
        context.extensionUri,
        vscode.Uri.file(path.dirname(documentUri.fsPath)),
        ...workspaceRoots
      ]
    }
  );

  const postWorkingTree = async () => {
    try {
      panel.webview.postMessage({
        type: 'updateRight',
        text: await readUriText(documentUri)
      });
    } catch (error) {
      // The panel can keep showing the last successfully loaded text.
    }
  };

  panel.webview.html = getRichDiffHtml(context, panel.webview, {
    ...diffData,
    fileName: path.basename(documentUri.fsPath),
    filePath: documentUri.fsPath
  }, getRichEditorSettings());

  const changeDocumentSubscription = vscode.workspace.onDidChangeTextDocument(event => {
    if (event.document.uri.toString() === documentUri.toString()) {
      void postWorkingTree();
    }
  });
  const changeConfigurationSubscription = watchDiffSettings(panel);

  panel.onDidDispose(() => {
    changeDocumentSubscription.dispose();
    changeConfigurationSubscription.dispose();
  });

  panel.webview.onDidReceiveMessage(event =>
    handleDiffWebviewMessage(panel.webview, documentUri, event)
  );
}

const diffSettingKeys = [
  'richdown.richTheme',
  'richdown.mathPreview',
  'richdown.mermaidPreview',
  'richdown.mermaidColorized',
  'richdown.mermaidPreviewSize',
  'richdown.gherkinPreview',
  'richdown.previewWidth'
];

function watchDiffSettings(panel) {
  return vscode.workspace.onDidChangeConfiguration(event => {
    if (diffSettingKeys.some(key => event.affectsConfiguration(key))) {
      panel.webview.postMessage({
        type: 'settings',
        settings: getRichEditorSettings()
      });
    }
  });
}

// Links, images, and code copies in a diff webview. Relative paths resolve
// against `documentUri`, the working tree location of the file shown.
async function handleDiffWebviewMessage(webview, documentUri, event) {
  if (!event || !documentUri) {
    return;
  }

  if (event.type === 'openLink') {
    await openMarkdownLink({ uri: documentUri }, event.href);
    return;
  }

  if (event.type === 'openWikilink') {
    await openWikilink({ uri: documentUri }, event.href);
    return;
  }

  if (event.type === 'resolveImage') {
    const uri = event.wikilink
      ? await resolveWikilinkImageUri({ uri: documentUri }, webview, event.src)
      : resolveMarkdownImageUri({ uri: documentUri }, webview, event.src);
    webview.postMessage({
      type: 'resolvedImage',
      requestId: event.requestId,
      uri
    });
    return;
  }

  if (event.type === 'copyText') {
    if (typeof event.text === 'string') {
      await vscode.env.clipboard.writeText(event.text);
    }
  }
}

// Commit diff: the Markdown files changed by a commit, or by a commit and the
// ones after it up to HEAD, rendered side by side. Coding agents often commit
// their work during a session, which leaves Source Control with nothing to
// review; this reads the history instead. Git runs locally, like the rest of
// the Git features here.
let commitDiffPanel;
// gitPath + rootPath -> repository, so the view and the panel share one Git
// source (and its cached empty tree) per repository.
const commitDiffRepositories = new Map();

// The Markdown Commits view in Source Control (src/host/commitDiffTree.js),
// and the Timeline entry for a file's Git commits.
function registerCommitDiffView(context) {
  const tree = createCommitDiffTree({
    vscode,
    listRepositories: listCommitDiffRepositories,
    getErrorMessage: getGitErrorMessage,
    formatDate: timeMs => new Date(timeMs).toLocaleString(vscode.env.language)
  });
  const treeView = vscode.window.createTreeView('richdown.markdownCommits', {
    treeDataProvider: tree,
    showCollapseAll: true
  });
  const register = (command, callback) => vscode.commands.registerCommand(command, callback);
  context.subscriptions.push(
    tree,
    treeView,
    register('richdown.commitDiff.refresh', () => tree.refresh()),
    register('richdown.commitDiff.showMore', rootPath => tree.showMore(rootPath)),
    register('richdown.commitDiff.open', node => openCommitDiffNode(context, node)),
    register('richdown.commitDiff.openThroughHead', node => openCommitDiffNode(context, node, { throughHead: true })),
    register('richdown.commitDiff.openWorkingFile', node => openCommitDiffWorkingFile(node?.repository, node?.file)),
    register('richdown.commitDiff.openTimelineItem', (item, uri) => openCommitDiffForTimelineItem(context, item, uri))
  );
  void watchCommitDiffHistory(context, tree);
}

// New commits (an agent committing, a pull, a checkout) move HEAD; the view
// reads that repository's history again.
async function watchCommitDiffHistory(context, tree) {
  const gitApi = await getGitApi();
  if (!gitApi?.onDidOpenRepository) {
    return;
  }
  const watchers = new Map();
  const watch = repository => {
    if (repository.rootUri?.scheme !== 'file' || watchers.has(repository)) {
      return;
    }
    let head = repository.state?.HEAD?.commit;
    const subscription = repository.state?.onDidChange?.(() => {
      const nextHead = repository.state.HEAD?.commit;
      if (nextHead !== head) {
        head = nextHead;
        tree.refresh(repository.rootUri.fsPath);
      }
    });
    if (subscription) {
      watchers.set(repository, subscription);
    }
  };
  gitApi.repositories.forEach(watch);
  context.subscriptions.push(
    gitApi.onDidOpenRepository(repository => {
      watch(repository);
      tree.refresh();
    }),
    gitApi.onDidCloseRepository(repository => {
      watchers.get(repository)?.dispose();
      watchers.delete(repository);
      tree.refresh();
    }),
    { dispose: () => watchers.forEach(subscription => subscription.dispose()) }
  );
}

async function openCommitDiff(context, resource) {
  const repository = await pickCommitDiffRepository(resource);
  if (!repository) {
    return;
  }
  const comparison = await pickCommitComparison(repository);
  if (!comparison) {
    return;
  }
  const content = await loadCommitDiffContent(repository, comparison);
  if (content) {
    showCommitDiffPanel(context, repository, content);
  }
}

// A commit or a file row of the Markdown Commits view.
async function openCommitDiffNode(context, node, { throughHead = false } = {}) {
  if (!node?.repository || !node.commit) {
    return;
  }
  await showCommitDiff(context, node.repository, node.commit, {
    throughHead,
    filePath: node.file?.path,
    // Focus stays in the view, so the next row is a click or a key away.
    preserveFocus: true
  });
}

// A Git commit in the Timeline: the Git extension passes its timeline item
// (whose ref is the commit hash) and the file the Timeline is showing.
async function openCommitDiffForTimelineItem(context, item, uri) {
  const hash = [item?.ref, item?.id].find(value => typeof value === 'string' && /^[0-9a-f]{7,64}$/i.test(value));
  if (!hash || !(uri instanceof vscode.Uri)) {
    vscode.window.showWarningMessage('Richdown could not tell which commit this Timeline entry is.');
    return;
  }
  const repository = findCommitDiffRepository(await listCommitDiffRepositories(), uri);
  if (!repository) {
    vscode.window.showWarningMessage('Richdown could not find a local Git repository for this file.');
    return;
  }
  let commit;
  try {
    commit = await repository.source.readCommit(hash);
  } catch (error) {
    vscode.window.showWarningMessage(`Richdown could not read this commit: ${getGitErrorMessage(error)}`);
    return;
  }
  await showCommitDiff(context, repository, commit, {
    filePath: path.relative(repository.rootPath, uri.fsPath).split(path.sep).join('/')
  });
}

async function showCommitDiff(context, repository, commit, { throughHead = false, filePath, preserveFocus = false } = {}) {
  let comparison;
  try {
    comparison = await createCommitComparison(repository.source, commit, { throughHead });
  } catch (error) {
    vscode.window.showWarningMessage(`Richdown could not compare this commit: ${getGitErrorMessage(error)}`);
    return;
  }
  // The panel already shows this comparison: only the file changes.
  if (
    commitDiffPanel?.repository.rootPath === repository.rootPath &&
    commitDiffPanel.select(comparison.key, filePath)
  ) {
    commitDiffPanel.panel.reveal(undefined, preserveFocus);
    return;
  }
  const content = await loadCommitDiffContent(repository, comparison, filePath);
  if (content) {
    showCommitDiffPanel(context, repository, content, { preserveFocus });
  }
}

function showCommitDiffPanel(context, repository, content, { preserveFocus = false } = {}) {
  if (commitDiffPanel && commitDiffPanel.repository.rootPath !== repository.rootPath) {
    // localResourceRoots are fixed when a panel is created, and images resolve
    // inside the repository, so another repository gets a fresh panel.
    commitDiffPanel.panel.dispose();
    commitDiffPanel = undefined;
  }
  if (!commitDiffPanel) {
    commitDiffPanel = createCommitDiffPanel(context, repository, content, { preserveFocus });
    return;
  }
  commitDiffPanel.show(content);
  commitDiffPanel.panel.reveal(undefined, preserveFocus);
}

async function openCommitDiffWorkingFile(repository, file) {
  if (!repository || !file) {
    return;
  }
  const uri = vscode.Uri.file(path.join(repository.rootPath, ...file.path.split('/')));
  try {
    await vscode.workspace.fs.stat(uri);
  } catch (error) {
    vscode.window.showWarningMessage(`${file.path} is not in the working tree anymore.`);
    return;
  }
  await vscode.commands.executeCommand('vscode.open', uri);
}

async function listCommitDiffRepositories() {
  const gitApi = await getGitApi();
  const gitPath = gitApi?.git?.path || 'git';
  let roots = (gitApi?.repositories || [])
    .map(repository => repository.rootUri)
    .filter(uri => uri?.scheme === 'file');
  if (roots.length === 0) {
    roots = await findWorkspaceGitRoots(gitPath);
  }
  return [...new Set(roots.map(uri => uri.fsPath))]
    .sort((left, right) => left.localeCompare(right))
    .map(rootPath => {
      const key = `${gitPath}\0${rootPath}`;
      if (!commitDiffRepositories.has(key)) {
        commitDiffRepositories.set(key, createCommitDiffRepository(gitPath, rootPath));
      }
      return commitDiffRepositories.get(key);
    });
}

// The innermost repository containing the uri (repositories can be nested).
function findCommitDiffRepository(repositories, uri) {
  if (!uri) {
    return undefined;
  }
  return [...repositories]
    .sort((left, right) => right.rootPath.length - left.rootPath.length)
    .find(repository => isUriInsideRoot(uri, vscode.Uri.file(repository.rootPath)));
}

async function pickCommitDiffRepository(resource) {
  const repositories = await listCommitDiffRepositories();
  if (repositories.length === 0) {
    vscode.window.showWarningMessage('Richdown could not find a local Git repository in this workspace.');
    return undefined;
  }

  // From a repository's Source Control title bar the command receives it.
  const requestedRoot = resource?.rootUri instanceof vscode.Uri ? resource.rootUri : undefined;
  const activeRepository = findCommitDiffRepository(repositories, requestedRoot || getActiveResourceUri());
  if (requestedRoot && activeRepository) {
    return activeRepository;
  }
  if (repositories.length === 1) {
    return repositories[0];
  }
  const items = repositories
    .map(repository => ({
      label: repository.name,
      description: repository === activeRepository ? 'Active file' : repository.description,
      detail: repository.rootPath,
      repository
    }))
    .sort((left, right) =>
      Number(right.repository === activeRepository) - Number(left.repository === activeRepository));
  const picked = await vscode.window.showQuickPick(items, {
    title: 'Markdown Commit Diff',
    placeHolder: 'Select a Git repository'
  });
  return picked?.repository;
}

function getActiveResourceUri() {
  const input = vscode.window.tabGroups?.activeTabGroup?.activeTab?.input;
  return vscode.window.activeTextEditor?.document.uri || input?.uri || input?.modified;
}

async function findWorkspaceGitRoots(gitPath) {
  const folders = (vscode.workspace.workspaceFolders || [])
    .filter(folder => folder.uri.scheme === 'file');
  const roots = await Promise.all(folders.map(folder =>
    runGitCommand(gitPath, folder.uri.fsPath, ['rev-parse', '--show-toplevel'])
      .then(output => output.trim())
      .catch(() => '')
  ));
  return [...new Set(roots.filter(Boolean))].map(root => vscode.Uri.file(root));
}

function createCommitDiffRepository(gitPath, rootPath) {
  // A repository nested in a workspace folder shows where it sits in it.
  const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(rootPath));
  const relativePath = folder ? path.relative(folder.uri.fsPath, rootPath) : '';
  return {
    rootPath,
    name: path.basename(rootPath),
    description: relativePath && !relativePath.startsWith('..') ? relativePath.split(path.sep).join('/') : '',
    source: createGitCommitDiffSource({
      runGit: (args, options) => runGitCommand(gitPath, rootPath, args, options)
    })
  };
}

function runGitCommand(gitPath, cwd, args, { input = '' } = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(gitPath, args, {
      cwd,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      windowsHide: true,
      // Reading history must not take the index lock from a running commit.
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' }
    }, (error, stdout, stderr) => {
      if (error) {
        error.stderr = stderr;
        reject(error);
        return;
      }
      resolve(stdout);
    });
    // Git may exit before reading its input (or need none); a write to the
    // closed pipe must not become an unhandled error in the extension host.
    child.stdin?.on('error', () => {});
    child.stdin?.end(input);
  });
}

function getGitErrorMessage(error) {
  if (error?.code === 'ENOENT') {
    return 'Git was not found. Install Git or set git.path.';
  }
  const stderr = typeof error?.stderr === 'string' ? error.stderr.trim().split('\n')[0] : '';
  return stderr || error?.message || 'Unknown error';
}

async function pickCommitComparison(repository) {
  let commits;
  let headHash;
  try {
    [commits, headHash] = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Window, title: 'Richdown: Reading Git history' },
      () => Promise.all([
        repository.source.listCommits(),
        repository.source.resolveCommit('HEAD').catch(() => '')
      ])
    );
  } catch (error) {
    vscode.window.showWarningMessage(`Richdown could not read the Git history: ${getGitErrorMessage(error)}`);
    return undefined;
  }
  if (commits.length === 0) {
    vscode.window.showInformationMessage(`No commits that changed Markdown files were found in ${repository.name}.`);
    return undefined;
  }

  const picked = await new Promise(resolve => {
    const quickPick = vscode.window.createQuickPick();
    const throughHeadButton = {
      iconPath: new vscode.ThemeIcon('git-compare'),
      tooltip: 'Compare this commit and every later commit up to HEAD'
    };
    quickPick.title = `Markdown Commit Diff: ${repository.name}`;
    quickPick.placeholder = 'Select a commit to review its Markdown changes (the compare button also includes later commits up to HEAD)';
    quickPick.matchOnDescription = true;
    quickPick.matchOnDetail = true;
    quickPick.items = commits.map(commit => ({
      label: commit.subject || '(no subject)',
      description: [commit.shortHash, commit.author, formatRelativeTime(commit.authorTime)]
        .filter(Boolean)
        .join(' · '),
      detail: commit.isMerge
        ? 'Merge commit, compared with its first parent'
        : `${commit.markdownFileCount} Markdown file${commit.markdownFileCount === 1 ? '' : 's'}`,
      buttons: commit.hash === headHash ? [] : [throughHeadButton],
      commit
    }));

    let settled = false;
    const finish = value => {
      if (settled) {
        return;
      }
      settled = true;
      resolve(value);
      quickPick.hide();
    };
    quickPick.onDidAccept(() => {
      const item = quickPick.selectedItems[0];
      if (item) {
        finish({ commit: item.commit, throughHead: false });
      }
    });
    quickPick.onDidTriggerItemButton(event => {
      finish({ commit: event.item.commit, throughHead: true });
    });
    quickPick.onDidHide(() => {
      finish(undefined);
      quickPick.dispose();
    });
    quickPick.show();
  });
  if (!picked) {
    return undefined;
  }

  try {
    return await createCommitComparison(repository.source, picked.commit, {
      throughHead: picked.throughHead
    });
  } catch (error) {
    vscode.window.showWarningMessage(`Richdown could not compare this commit: ${getGitErrorMessage(error)}`);
    return undefined;
  }
}

// The file list and the selected file's diff (the given path, or the first
// file), so the panel opens with content.
async function loadCommitDiffContent(repository, comparison, filePath) {
  let changes;
  try {
    changes = await repository.source.listMarkdownChanges(comparison.base, comparison.target);
  } catch (error) {
    vscode.window.showWarningMessage(`Richdown could not list the changed Markdown files: ${getGitErrorMessage(error)}`);
    return undefined;
  }
  const files = changes.map((file, index) => ({ ...file, id: String(index) }));
  const selectedFile = files.find(file => file.path === filePath) || files[0];
  let selectedDiff = null;
  let selectedError = '';
  if (selectedFile) {
    try {
      selectedDiff = await loadMarkdownFileDiff(repository.source, comparison, selectedFile);
    } catch (error) {
      selectedError = getGitErrorMessage(error);
    }
  }
  return { comparison, files, selectedFile, selectedDiff, selectedError };
}

function createCommitDiffView(repository, comparison, files) {
  const { commit } = comparison;
  const date = commit.authorTime
    ? new Date(commit.authorTime).toLocaleString(vscode.env.language)
    : '';
  let note = '';
  if (comparison.headHash) {
    const later = Math.max(0, comparison.commitCount - 1);
    const head = comparison.headHash.slice(0, commit.shortHash.length || 7);
    note = `Includes ${later} later commit${later === 1 ? '' : 's'} up to HEAD (${head})`;
  } else if (commit.isMerge) {
    note = 'Merge commit, compared with its first parent';
  }
  return {
    key: comparison.key,
    title: commit.subject || '(no subject)',
    meta: [commit.shortHash, commit.author, date, repository.name],
    note,
    files: files.map(({ id, path: filePath, oldPath, status, additions, deletions }) => ({
      id,
      path: filePath,
      oldPath,
      status,
      additions,
      deletions
    }))
  };
}

function getCommitDiffTitle(comparison) {
  return comparison.headHash
    ? `${comparison.commit.shortHash}…HEAD Commit Diff`
    : `${comparison.commit.shortHash} Commit Diff`;
}

function createCommitDiffPanel(context, repository, initialContent, { preserveFocus = false } = {}) {
  const workspaceRoots = vscode.workspace.workspaceFolders
    ? vscode.workspace.workspaceFolders.map(folder => folder.uri)
    : [];
  const panel = vscode.window.createWebviewPanel(
    'richdown.commitDiff',
    getCommitDiffTitle(initialContent.comparison),
    { viewColumn: vscode.ViewColumn.Active, preserveFocus },
    {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: [
        context.extensionUri,
        vscode.Uri.file(repository.rootPath),
        ...workspaceRoots
      ]
    }
  );

  let content = initialContent;
  let selectedFile;
  let disposed = false;
  // File loads and the commit picker finish asynchronously, possibly after
  // the panel was closed.
  const post = message => {
    if (!disposed) {
      panel.webview.postMessage(message);
    }
  };
  // comparison key + file id -> Promise of the file's diff data.
  const fileDiffs = new Map();

  const getFile = fileId => content.files.find(file => file.id === String(fileId));
  const getFileUri = file => vscode.Uri.file(path.join(repository.rootPath, ...file.path.split('/')));
  const loadFileDiff = file => {
    const cacheKey = `${content.comparison.key}\0${file.id}`;
    if (!fileDiffs.has(cacheKey)) {
      const diff = loadMarkdownFileDiff(repository.source, content.comparison, file);
      diff.catch(() => fileDiffs.delete(cacheKey));
      fileDiffs.set(cacheKey, diff);
    }
    return fileDiffs.get(cacheKey);
  };
  // `select` makes the webview select the file itself (for a file picked
  // in the Markdown Commits view rather than in the panel's own list).
  const postFile = async (file, { select = false } = {}) => {
    const key = content.comparison.key;
    try {
      const diff = await loadFileDiff(file);
      post({ type: 'showFile', key, fileId: file.id, file: diff, select });
    } catch (error) {
      post({ type: 'fileError', key, fileId: file.id, message: getGitErrorMessage(error), select });
    }
  };
  const remember = () => {
    fileDiffs.clear();
    selectedFile = content.selectedFile;
    if (selectedFile && content.selectedDiff) {
      fileDiffs.set(`${content.comparison.key}\0${selectedFile.id}`, Promise.resolve(content.selectedDiff));
    }
  };
  const getInitialData = () => ({
    commitView: createCommitDiffView(repository, content.comparison, content.files),
    selectedFileId: selectedFile?.id ?? null,
    file: content.selectedDiff,
    fileError: content.selectedError
  });

  remember();
  panel.webview.html = getRichDiffHtml(context, panel.webview, getInitialData(), getRichEditorSettings());

  const changeConfigurationSubscription = watchDiffSettings(panel);
  panel.onDidDispose(() => {
    disposed = true;
    changeConfigurationSubscription.dispose();
    fileDiffs.clear();
    if (commitDiffPanel?.panel === panel) {
      commitDiffPanel = undefined;
    }
  });

  const show = nextContent => {
    if (disposed) {
      return;
    }
    content = nextContent;
    remember();
    panel.title = getCommitDiffTitle(content.comparison);
    post({ type: 'showCommit', ...getInitialData() });
  };

  // Selects a file when the panel already shows this comparison (a path the
  // comparison did not change keeps the current file); false otherwise.
  const select = (comparisonKey, filePath) => {
    if (disposed || comparisonKey !== content.comparison.key) {
      return false;
    }
    const file = content.files.find(item => item.path === filePath);
    if (file && file !== selectedFile) {
      selectedFile = file;
      void postFile(file, { select: true });
    }
    return true;
  };

  panel.webview.onDidReceiveMessage(async event => {
    if (!event) {
      return;
    }

    if (event.type === 'selectFile') {
      const file = getFile(event.fileId);
      if (file && event.key === content.comparison.key) {
        selectedFile = file;
        await postFile(file);
      }
      return;
    }

    if (event.type === 'pickCommit') {
      const comparison = await pickCommitComparison(repository);
      const nextContent = comparison && await loadCommitDiffContent(repository, comparison);
      if (nextContent) {
        show(nextContent);
      }
      return;
    }

    if (event.type === 'openFile') {
      await openCommitDiffWorkingFile(repository, getFile(event.fileId));
      return;
    }

    await handleDiffWebviewMessage(
      panel.webview,
      selectedFile ? getFileUri(selectedFile) : undefined,
      event
    );
  });

  return { panel, repository, select, show };
}

async function syncMarkdownEditorAssociations(value) {
  const useRichEditor = typeof value === 'boolean'
    ? value
    : vscode.workspace
      .getConfiguration('richdown')
      .get('openMarkdownAsRichEditor', true);
  const workbenchConfig = vscode.workspace.getConfiguration('workbench');
  // An editor association makes VS Code skip the text editor, and with it the
  // position jumpToOpenedPosition reads, so that mode routes opens itself.
  await updateEditorAssociations(
    workbenchConfig,
    useRichEditor && !isJumpToOpenedPositionEnabled(useRichEditor)
  );
  await updateDiffEditorAssociations(workbenchConfig);
}

async function updateEditorAssociations(workbenchConfig, useRichEditor) {
  const nextAssociations = getConfigurationObject(workbenchConfig, 'editorAssociations');
  let changed = false;

  for (const pattern of legacyMarkdownEditorAssociationPatterns) {
    if (nextAssociations[pattern] === richEditorViewType || nextAssociations[pattern] === 'default') {
      delete nextAssociations[pattern];
      changed = true;
    }
  }

  for (const pattern of markdownFileEditorAssociationPatterns) {
    if (useRichEditor) {
      if (nextAssociations[pattern] !== richEditorViewType) {
        nextAssociations[pattern] = richEditorViewType;
        changed = true;
      }
    } else if (nextAssociations[pattern] === richEditorViewType) {
      delete nextAssociations[pattern];
      changed = true;
    }
  }

  if (changed) {
    await workbenchConfig.update('editorAssociations', nextAssociations, vscode.ConfigurationTarget.Global);
  }
}

async function updateDiffEditorAssociations(workbenchConfig) {
  const nextAssociations = getConfigurationObject(workbenchConfig, 'diffEditorAssociations');
  let changed = false;

  for (const pattern of markdownDiffEditorAssociationPatterns) {
    if (nextAssociations[pattern] !== 'default') {
      nextAssociations[pattern] = 'default';
      changed = true;
    }
  }

  if (changed) {
    await workbenchConfig.update('diffEditorAssociations', nextAssociations, vscode.ConfigurationTarget.Global);
  }
}

function getConfigurationObject(config, key) {
  const value = config.get(key, {});
  return value && typeof value === 'object' && !Array.isArray(value)
    ? { ...value }
    : {};
}

async function reopenMarkdownResource(resource, useRichEditor) {
  if (isActiveDiffTab()) {
    return;
  }

  const uri = getMarkdownResourceUri(resource);
  if (!uri) {
    return;
  }

  const activeTabInput = vscode.window.tabGroups?.activeTabGroup?.activeTab?.input;
  if (isSameUri(getTabInputUri(activeTabInput), uri)) {
    try {
      await vscode.commands.executeCommand(
        'reopenActiveEditorWith',
        useRichEditor ? richEditorViewType : 'default'
      );
      return;
    } catch (error) {
      // Fall back to opening explicitly if this VS Code build does not expose the internal reopen command.
    }
  }

  await vscode.commands.executeCommand(
    'vscode.openWith',
    uri,
    useRichEditor ? richEditorViewType : 'default',
    { viewColumn: vscode.ViewColumn.Active, preview: false }
  );
}

function getMarkdownResourceUri(resource) {
  if (isMarkdownUri(resource)) {
    return resource;
  }

  if (isMarkdownUri(resource?.resourceUri)) {
    return resource.resourceUri;
  }

  if (isMarkdownUri(resource?.uri)) {
    return resource.uri;
  }

  if (Array.isArray(resource) && resource.length > 0) {
    return getMarkdownResourceUri(resource[0]);
  }

  const activeEditorUri = vscode.window.activeTextEditor?.document?.uri;
  if (isMarkdownUri(activeEditorUri)) {
    return activeEditorUri;
  }

  const activeTabInput = vscode.window.tabGroups?.activeTabGroup?.activeTab?.input;
  if (isMarkdownUri(activeTabInput?.uri)) {
    return activeTabInput.uri;
  }

  return undefined;
}

function isMarkdownUri(uri) {
  if (!uri || typeof uri.fsPath !== 'string') {
    return false;
  }
  const extension = path.extname(uri.fsPath).toLowerCase();
  return extension === '.md' || extension === '.markdown';
}

function getTabInputUri(input) {
  if (isMarkdownUri(input?.uri)) {
    return input.uri;
  }
  return undefined;
}

function isSameUri(a, b) {
  return Boolean(a && b && a.toString() === b.toString());
}

function isActiveDiffTab() {
  const input = vscode.window.tabGroups?.activeTabGroup?.activeTab?.input;
  if (!input) {
    return false;
  }
  if (typeof vscode.TabInputTextDiff === 'function' && input instanceof vscode.TabInputTextDiff) {
    return true;
  }
  return Boolean(input && typeof input === 'object' && 'original' in input && 'modified' in input);
}

function isPathWithinAllowedScope(absolutePath, documentUri) {
  if (typeof absolutePath !== 'string' || absolutePath.length === 0) {
    return false;
  }
  const normalized = path.normalize(absolutePath);
  for (const segment of normalized.split(path.sep)) {
    if (segment.length > 0 && segment !== '.' && segment !== '..' && segment.startsWith('.')) {
      return false;
    }
  }
  const allowedRoots = [];
  const workspaceFolders = vscode.workspace.workspaceFolders || [];
  for (const folder of workspaceFolders) {
    if (folder?.uri?.fsPath) {
      allowedRoots.push(path.normalize(folder.uri.fsPath));
    }
  }
  if (documentUri && typeof documentUri.fsPath === 'string') {
    allowedRoots.push(path.normalize(path.dirname(documentUri.fsPath)));
  }
  if (allowedRoots.length === 0) {
    return true;
  }
  return allowedRoots.some(root =>
    normalized === root || normalized.startsWith(root + path.sep)
  );
}

class RichdownEditorProvider {
  constructor(context) {
    this.context = context;
  }

  resolveCustomTextEditor(document, webviewPanel) {
    const workspaceRoots = vscode.workspace.workspaceFolders
      ? vscode.workspace.workspaceFolders.map(folder => folder.uri)
      : [];
    webviewPanel.webview.options = {
      enableScripts: true,
      localResourceRoots: [
        this.context.extensionUri,
        vscode.Uri.file(path.dirname(document.uri.fsPath)),
        ...workspaceRoots
      ]
    };

    let externalFileUpdateTimer;
    let externalFileUpdateSequence = 0;
    let hasDeferredExternalUpdate = false;

    const documentSync = createWebviewDocumentSync({
      getText: () => document.getText(),
      getLineEnding: () => getDocumentLineEnding(document),
      replaceText: nextText => {
        // Only the changed span: a full-document replacement per keystroke
        // piles whole copies of the text onto the window's undo stack.
        const change = getMinimalTextEdit(document.getText(), nextText);
        const edit = new vscode.WorkspaceEdit();
        edit.replace(
          document.uri,
          new vscode.Range(document.positionAt(change.from), document.positionAt(change.to)),
          change.insert
        );
        return vscode.workspace.applyEdit(edit);
      },
      postMessage: message => webviewPanel.webview.postMessage(message)
    });
    const updateTheme = () => {
      webviewPanel.webview.postMessage({
        type: 'theme',
        theme: getRichEditorTheme()
      });
    };
    const updateSettings = () => {
      webviewPanel.webview.postMessage({
        type: 'settings',
        settings: getRichEditorSettings()
      });
    };
    let gitDiffUpdateTimer;
    let gitDiffUpdateSequence = 0;
    const postGitDiff = async text => {
      const sequence = ++gitDiffUpdateSequence;
      try {
        const changes = await getGitDiffLineChanges(document, text ?? document.getText());
        if (sequence !== gitDiffUpdateSequence) {
          return;
        }
        webviewPanel.webview.postMessage({
          type: 'gitDiff',
          changes
        });
      } catch (error) {
        if (sequence === gitDiffUpdateSequence) {
          webviewPanel.webview.postMessage({
            type: 'gitDiff',
            changes: []
          });
        }
      }
    };
    const scheduleGitDiffUpdate = (text, delay = 120) => {
      if (gitDiffUpdateTimer) {
        clearTimeout(gitDiffUpdateTimer);
      }
      gitDiffUpdateTimer = setTimeout(() => {
        gitDiffUpdateTimer = undefined;
        void postGitDiff(text);
      }, delay);
    };

    const refreshWebviewFromDisk = async () => {
      const sequence = ++externalFileUpdateSequence;
      try {
        const diskText = await readUriText(document.uri);
        if (sequence !== externalFileUpdateSequence || diskText === document.getText()) {
          hasDeferredExternalUpdate = false;
          return;
        }

        // VS Code normally reloads clean TextDocuments after an external write,
        // which is then handled by onDidChangeTextDocument below. Some tools use
        // atomic file replacement, however, and that notification can arrive late
        // or be missed by a custom editor. Update the webview directly as a
        // fallback. Never replace unsaved Richdown edits with the disk copy.
        if (document.isDirty) {
          hasDeferredExternalUpdate = true;
          return;
        }

        hasDeferredExternalUpdate = false;
        documentSync.postUpdate(diskText);
        scheduleGitDiffUpdate(diskText, 0);
      } catch (error) {
        // The file may be between rename and create during an atomic write. The
        // create event (or the next focus change) will retry the read.
      }
    };
    const scheduleExternalFileRefresh = (delay = 80) => {
      if (externalFileUpdateTimer) {
        clearTimeout(externalFileUpdateTimer);
      }
      externalFileUpdateTimer = setTimeout(() => {
        externalFileUpdateTimer = undefined;
        void refreshWebviewFromDisk();
      }, delay);
    };

    const externalFileWatcher = document.uri.scheme === 'file'
      ? vscode.workspace.createFileSystemWatcher(
          new vscode.RelativePattern(path.dirname(document.uri.fsPath), '*'),
          false,
          false,
          true
        )
      : undefined;
    const handleWatchedFileChange = uri => {
      if (isSameUri(uri, document.uri)) {
        scheduleExternalFileRefresh();
      }
    };
    externalFileWatcher?.onDidChange(handleWatchedFileChange);
    externalFileWatcher?.onDidCreate(handleWatchedFileChange);

    let lastChatEditsPending;
    let embedsChangedTimer;
    const session = {
      ready: false,
      // Files this editor shows in note embeds; when one changes the editor
      // reads its embeds again.
      embeddedPaths: new Set(),
      notifyEmbedChange: filePath => {
        if (!session.embeddedPaths.has(filePath)) {
          return;
        }
        clearTimeout(embedsChangedTimer);
        embedsChangedTimer = setTimeout(() => {
          session.embeddedPaths.clear();
          webviewPanel.webview.postMessage({ type: 'embedsChanged' });
        }, 400);
      },
      postMessage: message => webviewPanel.webview.postMessage(message),
      postLintDiagnostics: diagnostics => documentSync.postLintDiagnostics(diagnostics),
      refreshChatEdits: () => {
        const pending = hasPendingChatEdits(vscode.workspace.textDocuments, document);
        if (pending === lastChatEditsPending) {
          return;
        }
        lastChatEditsPending = pending;
        webviewPanel.webview.postMessage({ type: 'chatEdits', pending });
      }
    };
    const documentKey = document.uri.toString();
    richEditorSessions.set(documentKey, session);
    const aiReview = aiReviewMarks.attach(document, message => webviewPanel.webview.postMessage(message));
    webviewPanel.onDidDispose(() => aiReview.dispose());
    const annotationOverlay = annotations.attach(
      document,
      message => webviewPanel.webview.postMessage(message),
      { onDidChangeViewState: listener => webviewPanel.onDidChangeViewState(listener) }
    );
    webviewPanel.onDidDispose(() => annotationOverlay.dispose());

    webviewPanel.webview.html = getRichEditorHtml(
      this.context,
      webviewPanel.webview,
      normalizeToLf(document.getText()),
      getRichEditorSettings(),
      // Revealed before the first paint, so the editor does not draw the top
      // of the document and then jump.
      takePendingReveal(documentKey),
      // Pasted and dropped images are saved next to a document that has a
      // folder (see saveRichEditorAttachment); notes are embedded by name.
      { saveAttachment: !document.isUntitled, readEmbed: true, annotations: true }
    );
    scheduleGitDiffUpdate(document.getText(), 0);

    const changeDocumentSubscription = vscode.workspace.onDidChangeTextDocument(event => {
      if (event.document.uri.toString() === document.uri.toString()) {
        // Dirty-state flips arrive here without content changes; see
        // src/host/webviewDocumentSync.js for why they must not be echoed.
        if (documentSync.handleDocumentChange(event.contentChanges) === 'none') {
          return;
        }
        hasDeferredExternalUpdate = false;
        scheduleGitDiffUpdate(document.getText());
      }
    });
    const changeConfigurationSubscription = vscode.workspace.onDidChangeConfiguration(event => {
      if (event.affectsConfiguration('richdown.richTheme')) {
        updateTheme();
      }
      if (
        event.affectsConfiguration('richdown.richTablePreview') ||
        event.affectsConfiguration('richdown.mermaidPreview') ||
        event.affectsConfiguration('richdown.mermaidColorized') ||
        event.affectsConfiguration('richdown.mermaidPreviewSize') ||
        event.affectsConfiguration('richdown.gherkinPreview') ||
        event.affectsConfiguration('richdown.previewWidth') ||
        Object.values(richEditorSettingMessages).some(setting =>
          event.affectsConfiguration(`richdown.${setting.configKey}`)
        )
      ) {
        updateSettings();
      }
    });
    const saveDocumentSubscription = vscode.workspace.onDidSaveTextDocument(savedDocument => {
      if (
        hasDeferredExternalUpdate &&
        savedDocument.uri.toString() === document.uri.toString()
      ) {
        scheduleExternalFileRefresh(0);
      }
    });
    const windowStateSubscription = vscode.window.onDidChangeWindowState(state => {
      if (state.focused) {
        scheduleExternalFileRefresh(0);
      }
    });
    const viewStateSubscription = webviewPanel.onDidChangeViewState(event => {
      if (event.webviewPanel.visible) {
        scheduleExternalFileRefresh(0);
      }
    });

    webviewPanel.onDidDispose(() => {
      if (richEditorSessions.get(documentKey) === session) {
        richEditorSessions.delete(documentKey);
        gitHeadTexts.forget(document.uri);
      }
      if (gitDiffUpdateTimer) {
        clearTimeout(gitDiffUpdateTimer);
      }
      clearTimeout(embedsChangedTimer);
      if (externalFileUpdateTimer) {
        clearTimeout(externalFileUpdateTimer);
      }
      gitDiffUpdateSequence += 1;
      externalFileUpdateSequence += 1;
      externalFileWatcher?.dispose();
      changeDocumentSubscription.dispose();
      changeConfigurationSubscription.dispose();
      saveDocumentSubscription.dispose();
      windowStateSubscription.dispose();
      viewStateSubscription.dispose();
    });

    webviewPanel.webview.onDidReceiveMessage(async event => {
      annotationOverlay.handleMessage(event);
      if (aiReview.handleMessage(event)) {
        return;
      }

      if (event.type === 'ready') {
        session.ready = true;
        // A reloaded webview starts without the banner state and counts its
        // edit versions from zero again.
        lastChatEditsPending = undefined;
        documentSync.reset();
        session.refreshChatEdits();
        session.postLintDiagnostics(markdownQuality.getWebviewDiagnostics(documentKey));
        deliverPendingReveal(documentKey);
        scheduleGitDiffUpdate(document.getText(), 0);
        scheduleExternalFileRefresh(0);
        return;
      }

      if (event.type === 'chatEditAction') {
        await runChatEditAction(document, event.action);
        return;
      }

      if (event.type === 'edit') {
        void documentSync.receiveEdit(event.text, event.version);
        return;
      }

      if (event.type === 'formatDocument') {
        await vscode.commands.executeCommand('richdown.formatDocument', document.uri);
        return;
      }

      if (event.type === 'openLink') {
        await openMarkdownLink(document, event.href, { fromRichEditor: true });
        return;
      }

      if (event.type === 'resolveImage') {
        const uri = event.wikilink
          ? await resolveWikilinkImageUri(document, webviewPanel.webview, event.src)
          : resolveMarkdownImageUri(document, webviewPanel.webview, event.src);
        webviewPanel.webview.postMessage({
          type: 'resolvedImage',
          requestId: event.requestId,
          uri
        });
        return;
      }

      if (event.type === 'openWikilink') {
        await openWikilink(document, event.href, { fromRichEditor: true });
        return;
      }

      if (event.type === 'resolveWikilinks') {
        webviewPanel.webview.postMessage({
          type: 'wikilinksResolved',
          requestId: event.requestId,
          results: await resolveWikilinkNames(document, event.targets)
        });
        return;
      }

      if (event.type === 'requestWikilinkCompletions') {
        webviewPanel.webview.postMessage({
          type: 'wikilinkCompletions',
          requestId: event.requestId,
          items: await collectWikilinkCompletionItems(document, event.target)
        });
        return;
      }

      if (event.type === 'readEmbed') {
        const embed = await readNoteEmbed(document, event);
        if (embed.path && !embed.cycle) {
          session.embeddedPaths.add(embed.path);
        }
        webviewPanel.webview.postMessage({ type: 'embedResolved', requestId: event.requestId, ...embed });
        return;
      }

      if (event.type === 'saveAttachment') {
        webviewPanel.webview.postMessage({
          type: 'attachmentSaved',
          requestId: event.requestId,
          ...(await saveRichEditorAttachment(document, event))
        });
        return;
      }

      if (event.type === 'requestTagCompletions') {
        webviewPanel.webview.postMessage({
          type: 'tagCompletions',
          requestId: event.requestId,
          items: await collectWorkspaceTags()
        });
        return;
      }

      if (event.type === 'openTag') {
        await openTagSearch(event.tag);
        return;
      }

      if (event.type === 'copyText') {
        if (typeof event.text === 'string') {
          await vscode.env.clipboard.writeText(event.text);
        }
        return;
      }

      if (event.type === 'requestHostCompletions') {
        const items = await collectHostCompletionItems(document, event);
        webviewPanel.webview.postMessage({
          type: 'hostCompletions',
          requestId: event.requestId,
          items
        });
        return;
      }

      if (event.type === 'requestLinkCompletions') {
        const paths = await collectMarkdownLinkCompletionPaths(document);
        webviewPanel.webview.postMessage({
          type: 'linkCompletions',
          requestId: event.requestId,
          paths
        });
        return;
      }

      if (event.type === 'webviewError') {
        console.warn(
          `[Richdown] ${event.context || 'webview'}: ${event.message || 'Unknown webview error'}`
        );
        if (event.stack) {
          console.warn(event.stack);
        }
        return;
      }

      if (event.type === 'setTheme') {
        if (!richThemeValues.includes(event.theme)) {
          return;
        }
        await vscode.workspace
          .getConfiguration('richdown')
          .update('richTheme', event.theme, vscode.ConfigurationTarget.Global);
        return;
      }

      if (event.type === 'setRichTablePreview') {
        if (typeof event.value !== 'boolean') {
          return;
        }
        await vscode.workspace
          .getConfiguration('richdown')
          .update('richTablePreview', event.value, vscode.ConfigurationTarget.Global);
        return;
      }

      if (event.type === 'setMermaidPreview') {
        if (typeof event.value !== 'boolean') {
          return;
        }
        await vscode.workspace
          .getConfiguration('richdown')
          .update('mermaidPreview', event.value, vscode.ConfigurationTarget.Global);
        return;
      }

      if (event.type === 'setMermaidColorized') {
        if (typeof event.value !== 'boolean') {
          return;
        }
        await vscode.workspace
          .getConfiguration('richdown')
          .update('mermaidColorized', event.value, vscode.ConfigurationTarget.Global);
        return;
      }

      if (event.type === 'setMermaidPreviewSize') {
        if (!mermaidPreviewSizeValues.includes(event.value)) {
          return;
        }
        await vscode.workspace
          .getConfiguration('richdown')
          .update('mermaidPreviewSize', event.value, vscode.ConfigurationTarget.Global);
        return;
      }

      if (event.type === 'setGherkinPreview') {
        if (typeof event.value !== 'boolean') {
          return;
        }
        await vscode.workspace
          .getConfiguration('richdown')
          .update('gherkinPreview', event.value, vscode.ConfigurationTarget.Global);
        return;
      }

      if (event.type === 'setPreviewWidth') {
        if (!previewWidthValues.includes(event.value)) {
          return;
        }
        await vscode.workspace
          .getConfiguration('richdown')
          .update('previewWidth', event.value, vscode.ConfigurationTarget.Global);
        return;
      }

      const setting = Object.prototype.hasOwnProperty.call(richEditorSettingMessages, event.type)
        ? richEditorSettingMessages[event.type]
        : undefined;
      if (setting) {
        if (!setting.accepts(event.value)) {
          return;
        }
        await vscode.workspace
          .getConfiguration('richdown')
          .update(setting.configKey, event.value, vscode.ConfigurationTarget.Global);
      }
    });
  }
}

function getRichEditorTheme() {
  return vscode.workspace
    .getConfiguration('richdown')
    .get('richTheme', 'default');
}

function getRichEditorSettings() {
  const config = vscode.workspace.getConfiguration('richdown');
  return {
    richTheme: config.get('richTheme', 'default'),
    richTablePreview: config.get('richTablePreview', true),
    mermaidPreview: config.get('mermaidPreview', true),
    mermaidColorized: config.get('mermaidColorized', true),
    mermaidPreviewSize: config.get('mermaidPreviewSize', 'readable'),
    gherkinPreview: config.get('gherkinPreview', true),
    previewWidth: config.get('previewWidth', 'default'),
    ...Object.fromEntries(
      Object.values(richEditorSettingMessages).map(setting => [
        setting.editorKey,
        config.get(setting.configKey, setting.defaultValue)
      ])
    )
  };
}

// HEAD copies for the Git change markers; see src/host/gitHeadTextCache.js.
const gitHeadTexts = createGitHeadTextCache({
  readHeadText: uri => readUriText(createGitHeadUri(uri))
});

async function getGitDiffLineChanges(document, text) {
  if (!document || document.uri.scheme !== 'file') {
    return [];
  }

  const repository = await getGitRepositoryForUri(document.uri);
  if (!repository) {
    return [];
  }

  let headText;
  try {
    headText = await gitHeadTexts.read(document.uri, repository.state?.HEAD?.commit);
  } catch (error) {
    if (!repositoryHasResourceChange(repository, document.uri)) {
      return [];
    }
    headText = '';
  }

  const currentText = typeof text === 'string' ? text : document.getText();
  return createLineChanges(headText, currentText);
}

async function getGitApi() {
  try {
    const gitExtension = vscode.extensions.getExtension('vscode.git');
    if (!gitExtension) {
      return undefined;
    }

    const gitExports = gitExtension.isActive
      ? gitExtension.exports
      : await gitExtension.activate();
    const gitApi = gitExports?.getAPI?.(1);
    return gitApi && Array.isArray(gitApi.repositories) ? gitApi : undefined;
  } catch (error) {
    return undefined;
  }
}

async function getGitRepositoryForUri(uri) {
  const gitApi = await getGitApi();
  if (!gitApi) {
    return undefined;
  }
  return gitApi.repositories
    .filter(repository => isUriInsideRoot(uri, repository.rootUri))
    .sort((left, right) => right.rootUri.fsPath.length - left.rootUri.fsPath.length)[0];
}

function isUriInsideRoot(uri, rootUri) {
  if (!uri?.fsPath || !rootUri?.fsPath) {
    return false;
  }
  const filePath = path.normalize(uri.fsPath);
  const rootPath = path.normalize(rootUri.fsPath);
  return filePath === rootPath || filePath.startsWith(rootPath + path.sep);
}

function repositoryHasResourceChange(repository, uri) {
  const state = repository?.state;
  if (!state) {
    return false;
  }

  const changeGroups = [
    state.workingTreeChanges,
    state.indexChanges,
    state.mergeChanges,
    state.untrackedChanges
  ];

  return changeGroups.some(group =>
    Array.isArray(group) &&
    group.some(change => isSameUri(change?.resourceUri || change?.uri, uri))
  );
}

function createLineChanges(baseText, currentText) {
  if (baseText === currentText) {
    return [];
  }

  const baseLines = splitDiffLines(baseText);
  const currentLines = splitDiffLines(currentText);
  const lineCount = Math.max(currentLines.length, 1);
  const changesByLine = new Map();

  for (const hunk of createLineDiffHunks(baseLines, currentLines)) {
    appendLineChangeHunk(changesByLine, hunk, lineCount);
  }

  return [...changesByLine.entries()]
    .sort((left, right) => left[0] - right[0])
    .flatMap(([line, types]) =>
      [...types].sort().map(type => ({
        line,
        type
      }))
    );
}

function splitDiffLines(text) {
  if (!text) {
    return [];
  }
  return text.split(/\r\n|\n|\r/);
}

function createLineDiffHunks(baseLines, currentLines) {
  let prefixLength = 0;
  while (
    prefixLength < baseLines.length &&
    prefixLength < currentLines.length &&
    baseLines[prefixLength] === currentLines[prefixLength]
  ) {
    prefixLength += 1;
  }

  let baseEnd = baseLines.length - 1;
  let currentEnd = currentLines.length - 1;
  while (
    baseEnd >= prefixLength &&
    currentEnd >= prefixLength &&
    baseLines[baseEnd] === currentLines[currentEnd]
  ) {
    baseEnd -= 1;
    currentEnd -= 1;
  }

  const baseCount = baseEnd - prefixLength + 1;
  const currentCount = currentEnd - prefixLength + 1;
  if (baseCount <= 0 && currentCount <= 0) {
    return [];
  }
  if (baseCount <= 0 || currentCount <= 0 || baseCount * currentCount > 1200000) {
    return [
      {
        baseStart: prefixLength,
        baseCount: Math.max(baseCount, 0),
        currentStart: prefixLength,
        currentCount: Math.max(currentCount, 0)
      }
    ];
  }

  return createMiddleLineDiffHunks(
    baseLines.slice(prefixLength, baseEnd + 1),
    currentLines.slice(prefixLength, currentEnd + 1),
    prefixLength
  );
}

function createMiddleLineDiffHunks(baseLines, currentLines, offset) {
  const columnCount = currentLines.length + 1;
  const lcs = new Uint32Array((baseLines.length + 1) * columnCount);
  const index = (baseIndex, currentIndex) => baseIndex * columnCount + currentIndex;

  for (let baseIndex = baseLines.length - 1; baseIndex >= 0; baseIndex -= 1) {
    for (
      let currentIndex = currentLines.length - 1;
      currentIndex >= 0;
      currentIndex -= 1
    ) {
      lcs[index(baseIndex, currentIndex)] =
        baseLines[baseIndex] === currentLines[currentIndex]
          ? lcs[index(baseIndex + 1, currentIndex + 1)] + 1
          : Math.max(
            lcs[index(baseIndex + 1, currentIndex)],
            lcs[index(baseIndex, currentIndex + 1)]
          );
    }
  }

  const hunks = [];
  let activeHunk;
  let baseIndex = 0;
  let currentIndex = 0;

  const ensureHunk = () => {
    if (!activeHunk) {
      activeHunk = {
        baseStart: offset + baseIndex,
        baseCount: 0,
        currentStart: offset + currentIndex,
        currentCount: 0
      };
    }
    return activeHunk;
  };
  const flushHunk = () => {
    if (activeHunk) {
      hunks.push(activeHunk);
      activeHunk = undefined;
    }
  };

  while (baseIndex < baseLines.length && currentIndex < currentLines.length) {
    if (baseLines[baseIndex] === currentLines[currentIndex]) {
      flushHunk();
      baseIndex += 1;
      currentIndex += 1;
    } else if (
      lcs[index(baseIndex + 1, currentIndex)] >=
      lcs[index(baseIndex, currentIndex + 1)]
    ) {
      ensureHunk().baseCount += 1;
      baseIndex += 1;
    } else {
      ensureHunk().currentCount += 1;
      currentIndex += 1;
    }
  }

  while (baseIndex < baseLines.length) {
    ensureHunk().baseCount += 1;
    baseIndex += 1;
  }
  while (currentIndex < currentLines.length) {
    ensureHunk().currentCount += 1;
    currentIndex += 1;
  }
  flushHunk();

  return hunks;
}

function appendLineChangeHunk(changesByLine, hunk, lineCount) {
  const pairedCount = Math.min(hunk.baseCount, hunk.currentCount);

  for (let index = 0; index < pairedCount; index += 1) {
    addLineChange(changesByLine, hunk.currentStart + index + 1, 'modified', lineCount);
  }

  for (let index = pairedCount; index < hunk.currentCount; index += 1) {
    addLineChange(changesByLine, hunk.currentStart + index + 1, 'added', lineCount);
  }

  if (hunk.baseCount > pairedCount) {
    addLineChange(
      changesByLine,
      hunk.currentStart + pairedCount + 1,
      'deleted',
      lineCount
    );
  }
}

function addLineChange(changesByLine, lineNumber, type, lineCount) {
  const line = Math.min(Math.max(lineNumber, 1), lineCount);
  const types = changesByLine.get(line) || new Set();
  types.add(type);
  changesByLine.set(line, types);
}

function getDocumentLineEnding(document) {
  return document.eol === vscode.EndOfLine.CRLF ? CRLF : LF;
}

async function openMarkdownLink(document, href, { fromRichEditor = false } = {}) {
  if (!href || typeof href !== 'string') {
    return;
  }

  const external = /^(https?:|mailto:)/i.test(href);
  if (external) {
    await vscode.env.openExternal(vscode.Uri.parse(href));
    return;
  }

  const hashIndex = href.indexOf('#');
  const pathPart = hashIndex >= 0 ? href.slice(0, hashIndex) : href;
  const fragment = hashIndex >= 0 ? href.slice(hashIndex + 1) : '';
  let targetUri = document.uri;
  if (pathPart) {
    let decodedPath;
    try {
      decodedPath = decodeURIComponent(pathPart);
    } catch (error) {
      return;
    }
    const resolved = path.resolve(path.dirname(document.uri.fsPath), decodedPath);
    if (!isPathWithinAllowedScope(resolved, document.uri)) {
      vscode.window.showWarningMessage('Richdown blocked a link that points outside the workspace.');
      return;
    }
    targetUri = vscode.Uri.file(resolved);
  }

  const target = parseLinkFragment(fragment);
  const targetKey = targetUri.toString();
  if (shouldOpenWithRichdown(targetUri)) {
    if (target) {
      queueReveal(targetKey, target);
    }
    // A link within the open Richdown document only needs to scroll it.
    if (!(fromRichEditor && isSameUri(targetUri, document.uri))) {
      await vscode.commands.executeCommand('vscode.openWith', targetUri, richEditorViewType);
    }
    deliverPendingReveal(targetKey);
    return;
  }

  const selection = target?.selection
    ? new vscode.Range(
      target.selection.start.line,
      target.selection.start.character,
      target.selection.end.line,
      Math.min(target.selection.end.character, 100000)
    )
    : undefined;
  await vscode.commands.executeCommand('vscode.open', targetUri, selection ? { selection } : undefined);
}

async function collectHostCompletionItems(document, request) {
  try {
    if (
      typeof request.line !== 'number' ||
      typeof request.character !== 'number' ||
      typeof request.lineText !== 'string'
    ) {
      return [];
    }

    // Webview edits reach the TextDocument asynchronously. Wait briefly until
    // the requested line matches what the user sees, so completion providers
    // run against the text the caret position refers to.
    for (let attempt = 0; attempt < 10; attempt += 1) {
      if (
        normalizeToLf(document.getText()).length === request.docLength &&
        request.line < document.lineCount &&
        document.lineAt(request.line).text === request.lineText
      ) {
        break;
      }
      await new Promise(resolve => setTimeout(resolve, 40));
    }
    if (
      request.line >= document.lineCount ||
      document.lineAt(request.line).text !== request.lineText
    ) {
      return [];
    }

    const position = new vscode.Position(
      request.line,
      Math.max(0, Math.min(request.character, request.lineText.length))
    );
    // Runs every completion provider registered for this document — the same
    // set the standard text editor consults — including ones contributed by
    // other extensions.
    const result = await vscode.commands.executeCommand(
      'vscode.executeCompletionItemProvider',
      document.uri,
      position
    );
    const items = result && Array.isArray(result.items) ? result.items : [];
    return items.slice(0, 200).map(item => serializeHostCompletionItem(document, item));
  } catch (error) {
    return [];
  }
}

function serializeHostCompletionItem(document, item) {
  const label = typeof item.label === 'string' ? item.label : item.label?.label || '';
  let insertText = item.insertText ?? label;
  if (insertText && typeof insertText === 'object' && typeof insertText.value === 'string') {
    // SnippetString: reduce tab stops and placeholders to plain text.
    insertText = stripSnippetPlaceholders(insertText.value);
  }
  const range = item.range && item.range.replacing ? item.range.replacing : item.range;
  return {
    label,
    insertText: typeof insertText === 'string' ? insertText : label,
    detail: typeof item.detail === 'string' ? item.detail : undefined,
    kind: typeof item.kind === 'number' ? item.kind : undefined,
    fromOffset: range && range.start ? document.offsetAt(range.start) : undefined
  };
}

function stripSnippetPlaceholders(value) {
  return value
    .replace(/\$\{\d+:([^}]*)\}/g, '$1')
    .replace(/\$\{\d+\|([^,|}]*)[^}]*\}/g, '$1')
    .replace(/\$\{\d+\}/g, '')
    .replace(/\$\d+/g, '')
    .replace(/\\\$/g, '$');
}

async function collectMarkdownLinkCompletionPaths(document) {
  try {
    // Passing undefined as the exclude pattern keeps the user's files.exclude
    // and search.exclude settings in effect (node_modules, .git, ...).
    const files = await vscode.workspace.findFiles('**/*', undefined, 1000);
    const documentDir = path.dirname(document.uri.fsPath);
    const paths = [];
    for (const file of files) {
      if (file.toString() === document.uri.toString()) {
        continue;
      }
      const relative = path.relative(documentDir, file.fsPath).split(path.sep).join('/');
      if (relative) {
        paths.push(relative);
      }
    }
    // Nearby files first, like VS Code's own link completions.
    paths.sort((a, b) => {
      const depthA = a.split('/').length + (a.startsWith('..') ? 100 : 0);
      const depthB = b.split('/').length + (b.startsWith('..') ? 100 : 0);
      return depthA - depthB || a.localeCompare(b);
    });
    return paths.slice(0, 400);
  } catch (error) {
    return [];
  }
}

// Workspace files for resolving wikilink names; see
// src/host/wikilinkFileIndex.js. Open Richdown editors are told when the list
// changes so they ask again.
const wikilinkFileIndex = createWikilinkFileIndex({
  // Passing undefined as the exclude pattern keeps files.exclude and
  // search.exclude in effect, like the link path completions.
  listFiles: async () => {
    const uris = await vscode.workspace.findFiles('**/*', undefined, 20000);
    return uris.filter(uri => uri.scheme === 'file').map(uri => uri.fsPath);
  },
  watchFiles: onFileEvent => {
    const watcher = vscode.workspace.createFileSystemWatcher('**/*', false, true, false);
    const subscriptions = [
      watcher.onDidCreate(uri => onFileEvent(uri.fsPath)),
      watcher.onDidDelete(uri => onFileEvent(uri.fsPath))
    ];
    return {
      dispose() {
        subscriptions.forEach(subscription => subscription.dispose());
        watcher.dispose();
      }
    };
  },
  hasListeners: () => richEditorSessions.size > 0,
  onChange: () => {
    for (const session of richEditorSessions.values()) {
      session.postMessage({ type: 'wikilinksChanged' });
    }
  }
});

// The Markdown a note embed (![[note]], ![[note#Heading]], ![[note#^id]])
// shows: the named note, cut to its section or block (see
// src/host/embedSections.js), with relative links rewritten to work from the
// embedding document. Notes that embed themselves are reported as a cycle.
async function readNoteEmbed(document, request) {
  try {
    const target = typeof request.target === 'string' ? request.target : '';
    const file = await findWikilinkFile(document, target);
    if (!file || !isPathWithinAllowedScope(file, document.uri)) {
      return { found: false };
    }
    if (!/\.(?:md|markdown)$/i.test(file)) {
      // Other files (.base, .canvas, PDFs) are not drawn here.
      return { found: false, unsupported: true };
    }
    const chain = Array.isArray(request.chain) ? request.chain : [];
    if (file === document.uri.fsPath || chain.includes(file)) {
      return { found: true, cycle: true, path: file };
    }
    const open = vscode.workspace.textDocuments.find(candidate => candidate.uri.fsPath === file);
    const text = open
      ? open.getText()
      : Buffer.from(await vscode.workspace.fs.readFile(vscode.Uri.file(file))).toString('utf8');
    const section = extractEmbedSection(normalizeToLf(text), request.subpath);
    if (!section.found) {
      return { found: false, missingSection: true, path: file };
    }
    return {
      found: true,
      path: file,
      title: path.basename(file).replace(/\.(?:md|markdown)$/i, ''),
      markdown: rebaseRelativeLinks(section.markdown, path.dirname(file), path.dirname(document.uri.fsPath))
    };
  } catch (error) {
    return { found: false };
  }
}

function notifyEmbedChange(filePath) {
  for (const session of richEditorSessions.values()) {
    session.notifyEmbedChange?.(filePath);
  }
}

// Embedded notes that change, in an editor or on disk, are read again.
function registerEmbedWatching(context) {
  const watcher = vscode.workspace.createFileSystemWatcher('**/*.{md,markdown}', true, false, true);
  context.subscriptions.push(
    watcher,
    watcher.onDidChange(uri => notifyEmbedChange(uri.fsPath)),
    vscode.workspace.onDidChangeTextDocument(event => {
      if (event.contentChanges.length > 0 && event.document.uri.scheme === 'file') {
        notifyEmbedChange(event.document.uri.fsPath);
      }
    })
  );
}

// Saves an image pasted or dropped into the rich editor where the
// richdown.attachments.* settings say (see src/host/attachments.js) and
// answers with the path for the editor to link, or an error.
async function saveRichEditorAttachment(document, request) {
  try {
    const { bytes, mimeType } = decodeAttachment(request);
    const config = vscode.workspace.getConfiguration('richdown', document.uri);
    const documentFolderUri = vscode.Uri.joinPath(document.uri, '..');
    const workspaceFolder = vscode.workspace.getWorkspaceFolder(document.uri);
    const folderUri = documentFolderUri.with({
      path: attachmentFolder({
        documentFolder: documentFolderUri.path,
        workspaceRoot: workspaceFolder?.uri.path,
        settings: {
          location: config.get('attachments.location'),
          subfolder: config.get('attachments.subfolder'),
          workspaceFolder: config.get('attachments.workspaceFolder')
        }
      })
    });
    await vscode.workspace.fs.createDirectory(folderUri);
    const name = await uniqueAttachmentName(
      attachmentFileName({ name: request.name, mimeType, source: request.source }),
      async candidate => {
        try {
          await vscode.workspace.fs.stat(vscode.Uri.joinPath(folderUri, candidate));
          return true;
        } catch (error) {
          return false;
        }
      }
    );
    const fileUri = vscode.Uri.joinPath(folderUri, name);
    await vscode.workspace.fs.writeFile(fileUri, bytes);
    return { path: attachmentLinkPath(documentFolderUri.path, fileUri.path), name };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    vscode.window.showErrorMessage(`Richdown could not save the image: ${message}`);
    return { error: message };
  }
}

// Tags used in the workspace's Markdown files, for "#" completion; see
// src/host/tagIndex.js.
const workspaceTags = createTagIndex({
  listMarkdownFiles: async () =>
    (await getWikilinkFiles()).filter(file => /\.(?:md|markdown)$/i.test(file)),
  readText: file => fs.promises.readFile(file, 'utf8'),
  statMtime: async file => (await fs.promises.stat(file)).mtimeMs
});

async function collectWorkspaceTags() {
  try {
    return await workspaceTags.collect();
  } catch (error) {
    return [];
  }
}

// A click on a tag searches the workspace for it, like Obsidian's tag search.
async function openTagSearch(tag) {
  if (typeof tag !== 'string' || !tag) {
    return;
  }
  await vscode.commands.executeCommand('workbench.action.findInFiles', {
    query: tagSearchQuery(tag),
    isRegex: true,
    isCaseSensitive: false,
    matchWholeWord: false,
    filesToInclude: '*.md, *.markdown',
    triggerSearch: true
  });
}

function registerWikilinkFileIndex(context) {
  context.subscriptions.push(
    { dispose: () => wikilinkFileIndex.dispose() },
    vscode.workspace.onDidChangeWorkspaceFolders(() => wikilinkFileIndex.reset())
  );
}

function getWikilinkFiles() {
  return wikilinkFileIndex.get();
}

async function findWikilinkFile(document, target) {
  if (!target) {
    return null;
  }
  const fromPath = document.uri.scheme === 'file' ? document.uri.fsPath : '';
  return resolveWikilinkTarget(target, fromPath, await getWikilinkFiles());
}

async function resolveWikilinkNames(document, targets) {
  const results = {};
  if (!Array.isArray(targets)) {
    return results;
  }
  for (const target of targets.slice(0, 500)) {
    if (typeof target === 'string') {
      results[target] = Boolean(await findWikilinkFile(document, target));
    }
  }
  return results;
}

async function openWikilink(document, href, options = {}) {
  const { target, heading } = splitWikilinkHref(href);
  const fragment = heading ? `#${encodeURIComponent(heading)}` : '';
  if (!target) {
    await openMarkdownLink(document, fragment, options);
    return;
  }
  const file = await findWikilinkFile(document, target);
  if (!file) {
    vscode.window.setStatusBarMessage(`Richdown: no file named "${target}" in the workspace.`, 4000);
    return;
  }
  const relative = path.relative(path.dirname(document.uri.fsPath), file).split(path.sep).join('/');
  await openMarkdownLink(document, `${encodeURI(relative)}${fragment}`, options);
}

async function resolveWikilinkImageUri(document, webview, target) {
  const file = await findWikilinkFile(document, target);
  if (!file || !isPathWithinAllowedScope(file, document.uri)) {
    return undefined;
  }
  return webview.asWebviewUri(vscode.Uri.file(file)).toString();
}

// File names for "[[", or the headings of the named note for "[[note#" (the
// rich editor lists its own headings for "[[#").
async function collectWikilinkCompletionItems(document, target) {
  try {
    if (typeof target === 'string') {
      const file = await findWikilinkFile(document, target);
      if (!file || !/\.(?:md|markdown)$/i.test(file)) {
        return [];
      }
      const text = Buffer.from(await vscode.workspace.fs.readFile(vscode.Uri.file(file))).toString('utf8');
      return scanMarkdown(normalizeToLf(text)).headings
        .filter(heading => heading.text)
        .map(heading => ({ label: heading.text, detail: `h${heading.level}` }));
    }
    const folder = vscode.workspace.getWorkspaceFolder(document.uri) || vscode.workspace.workspaceFolders?.[0];
    const fromPath = document.uri.scheme === 'file' ? document.uri.fsPath : '';
    return wikilinkCompletionItems(await getWikilinkFiles(), fromPath, folder?.uri.fsPath);
  } catch (error) {
    return [];
  }
}

function resolveMarkdownImageUri(document, webview, src) {
  if (!src || typeof src !== 'string') {
    return undefined;
  }

  const trimmed = src.trim().replace(/^<|>$/g, '');
  if (/^(https?:|data:|blob:)/i.test(trimmed)) {
    return trimmed;
  }

  try {
    if (/^file:/i.test(trimmed)) {
      const fileUri = vscode.Uri.parse(trimmed);
      if (!isPathWithinAllowedScope(fileUri.fsPath, document.uri)) {
        return undefined;
      }
      return webview.asWebviewUri(fileUri).toString();
    }

    const [pathPart, fragment] = trimmed.split('#');
    const decodedPath = decodeURIComponent(pathPart);
    const imagePath = path.isAbsolute(decodedPath)
      ? decodedPath
      : path.resolve(path.dirname(document.uri.fsPath), decodedPath);
    if (!isPathWithinAllowedScope(imagePath, document.uri)) {
      return undefined;
    }
    const imageUri = webview.asWebviewUri(vscode.Uri.file(imagePath)).toString();
    return fragment ? `${imageUri}#${fragment}` : imageUri;
  } catch (error) {
    return undefined;
  }
}

function getRichEditorHtml(context, webview, initialText, settings, initialReveal, capabilities = {}) {
  const nonce = getNonce();
  const scriptUri = getWebviewMediaUri(context, webview, 'richEditor.js');
  const mermaidScriptUri = getWebviewMediaUri(context, webview, 'mermaid.js');
  // KaTeX (with its fonts inlined, hence font-src data:) is loaded only when a
  // document has math.
  const katexScriptUri = getWebviewMediaUri(context, webview, 'katex.js');
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource} https: http: data: blob:; style-src ${webview.cspSource} 'unsafe-inline'; font-src ${webview.cspSource} data:; script-src ${webview.cspSource} 'nonce-${nonce}';">
  <style>
    * { box-sizing: border-box; }
    html, body {
      width: 100%;
      height: 100%;
      margin: 0;
      overflow: hidden;
      color: var(--vscode-editor-foreground);
      background: var(--vscode-editor-background);
      font-family: var(--vscode-font-family);
    }
    #editor {
      height: 100vh;
    }
  </style>
</head>
<body>
  <div id="editor" aria-label="Markdown editor"></div>
  <script type="application/json" id="initial-document">${serializeForScript(initialText)}</script>
  <script type="application/json" id="initial-settings">${serializeForScript(settings)}</script>
  <script type="application/json" id="mermaid-script-uri">${serializeForScript(mermaidScriptUri.toString())}</script>
  <script type="application/json" id="katex-script-uri">${serializeForScript(katexScriptUri.toString())}</script>
  <script type="application/json" id="initial-git-diff">${serializeForScript([])}</script>
  <script type="application/json" id="initial-reveal">${serializeForScript(initialReveal ?? null)}</script>
  <script type="application/json" id="initial-capabilities">${serializeForScript(capabilities)}</script>
  <script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
}

function getWebviewMediaUri(context, webview, fileName) {
  const mediaUri = vscode.Uri.joinPath(context.extensionUri, 'media', fileName);
  const webviewUri = webview.asWebviewUri(mediaUri).toString();
  try {
    const stat = fs.statSync(mediaUri.fsPath);
    return `${webviewUri}?v=${Math.floor(stat.mtimeMs)}`;
  } catch (error) {
    return webviewUri;
  }
}

function getRichDiffHtml(context, webview, diffData, settings) {
  const nonce = getNonce();
  const katexScriptUri = getWebviewMediaUri(context, webview, 'katex.js');
  const scriptUri = webview.asWebviewUri(vscode.Uri.joinPath(context.extensionUri, 'media', 'richDiff.js'));
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource} https: http: data: blob:; style-src ${webview.cspSource} 'unsafe-inline'; font-src ${webview.cspSource} data:; script-src ${webview.cspSource} 'nonce-${nonce}';">
  <style>
    * { box-sizing: border-box; }
    html, body {
      width: 100%;
      height: 100%;
      margin: 0;
      overflow: hidden;
      color: var(--vscode-editor-foreground);
      background: var(--vscode-editor-background);
      font-family: var(--vscode-font-family);
    }
    #diff {
      height: 100vh;
    }
  </style>
</head>
<body>
  <div id="diff" aria-label="Richdown diff"></div>
  <script type="application/json" id="initial-diff">${serializeForScript(diffData)}</script>
  <script type="application/json" id="initial-settings">${serializeForScript(settings)}</script>
  <script type="application/json" id="katex-script-uri">${serializeForScript(katexScriptUri)}</script>
  <script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
}

function serializeForScript(value) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function getNonce() {
  const possible = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let text = '';
  for (let i = 0; i < 32; i += 1) {
    text += possible.charAt(Math.floor(Math.random() * possible.length));
  }
  return text;
}

module.exports = {
  activate,
  deactivate
};
