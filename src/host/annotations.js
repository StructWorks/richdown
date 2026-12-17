// Red-pen annotations and typed comments written on a Markdown file in
// Richdown on the web or on the iPad, read here to show them over the Rich
// Editor (see src/rich-editor/presentation/codemirror/annotationLayer.js).
//
// They are kept apart from the Markdown, one file per writer:
//
//   <root>/.richdown/annotations/<path of the file>/<writer id>.json
//
// where <root> is the repository (or, outside Git, the workspace folder).
// The file is richdown-web's (src/mobile/annotations.js there), version 1 or
// 2:
//
//   {
//     "version": 2,
//     "author": {"id": "3f9c2a7b1e04", "name": "Yo"},
//     "annotations": [
//       {"id": "k2x9f0qa",
//        "anchor": {"type": "Paragraph", "text": "The first words…", "section": "Intro", "occurrence": 0},
//        "marks": [{"kind": "strike", "exact": "very", "prefix": "The first ", "suffix": " words"}],
//        "note": "shorter",
//        "layout": {"width": 912, "lineHeight": 27},
//        "resolution": {"status": "fixed", "comment": "Removed “very”.", "by": "Ken"},
//        "strokes": [{"color": "#e53935", "width": 0.006, "points": [0.12, 0.03, 0.5, …]}]},
//       {"id": "p4m1c8zd", "kind": "comment", "anchor": {…},
//        "marks": [{"kind": "comment", "exact": "very", "prefix": "…", "suffix": "…"}],
//        "note": "Say how soon.", "strokes": []}
//     ]
//   }
//
// This module is pure: reading the files is annotationsSource below, which
// takes its file access from the caller (host/safeFiles.js in VS Code). The
// editor only shows annotations; nothing here writes them.
const path = require("path");

const ANNOTATIONS_VERSION = 2;
const ANNOTATIONS_DIR = ".richdown/annotations";
const MARK_KINDS = ["strike", "underline", "circle", "insert", "comment", "other"];
const AUTHOR_FILE = /^([0-9a-z]{6,40})\.json$/i;

/** The writer's id an annotations file is named by, or null when the name isn't one. */
function authorIdOf(fileName) {
  const match = AUTHOR_FILE.exec(String(fileName ?? "").split("/").pop());
  return match ? match[1].toLowerCase() : null;
}

/**
 * The folder, from the root, holding everyone's annotations of the Markdown
 * file at `relativePath` (from the same root, with "/"), or null when the
 * path could leave the annotations folder.
 */
function annotationDir(relativePath) {
  const segments = String(relativePath ?? "").split("/");
  if (!relativePath || segments.some((segment) => !segment || segment === "." || segment === "..")) {
    return null;
  }
  return `${ANNOTATIONS_DIR}/${segments.join("/")}`;
}

/**
 * For a file under the annotations folder (its path from the root, with
 * "/"), the Markdown file it annotates (from the root) and the writer, or
 * null when it isn't an annotations file.
 */
function parseAnnotationFilePath(relativePath) {
  const normalized = String(relativePath ?? "").split(path.sep).join("/");
  if (!normalized.startsWith(`${ANNOTATIONS_DIR}/`)) {
    return null;
  }
  const rest = normalized.slice(ANNOTATIONS_DIR.length + 1).split("/");
  const authorId = authorIdOf(rest.pop());
  const documentPath = rest.join("/");
  if (!authorId || !annotationDir(documentPath)) {
    return null;
  }
  return { documentPath, authorId };
}

/**
 * How a note was dealt with, as whoever did it wrote it back: `{ status,
 * comment?, by? }`. `true` or a bare comment mean fixed; "open" (or nothing)
 * is null, a note still open.
 */
function readResolution(value) {
  if (value === true) return { status: "fixed" };
  if (typeof value === "string") return value.trim() ? { status: "fixed", comment: value.trim() } : null;
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const status = String(value.status ?? "fixed").trim().toLowerCase() || "fixed";
  if (status === "open") return null;
  const resolution = { status };
  if (typeof value.comment === "string" && value.comment.trim()) resolution.comment = value.comment.trim();
  if (typeof value.by === "string" && value.by.trim()) resolution.by = value.by.trim();
  return resolution;
}

/**
 * An annotations file's text as `{ version, author: { id, name },
 * annotations }`, or null when it isn't one this Richdown can read (not
 * JSON, not an annotations file, or a newer version): such a file is left
 * out, never an error.
 */
function parseAnnotationFile(text) {
  let data;
  try {
    data = JSON.parse(String(text ?? ""));
  } catch {
    return null;
  }
  if (!data || typeof data !== "object" || !Array.isArray(data.annotations)) {
    return null;
  }
  const version = data.version === undefined ? 1 : data.version;
  if (!Number.isInteger(version) || version < 1 || version > ANNOTATIONS_VERSION) {
    return null;
  }
  const author = data.author && typeof data.author === "object" ? data.author : {};
  return {
    version,
    author: { id: String(author.id ?? ""), name: String(author.name ?? "") },
    annotations: data.annotations.filter(isAnnotation).map(readAnnotation),
  };
}

function readAnnotation(annotation) {
  const anchor = annotation.anchor;
  const read = {
    id: String(annotation.id),
    anchor: {
      type: String(anchor.type ?? ""),
      text: String(anchor.text ?? ""),
      section: String(anchor.section ?? ""),
      occurrence: Number.isInteger(anchor.occurrence) && anchor.occurrence >= 0 ? anchor.occurrence : 0,
    },
  };
  if (annotation.kind === "comment") read.kind = "comment";
  const marks = Array.isArray(annotation.marks) ? annotation.marks.map(readMark).filter(Boolean) : [];
  if (marks.length) read.marks = marks;
  const note = typeof annotation.note === "string" ? annotation.note.trim() : "";
  if (note) read.note = note;
  const layout = readLayout(annotation.layout);
  if (layout) read.layout = layout;
  const resolution = readResolution(annotation.resolution);
  if (resolution) read.resolution = resolution;
  read.strokes = annotation.strokes.filter(isStroke).map((stroke) => ({
    color: stroke.color,
    width: stroke.width,
    points: stroke.points.map(Number),
  }));
  return read;
}

function readMark(value) {
  if (!value || typeof value !== "object" || typeof value.exact !== "string") return null;
  const mark = {
    kind: MARK_KINDS.includes(value.kind) ? value.kind : "other",
    exact: value.exact,
    prefix: typeof value.prefix === "string" ? value.prefix : "",
    suffix: typeof value.suffix === "string" ? value.suffix : "",
  };
  if (value.partial === true) mark.partial = true;
  return mark;
}

function readLayout(value) {
  const width = Number(value?.width);
  const lineHeight = Number(value?.lineHeight);
  if (!(width >= 100 && width <= 10000)) return null;
  return lineHeight >= 5 && lineHeight <= 500 ? { width, lineHeight } : { width };
}

function isAnnotation(value) {
  return (
    Boolean(value?.id) &&
    typeof value.anchor === "object" &&
    value.anchor !== null &&
    Array.isArray(value.strokes)
  );
}

function isStroke(value) {
  return (
    /^#[0-9a-f]{6}$/i.test(value?.color ?? "") &&
    Number.isFinite(value.width) &&
    Array.isArray(value.points) &&
    value.points.length >= 3 &&
    value.points.every((n) => typeof n !== "boolean" && n !== null && Number.isFinite(Number(n)))
  );
}

/**
 * Reads everyone's annotations of a document.
 *
 *   runGit(cwd, args) -> Promise<stdout>
 *   listFiles(folder, root) -> Promise<string[]> the names of the plain
 *     files in `folder` (rejects when it is missing, a link or outside root)
 *   readTextFile(filePath, root) -> Promise<string>
 */
function createAnnotationsSource({ runGit, listFiles, readTextFile }) {
  // Where the document's annotations are: { root, relativePath, git }, or
  // null when it has no root. The repository is asked only when `trusted`
  // (Git runs commands a repository configures); otherwise, and outside
  // Git, the workspace folder is the root.
  async function locate(filePath, { fallbackRoot = null, trusted = true } = {}) {
    if (typeof filePath !== "string" || !path.isAbsolute(filePath)) {
      return null;
    }
    const directory = path.dirname(filePath);
    if (trusted && runGit) {
      try {
        const output = await runGit(directory, [
          "-c",
          "core.fsmonitor=false",
          "rev-parse",
          "--show-toplevel",
          "--show-prefix",
        ]);
        const [, prefix = ""] = String(output).split("\n");
        // From the document's own path, as aiReviewSource.js does: the
        // top level Git prints has its symlinks resolved.
        const prefixSegments = prefix.split("/").filter(Boolean);
        return {
          root: path.resolve(directory, ...prefixSegments.map(() => "..")),
          relativePath: [...prefixSegments, path.basename(filePath)].join("/"),
          git: true,
        };
      } catch {
        // Not in a repository, or Git is missing: the workspace folder.
      }
    }
    if (typeof fallbackRoot !== "string" || !path.isAbsolute(fallbackRoot)) {
      return null;
    }
    const relative = path.relative(fallbackRoot, filePath);
    if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
      return null;
    }
    return { root: fallbackRoot, relativePath: relative.split(path.sep).join("/"), git: false };
  }

  // -> [{ author: { id, name }, annotations }], one per writer's file that
  //    could be read, in the order of their ids.
  async function readSets(location) {
    const relativeDir = location && annotationDir(location.relativePath);
    if (!relativeDir) {
      return [];
    }
    const folder = path.join(location.root, ...relativeDir.split("/"));
    let names;
    try {
      names = await listFiles(folder, location.root);
    } catch {
      // No annotations yet, or a folder that isn't one to read.
      return [];
    }
    const files = names
      .map((name) => ({ name, authorId: authorIdOf(name) }))
      .filter((file) => file.authorId && AUTHOR_FILE.test(file.name))
      .sort((a, b) => (a.authorId < b.authorId ? -1 : a.authorId > b.authorId ? 1 : 0));
    const sets = await Promise.all(
      files.map(async ({ name, authorId }) => {
        let text;
        try {
          text = await readTextFile(path.join(folder, name), location.root);
        } catch {
          return null;
        }
        const parsed = parseAnnotationFile(text);
        if (!parsed) {
          return null;
        }
        // The file's name is the writer's id: it is what keeps two writers'
        // files apart, whatever the file itself says.
        return { author: { id: authorId, name: parsed.author.name }, annotations: parsed.annotations };
      }),
    );
    return sets.filter(Boolean);
  }

  // -> { location, sets }
  async function load(filePath, options) {
    const location = await locate(filePath, options);
    return { location, sets: await readSets(location) };
  }

  return { load, locate, readSets };
}

module.exports = {
  ANNOTATIONS_DIR,
  ANNOTATIONS_VERSION,
  annotationDir,
  authorIdOf,
  createAnnotationsSource,
  parseAnnotationFile,
  parseAnnotationFilePath,
  readResolution,
};
