// Math written the way GitHub reads it.
//
//   inline:  $E = mc^2$   $`E = mc^2`$
//   blocks:  $$            $$ E = mc^2 $$    ```math
//            E = mc^2                        E = mc^2
//            $$                              ```
//
// GitHub only takes $...$ for math when it cannot be money or prose: the
// opening $ is followed by a non-space, the closing $ follows a non-space and
// is not followed by a digit or a letter, and an escaped \$ is a dollar sign.
// So "$5 and $10" stays text. Code is never math.
//
// DOM-free and line based, so the rich editor, the Richdown diff and the
// export check share it.

import { findCodeLineIndexes } from "./references.js";

const FENCE = /^( {0,3})(`{3,}|~{3,})\s*([^\s`]*)/;

// The inline math on a line: [{ from, to, tex, texFrom, texTo }], where
// from..to covers the delimiters.
export function findInlineMath(text) {
  const source = String(text ?? "");
  if (!source.includes("$")) {
    return [];
  }
  const found = [];
  const masked = maskCode(source);
  let index = 0;
  while (index < masked.length) {
    const start = masked.indexOf("$", index);
    if (start < 0) {
      break;
    }
    if (isEscaped(masked, start) || masked[start + 1] === "$") {
      // "\$" is a dollar sign and "$$" belongs to display math.
      index = start + (masked[start + 1] === "$" ? 2 : 1);
      continue;
    }
    // $`...`$: the backticks let the math hold anything.
    if (source[start + 1] === "`") {
      const close = source.indexOf("`$", start + 2);
      if (close > start + 1) {
        found.push({
          from: start,
          to: close + 2,
          tex: source.slice(start + 2, close),
          texFrom: start + 2,
          texTo: close,
        });
        index = close + 2;
        continue;
      }
    }
    if (!masked[start + 1] || /\s/.test(masked[start + 1])) {
      index = start + 1;
      continue;
    }
    const end = findClosingDollar(masked, start + 1);
    if (end < 0) {
      index = start + 1;
      continue;
    }
    found.push({
      from: start,
      to: end + 1,
      tex: source.slice(start + 1, end),
      texFrom: start + 1,
      texTo: end,
    });
    index = end + 1;
  }
  return found;
}

function findClosingDollar(text, from) {
  for (let index = from; index < text.length; index += 1) {
    if (text[index] !== "$" || isEscaped(text, index)) {
      continue;
    }
    if (text[index + 1] === "$") {
      return -1;
    }
    if (/\s/.test(text[index - 1])) {
      // "$5 and $10": a $ after a space does not close, and the math cannot
      // continue past it either.
      return -1;
    }
    if (/[\p{N}\p{L}]/u.test(text[index + 1] ?? "")) {
      return -1;
    }
    return index;
  }
  return -1;
}

function isEscaped(text, index) {
  let backslashes = 0;
  for (let position = index - 1; position >= 0 && text[position] === "\\"; position -= 1) {
    backslashes += 1;
  }
  return backslashes % 2 === 1;
}

function maskCode(text) {
  return text.replace(/(`+)[^`]*?\1/g, (match, _ticks, offset) =>
    // $`...`$ is math, not code.
    text[offset - 1] === "$" ? match : " ".repeat(match.length),
  );
}

// The math blocks of a document, from its lines:
// [{ fromLine, toLine, tex, kind: "dollars" | "fence", closed }], with line
// indexes. An unclosed block is not math yet (it is still being typed).
export function findMathBlocks(lines) {
  const blocks = [];
  let fence = null;
  for (let index = 0; index < lines.length; index += 1) {
    const text = lines[index];
    const fenceMatch = FENCE.exec(text);
    if (fence) {
      if (
        fenceMatch &&
        fenceMatch[2][0] === fence.marker[0] &&
        fenceMatch[2].length >= fence.marker.length &&
        !text.slice(fenceMatch[0].length).trim() &&
        !fenceMatch[3]
      ) {
        if (fence.math) {
          blocks.push({
            fromLine: fence.line,
            toLine: index,
            tex: lines.slice(fence.line + 1, index).join("\n"),
            kind: "fence",
          });
        }
        fence = null;
      }
      continue;
    }
    if (fenceMatch) {
      fence = { marker: fenceMatch[2], line: index, math: fenceMatch[3].toLowerCase() === "math" };
      continue;
    }
    const single = /^ {0,3}\$\$(.+?)\$\$\s*$/.exec(text);
    if (single && single[1].trim()) {
      blocks.push({ fromLine: index, toLine: index, tex: single[1].trim(), kind: "dollars" });
      continue;
    }
    const open = /^ {0,3}\$\$(.*)$/.exec(text);
    if (!open || open[1].includes("$$")) {
      continue;
    }
    for (let end = index + 1; end < lines.length; end += 1) {
      const close = /^(.*?)\$\$\s*$/.exec(lines[end]);
      if (close) {
        blocks.push({
          fromLine: index,
          toLine: end,
          tex: [open[1], ...lines.slice(index + 1, end), close[1]].join("\n").trim(),
          kind: "dollars",
        });
        index = end;
        break;
      }
      if (!lines[end].trim()) {
        // A blank line ends the paragraph the $$ opened.
        break;
      }
    }
  }
  return blocks;
}

// Whether a document has any math, to decide whether to load KaTeX.
export function containsMath(markdown) {
  const text = String(markdown ?? "");
  if (!text.includes("$") && !/^ {0,3}(`{3,}|~{3,})\s*math\b/im.test(text)) {
    return false;
  }
  const lines = text.split(/\r?\n/);
  if (findMathBlocks(lines).length > 0) {
    return true;
  }
  const code = findCodeLineIndexes(lines);
  return lines.some((line, index) => !code.has(index) && findInlineMath(line).length > 0);
}
