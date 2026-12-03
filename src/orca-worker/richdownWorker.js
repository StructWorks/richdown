// What the Orca worker answers for the Richdown editor frame.
//
//   richdown.locateDocument { fingerprint, byteLength }
//     -> { documentPaths, workspaceRoot }: the files the open document may be
//        (empty when none matches) and the workspace it is in.
//   richdown.readImage { src, wikilink, documentPaths, workspaceRoot, offset, etag }
//     -> { found: false } | { found: true, notModified: true, etag }
//      | { found: true, mime, size, etag, offset, data (base64), done }
//   richdown.saveAttachment { documentPaths, workspaceRoot, name, mimeType,
//                             data (base64), source, settings }
//     -> { path, name } | { error }: saves a pasted or dropped image (see
//        host/attachments.js) beside the open document.
//   richdown.readEmbed { target, subpath, chain, documentPaths, workspaceRoot }
//     -> { found, markdown, path, title, cycle, missingSection }: the note a
//        ![[note]] embed shows, cut by host/embedSections.js.
//   richdown.openNote { target, documentPaths, workspaceRoot }
//     -> { opened }: opens the note a wikilink names in an Orca editor tab.
//   richdown.listTags { workspaceRoot }
//     -> { tags: [{ label, detail }] }: the Obsidian tags of the workspace's
//        Markdown files, for "#" completion.
//   richdown.aiReview, richdown.markReviewed
//     the AI review marks; see ./aiReview.js.
//
// Only workspaces on this machine are searched; paths the frame sends back are
// checked against them again before any file is read.
import path from "node:path";
import { locateDocument } from "./documentLocator.js";
import {
  findLocalImage,
  IMAGE_CHUNK_BYTES,
  imageMimeType,
  isRemoteImageSource,
  MAX_IMAGE_BYTES,
  readFileChunk,
} from "./imageSources.js";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { createRemoteImageCache } from "./remoteImages.js";
import { createTagIndex } from "../host/tagIndex.js";
import { extractEmbedSection, rebaseRelativeLinks } from "../host/embedSections.js";
import { resolveWikilinkTarget } from "../host/wikilinks.js";
import {
  attachmentFileName,
  attachmentFolder,
  attachmentLinkPath,
  decodeAttachment,
  uniqueAttachmentName,
} from "../host/attachments.js";
import { createWorkerAiReview } from "./aiReview.js";
import {
  createWorkspaceFileIndex,
  isInsideFolder,
  isMarkdownPath,
} from "./workspaceFiles.js";

// Other workspaces searched after the focused one, for a document opened
// from elsewhere.
const MAX_OTHER_WORKSPACES = 8;

export function createRichdownWorker({
  host,
  listFiles = createWorkspaceFileIndex().list,
  remoteImages = createRemoteImageCache(),
  workspaceTtlMs = 10_000,
  now = Date.now,
  runGit,
}) {
  let workspaceList = null;
  const tagIndexes = new Map();

  function localWorkspaces() {
    if (workspaceList && now() - workspaceList.at < workspaceTtlMs) {
      return workspaceList.value;
    }
    const value = host
      .call("workspace.list")
      .then((result) =>
        (result?.workspaces ?? []).filter(
          (workspace) =>
            (workspace.hostId === "local" || workspace.hostId == null) &&
            typeof workspace.path === "string" &&
            path.isAbsolute(workspace.path),
        ),
      )
      .catch(() => []);
    workspaceList = { at: now(), value };
    return value;
  }

  async function workspaceRoots() {
    const [workspaces, context] = await Promise.all([
      localWorkspaces(),
      host.call("workspace.readContext").catch(() => null),
    ]);
    const focused =
      workspaces.find(
        (workspace) => context?.workspaceId && workspace.id === context.workspaceId,
      ) ??
      workspaces.find(
        (workspace) =>
          context &&
          workspace.name === context.displayName &&
          (workspace.branch ?? "") === (context.branch ?? ""),
      );
    const roots = [...new Set(workspaces.map((workspace) => path.resolve(workspace.path)))];
    return { roots, focusedRoot: focused ? path.resolve(focused.path) : null };
  }

  async function locate(input) {
    const fingerprint = input?.fingerprint;
    const byteLength = input?.byteLength;
    const { roots, focusedRoot } = await workspaceRoots();
    if (
      typeof fingerprint?.hash !== "string" ||
      !Number.isInteger(fingerprint?.length) ||
      !Number.isInteger(byteLength)
    ) {
      return { documentPaths: [], workspaceRoot: focusedRoot };
    }
    const searched = [
      ...(focusedRoot ? [focusedRoot] : []),
      ...roots.filter((root) => root !== focusedRoot).slice(0, MAX_OTHER_WORKSPACES),
    ];
    const found = await locateDocument({
      roots: searched,
      fingerprint,
      byteLength,
      listFiles,
    });
    return found
      ? { documentPaths: found.documentPaths, workspaceRoot: found.root }
      : { documentPaths: [], workspaceRoot: focusedRoot };
  }

  async function readImage(input) {
    const src = typeof input?.src === "string" ? input.src.trim() : "";
    if (!src) {
      return { found: false };
    }
    const offset =
      Number.isInteger(input.offset) && input.offset >= 0 ? input.offset : 0;
    const wikilink = input.wikilink === true;

    if (!wikilink && isRemoteImageSource(src)) {
      let image;
      try {
        image = await remoteImages.get(src.replace(/^<|>$/g, ""));
      } catch (error) {
        return { found: false };
      }
      return answerChunk({
        etag: image.etag,
        mime: image.mime,
        size: image.bytes.length,
        offset,
        knownEtag: input.etag,
        read: async () => image.bytes.subarray(offset, offset + IMAGE_CHUNK_BYTES),
      });
    }

    const { roots } = await workspaceRoots();
    const workspaceRoot = roots.includes(input.workspaceRoot) ? input.workspaceRoot : null;
    const documentPaths = (Array.isArray(input.documentPaths) ? input.documentPaths : [])
      .filter(
        (documentPath) =>
          typeof documentPath === "string" &&
          isMarkdownPath(documentPath) &&
          roots.some((root) => isInsideFolder(documentPath, root)),
      );
    const image = await findLocalImage({
      src,
      wikilink,
      documentPaths,
      workspaceRoot,
      allowedRoots: roots,
      listFiles,
    });
    if (!image || image.size > MAX_IMAGE_BYTES) {
      return { found: false };
    }
    return answerChunk({
      etag: `${image.mtimeMs}-${image.size}`,
      mime: imageMimeType(image.path),
      size: image.size,
      offset,
      knownEtag: input.etag,
      read: () => readFileChunk(image.path, offset),
    });
  }

  // Tags of one of the local workspaces (the focused one when the frame does
  // not know its own).
  async function listTags(input) {
    const { roots, focusedRoot } = await workspaceRoots();
    const root = roots.includes(input?.workspaceRoot) ? input.workspaceRoot : focusedRoot;
    if (!root) {
      return { tags: [] };
    }
    let index = tagIndexes.get(root);
    if (!index) {
      index = createTagIndex({
        listMarkdownFiles: async () => (await listFiles(root)).filter(isMarkdownPath),
        readText: (file) => readFile(file, "utf8"),
        statMtime: async (file) => (await stat(file)).mtimeMs,
      });
      tagIndexes.set(root, index);
    }
    return { tags: await index.collect() };
  }

  // Saves into a folder of the document's workspace only; the paths the
  // frame sends are checked against the local workspaces again.
  async function saveAttachment(input) {
    try {
      const { bytes, mimeType } = decodeAttachment(input ?? {});
      const { roots } = await workspaceRoots();
      const documentPath = (Array.isArray(input.documentPaths) ? input.documentPaths : []).find(
        (candidate) =>
          typeof candidate === "string" &&
          isMarkdownPath(candidate) &&
          roots.some((root) => isInsideFolder(candidate, root)),
      );
      if (!documentPath) {
        return { error: "The open file was not found in a workspace." };
      }
      const root = roots.find((candidate) => isInsideFolder(documentPath, candidate));
      const documentFolder = path.dirname(documentPath);
      const workspaceRoot = roots.includes(input.workspaceRoot) ? input.workspaceRoot : root;
      const folder = path.resolve(
        attachmentFolder({ documentFolder, workspaceRoot, settings: input.settings ?? {} }),
      );
      if (!isInsideFolder(folder, root) && !isInsideFolder(folder, workspaceRoot)) {
        return { error: "The attachment folder is outside the workspace." };
      }
      await mkdir(folder, { recursive: true });
      const name = await uniqueAttachmentName(
        attachmentFileName({ name: input.name, mimeType, source: input.source }),
        (candidate) =>
          stat(path.join(folder, candidate)).then(
            () => true,
            () => false,
          ),
      );
      const filePath = path.join(folder, name);
      await writeFile(filePath, bytes, { flag: "wx" });
      return { path: attachmentLinkPath(documentFolder, filePath), name };
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) };
    }
  }

  // The open document (one the frame named, inside a local workspace) and
  // the workspace it is in.
  async function documentOf(input) {
    const { roots } = await workspaceRoots();
    const documentPath = (Array.isArray(input?.documentPaths) ? input.documentPaths : []).find(
      (candidate) =>
        typeof candidate === "string" &&
        isMarkdownPath(candidate) &&
        roots.some((root) => isInsideFolder(candidate, root)),
    );
    if (!documentPath) {
      return null;
    }
    return { documentPath, root: roots.find((root) => isInsideFolder(documentPath, root)) };
  }

  async function findNote(input) {
    const document = await documentOf(input);
    const target = typeof input?.target === "string" ? input.target : "";
    if (!document || !target) {
      return null;
    }
    const file = resolveWikilinkTarget(target, document.documentPath, await listFiles(document.root));
    return file && isInsideFolder(file, document.root) ? { ...document, file } : null;
  }

  async function readEmbed(input) {
    try {
      const note = await findNote(input);
      if (!note) {
        return { found: false };
      }
      if (!isMarkdownPath(note.file)) {
        return { found: false, unsupported: true };
      }
      const chain = Array.isArray(input.chain) ? input.chain : [];
      if (note.file === note.documentPath || chain.includes(note.file)) {
        return { found: true, cycle: true, path: note.file };
      }
      const section = extractEmbedSection(await readFile(note.file, "utf8"), input.subpath);
      if (!section.found) {
        return { found: false, missingSection: true, path: note.file };
      }
      return {
        found: true,
        path: note.file,
        title: path.basename(note.file).replace(/\.(?:md|markdown)$/i, ""),
        markdown: rebaseRelativeLinks(
          section.markdown,
          path.dirname(note.file),
          path.dirname(note.documentPath),
        ),
      };
    } catch (error) {
      return { found: false };
    }
  }

  async function openNote(input) {
    const note = await findNote(input);
    if (!note) {
      return { opened: false };
    }
    const workspace = (await localWorkspaces()).find(
      (candidate) => path.resolve(candidate.path) === note.root,
    );
    if (!workspace) {
      return { opened: false };
    }
    try {
      await host.call("editor.open", { workspaceId: workspace.id, path: note.file });
      return { opened: true };
    } catch (error) {
      return { opened: false };
    }
  }

  const aiReview = createWorkerAiReview({ workspaceRoots, runGit });

  return {
    locate,
    readImage,
    listTags,
    saveAttachment,
    readEmbed,
    openNote,
    aiReview: aiReview.lines,
    markReviewed: aiReview.markReviewed,
  };
}

async function answerChunk({ etag, mime, size, offset, knownEtag, read }) {
  if (offset === 0 && knownEtag && knownEtag === etag) {
    return { found: true, notModified: true, etag };
  }
  const bytes = await read();
  return {
    found: true,
    mime,
    size,
    etag,
    offset,
    data: Buffer.from(bytes).toString("base64"),
    done: offset + bytes.length >= size,
  };
}
