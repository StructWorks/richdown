// Where a pasted or dropped image is saved, and under what name (#52).
//
// The rich editor sends the image's bytes with "saveAttachment"; the host
// saves them and answers with the path to link. These helpers hold the
// decisions both hosts (the VS Code extension, the Orca worker) share, with
// paths as plain "/" strings so they work for file system paths and for URI
// paths alike.
//
//   location "documentFolder"   next to the document
//            "subfolder"        in `subfolder` under the document's folder
//            "workspaceFolder"  in `workspaceFolder` under the workspace
//
// Pasted images are named like Obsidian names them ("Pasted image
// 20261203093000.png"); dropped files keep their name. A name that is taken
// gets " 1", " 2", ... before its extension.

const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;

const EXTENSIONS = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/svg+xml": "svg",
  "image/bmp": "bmp",
  "image/avif": "avif",
  "image/tiff": "tiff",
  "image/x-icon": "ico",
  "image/vnd.microsoft.icon": "ico",
};

// Extensions that name the same image type.
const EXTENSION_ALIASES = {
  jpg: ["jpg", "jpeg"],
  tiff: ["tiff", "tif"],
};

const LOCATIONS = ["documentFolder", "subfolder", "workspaceFolder"];

function normalizeAttachmentSettings(settings = {}) {
  return {
    location: LOCATIONS.includes(settings.location) ? settings.location : "subfolder",
    subfolder: cleanFolder(settings.subfolder, "assets"),
    workspaceFolder: cleanFolder(settings.workspaceFolder, "attachments"),
  };
}

// A relative folder without "..", "." or empty segments, so a setting cannot
// point outside the folder it is relative to.
function cleanFolder(value, fallback) {
  const segments = String(value ?? "")
    .split(/[\\/]+/)
    .map((segment) => segment.trim())
    .filter((segment) => segment && segment !== "." && segment !== "..");
  return segments.length > 0 ? segments.join("/") : fallback;
}

// The folder (a "/" path) to save into. Without a workspace, the workspace
// folder setting falls back to the subfolder under the document's folder.
function attachmentFolder({ documentFolder, workspaceRoot, settings }) {
  const { location, subfolder, workspaceFolder } = normalizeAttachmentSettings(settings);
  const base = trimSlash(documentFolder);
  if (location === "documentFolder") {
    return base;
  }
  if (location === "workspaceFolder" && workspaceRoot) {
    return `${trimSlash(workspaceRoot)}/${workspaceFolder}`;
  }
  return `${base}/${subfolder}`;
}

function extensionForMimeType(mimeType) {
  return EXTENSIONS[String(mimeType ?? "").toLowerCase()] ?? null;
}

function isImageMimeType(mimeType) {
  return extensionForMimeType(mimeType) !== null;
}

// "Pasted image 20261203093000.png", in local time like Obsidian.
function pastedImageName(date, mimeType) {
  const pad = (value) => String(value).padStart(2, "0");
  const stamp = `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}${pad(
    date.getHours(),
  )}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
  return `Pasted image ${stamp}.${extensionForMimeType(mimeType) ?? "png"}`;
}

// A dropped file's own name, made safe for every file system: no folders,
// no characters Windows refuses, and an image extension.
function sanitizeAttachmentName(name, mimeType) {
  const base = String(name ?? "")
    .split(/[\\/]/)
    .pop()
    // eslint-disable-next-line no-control-regex
    .replace(/[<>:"|?*\u0000-\u001f]/g, "-")
    .replace(/^[.\s]+|[.\s]+$/g, "")
    .slice(0, 180);
  const extension = extensionForMimeType(mimeType) ?? "png";
  // The extension always follows the image type, so a dropped "page.html"
  // sent as an image cannot be saved as a page.
  const dot = base.lastIndexOf(".");
  const stem = dot > 0 ? base.slice(0, dot) : base;
  const own = dot > 0 ? base.slice(dot + 1).toLowerCase() : "";
  if (!stem) {
    return `image.${extension}`;
  }
  return (EXTENSION_ALIASES[extension] ?? [extension]).includes(own)
    ? base
    : `${stem}.${extension}`;
}

// The first of "name.png", "name 1.png", "name 2.png", ... for which
// `isTaken(name)` is false.
async function uniqueAttachmentName(name, isTaken) {
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const extension = dot > 0 ? name.slice(dot) : "";
  for (let index = 0; index < 10000; index += 1) {
    const candidate = index === 0 ? name : `${stem} ${index}${extension}`;
    if (!(await isTaken(candidate))) {
      return candidate;
    }
  }
  throw new Error(`No free name for ${name}.`);
}

// The path a Markdown link in the document uses for the saved file:
// relative, with "/" and spaces as %20 (like Obsidian and VS Code write them).
function attachmentLinkPath(documentFolder, filePath) {
  const from = trimSlash(documentFolder).split("/").filter(Boolean);
  const to = trimSlash(filePath).split("/").filter(Boolean);
  let common = 0;
  while (common < from.length && common < to.length && from[common] === to[common]) {
    common += 1;
  }
  const relative = [...from.slice(common).map(() => ".."), ...to.slice(common)].join("/");
  return relative.replace(/%/g, "%25").replace(/ /g, "%20").replace(/\(/g, "%28").replace(/\)/g, "%29");
}

// Decodes and checks what the editor sent: { bytes, mimeType } or throws.
function decodeAttachment({ data, mimeType }) {
  if (!isImageMimeType(mimeType)) {
    throw new Error("Only images can be pasted or dropped.");
  }
  if (typeof data !== "string" || data.length === 0) {
    throw new Error("The image is empty.");
  }
  if (data.length > Math.ceil((MAX_ATTACHMENT_BYTES * 4) / 3) + 4) {
    throw new Error(`The image is larger than ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB.`);
  }
  const bytes = Buffer.from(data, "base64");
  if (bytes.length === 0 || bytes.length > MAX_ATTACHMENT_BYTES) {
    throw new Error(`The image is empty or larger than ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB.`);
  }
  return { bytes, mimeType: String(mimeType).toLowerCase() };
}

// The file name to save as, for a pasted (source "paste") or dropped image.
function attachmentFileName({ name, mimeType, source, now = new Date() }) {
  return source === "drop" && name
    ? sanitizeAttachmentName(name, mimeType)
    : pastedImageName(now, mimeType);
}

function trimSlash(value) {
  return String(value ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
}

module.exports = {
  MAX_ATTACHMENT_BYTES,
  attachmentFileName,
  attachmentFolder,
  attachmentLinkPath,
  decodeAttachment,
  extensionForMimeType,
  isImageMimeType,
  normalizeAttachmentSettings,
  pastedImageName,
  sanitizeAttachmentName,
  uniqueAttachmentName,
};
