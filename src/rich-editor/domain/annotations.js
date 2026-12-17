// Red-pen annotations and typed comments, as Richdown on the web and the
// iPad write them (`.richdown/annotations/<file>/<writer>.json`, read by the
// host in src/host/annotations.js), placed on the document for the overlay
// (presentation/codemirror/annotationLayer.js).
//
// Each annotation belongs to a block of the document (a heading, a
// paragraph, a list item, a table…), found again by its text, and its
// strokes are measured in the block's width from the block's top-left
// corner: points are a flat list of x, y and pressure (0–1). The rules here
// are richdown-web's (src/mobile/annotations.js, annotationComments.js and
// sketch.js there), so a note lands on the same block in every Richdown.
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";

// The anchor keeps this much of a block's text.
const ANCHOR_TEXT = 200;
// How alike a block's text must still be (0–1) to keep an annotation whose
// block was edited.
export const MIN_SIMILARITY = 0.6;
// Characters either side of a quoted passage that a comment keeps.
const QUOTE_CONTEXT = 24;
const LISTS = new Set(["BulletList", "OrderedList"]);
const HEADING = /^(ATXHeading\d|SetextHeading\d)$/;
// Parsed parts of a document that aren't blocks of their own.
const NOT_BLOCKS = new Set([
  "LinkReference",
  "Comment",
  "CommentBlock",
  "ProcessingInstructionBlock",
]);

/**
 * The blocks of the document an annotation can belong to, in order. Lists
 * are split into their items; everything else is a block as parsed.
 *
 * The Rich Editor parses Markdown inside `yamlFrontmatter`, whose tree has
 * the front matter and the Markdown's own `Document` under its top node, so
 * the blocks are the children of that inner `Document` (with or without
 * front matter); the front matter itself is never a block.
 *
 * @param {import("@codemirror/state").EditorState} state
 * @returns {Array<{ from: number, to: number, type: string, text: string, section: string }>}
 */
export function documentBlocks(state) {
  const tree =
    ensureSyntaxTree(state, state.doc.length, 500) ?? syntaxTree(state);
  const top = tree.topNode.getChild("Document") ?? tree.topNode;
  const blocks = [];
  let section = "";
  const add = (node, type) => {
    blocks.push({
      from: node.from,
      to: node.to,
      type,
      text: blockText(state.doc.sliceString(node.from, node.to)),
      section,
    });
  };
  for (let node = top.firstChild; node; node = node.nextSibling) {
    if (NOT_BLOCKS.has(node.name) || node.name === "Frontmatter") continue;
    if (LISTS.has(node.name)) {
      for (let item = node.firstChild; item; item = item.nextSibling) {
        if (item.name === "ListItem") add(item, "ListItem");
      }
      continue;
    }
    add(node, node.name);
    if (HEADING.test(node.name)) section = blocks[blocks.length - 1].text;
  }
  return blocks;
}

function blockText(text) {
  return text.replace(/\s+/g, " ").trim().slice(0, ANCHOR_TEXT);
}

/** The anchor that finds `blocks[index]` again. */
export function anchorFor(blocks, index) {
  const block = blocks[index];
  const occurrence = blocks
    .slice(0, index)
    .filter((other) => other.text === block.text).length;
  return { type: block.type, text: block.text, section: block.section, occurrence };
}

/**
 * The block each annotation belongs to now: its index in `blocks`, or null
 * when it can't be found (an orphan, listed rather than dropped). The same
 * text is found first (the `occurrence`-th of several alike); failing that,
 * the most alike block (Dice's coefficient ≥ MIN_SIMILARITY), ties going to
 * a block of the same type under the same heading.
 *
 * @returns {Array<number | null>} in the order of `annotations`.
 */
export function placeAnnotations(blocks, annotations) {
  const byText = new Map();
  blocks.forEach((block, index) => {
    if (!byText.has(block.text)) byText.set(block.text, []);
    byText.get(block.text).push(index);
  });
  return annotations.map(({ anchor }) => {
    const text = String(anchor?.text ?? "");
    const same = byText.get(text);
    if (same) return same[Math.min(anchor.occurrence ?? 0, same.length - 1)];
    let best = null;
    let bestScore = 0;
    blocks.forEach((block, index) => {
      const score = similarity(block.text, text);
      if (score < MIN_SIMILARITY) return;
      const ranked =
        score +
        (block.type === anchor?.type ? 0.01 : 0) +
        (block.section === anchor?.section ? 0.01 : 0);
      if (ranked > bestScore) {
        best = index;
        bestScore = ranked;
      }
    });
    return best;
  });
}

/**
 * How alike two texts are, 0–1: the share of their pairs of letters in
 * common (Dice's coefficient), which works the same for Japanese and
 * English.
 */
export function similarity(a, b) {
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const pairs = new Map();
  for (let index = 0; index < a.length - 1; index += 1) {
    const pair = a.slice(index, index + 2);
    pairs.set(pair, (pairs.get(pair) ?? 0) + 1);
  }
  let shared = 0;
  for (let index = 0; index < b.length - 1; index += 1) {
    const pair = b.slice(index, index + 2);
    const count = pairs.get(pair) ?? 0;
    if (count > 0) {
      pairs.set(pair, count - 1);
      shared += 1;
    }
  }
  return (2 * shared) / (a.length - 1 + (b.length - 1));
}

export function isComment(annotation) {
  return annotation?.kind === "comment";
}

/**
 * Where a quoted passage is now, in or just after `block`: `{ from, to }` in
 * the document, or null when the passage isn't there any more. Of several
 * places with the same text, the one whose text either side is most like
 * the quote's `prefix` and `suffix`.
 *
 * @param {import("@codemirror/state").Text} doc
 * @param {{ from: number, to: number }} block
 * @param {{ exact: string, prefix?: string, suffix?: string }} mark
 */
export function findQuote(doc, block, mark) {
  const exact = mark?.exact ?? "";
  if (!exact || !block) return null;
  const start = block.from;
  const end = Math.min(doc.length, block.to + exact.length);
  const text = doc.sliceString(start, end);
  let best = null;
  let bestScore = -1;
  for (
    let at = text.indexOf(exact);
    at !== -1 && at < block.to - start + 1;
    at = text.indexOf(exact, at + 1)
  ) {
    const from = start + at;
    const to = from + exact.length;
    const score =
      commonSuffix(doc.sliceString(Math.max(0, from - QUOTE_CONTEXT), from), mark.prefix ?? "") +
      commonPrefix(doc.sliceString(to, Math.min(doc.length, to + QUOTE_CONTEXT)), mark.suffix ?? "");
    if (score > bestScore) {
      best = { from, to };
      bestScore = score;
    }
  }
  return best;
}

function commonSuffix(a, b) {
  let n = 0;
  while (n < a.length && n < b.length && a[a.length - 1 - n] === b[b.length - 1 - n]) n += 1;
  return n;
}

function commonPrefix(a, b) {
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) n += 1;
  return n;
}

/**
 * A resolution in a few words: "✓ Fixed: Removed “very”." The comment is
 * cut to `max` characters, if given.
 */
export function describeResolution(resolution, { max = Infinity } = {}) {
  if (!resolution) return "";
  const status =
    resolution.status === "fixed"
      ? "✓ Fixed"
      : resolution.status === "declined"
        ? "✕ Declined"
        : `✓ ${capitalize(resolution.status)}`;
  const comment = resolution.comment ?? "";
  if (!comment) return status;
  const shown = comment.length > max ? `${comment.slice(0, max).trimEnd()}…` : comment;
  return `${status}: ${shown}`;
}

function capitalize(word) {
  return word ? word[0].toUpperCase() + word.slice(1) : "Resolved";
}

/**
 * A stroke's width at a point, from its width and the pressure there: a
 * little over half as wide at the lightest touch, half again as wide when
 * pressed hard.
 */
export function strokeWidth(width, pressure) {
  const p = Number.isFinite(pressure) ? Math.min(Math.max(pressure, 0), 1) : 0.5;
  return width * (0.6 + 0.9 * Math.sqrt(p));
}

/**
 * The outline of a stroke through `points` ({ x, y, width } in pixels), as
 * the `d` of an SVG path to fill: both sides of the line joined by round
 * caps, or a dot when the stroke hardly moves.
 */
export function strokeOutline(points) {
  const list = points.filter((point) =>
    [point.x, point.y, point.width].every(Number.isFinite),
  );
  if (!list.length) return "";
  const spread = Math.max(
    ...list.map((point) => Math.hypot(point.x - list[0].x, point.y - list[0].y)),
  );
  if (spread < 0.5) {
    const radius = Math.max(list[0].width / 2, 0.5);
    const { x, y } = list[0];
    return `M${num(x - radius)} ${num(y)}${arcTo({ x: x + radius, y }, radius)}${arcTo({ x: x - radius, y }, radius)}Z`;
  }
  return outlinePath(dropRepeats(list));
}

function outlinePath(points) {
  const left = [];
  const right = [];
  points.forEach((point, index) => {
    const before = points[Math.max(index - 1, 0)];
    const after = points[Math.min(index + 1, points.length - 1)];
    const length = Math.hypot(after.x - before.x, after.y - before.y) || 1;
    const normal = { x: -(after.y - before.y) / length, y: (after.x - before.x) / length };
    const radius = Math.max(point.width / 2, 0.25);
    left.push({ x: point.x + normal.x * radius, y: point.y + normal.y * radius, radius });
    right.push({ x: point.x - normal.x * radius, y: point.y - normal.y * radius, radius });
  });
  const end = left.length - 1;
  return [
    `M${num(left[0].x)} ${num(left[0].y)}`,
    smoothThrough(left),
    arcTo(right[end], left[end].radius),
    smoothThrough([...right].reverse()),
    arcTo(left[0], left[0].radius),
    "Z",
  ]
    .filter(Boolean)
    .join("");
}

// Quadratic curves through the midpoints, so the outline doesn't zigzag.
function smoothThrough(points) {
  if (points.length < 2) return "";
  let path = "";
  for (let index = 1; index < points.length - 1; index += 1) {
    const point = points[index];
    const next = points[index + 1];
    path += `Q${num(point.x)} ${num(point.y)} ${num((point.x + next.x) / 2)} ${num((point.y + next.y) / 2)}`;
  }
  const last = points[points.length - 1];
  return `${path}L${num(last.x)} ${num(last.y)}`;
}

function arcTo(point, radius) {
  return `A${num(radius)} ${num(radius)} 0 0 0 ${num(point.x)} ${num(point.y)}`;
}

function dropRepeats(points) {
  return points.filter(
    (point, index) =>
      index === 0 ||
      Math.hypot(point.x - points[index - 1].x, point.y - points[index - 1].y) >= 0.05,
  );
}

function num(value, digits = 1) {
  return String(Number(value.toFixed(digits)));
}

/**
 * The sets the host sent (`[{ author: { id, name }, annotations }]`),
 * checked enough to draw: sets without annotations are dropped.
 */
export function normalizeAnnotationSets(sets) {
  if (!Array.isArray(sets)) return [];
  return sets
    .filter(
      (set) =>
        set &&
        typeof set === "object" &&
        Array.isArray(set.annotations) &&
        set.annotations.length > 0,
    )
    .map((set) => ({
      author: {
        id: String(set.author?.id ?? ""),
        name: String(set.author?.name ?? ""),
      },
      annotations: set.annotations.filter(
        (annotation) =>
          annotation &&
          typeof annotation.id === "string" &&
          annotation.anchor &&
          typeof annotation.anchor === "object",
      ).map((annotation) => ({
        ...annotation,
        strokes: Array.isArray(annotation.strokes) ? annotation.strokes : [],
      })),
    }))
    .filter((set) => set.annotations.length > 0);
}
