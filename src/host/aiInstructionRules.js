// Lint rules for AI agent instruction files: CLAUDE.md, AGENTS.md, SKILL.md,
// .github/copilot-instructions.md, and the like (see defaultAiInstructionFiles).
//
// The rules are defined in src/host/markdownLinter.js and only run on a file
// whose path matches one of the instruction file patterns, which
// .richdownrc.json can replace with "lint": { "aiInstructions": { "files": [...] } }.
//
// This module stays free of `vscode` and of the file system, so other hosts
// (the Orca plugin, richdown-web's MCP server) run the same rules. What a rule
// needs to know about the file comes from lintMarkdown's third argument:
//
//   filePath         absolute path of the linted file; without it no rule here runs
//   workspaceRoot    absolute path of the workspace folder, a second base for
//                    relative references
//   homeDir          the user's home folder, for "@~/..." imports
//   fileExists(p)    true when an absolute path exists (file or folder); without
//                    it broken references are not checked
//   aiInstructionFiles  the patterns that pick instruction files
//
// Paths may use "/" or "\"; the paths passed to fileExists use "/", which every
// file system API accepts, Windows included.

const { estimateTokens, formatCount } = require("./markdownStatistics");
const { maskInlineCode, measureIndent } = require("./markdownStructure");

// A pattern without "/" matches the file name; one with "/" matches the end of
// the path, so ".github/copilot-instructions.md" matches that file in any
// workspace. "*" and "?" stay within one folder, "**/" spans folders, and
// "{a,b}" is either. Matching ignores case.
const defaultAiInstructionFiles = [
  "CLAUDE.md",
  "CLAUDE.local.md",
  "AGENTS.md",
  "AGENT.md",
  "GEMINI.md",
  "SKILL.md",
  ".github/copilot-instructions.md",
  ".github/instructions/*.instructions.md",
  ".claude/agents/*.md",
  ".claude/commands/**/*.md",
  ".cursor/rules/**/*.{md,mdc}",
  ".windsurf/rules/*.md",
];

// Extensions an "@name.ext" import without a folder must end with, so a
// mention such as "@john.doe" is not taken for a file.
const knownExtensions = new Set(
  (
    "md mdc mdx markdown txt rst adoc json jsonc json5 yaml yml toml ini cfg conf env xml csv tsv " +
    "js mjs cjs jsx ts mts cts tsx vue svelte astro css scss sass less html htm " +
    "py rb go rs java kt kts swift dart c h cc cpp hpp cs fs php pl lua r sql graphql gql proto " +
    "sh bash zsh fish ps1 bat cmd gradle lock dockerfile makefile tf hcl nix"
  ).split(" "),
);

const globCache = new Map();

function toSlashes(filePath) {
  return String(filePath).replace(/\\/g, "/");
}

function baseName(filePath) {
  const normalized = toSlashes(filePath).replace(/\/+$/, "");
  return normalized.slice(normalized.lastIndexOf("/") + 1);
}

// "/", "C:/", or "//server/share/" for an absolute path; "" for a relative one.
function pathRoot(filePath) {
  const normalized = toSlashes(filePath);
  const match = /^(?:[A-Za-z]:\/|\/\/[^/]+\/[^/]+\/?|\/)/.exec(normalized);
  return match ? match[0].replace(/\/?$/, "/") : "";
}

function isAbsolutePath(filePath) {
  return pathRoot(filePath) !== "";
}

// Joins and normalizes paths with "/", resolving "." and "..". A segment that
// is absolute starts over from its root.
function joinPath(...parts) {
  let root = "";
  let segments = [];
  for (const part of parts) {
    const normalized = toSlashes(part);
    const partRoot = pathRoot(normalized);
    if (partRoot) {
      root = partRoot;
      segments = [];
    }
    for (const segment of normalized.slice(partRoot.length).split("/")) {
      if (segment === "" || segment === ".") {
        continue;
      }
      if (segment === "..") {
        if (segments.length > 0 && segments.at(-1) !== "..") {
          segments.pop();
        } else if (!root) {
          segments.push(segment);
        }
        continue;
      }
      segments.push(segment);
    }
  }
  return root + segments.join("/");
}

function parentPath(filePath) {
  return joinPath(filePath, "..");
}

// Glob patterns come from .richdownrc.json in the repository, so they are
// matched without regular expressions, in time bounded by the sizes of the
// pattern and the path: braces are expanded (to at most MAX_GLOB_EXPANSIONS
// patterns), "**" segments are matched over path segments with a memo, and
// "*" and "?" within a segment by a wildcard scan that never backtracks more
// than once per star.
const MAX_GLOB_LENGTH = 256;
const MAX_GLOB_EXPANSIONS = 32;
const MAX_PATH_SEGMENTS = 64;

// A pattern as lists of lower-case segments, one list per brace expansion;
// an empty list for a pattern that cannot match.
function compileGlob(pattern) {
  const key = String(pattern);
  if (globCache.has(key)) {
    return globCache.get(key);
  }
  const glob = toSlashes(key).replace(/^\.\//, "").replace(/^\/+/, "").toLowerCase();
  const compiled =
    glob.length > MAX_GLOB_LENGTH
      ? []
      : expandBraces(glob).map((expanded) =>
          expanded
            .split("/")
            .filter((segment) => segment !== "")
            // "***" is "**"; repeated "**" segments are one.
            .map((segment) => (/^\*{2,}$/.test(segment) ? "**" : segment.replace(/\*{2,}/g, "*")))
            .filter((segment, index, all) => !(segment === "**" && all[index - 1] === "**")),
        );
  globCache.set(key, compiled);
  return compiled;
}

// "{a,b}x{c,d}" -> ["axc", "axd", "bxc", "bxd"]; an unbalanced or too large
// expansion yields nothing.
function expandBraces(glob) {
  let results = [""];
  let index = 0;
  while (index < glob.length) {
    const open = glob.indexOf("{", index);
    if (open < 0) {
      results = results.map((prefix) => prefix + glob.slice(index));
      break;
    }
    const close = glob.indexOf("}", open);
    if (close < 0 || glob.slice(open + 1, close).includes("{")) {
      return [];
    }
    const literal = glob.slice(index, open);
    const options = glob.slice(open + 1, close).split(",");
    if (results.length * options.length > MAX_GLOB_EXPANSIONS) {
      return [];
    }
    results = results.flatMap((prefix) => options.map((option) => prefix + literal + option));
    index = close + 1;
  }
  return results.some((result) => result.includes("}")) ? [] : results;
}

// Whether `text` matches a segment pattern of "*" and "?".
function matchSegment(pattern, text) {
  let p = 0;
  let t = 0;
  let star = -1;
  let resume = 0;
  while (t < text.length) {
    if (p < pattern.length && (pattern[p] === "?" || pattern[p] === text[t])) {
      p += 1;
      t += 1;
    } else if (p < pattern.length && pattern[p] === "*") {
      star = p;
      resume = t;
      p += 1;
    } else if (star >= 0) {
      p = star + 1;
      resume += 1;
      t = resume;
    } else {
      return false;
    }
  }
  while (p < pattern.length && pattern[p] === "*") {
    p += 1;
  }
  return p === pattern.length;
}

// Whether the path segments from `start` on match the pattern segments.
function matchSegments(patternSegments, pathSegments, start) {
  const memo = new Map();
  const visit = (p, s) => {
    const key = p * (pathSegments.length + 1) + s;
    if (memo.has(key)) {
      return memo.get(key);
    }
    let result;
    if (p === patternSegments.length) {
      result = s === pathSegments.length;
    } else if (patternSegments[p] === "**") {
      result = visit(p + 1, s) || (s < pathSegments.length && visit(p, s + 1));
    } else {
      result =
        s < pathSegments.length &&
        matchSegment(patternSegments[p], pathSegments[s]) &&
        visit(p + 1, s + 1);
    }
    memo.set(key, result);
    return result;
  };
  return visit(0, start);
}

// A pattern matches the end of the path: "CLAUDE.md" any file of that name,
// ".github/copilot-instructions.md" that file in any folder.
function matchesGlob(pattern, filePath) {
  const pathSegments = toSlashes(filePath).toLowerCase().split("/").filter(Boolean);
  if (pathSegments.length === 0 || pathSegments.length > MAX_PATH_SEGMENTS) {
    return false;
  }
  return compileGlob(pattern).some((patternSegments) => {
    if (patternSegments.length === 0) {
      return false;
    }
    for (let start = 0; start < pathSegments.length; start += 1) {
      if (matchSegments(patternSegments, pathSegments, start)) {
        return true;
      }
    }
    return false;
  });
}

function matchesAiInstructionFile(filePath, patterns = defaultAiInstructionFiles) {
  if (!filePath || !Array.isArray(patterns)) {
    return false;
  }
  const normalized = toSlashes(filePath);
  return patterns.some(
    (pattern) =>
      typeof pattern === "string" &&
      pattern.trim() !== "" &&
      matchesGlob(pattern.trim(), normalized),
  );
}

function isSkillFile(filePath) {
  return Boolean(filePath) && baseName(filePath).toLowerCase() === "skill.md";
}

// What the rules know about the linted file, from lintMarkdown's options.
function describeLintedFile(options = {}) {
  const filePath =
    typeof options.filePath === "string" && options.filePath ? toSlashes(options.filePath) : null;
  const patterns = Array.isArray(options.aiInstructionFiles)
    ? options.aiInstructionFiles
    : defaultAiInstructionFiles;
  return {
    path: filePath,
    directory: filePath && isAbsolutePath(filePath) ? parentPath(filePath) : null,
    workspaceRoot:
      typeof options.workspaceRoot === "string" && isAbsolutePath(options.workspaceRoot)
        ? joinPath(options.workspaceRoot)
        : null,
    homeDir:
      typeof options.homeDir === "string" && isAbsolutePath(options.homeDir)
        ? joinPath(options.homeDir)
        : null,
    fileExists: typeof options.fileExists === "function" ? options.fileExists : null,
    isAiInstructionFile: matchesAiInstructionFile(filePath, patterns),
    isSkill: isSkillFile(filePath),
  };
}

// --- Lines the rules read -------------------------------------------------

const skippedKinds = new Set([
  "code",
  "fence-open",
  "fence-close",
  "front-matter",
  "comment",
  "blank",
  "html",
]);

// Lines of an indented code block: indented four or more columns outside a
// list, after a blank line or another such line. The shared scanner leaves
// them as text (see src/host/markdownStructure.js).
function findIndentedCodeLines(lines) {
  const code = new Set();
  let previousBlank = true;
  let inCode = false;
  for (const info of lines) {
    if (info.kind === "blank") {
      previousBlank = true;
      continue;
    }
    inCode =
      info.kind === "text" &&
      !info.inList &&
      measureIndent(info.text) >= 4 &&
      (previousBlank || inCode);
    if (inCode) {
      code.add(info.index);
    }
    previousBlank = false;
  }
  return code;
}

function* bodyLines(lines) {
  const indentedCode = findIndentedCodeLines(lines);
  for (const info of lines) {
    if (skippedKinds.has(info.kind) || indentedCode.has(info.index)) {
      continue;
    }
    yield info;
  }
}

// --- ai-broken-reference ----------------------------------------------------

const trailingPunctuation = /[.,;:!?)\]}'"»」』）。、，．：；！？]+$/u;
const unsafePathCharacters = /[*?{}<>[\]$|"'`()=,;%#\s]/;

function checkBrokenReferences({ lines, file }) {
  if (!file.fileExists || !file.path) {
    return [];
  }
  const problems = [];
  for (const info of bodyLines(lines)) {
    const masked = maskInlineCode(info.text);
    findImportReferences(masked, info.index, file, problems);
    findLinkReferences(masked, info.index, file, problems);
    findCodeSpanReferences(info.text, info.index, file, problems);
  }
  return problems;
}

// Claude Code's "@path/to/file" imports. They are not evaluated inside code
// spans, which the caller has masked.
function findImportReferences(text, line, file, problems) {
  for (const match of text.matchAll(/(^|\s)@([^\s@]+)/g)) {
    const token = match[2].replace(trailingPunctuation, "");
    if (!looksLikeImportPath(token)) {
      continue;
    }
    const from = match.index + match[1].length;
    reportIfMissing(problems, file, {
      line,
      from,
      to: from + 1 + token.length,
      candidates: importCandidates(token, file),
      message: `Imported file "@${token}" does not exist.`,
    });
  }
}

function looksLikeImportPath(token) {
  if (!token || unsafePathCharacters.test(token) || /^[a-z][\w+.-]*:/i.test(token)) {
    return false;
  }
  const segments = token.split("/");
  const last = segments.at(-1);
  const extension = /\.([A-Za-z0-9]+)$/.exec(last)?.[1]?.toLowerCase();
  if (segments.length === 1) {
    return Boolean(extension && knownExtensions.has(extension));
  }
  if (/^(?:\.{1,2}|~)\//.test(token)) {
    return true;
  }
  if (token.startsWith("/")) {
    // "@/components" is a common import alias; an absolute path names a file.
    return Boolean(extension);
  }
  // "@types/node" and "@scope/package" are npm packages, not files.
  return Boolean(extension) || segments.length > 2;
}

function importCandidates(token, file) {
  if (token.startsWith("~/")) {
    return file.homeDir ? [joinPath(file.homeDir, token.slice(2))] : null;
  }
  return relativeCandidates(token, file);
}

function relativeCandidates(reference, file) {
  if (isAbsolutePath(reference)) {
    return [joinPath(reference)];
  }
  const bases = [file.directory, file.workspaceRoot].filter(Boolean);
  return [...new Set(bases.map((base) => joinPath(base, reference)))];
}

// Relative Markdown links and images, and link reference definitions.
function findLinkReferences(text, line, file, problems) {
  const destinations = [];
  for (const match of text.matchAll(/!?\[[^\]]*\]\(\s*(<[^>]*>|[^\s)]+)/g)) {
    const raw = match[1];
    const from = match.index + match[0].length - raw.length;
    destinations.push({ raw, from });
  }
  // Footnote definitions ("[^1]: text") are not links.
  const definition = /^\s{0,3}\[(?!\^)[^\]]+\]:\s*(<[^>]*>|\S+)/.exec(text);
  if (definition) {
    destinations.push({ raw: definition[1], from: definition[0].length - definition[1].length });
  }
  for (const { raw, from } of destinations) {
    const target = linkTargetPath(raw);
    if (!target) {
      continue;
    }
    reportIfMissing(problems, file, {
      line,
      from,
      to: from + raw.length,
      candidates: linkCandidates(target, file),
      message: `Linked file "${target}" does not exist.`,
    });
  }
}

function linkTargetPath(raw) {
  const destination = raw.replace(/^<|>$/g, "").trim();
  // URLs, mailto:, protocol-relative URLs, and #anchors in this document.
  if (
    !destination ||
    /^[a-z][a-z0-9+.-]*:/i.test(destination) ||
    destination.startsWith("//") ||
    destination.startsWith("#")
  ) {
    return null;
  }
  const withoutFragment = destination.replace(/[?#].*$/, "");
  if (!withoutFragment) {
    return null;
  }
  try {
    return decodeURIComponent(withoutFragment);
  } catch (error) {
    return withoutFragment;
  }
}

// A link starting with "/" is relative to the repository root, as on GitHub,
// or a real absolute path.
function linkCandidates(target, file) {
  if (target.startsWith("/")) {
    const candidates = [joinPath(target)];
    if (file.workspaceRoot) {
      candidates.push(joinPath(file.workspaceRoot, target.slice(1)));
    }
    return candidates;
  }
  return relativeCandidates(target, file);
}

// Code spans that clearly hold a relative file path: a folder and a file name
// with an extension, no spaces, globs, placeholders, or variables.
function findCodeSpanReferences(text, line, file, problems) {
  for (const match of text.matchAll(/(`+)(?!`)(.+?)(?<!`)\1(?!`)/g)) {
    const content = match[2].trim();
    // A line suffix such as "src/a.js:12" or "src/a.js#L12" is not part of the path.
    const reference = content.replace(/(?::\d+){1,2}$|#L\d+(?:-L?\d+)?$/, "");
    if (!looksLikeRelativeFilePath(reference)) {
      continue;
    }
    const from = match.index + match[1].length + match[2].indexOf(content);
    reportIfMissing(problems, file, {
      line,
      from,
      to: from + reference.length,
      candidates: relativeCandidates(reference, file),
      message: `File "${reference}" does not exist.`,
    });
  }
}

function looksLikeRelativeFilePath(reference) {
  if (
    !reference.includes("/") ||
    unsafePathCharacters.test(reference) ||
    /^[a-z][\w+.-]*:/i.test(reference) ||
    /^[/~@$\-\\]/.test(reference) ||
    reference.includes("...") ||
    /(?:^|\/)path\/to\//i.test(reference)
  ) {
    return false;
  }
  const segments = reference.split("/");
  // "example.com/page.html" names a web page, not a folder.
  if (/^[^.][^/]*\.[A-Za-z]{2,}$/.test(segments[0]) && segments[0] !== "..") {
    return false;
  }
  return (
    segments.every((segment) => segment !== "") &&
    /.\.[A-Za-z][A-Za-z0-9]{0,9}$/.test(segments.at(-1))
  );
}

function reportIfMissing(problems, file, { line, from, to, candidates, message }) {
  // Only places the document may point to are looked up: its folder, the
  // workspace and the home folder. Asking about any path a document names
  // would let a repository make the editor touch other places, such as a
  // network share (\\server\share), on open.
  const checkable = (candidates ?? []).filter((candidate) => isCheckablePath(candidate, file));
  if (checkable.length === 0) {
    return;
  }
  if (checkable.some((candidate) => safeExists(file.fileExists, candidate))) {
    return;
  }
  problems.push({ line, from, to, message });
}

function isCheckablePath(candidate, file) {
  const roots = [file.directory, file.workspaceRoot, file.homeDir].filter(Boolean);
  return roots.some((root) => {
    // A network root is only allowed when the document itself lives there.
    if (/^\/\//.test(candidate) && !/^\/\//.test(root)) {
      return false;
    }
    const base = root.endsWith("/") ? root : `${root}/`;
    const folded = (value) => (/^[A-Za-z]:\//.test(value) ? value.toLowerCase() : value);
    return folded(candidate) === folded(root) || folded(candidate).startsWith(folded(base));
  });
}

function safeExists(fileExists, candidate) {
  try {
    return Boolean(fileExists(candidate));
  } catch (error) {
    // A host that cannot tell is not reporting a broken reference.
    return true;
  }
}

// --- ai-skill-frontmatter ---------------------------------------------------

const skillNamePattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const skillNameMaxLength = 64;
const skillDescriptionMaxLength = 1024;

function checkSkillFrontMatter({ lines, file }) {
  if (!file.isSkill) {
    return [];
  }
  const frontMatter = readFrontMatter(lines);
  if (!frontMatter) {
    return [
      {
        line: 0,
        message:
          lines[0]?.text.trimEnd() === "---"
            ? "SKILL.md front matter is not closed; end it with a --- line."
            : "SKILL.md must start with YAML front matter (---) that sets name and description.",
      },
    ];
  }
  const problems = [];
  const { name, description } = frontMatter.fields;
  if (!name) {
    problems.push({ line: 0, message: "SKILL.md front matter has no name." });
  } else if (!name.value) {
    problems.push(fieldProblem(name, "The skill name is empty."));
  } else if (name.value.length > skillNameMaxLength) {
    problems.push(
      fieldProblem(
        name,
        `The skill name is ${name.value.length} characters long; the limit is ${skillNameMaxLength}.`,
      ),
    );
  } else if (!skillNamePattern.test(name.value)) {
    problems.push(
      fieldProblem(
        name,
        `The skill name "${name.value}" may only use lowercase letters, digits, and single hyphens between them.`,
      ),
    );
  }
  if (!description) {
    problems.push({
      line: 0,
      message:
        "SKILL.md front matter has no description; agents use it to decide when to load the skill.",
    });
  } else if (!description.value) {
    problems.push(fieldProblem(description, "The skill description is empty."));
  } else if (description.value.length > skillDescriptionMaxLength) {
    problems.push(
      fieldProblem(
        description,
        `The skill description is ${formatCount(description.value.length)} characters long; the limit is ${formatCount(skillDescriptionMaxLength)}.`,
      ),
    );
  }
  return problems;
}

function fieldProblem(field, message) {
  return { line: field.line, from: field.from, to: field.to, message };
}

// The top-level keys of a leading "---" block, read without a YAML parser:
// plain and quoted scalars, block scalars (| and >), and plain values that go
// on over indented lines.
function readFrontMatter(lines) {
  if (lines.length === 0 || lines[0].kind !== "front-matter") {
    return null;
  }
  let end = 1;
  while (end < lines.length && lines[end].kind === "front-matter") {
    end += 1;
  }
  const body = lines.slice(1, end - 1);
  const fields = {};
  for (let index = 0; index < body.length; index += 1) {
    const info = body[index];
    const match = /^([A-Za-z_][\w-]*)[ \t]*:(?:[ \t]+|$)(.*)$/.exec(info.text);
    if (!match) {
      continue;
    }
    const continuation = [];
    while (index + 1 < body.length && /^(?:[ \t]+\S|[ \t]*$)/.test(body[index + 1].text)) {
      index += 1;
      continuation.push(body[index].text.trim());
    }
    const raw = match[2].replace(/\s+#.*$/, "").trim();
    let value;
    if (/^[|>][+-]?\d*$/.test(raw)) {
      value = continuation.filter(Boolean).join(raw.startsWith("|") ? "\n" : " ");
    } else {
      value = [unquote(raw), ...continuation.filter(Boolean)].filter(Boolean).join(" ");
    }
    const from = info.text.length - match[2].length;
    fields[match[1]] = {
      line: info.index,
      from: raw ? from : 0,
      to: raw ? from + match[2].trimEnd().length : info.text.length,
      value: value.trim(),
    };
  }
  return { fields };
}

function unquote(value) {
  const quoted = /^(["'])(.*)\1$/.exec(value);
  if (!quoted) {
    return value;
  }
  return quoted[1] === "'" ? quoted[2].replace(/''/g, "'") : quoted[2].replace(/\\"/g, '"');
}

// --- ai-duplicate-instruction -----------------------------------------------

const minimumInstructionLength = 12;
const minimumSimilarLength = 20;
const similarityThreshold = 0.9;
// Near duplicates are compared pairwise; past this many sentences only exact
// duplicates are reported, which keeps a huge file fast to lint.
const maxComparedSentences = 400;

function checkDuplicateInstructions({ lines }) {
  const sentences = collectSentences(lines);
  const problems = [];
  const firstByText = new Map();
  const compared = [];
  for (const sentence of sentences) {
    const earlier = firstByText.get(sentence.normalized);
    if (earlier) {
      problems.push({
        line: sentence.line,
        from: sentence.from,
        to: sentence.to,
        message: `Duplicate instruction; the same text is on line ${earlier.line + 1}.`,
      });
      continue;
    }
    firstByText.set(sentence.normalized, sentence);
    if (
      sentence.normalized.length < minimumSimilarLength ||
      compared.length >= maxComparedSentences
    ) {
      continue;
    }
    sentence.bigrams = countBigrams(sentence.normalized);
    const similar = compared.find(
      (candidate) => similarity(candidate, sentence) >= similarityThreshold,
    );
    if (similar) {
      problems.push({
        line: sentence.line,
        from: sentence.from,
        to: sentence.to,
        message: `Nearly the same instruction as line ${similar.line + 1}; merge them, or make the difference explicit if they conflict.`,
      });
    }
    compared.push(sentence);
  }
  return problems;
}

// Sentences of paragraphs, list items, and quotes, one line at a time.
function collectSentences(lines) {
  const sentences = [];
  for (const info of bodyLines(lines)) {
    if (!["text", "list-item", "quote"].includes(info.kind)) {
      continue;
    }
    const prefix = /^\s*(?:>\s?)*\s*(?:(?:[-*+]|\d{1,9}[.)])\s+(?:\[[ xX]\]\s+)?)?/.exec(
      info.text,
    )[0];
    const content = info.text.slice(prefix.length);
    const boundary = /[.!?]+(?=\s|$)|[。！？]+/g;
    let start = 0;
    const pieces = [];
    for (const match of content.matchAll(boundary)) {
      pieces.push([start, match.index + match[0].length]);
      start = match.index + match[0].length;
    }
    pieces.push([start, content.length]);
    for (const [pieceStart, pieceEnd] of pieces) {
      const piece = content.slice(pieceStart, pieceEnd);
      const normalized = normalizeInstruction(piece);
      if (normalized.length < minimumInstructionLength) {
        continue;
      }
      const leading = piece.length - piece.trimStart().length;
      sentences.push({
        line: info.index,
        from: prefix.length + pieceStart + leading,
        to: prefix.length + pieceStart + piece.trimEnd().length,
        normalized,
      });
    }
  }
  return sentences;
}

// Case, emphasis, link destinations, punctuation, and spacing do not make two
// instructions different.
function normalizeInstruction(text) {
  return text
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .toLowerCase()
    .replace(/[\p{P}\p{S}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function countBigrams(text) {
  const bigrams = new Map();
  const characters = [...text];
  for (let index = 0; index < characters.length - 1; index += 1) {
    const bigram = characters[index] + characters[index + 1];
    bigrams.set(bigram, (bigrams.get(bigram) || 0) + 1);
  }
  return { map: bigrams, size: Math.max(0, characters.length - 1) };
}

// Sørensen-Dice coefficient over character bigrams.
function similarity(left, right) {
  const shorter = Math.min(left.normalized.length, right.normalized.length);
  const longer = Math.max(left.normalized.length, right.normalized.length);
  // Dice cannot reach the threshold when the lengths differ this much.
  if (shorter / longer < similarityThreshold * 0.9) {
    return 0;
  }
  let shared = 0;
  const [small, large] =
    left.bigrams.map.size <= right.bigrams.map.size
      ? [left.bigrams, right.bigrams]
      : [right.bigrams, left.bigrams];
  for (const [bigram, count] of small.map) {
    shared += Math.min(count, large.map.get(bigram) || 0);
  }
  return (2 * shared) / (left.bigrams.size + right.bigrams.size || 1);
}

// --- ai-token-budget --------------------------------------------------------

function checkTokenBudget({ source, options }) {
  const maxTokens =
    Number.isInteger(options.maxTokens) && options.maxTokens > 0 ? options.maxTokens : 5000;
  const tokens = estimateTokens(source);
  if (tokens <= maxTokens) {
    return [];
  }
  return [
    {
      line: 0,
      message: `This file is approximately ${formatCount(tokens)} tokens (an estimate); the budget is ${formatCount(maxTokens)}. Agents load it into their context, so move details into separate files they read when needed.`,
    },
  ];
}

// --- ai-heading-structure ---------------------------------------------------

const nonProseKinds = new Set([
  "blank",
  "front-matter",
  "comment",
  "code",
  "fence-open",
  "fence-close",
  "setext-underline",
]);

function checkHeadingStructure({ structure, lines, options }) {
  const maxDepth =
    Number.isInteger(options.maxDepth) && options.maxDepth > 0 ? options.maxDepth : 4;
  const maxLines =
    Number.isInteger(options.maxLinesWithoutHeading) && options.maxLinesWithoutHeading > 0
      ? options.maxLinesWithoutHeading
      : 40;
  const problems = [];

  for (const heading of structure.headings) {
    if (heading.level > maxDepth) {
      problems.push({
        line: heading.line,
        from: heading.textFrom,
        to: Math.max(heading.textTo, heading.textFrom),
        message: `Heading level h${heading.level} is deeper than h${maxDepth}; flatten the structure so the instructions stay easy to follow.`,
      });
    }
  }

  // Runs of body lines (not code) between headings.
  const indentedCode = findIndentedCodeLines(lines);
  const headingAt = new Map(structure.headings.map((heading) => [heading.line, heading]));
  let run = null;
  const flush = () => {
    if (run && run.count > maxLines) {
      problems.push({
        line: run.reportLine,
        message: run.heading
          ? `This section has ${run.count} lines without a subheading; split it into smaller sections.`
          : `${run.count} lines without a heading; organize the instructions under headings.`,
      });
    }
  };
  for (const info of lines) {
    const heading = headingAt.get(info.index);
    if (heading) {
      flush();
      run = { count: 0, heading, reportLine: heading.line };
      continue;
    }
    if (info.heading || nonProseKinds.has(info.kind) || indentedCode.has(info.index)) {
      continue;
    }
    run ||= { count: 0, heading: null, reportLine: info.index };
    run.count += 1;
  }
  flush();
  return problems;
}

module.exports = {
  checkBrokenReferences,
  checkDuplicateInstructions,
  checkHeadingStructure,
  checkSkillFrontMatter,
  checkTokenBudget,
  defaultAiInstructionFiles,
  describeLintedFile,
  joinPath,
  matchesAiInstructionFile,
  normalizeInstruction,
};
