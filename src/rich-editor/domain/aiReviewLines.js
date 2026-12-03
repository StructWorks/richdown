// Line rules for the AI review marks in the editor and its Orca host.
//
// Which lines "Mark section as reviewed" covers: a section runs from the
// nearest heading at or above a line to the next heading of the same or a
// higher level (fewer #), or to the end of the document. Lines before the
// first heading form a section of their own. Headings are ATX ("## Title")
// and setext (a line underlined with === or ---); lines inside fenced code
// blocks and front matter are not headings.

const ATX_HEADING = /^ {0,3}(#{1,6})(?:[ \t]|$)/;
const SETEXT_UNDERLINE = /^ {0,3}(=+|-+)[ \t]*$/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const LIST_OR_QUOTE = /^ {0,3}(?:[-+*]|\d{1,9}[.)])(?:[ \t]|$)|^ {0,3}>/;

// -> [{ line, level }] for 0-based lines.
export function findHeadings(lines) {
  const headings = [];
  let fence = null;
  let start = 0;
  if (/^---[ \t]*$/.test(lines[0] ?? "")) {
    const end = lines.findIndex((line, index) => index > 0 && /^(?:---|\.\.\.)[ \t]*$/.test(line));
    if (end > 0) {
      start = end + 1;
    }
  }
  for (let index = start; index < lines.length; index += 1) {
    const line = lines[index];
    const fenceMatch = FENCE.exec(line);
    if (fence) {
      if (
        fenceMatch &&
        fenceMatch[1][0] === fence[0] &&
        fenceMatch[1].length >= fence.length &&
        line.trim() === fenceMatch[1]
      ) {
        fence = null;
      }
      continue;
    }
    if (fenceMatch) {
      fence = fenceMatch[1];
      continue;
    }
    const atx = ATX_HEADING.exec(line);
    if (atx) {
      headings.push({ line: index, level: atx[1].length });
      continue;
    }
    const underline = SETEXT_UNDERLINE.exec(lines[index + 1] ?? "");
    if (
      underline &&
      line.trim() !== "" &&
      !LIST_OR_QUOTE.test(line) &&
      !SETEXT_UNDERLINE.test(line)
    ) {
      headings.push({ line: index, level: underline[1][0] === "=" ? 1 : 2 });
      index += 1;
    }
  }
  return headings;
}

// The section around 0-based `line`, as { from, to } with `to` exclusive.
export function findSectionRange(lines, line) {
  const headings = findHeadings(lines);
  let current = null;
  for (const heading of headings) {
    if (heading.line > line) {
      break;
    }
    current = heading;
  }
  if (!current) {
    const next = headings.find((heading) => heading.line > line);
    return { from: 0, to: next ? next.line : lines.length };
  }
  const next = headings.find(
    (heading) => heading.line > current.line && heading.level <= current.level,
  );
  return { from: current.line, to: next ? next.line : lines.length };
}

// The lines of `nextText` that `previousText` did not have: what an outside
// write (an agent) added or rewrote. Compared as a multiset, ignoring trailing
// whitespace, so lines that only moved do not count; blank lines never do.
// src/host/aiReview.js has the same rule for the extension host, which
// cannot load this module.
export function changedLines(previousText, nextText) {
  const remaining = new Map();
  for (const line of String(previousText ?? "").split("\n")) {
    const key = line.trimEnd();
    remaining.set(key, (remaining.get(key) ?? 0) + 1);
  }
  const changed = [];
  for (const line of String(nextText ?? "").split("\n")) {
    const key = line.trimEnd();
    const count = remaining.get(key) ?? 0;
    if (count > 0) {
      remaining.set(key, count - 1);
    } else if (key.trim() !== "") {
      changed.push(line);
    }
  }
  return changed;
}
