// Which lines of a document an AI agent wrote and nobody has reviewed yet.
//
// The pure half of the AI review marks: no file system, no Git process, no
// VS Code. The hosts (src/host/aiReviewSource.js, run by the VS Code extension
// and the Orca worker) feed it Git output and file text; richdown-web can
// reuse it as is.
//
// A line counts as written by an agent when the commit that last changed it
// (git blame) names an agent in a `Co-authored-by`, `Generated-by` or
// `Assisted-by` trailer, or was authored by an agent's bot account; or, while
// it is not committed yet, when the host saw an agent write it (Copilot chat
// editing in VS Code, outside writes merged into the open file in Orca).
//
// Review state is kept by line content, in
// `.richdown/reviews/<document path>.json`:
//
//   { "version": 1, "file": "docs/guide.md",
//     "reviewed": [{ "hash": "<sha-256 hex>", "at": "<ISO time>" }] }
//
// where `hash` is the SHA-256 of the line's UTF-8 text with trailing
// whitespace removed. An agent line is unreviewed while its hash is not in
// `reviewed`; when an agent rewrites the line its text, and so its hash,
// changes and the mark comes back. Blank lines are never marked.

const REVIEW_FILE_VERSION = 1;
const REVIEW_DIRECTORY = ".richdown/reviews";

const BUILT_IN_AGENTS = [
  "Claude",
  "Copilot",
  "Codex",
  "Cursor",
  "Gemini",
  "Aider",
  "Devin",
  "Jules",
  "Amp",
  "Windsurf",
  "Cline",
  "Qwen",
  "OpenHands",
  "ChatGPT",
  "OpenAI",
];

// Trailer keys, lower-cased, whose value can name an agent.
const AGENT_TRAILER_KEYS = new Set(["co-authored-by", "generated-by", "assisted-by"]);

// Commit author addresses that only agents use. Claude Code on the web, for
// one, commits as "Claude <noreply@anthropic.com>" without a trailer.
const AGENT_AUTHOR_EMAILS = new Map([["noreply@anthropic.com", "Claude"]]);

// Shown when an uncommitted change came from an agent the host cannot name.
const UNKNOWN_AGENT = "an agent";

// --- Line hashing --------------------------------------------------------

function normalizeLineForHash(text) {
  return String(text ?? "").trimEnd();
}

function isBlankLine(text) {
  return String(text ?? "").trim().length === 0;
}

function hashLine(text) {
  return sha256Hex(normalizeLineForHash(text));
}

function splitLines(text) {
  return String(text ?? "").split("\n");
}

// The hashes of the document's non-blank lines.
function documentLineHashes(text) {
  const hashes = new Set();
  for (const line of splitLines(text)) {
    if (!isBlankLine(line)) {
      hashes.add(hashLine(line));
    }
  }
  return hashes;
}

// SHA-256 of a string's UTF-8 bytes, as lower-case hex. Written out here so
// the module runs unchanged in Node, a browser bundle and the Orca worker,
// and the iOS app can compute the same value with its own SHA-256.
const SHA256_K = new Uint32Array(64);
const SHA256_INITIAL = new Uint32Array(8);
(function initSha256Constants() {
  const primes = [];
  for (let candidate = 2; primes.length < 64; candidate += 1) {
    if (primes.every((prime) => candidate % prime !== 0)) {
      primes.push(candidate);
    }
  }
  const fraction = (value) => Math.floor((value - Math.floor(value)) * 2 ** 32) >>> 0;
  primes.forEach((prime, index) => {
    SHA256_K[index] = fraction(Math.cbrt(prime));
    if (index < 8) {
      SHA256_INITIAL[index] = fraction(Math.sqrt(prime));
    }
  });
})();

function sha256Hex(text) {
  const bytes = new TextEncoder().encode(String(text));
  const bitLength = bytes.length * 8;
  const paddedLength = Math.ceil((bytes.length + 9) / 64) * 64;
  const data = new Uint8Array(paddedLength);
  data.set(bytes);
  data[bytes.length] = 0x80;
  const view = new DataView(data.buffer);
  view.setUint32(paddedLength - 8, Math.floor(bitLength / 2 ** 32));
  view.setUint32(paddedLength - 4, bitLength >>> 0);

  const hash = Uint32Array.from(SHA256_INITIAL);
  const words = new Uint32Array(64);
  const rotr = (value, bits) => (value >>> bits) | (value << (32 - bits));
  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      words[i] = view.getUint32(offset + i * 4);
    }
    for (let i = 16; i < 64; i += 1) {
      const w15 = words[i - 15];
      const w2 = words[i - 2];
      const s0 = rotr(w15, 7) ^ rotr(w15, 18) ^ (w15 >>> 3);
      const s1 = rotr(w2, 17) ^ rotr(w2, 19) ^ (w2 >>> 10);
      words[i] = (words[i - 16] + s0 + words[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = hash;
    for (let i = 0; i < 64; i += 1) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const choice = (e & f) ^ (~e & g);
      const t1 = (h + s1 + choice + SHA256_K[i] + words[i]) >>> 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const majority = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (s0 + majority) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    hash[0] += a;
    hash[1] += b;
    hash[2] += c;
    hash[3] += d;
    hash[4] += e;
    hash[5] += f;
    hash[6] += g;
    hash[7] += h;
  }
  return [...hash].map((word) => word.toString(16).padStart(8, "0")).join("");
}

// --- Agents --------------------------------------------------------------

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// A test for agent names as whole words, case ignored: "Claude Opus 5.5" and
// "copilot-swe-agent[bot]" match, "Ampersand" does not match "Amp".
function createAgentMatcher(extraNames = []) {
  const names = [
    ...BUILT_IN_AGENTS,
    ...(Array.isArray(extraNames) ? extraNames : []),
  ]
    .filter((name) => typeof name === "string")
    .map((name) => name.trim())
    .filter(Boolean);
  const pattern = new RegExp(
    `(?:^|[^\\p{L}\\p{N}])(?:${names.map(escapeRegExp).join("|")})(?=$|[^\\p{L}\\p{N}])`,
    "iu",
  );
  return (text) => typeof text === "string" && pattern.test(text);
}

// "Key: value" lines, as `git log --format=%(trailers:unfold,only)` prints them.
function parseTrailers(text) {
  const trailers = [];
  for (const line of String(text ?? "").split("\n")) {
    const match = /^([A-Za-z0-9][A-Za-z0-9-]*)\s*:\s*(.*\S)\s*$/.exec(line);
    if (match) {
      trailers.push({ key: match[1], value: match[2] });
    }
  }
  return trailers;
}

// "Claude Opus 5.5 <noreply@anthropic.com>" -> { name, email }.
function splitIdentity(value) {
  const match = /^(.*?)\s*<([^>]*)>\s*$/.exec(String(value ?? "").trim());
  return match
    ? { name: match[1].trim(), email: match[2].trim().toLowerCase() }
    : { name: String(value ?? "").trim(), email: "" };
}

// The agent a commit names, as it names itself ("Claude Opus 5.5"), or null.
function findCommitAgent(commit, matchesAgent) {
  if (!commit) {
    return null;
  }
  for (const trailer of parseTrailers(commit.trailers)) {
    if (!AGENT_TRAILER_KEYS.has(trailer.key.toLowerCase())) {
      continue;
    }
    const { name, email } = splitIdentity(trailer.value);
    if (matchesAgent(name)) {
      return name;
    }
    if (AGENT_AUTHOR_EMAILS.has(email)) {
      return name || AGENT_AUTHOR_EMAILS.get(email);
    }
  }
  const authorEmail = String(commit.authorEmail ?? "").trim().toLowerCase();
  const authorName = String(commit.authorName ?? "").trim();
  if (AGENT_AUTHOR_EMAILS.has(authorEmail)) {
    return authorName || AGENT_AUTHOR_EMAILS.get(authorEmail);
  }
  // A bot account named after an agent ("copilot-swe-agent[bot]"). A person
  // who happens to be called Devin or Jules is not one.
  if (/\[bot\]/i.test(authorName) && matchesAgent(authorName)) {
    return authorName;
  }
  return null;
}

// --- Git output ----------------------------------------------------------

const COMMIT_FIELD_SEPARATOR = "\x1f";
const COMMIT_RECORD_SEPARATOR = "\x1e";
// For `git log --no-walk=unsorted --format=<this> <sha>...`.
const COMMIT_LOG_FORMAT = "%H%x1f%an%x1f%ae%x1f%s%x1f%(trailers:unfold,only)%x1e";

function parseCommitLog(output) {
  const commits = new Map();
  for (const record of String(output ?? "").split(COMMIT_RECORD_SEPARATOR)) {
    const fields = record.replace(/^\n+/, "").split(COMMIT_FIELD_SEPARATOR);
    if (fields.length < 5 || !/^[0-9a-f]{40,64}$/.test(fields[0])) {
      continue;
    }
    const [hash, authorName, authorEmail, subject, ...trailers] = fields;
    commits.set(hash, {
      hash,
      authorName,
      authorEmail,
      subject,
      trailers: trailers.join(COMMIT_FIELD_SEPARATOR),
    });
  }
  return commits;
}

// The commit of each line (index = 0-based line) from
// `git blame --line-porcelain`. Every line has a header
// "<sha> <source line> <result line> [<group size>]", fields, and then the
// line's text after a tab.
// The committed lines of a `git blame --line-porcelain` run: [{ hash, text }]
// in file order.
function parseBlameEntries(output) {
  const entries = [];
  let current = null;
  for (const line of String(output ?? "").split("\n")) {
    if (current === null) {
      const header = /^([0-9a-f]{40}|[0-9a-f]{64}) \d+ (\d+)(?: \d+)?$/.exec(line);
      if (header) {
        current = { hash: header[1], line: Number(header[2]) - 1 };
      }
      continue;
    }
    if (line.startsWith("\t")) {
      entries[current.line] = { hash: current.hash, text: line.slice(1).replace(/\r$/, "") };
      current = null;
    }
  }
  return entries.filter(Boolean);
}

const UNCOMMITTED = "0".repeat(40);
// Above this many cells the middle of the two texts is matched line by line
// as a multiset instead of by the longest common subsequence.
const MAX_LCS_CELLS = 4_000_000;

// The commit of each line of `text`, from the blame of the committed file:
// lines the committed file has (in order) keep their commit, the rest are
// uncommitted. Blaming the committed file rather than the editor's text
// keeps Git from running the repository's clean filters on it.
function mapBlameToText(entries, text) {
  const lines = splitLines(text);
  const result = new Array(lines.length).fill(UNCOMMITTED);
  const old = entries.map((entry) => entry.text);
  let start = 0;
  while (start < lines.length && start < old.length && lines[start] === old[start]) {
    result[start] = entries[start].hash;
    start += 1;
  }
  let endNew = lines.length;
  let endOld = old.length;
  while (endNew > start && endOld > start && lines[endNew - 1] === old[endOld - 1]) {
    endNew -= 1;
    endOld -= 1;
    result[endNew] = entries[endOld].hash;
  }
  const rows = endNew - start;
  const columns = endOld - start;
  if (rows === 0 || columns === 0) {
    return result;
  }
  if (rows * columns > MAX_LCS_CELLS) {
    const available = new Map();
    for (let index = start; index < endOld; index += 1) {
      const list = available.get(old[index]) ?? [];
      list.push(index);
      available.set(old[index], list);
    }
    for (let index = start; index < endNew; index += 1) {
      const match = available.get(lines[index])?.shift();
      if (match !== undefined) {
        result[index] = entries[match].hash;
      }
    }
    return result;
  }
  // Longest common subsequence of the middle parts.
  const table = Array.from({ length: rows + 1 }, () => new Uint32Array(columns + 1));
  for (let row = rows - 1; row >= 0; row -= 1) {
    for (let column = columns - 1; column >= 0; column -= 1) {
      table[row][column] =
        lines[start + row] === old[start + column]
          ? table[row + 1][column + 1] + 1
          : Math.max(table[row + 1][column], table[row][column + 1]);
    }
  }
  let row = 0;
  let column = 0;
  while (row < rows && column < columns) {
    if (lines[start + row] === old[start + column]) {
      result[start + row] = entries[start + column].hash;
      row += 1;
      column += 1;
    } else if (table[row + 1][column] >= table[row][column + 1]) {
      row += 1;
    } else {
      column += 1;
    }
  }
  return result;
}

function isUncommittedHash(hash) {
  return typeof hash === "string" && /^0+$/.test(hash);
}

// --- Agent lines that are not committed yet ------------------------------

// The lines of `nextText` that `previousText` did not have, compared as a
// multiset so lines that only moved (shifted by an insertion above) do not
// count. Blank lines never do.
function changedLines(previousText, nextText) {
  const remaining = new Map();
  for (const line of splitLines(previousText)) {
    const key = normalizeLineForHash(line);
    remaining.set(key, (remaining.get(key) ?? 0) + 1);
  }
  const changed = [];
  for (const line of splitLines(nextText)) {
    const key = normalizeLineForHash(line);
    const count = remaining.get(key) ?? 0;
    if (count > 0) {
      remaining.set(key, count - 1);
    } else if (!isBlankLine(line)) {
      changed.push(line);
    }
  }
  return changed;
}

// Line hash -> agent for one document's uncommitted agent writes, kept in
// memory by the host. Once the lines are committed, blame and the commit's
// trailers decide instead.
function createAgentLineMemory({ maxEntries = 5000 } = {}) {
  const agents = new Map();

  function remember(hash, agent) {
    agents.delete(hash);
    agents.set(hash, agent);
    while (agents.size > maxEntries) {
      agents.delete(agents.keys().next().value);
    }
  }

  return {
    record(previousText, nextText, agent = UNKNOWN_AGENT) {
      const lines = changedLines(previousText, nextText);
      for (const line of lines) {
        remember(hashLine(line), agent);
      }
      return lines.length;
    },
    recordLines(lines, agent = UNKNOWN_AGENT) {
      for (const line of lines) {
        if (!isBlankLine(line)) {
          remember(hashLine(line), agent);
        }
      }
    },
    forget(hashes) {
      for (const hash of hashes) {
        agents.delete(hash);
      }
    },
    get agents() {
      return agents;
    },
  };
}

// --- Selection -----------------------------------------------------------

// The unreviewed agent lines of `text`:
//   blame:      commit hash per 0-based line, or null when the file has no
//               history (every line is then uncommitted)
//   commits:    hash -> { subject, ... } as parseCommitLog reads them
//   agentLines: line hash -> agent for uncommitted agent writes
//   reviewed:   Set of reviewed line hashes
// -> [{ line, agent, commit (short hash) | null, subject | null, hash }]
function selectUnreviewedAgentLines({
  text,
  blame = null,
  commits = new Map(),
  agentLines = new Map(),
  reviewed = new Set(),
  matchesAgent = createAgentMatcher(),
}) {
  const agentsByCommit = new Map();
  const commitAgent = (hash) => {
    if (!agentsByCommit.has(hash)) {
      agentsByCommit.set(hash, findCommitAgent(commits.get(hash), matchesAgent));
    }
    return agentsByCommit.get(hash);
  };

  const result = [];
  splitLines(text).forEach((lineText, line) => {
    if (isBlankLine(lineText)) {
      return;
    }
    const hash = hashLine(lineText);
    if (reviewed.has(hash)) {
      return;
    }
    const commitHash = blame ? blame[line] : undefined;
    if (!commitHash || isUncommittedHash(commitHash)) {
      const agent = agentLines.get(hash);
      if (agent) {
        result.push({ line, agent, commit: null, subject: null, hash });
      }
      return;
    }
    const agent = commitAgent(commitHash);
    if (agent) {
      result.push({
        line,
        agent,
        commit: commitHash.slice(0, 7),
        subject: commits.get(commitHash)?.subject ?? null,
        hash,
      });
    }
  });
  return result;
}

// --- Review file ---------------------------------------------------------

// `.richdown/reviews/docs/guide.md.json` for "docs/guide.md" (a path relative
// to the repository or workspace root, with forward slashes). Null for a path
// that would leave the reviews folder.
function reviewFilePath(relativePath) {
  const segments = String(relativePath ?? "").split(/[\\/]+/).filter(Boolean);
  if (
    segments.length === 0 ||
    segments.some((segment) => segment === "." || segment === "..")
  ) {
    return null;
  }
  return `${REVIEW_DIRECTORY}/${segments.join("/")}.json`;
}

function emptyReview(file) {
  return { version: REVIEW_FILE_VERSION, file, reviewed: [] };
}

// Reads a review file's text. Anything unreadable counts as no reviews; a
// newer version keeps the entries this one understands and is marked so it
// is not overwritten in a format its writer would not expect.
function parseReviewFile(text, file) {
  if (typeof text !== "string" || text.trim() === "") {
    return emptyReview(file);
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch (error) {
    return emptyReview(file);
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return emptyReview(file);
  }
  const version = Number.isInteger(data.version) ? data.version : REVIEW_FILE_VERSION;
  const seen = new Set();
  const reviewed = [];
  for (const entry of Array.isArray(data.reviewed) ? data.reviewed : []) {
    const hash = typeof entry?.hash === "string" ? entry.hash.toLowerCase() : "";
    if (!/^[0-9a-f]{40,64}$/.test(hash) || seen.has(hash)) {
      continue;
    }
    seen.add(hash);
    reviewed.push({ hash, at: typeof entry.at === "string" ? entry.at : "" });
  }
  return {
    version,
    file: typeof data.file === "string" ? data.file : file,
    reviewed,
    ...(version > REVIEW_FILE_VERSION ? { newerVersion: true } : {}),
  };
}

function reviewedHashes(review) {
  return new Set((review?.reviewed ?? []).map((entry) => entry.hash));
}

// Adds hashes reviewed at `at` (an ISO time). Hashes already there keep the
// time they were first reviewed.
function addReviewed(review, hashes, at) {
  const known = reviewedHashes(review);
  const added = [];
  for (const hash of hashes) {
    if (!known.has(hash)) {
      known.add(hash);
      added.push({ hash, at });
    }
  }
  return { ...review, reviewed: [...review.reviewed, ...added] };
}

// Drops reviews of lines the document no longer has, so the file does not
// grow with every rewrite.
function pruneReviewed(review, documentText) {
  const present = documentLineHashes(documentText);
  return {
    ...review,
    reviewed: review.reviewed.filter((entry) => present.has(entry.hash)),
  };
}

// Sorted by hash so two people reviewing the same document produce the same
// file, and merges touch only the lines that differ.
function serializeReviewFile(review) {
  const reviewed = [...review.reviewed]
    .sort((left, right) => (left.hash < right.hash ? -1 : left.hash > right.hash ? 1 : 0))
    .map(({ hash, at }) => ({ hash, at }));
  return `${JSON.stringify(
    { version: REVIEW_FILE_VERSION, file: review.file, reviewed },
    null,
    2,
  )}\n`;
}

module.exports = {
  AGENT_TRAILER_KEYS,
  BUILT_IN_AGENTS,
  COMMIT_LOG_FORMAT,
  REVIEW_DIRECTORY,
  REVIEW_FILE_VERSION,
  UNKNOWN_AGENT,
  addReviewed,
  changedLines,
  createAgentLineMemory,
  createAgentMatcher,
  documentLineHashes,
  findCommitAgent,
  hashLine,
  isBlankLine,
  isUncommittedHash,
  parseBlameEntries,
  mapBlameToText,
  parseCommitLog,
  parseReviewFile,
  parseTrailers,
  pruneReviewed,
  reviewFilePath,
  reviewedHashes,
  selectUnreviewedAgentLines,
  serializeReviewFile,
  sha256Hex,
  splitIdentity,
};
