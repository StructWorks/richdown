// Document statistics: characters, lines, and an approximate token count.
//
// The token count is an estimate, not a tokenizer: every model tokenizes
// differently, and shipping a tokenizer would cost megabytes. Counting by
// character class lands close enough to judge the size of a prompt or an
// instruction file:
//
//   ASCII (English, code, Markdown syntax, whitespace)   4 characters per token
//   East Asian wide characters (kana, kanji, hangul,     1 token per character
//     full-width forms) and emoji
//   Other non-ASCII characters (accented Latin,          2 characters per token
//     Cyrillic, Greek, ...)
//
// Zero-width characters (joiners, variation selectors, combining marks) are
// not counted. Shown to users as "~N tokens", always marked as approximate.

const { displayWidth } = require("./markdownStructure");

function estimateTokens(text) {
  let ascii = 0;
  let wide = 0;
  let other = 0;
  for (const character of String(text ?? "")) {
    if (character.codePointAt(0) < 0x80) {
      ascii += 1;
      continue;
    }
    const width = displayWidth(character);
    if (width === 2) {
      wide += 1;
    } else if (width === 1) {
      other += 1;
    }
  }
  return Math.ceil(ascii / 4 + wide + other / 2);
}

// { characters, lines, tokens } for the LF text of a document. Characters are
// Unicode code points without the line breaks.
function computeMarkdownStatistics(text) {
  const source = String(text ?? "");
  let characters = 0;
  for (const character of source) {
    if (character !== "\n" && character !== "\r") {
      characters += 1;
    }
  }
  return {
    characters,
    lines: source === "" ? 0 : source.replace(/\n$/, "").split("\n").length,
    tokens: estimateTokens(source),
  };
}

function formatCount(value) {
  return Number(value).toLocaleString("en-US");
}

// "~1,234 tokens": the tilde marks the count as an estimate.
function formatTokenCount(tokens) {
  return `~${formatCount(tokens)} ${tokens === 1 ? "token" : "tokens"}`;
}

module.exports = {
  computeMarkdownStatistics,
  estimateTokens,
  formatCount,
  formatTokenCount,
};
