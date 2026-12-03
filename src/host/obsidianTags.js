// Obsidian tags: #tag and nested #parent/child.
//
// A tag starts at the beginning of a line or after whitespace, and is made of
// letters, digits, "_", "-" and "/", with at least one character that is not
// a digit (#2024 is not a tag). So a heading's "# ", a URL's "#anchor" and
// "&#123;" are not tags. Code is left out by the callers that know where it
// is (the editor's syntax tree, documentTags below for fenced code).
//
// CommonJS so the extension host can require it as is; the rich editor and
// the Orca worker import it through their bundlers.

const TAG = /(^|\s)#([\p{L}\p{N}\p{M}_\-/]+)/gu;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;

function isTagName(name) {
  return /[^\p{N}/]/u.test(name) && !/^\/|\/\/|^-+$/u.test(name);
}

// The tags on a line of text: [{ from, to, tag }], where from..to covers the
// "#" and the name. Inline code spans are skipped.
function findTags(text) {
  const source = String(text ?? "");
  const masked = source.replace(/(`+)[^`]*?\1/g, (match) => " ".repeat(match.length));
  const tags = [];
  for (const match of masked.matchAll(TAG)) {
    const name = match[2].replace(/\/+$/, "");
    if (!isTagName(name)) {
      continue;
    }
    const from = match.index + match[1].length;
    tags.push({ from, to: from + 1 + name.length, tag: name });
  }
  return tags;
}

// Every tag a document uses, for completion: the #tags in its text (outside
// fenced code) and the `tags` (or `tag`) of its YAML front matter.
function documentTags(markdown) {
  const lines = String(markdown ?? "").split(/\r?\n/);
  const tags = new Set();
  let index = 0;
  if (lines[0] === "---") {
    const end = lines.indexOf("---", 1);
    if (end > 0) {
      for (const tag of frontmatterTags(lines.slice(1, end))) {
        tags.add(tag);
      }
      index = end + 1;
    }
  }
  let fence = null;
  for (; index < lines.length; index += 1) {
    const text = lines[index];
    const match = FENCE.exec(text);
    if (fence) {
      if (match && match[1][0] === fence[0] && match[1].length >= fence.length) {
        fence = null;
      }
      continue;
    }
    if (match) {
      fence = match[1];
      continue;
    }
    for (const found of findTags(text)) {
      tags.add(found.tag);
    }
  }
  return [...tags];
}

// `tags: [a, b]`, `tags: a, b`, or a YAML list under `tags:`.
function frontmatterTags(lines) {
  const tags = [];
  for (let index = 0; index < lines.length; index += 1) {
    const key = /^(tags?|aliases?)\s*:\s*(.*)$/i.exec(lines[index]);
    if (!key || !/^tags?$/i.test(key[1])) {
      continue;
    }
    const inline = key[2].trim().replace(/^\[|\]$/g, "");
    if (inline) {
      tags.push(...inline.split(/[,\s]+/));
      continue;
    }
    for (let next = index + 1; next < lines.length; next += 1) {
      const item = /^\s*-\s+(.+)$/.exec(lines[next]);
      if (!item) {
        break;
      }
      tags.push(item[1]);
    }
  }
  return tags
    .map((tag) => tag.trim().replace(/^["']|["']$/g, "").replace(/^#/, ""))
    .filter((tag) => tag && isTagName(tag));
}

module.exports = {
  documentTags,
  findTags,
};
