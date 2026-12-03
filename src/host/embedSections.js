// What a note embed shows (#51), cut from the embedded note's Markdown:
//
//   ![[note]]             the whole note, without its front matter
//   ![[note#Heading]]     the heading and its section, up to the next
//                         heading of the same or a higher level; "A#B" is
//                         heading B inside heading A
//   ![[note#^id]]         the block marked "^id": the paragraph, list item
//                         (with its nested items), quote or table it ends,
//                         without the marker
//
// The hosts (the VS Code extension, the Orca worker, richdown-web) read the
// note and cut it here, so every host shows the same part. CommonJS so the
// extension host requires it as is.

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/;
// Obsidian block ids: letters, digits and dashes after "^" at the end of a
// line, or alone on the line after the block.
const BLOCK_ID = /(?:^|\s)\^([A-Za-z0-9-]+)\s*$/;

function splitLines(markdown) {
  return String(markdown ?? "").replace(/\r\n?/g, "\n").split("\n");
}

// Line indexes inside fenced code, where headings and ids do not count.
function codeLines(lines) {
  const code = new Set();
  let fence = null;
  lines.forEach((text, index) => {
    const match = FENCE.exec(text);
    if (fence) {
      code.add(index);
      if (match && match[1][0] === fence[0] && match[1].length >= fence.length && !text.slice(match[0].length).trim()) {
        fence = null;
      }
    } else if (match) {
      fence = match[1];
      code.add(index);
    }
  });
  return code;
}

function frontmatterEnd(lines) {
  if (lines[0] !== "---") {
    return 0;
  }
  const end = lines.findIndex((line, index) => index > 0 && (line === "---" || line === "..."));
  return end > 0 ? end + 1 : 0;
}

// Heading text as a reader sees it, for matching: no emphasis, code or link
// syntax, case and spacing ignored.
function normalizeHeading(text) {
  return String(text ?? "")
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/[*_`~=]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function headingsOf(lines) {
  const code = codeLines(lines);
  const headings = [];
  lines.forEach((text, index) => {
    if (code.has(index)) {
      return;
    }
    const match = HEADING.exec(text);
    if (match) {
      headings.push({ line: index, level: match[1].length, text: normalizeHeading(match[2]) });
    }
  });
  return headings;
}

// The lines [from, to) of the section a heading path names, or null.
function findHeadingSection(lines, path) {
  const headings = headingsOf(lines);
  let from = 0;
  let to = lines.length;
  let found = null;
  for (const part of path) {
    const wanted = normalizeHeading(part);
    const heading = headings.find(
      (candidate) => candidate.line >= from && candidate.line < to && candidate.text === wanted,
    );
    if (!heading) {
      return null;
    }
    const next = headings.find(
      (candidate) => candidate.line > heading.line && candidate.level <= heading.level,
    );
    found = heading;
    from = heading.line;
    to = next ? Math.min(next.line, to) : to;
  }
  return found ? { from, to } : null;
}

// The line a block id is on, or -1.
function findBlockIdLine(markdown, id) {
  const lines = Array.isArray(markdown) ? markdown : splitLines(markdown);
  const code = codeLines(lines);
  const wanted = String(id ?? "").replace(/^\^/, "");
  return lines.findIndex((text, index) => {
    if (code.has(index)) {
      return false;
    }
    const match = BLOCK_ID.exec(text);
    return Boolean(match) && match[1] === wanted;
  });
}

// The lines [from, to) of the block marked with `id`, and the line holding
// the marker.
function findBlock(lines, id) {
  const marker = findBlockIdLine(lines, id);
  if (marker < 0) {
    return null;
  }
  const isBlank = (index) => !lines[index]?.trim();
  // "^id" alone on its line marks the block just above it.
  const alone = /^\s*\^[A-Za-z0-9-]+\s*$/.test(lines[marker]);
  let end = alone ? marker - 1 : marker;
  while (alone && end >= 0 && isBlank(end)) {
    end -= 1;
  }
  if (end < 0) {
    return null;
  }
  const listItem = /^(\s*)(?:[-*+]|\d+[.)])\s/.exec(lines[end]);
  if (listItem && !alone) {
    // A list item with the items nested under it.
    const indent = listItem[1].length;
    let to = end + 1;
    while (
      to < lines.length &&
      !isBlank(to) &&
      /^\s*/.exec(lines[to])[0].length > indent
    ) {
      to += 1;
    }
    return { from: end, to, marker };
  }
  let from = end;
  while (from > 0 && !isBlank(from - 1) && !HEADING.test(lines[from - 1])) {
    from -= 1;
  }
  return { from, to: end + 1, marker };
}

// { found, markdown } for an embed's subpath ("" for the whole note).
function extractEmbedSection(markdown, subpath = "") {
  const lines = splitLines(markdown);
  const target = String(subpath ?? "").trim();
  if (!target) {
    return { found: true, markdown: lines.slice(frontmatterEnd(lines)).join("\n").trim() };
  }
  if (target.startsWith("^")) {
    const block = findBlock(lines, target.slice(1));
    if (!block) {
      return { found: false, markdown: "" };
    }
    const body = lines
      .slice(block.from, block.to)
      .filter((_, offset) => block.from + offset !== block.marker || !/^\s*\^[A-Za-z0-9-]+\s*$/.test(lines[block.marker]))
      .map((text, offset) => (block.from + offset === block.marker ? text.replace(BLOCK_ID, "") : text));
    return { found: true, markdown: body.join("\n").trim() };
  }
  const section = findHeadingSection(lines, target.split("#").filter(Boolean));
  if (!section) {
    return { found: false, markdown: "" };
  }
  return { found: true, markdown: lines.slice(section.from, section.to).join("\n").trim() };
}

// Rewrites the relative link and image targets of an embedded note so they
// work from the document it is embedded in. Folders are "/" paths.
function rebaseRelativeLinks(markdown, fromFolder, toFolder) {
  const from = toSlashes(fromFolder);
  const to = toSlashes(toFolder);
  if (from === to) {
    return markdown;
  }
  return String(markdown).replace(
    /(!?\[[^\]\n]*\]\()(<[^>\n]+>|[^)\s]+)/g,
    (match, opening, target) => {
      const angle = target.startsWith("<");
      const raw = angle ? target.slice(1, -1) : target;
      if (/^(?:[a-z][\w+.-]*:|#|\/)/i.test(raw)) {
        return match;
      }
      const rebased = relativePath(to, joinPath(from, raw));
      return `${opening}${angle ? `<${rebased}>` : rebased}`;
    },
  );
}

function toSlashes(value) {
  return String(value ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
}

function joinPath(folder, relative) {
  const segments = folder.split("/");
  for (const part of relative.split("/")) {
    if (part === "..") {
      if (segments.length > 1) {
        segments.pop();
      }
    } else if (part !== "." && part !== "") {
      segments.push(part);
    }
  }
  return segments.join("/");
}

function relativePath(fromFolder, filePath) {
  const from = fromFolder.split("/").filter(Boolean);
  const to = filePath.split("/").filter(Boolean);
  let common = 0;
  while (common < from.length && common < to.length && from[common] === to[common]) {
    common += 1;
  }
  return [...from.slice(common).map(() => ".."), ...to.slice(common)].join("/") || ".";
}

module.exports = {
  extractEmbedSection,
  findBlockIdLine,
  normalizeHeading,
  rebaseRelativeLinks,
};
