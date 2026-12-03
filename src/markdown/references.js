// Reference links and footnotes.
//
//   [text][ref]  [text][]  [ref]        reference links, with a definition
//   [ref]: https://example.com "Title"  somewhere in the document
//   text[^1]  ...  [^1]: the footnote   footnotes (GitHub, Obsidian)
//   text^[an inline footnote]           inline footnotes (Obsidian, Pandoc)
//
// A reference link only counts when its label is defined, as in CommonMark:
// otherwise "[ref]" is plain bracketed text. Labels match without regard to
// case or runs of whitespace. Footnotes are numbered in the order they are
// first referenced, as GitHub numbers them; inline footnotes take their
// numbers in the same sequence.
//
// DOM-free and line based, so the rich editor and the Richdown diff share it.

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const LINK_DEFINITION =
  /^ {0,3}\[((?:[^\]\\]|\\.)+)\]:[ \t]*(?:<([^>\n]*)>|(\S+))(?:[ \t]+("[^"]*"|'[^']*'|\([^)]*\)))?[ \t]*$/;
const FOOTNOTE_DEFINITION = /^( {0,3})\[\^([^\]\s]+)\]:[ \t]?(.*)$/;

// CommonMark's label matching: case-insensitive, whitespace collapsed.
export function normalizeReferenceLabel(label) {
  return String(label ?? "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
}

// Lines inside fenced code blocks (indexes), which hold no definitions or
// references.
export function findCodeLineIndexes(lines) {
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

// Everything the document defines and references, from its lines:
//
//   links:      Map label -> { label, url, title, line }
//   footnotes:  Map label -> { label, text, line, markerTo }
//   numbers:    Map label -> footnote number, for referenced footnotes
//   firstReference: Map label -> { line, from } of the first reference
//   inlineNumbers:  Map "line:from" -> number of an inline footnote
//   inlineFootnotes: [{ number, text, line, from }]
//   code:       Set of the line indexes inside fenced code blocks
//
// `line` is the index into `lines`.
export function collectReferences(lines) {
  const code = findCodeLineIndexes(lines);
  const links = new Map();
  const footnotes = new Map();
  for (let index = 0; index < lines.length; index += 1) {
    if (code.has(index)) {
      continue;
    }
    const text = lines[index];
    const footnote = FOOTNOTE_DEFINITION.exec(text);
    if (footnote) {
      const label = normalizeReferenceLabel(footnote[2]);
      if (!footnotes.has(label)) {
        const body = [footnote[3]];
        // Indented lines that follow continue the footnote.
        for (let next = index + 1; next < lines.length && /^(?: {4}|\t)\S/.test(lines[next]); next += 1) {
          body.push(lines[next].trim());
        }
        footnotes.set(label, {
          label: footnote[2],
          text: body.join(" ").trim(),
          line: index,
          markerTo: footnote[1].length + footnote[2].length + 4,
        });
      }
      continue;
    }
    const definition = LINK_DEFINITION.exec(text);
    if (definition && !definition[1].startsWith("^")) {
      const label = normalizeReferenceLabel(definition[1]);
      if (label && !links.has(label)) {
        links.set(label, {
          label: definition[1],
          url: definition[2] ?? definition[3],
          title: definition[4] ? definition[4].slice(1, -1) : "",
          line: index,
        });
      }
    }
  }

  const references = { links, footnotes };
  const numbers = new Map();
  const firstReference = new Map();
  const inlineNumbers = new Map();
  const inlineFootnotes = [];
  let next = 1;
  for (let index = 0; index < lines.length; index += 1) {
    if (code.has(index)) {
      continue;
    }
    for (const span of findReferenceSpans(lines[index], references)) {
      if (span.kind === "footnote" && span.defined && !numbers.has(span.key)) {
        numbers.set(span.key, next);
        firstReference.set(span.key, { line: index, from: span.from });
        next += 1;
      } else if (span.kind === "inlineFootnote") {
        inlineNumbers.set(`${index}:${span.from}`, next);
        inlineFootnotes.push({ number: next, text: span.text, line: index, from: span.from });
        next += 1;
      }
    }
  }
  return { links, footnotes, numbers, firstReference, inlineNumbers, inlineFootnotes, code };
}

// The reference links and footnotes on one line, left to right:
//
//   { kind: "footnoteDefinition", from, to, label, key }      "[^1]:" itself
//   { kind: "footnote", from, to, label, key, defined }       "[^1]"
//   { kind: "inlineFootnote", from, to, text, textFrom, textTo }
//   { kind: "link", from, to, textFrom, textTo, key, href, title, form }
//
// `form` is "full" ([text][ref]), "collapsed" ([text][]) or "shortcut"
// ([ref]). Only defined reference links are returned; footnote references
// are returned either way so a missing definition can be shown. Inline code,
// wikilinks, inline links and images are skipped.
export function findReferenceSpans(text, references) {
  const spans = [];
  const source = String(text ?? "");
  const masked = maskSkippedSpans(source);

  const definition = FOOTNOTE_DEFINITION.exec(source);
  let start = 0;
  if (definition) {
    const key = normalizeReferenceLabel(definition[2]);
    const from = definition[1].length;
    const to = from + definition[2].length + 4;
    spans.push({ kind: "footnoteDefinition", from, to, label: definition[2], key });
    start = to;
  } else if (LINK_DEFINITION.test(source)) {
    // A link definition line shows as written.
    return spans;
  }

  const pattern =
    /\^\[((?:[^\][]|\[[^\]]*\])+)\]|\[\^([^\]\s]+)\]|(!?)\[((?:[^\]\\]|\\.)+)\](?:\[((?:[^\]\\]|\\.)*)\])?/g;
  pattern.lastIndex = start;
  for (let match = pattern.exec(masked); match; match = pattern.exec(masked)) {
    const from = match.index;
    const to = from + match[0].length;
    if (match[1] !== undefined) {
      spans.push({
        kind: "inlineFootnote",
        from,
        to,
        text: source.slice(from + 2, to - 1),
        textFrom: from + 2,
        textTo: to - 1,
      });
      continue;
    }
    if (match[2] !== undefined) {
      const key = normalizeReferenceLabel(match[2]);
      spans.push({
        kind: "footnote",
        from,
        to,
        label: match[2],
        key,
        defined: references?.footnotes?.has(key) === true,
      });
      continue;
    }
    if (match[3]) {
      // An image: ![alt][ref] is drawn as written.
      continue;
    }
    const after = masked[to] ?? "";
    const linkText = match[4];
    const explicit = match[5];
    let form;
    let labelText;
    if (explicit === undefined) {
      // "[x](url)" is an inline link and "[x]:" a definition.
      if (after === "(" || after === ":" || after === "[") {
        continue;
      }
      form = "shortcut";
      labelText = linkText;
    } else if (explicit.trim() === "") {
      form = "collapsed";
      labelText = linkText;
    } else {
      form = "full";
      labelText = explicit;
    }
    if (linkText.startsWith("!") && form === "shortcut") {
      // "[!NOTE]" opens a callout.
      continue;
    }
    const key = normalizeReferenceLabel(labelText);
    const target = references?.links?.get(key);
    if (!target) {
      // "[a][b]" without a definition: "[b]" alone may still be one.
      if (form === "full") {
        pattern.lastIndex = from + linkText.length + 2;
      }
      continue;
    }
    spans.push({
      kind: "link",
      from,
      to,
      textFrom: from + 1,
      textTo: from + 1 + linkText.length,
      key,
      href: target.url,
      title: target.title,
      form,
    });
  }
  return spans;
}

// Inline code, wikilinks and inline links/images are blanked out (same
// length), so the reference pattern does not see their brackets.
function maskSkippedSpans(text) {
  const blank = (match) => " ".repeat(match.length);
  return text
    .replace(/(`+)[^`]*?\1/g, blank)
    .replace(/!?\[\[[^[\]\n]+?\]\]/g, blank)
    .replace(/\\[[\]]/g, "  ");
}

// The footnote number to show for a span, or null.
export function footnoteNumber(references, span, lineIndex) {
  if (span.kind === "inlineFootnote") {
    return references?.inlineNumbers?.get(`${lineIndex}:${span.from}`) ?? null;
  }
  if (span.kind === "footnote" || span.kind === "footnoteDefinition") {
    return references?.numbers?.get(span.key) ?? null;
  }
  return null;
}
