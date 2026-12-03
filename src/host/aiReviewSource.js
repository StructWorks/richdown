// Git and review-file plumbing for the AI review marks (see ./aiReview.js).
//
// Shared by the VS Code extension and the Orca worker, which hand it their own
// way to run Git and to read and write files:
//
//   runGit(cwd, args, { input }) -> Promise<stdout>
//   readTextFile(absolutePath, root)   -> Promise<string> (rejects when missing)
//   writeTextFile(absolutePath, text, root) -> Promise (creates the folders;
//                                 host/safeFiles.js keeps it inside `root`)
//
// For a document it finds the repository (`git rev-parse`), blames the text
// the editor holds (`git blame --contents -`, so unsaved edits line up), reads
// the subject and trailers of the commits blame names (one `git log
// --no-walk`, cached per commit) and the review file, and picks the
// unreviewed agent lines. A document outside any repository is reviewed
// against `fallbackRoot` (the workspace folder), where only uncommitted agent
// writes can be marked.
const path = require("path");
const {
  COMMIT_LOG_FORMAT,
  addReviewed,
  createAgentMatcher,
  hashLine,
  isBlankLine,
  isUncommittedHash,
  mapBlameToText,
  parseBlameEntries,
  parseCommitLog,
  parseReviewFile,
  pruneReviewed,
  reviewFilePath,
  reviewedHashes,
  selectUnreviewedAgentLines,
  serializeReviewFile,
} = require("./aiReview");

const defaultMaxCachedCommits = 4000;

function createAiReviewSource({
  runGit,
  readTextFile,
  writeTextFile,
  now = () => new Date(),
  maxCachedCommits = defaultMaxCachedCommits,
}) {
  // Commit hash -> { subject, authorName, authorEmail, trailers }. Commits
  // never change, so entries stay until the cache is full.
  const commitCache = new Map();

  // Where the document is:
  //   { root, relativePath,                         -> where its reviews are kept
  //     repository: { root, relativePath } | null } -> what Git blames
  // or null when it has no root at all. Reviews are kept in the repository's
  // root unless `allowRoot(root)` refuses it (the Orca worker writes only
  // inside the workspaces it was given); `fallbackRoot` is used then, and
  // for documents outside any repository.
  async function locate(filePath, { fallbackRoot = null, allowRoot = () => true } = {}) {
    if (typeof filePath !== "string" || !path.isAbsolute(filePath)) {
      return null;
    }
    const directory = path.dirname(filePath);
    let repository = null;
    try {
      const output = await git(directory, ["rev-parse", "--show-toplevel", "--show-prefix"]);
      const [, prefix = ""] = output.split("\n");
      // The root is derived from the document's own path rather than taken
      // from --show-toplevel, which resolves symlinks (/var -> /private/var
      // on macOS) and would then not compare equal to the workspace paths.
      const prefixSegments = prefix.split("/").filter(Boolean);
      repository = {
        root: path.resolve(directory, ...prefixSegments.map(() => "..")),
        relativePath: [...prefixSegments, path.basename(filePath)].join("/"),
      };
      if (allowRoot(repository.root)) {
        return { ...repository, repository };
      }
    } catch (error) {
      // Not in a repository, or Git is missing: the fallback root below.
    }
    if (typeof fallbackRoot !== "string" || !path.isAbsolute(fallbackRoot)) {
      return null;
    }
    const relative = path.relative(fallbackRoot, filePath);
    if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
      return null;
    }
    return {
      root: fallbackRoot,
      relativePath: relative.split(path.sep).join("/"),
      repository,
    };
  }

  function reviewFileLocation(location) {
    const relativeReviewPath = reviewFilePath(location.relativePath);
    if (!relativeReviewPath) {
      return null;
    }
    const absolute = path.join(location.root, ...relativeReviewPath.split("/"));
    const relative = path.relative(location.root, absolute);
    return relative.startsWith("..") || path.isAbsolute(relative) ? null : absolute;
  }

  async function readReview(location) {
    const filePath = location && reviewFileLocation(location);
    if (!filePath) {
      return parseReviewFile("", location?.relativePath ?? "");
    }
    let text = "";
    try {
      text = await readTextFile(filePath, location.root);
    } catch (error) {
      // No reviews yet.
    }
    return parseReviewFile(text, location.relativePath);
  }

  // Git runs commands a repository configures; the file system monitor is
  // one Git would start for these reads, so it is turned off.
  function git(cwd, args, options) {
    return runGit(cwd, ["-c", "core.fsmonitor=false", ...args], options);
  }

  async function blame(location, text) {
    const repository = location?.repository;
    if (!repository) {
      return null;
    }
    try {
      // The committed file, not the editor's text: blaming text from stdin
      // runs the repository's clean filters (commands it configures).
      const output = await git(repository.root, [
        "blame",
        "--line-porcelain",
        "--no-textconv",
        "HEAD",
        "--",
        repository.relativePath,
      ]);
      return mapBlameToText(parseBlameEntries(output), text);
    } catch (error) {
      // A file Git does not track yet, or a repository without commits:
      // every line is uncommitted.
      return null;
    }
  }

  async function readCommits(root, hashes) {
    const missing = [...new Set(hashes)].filter(
      (hash) => hash && !isUncommittedHash(hash) && !commitCache.has(hash),
    );
    if (missing.length > 0) {
      try {
        const output = await git(root, [
          "log",
          "--no-walk=unsorted",
          `--format=${COMMIT_LOG_FORMAT}`,
          ...missing,
        ]);
        for (const [hash, commit] of parseCommitLog(output)) {
          commitCache.set(hash, commit);
        }
        while (commitCache.size > maxCachedCommits) {
          commitCache.delete(commitCache.keys().next().value);
        }
      } catch (error) {
        // Unknown commits count as written by people.
      }
    }
    return new Map(hashes.filter((hash) => commitCache.has(hash)).map((hash) => [hash, commitCache.get(hash)]));
  }

  // -> { lines: [{ line, agent, commit, subject, hash }], location }
  async function computeLines({
    filePath,
    text,
    agentLines = new Map(),
    extraAgentNames = [],
    fallbackRoot = null,
    allowRoot,
    extraReviewed = new Set(),
  }) {
    const documentText = String(text ?? "");
    const location = await locate(filePath, { fallbackRoot, allowRoot });
    const [blameCommits, review] = await Promise.all([
      blame(location, documentText),
      readReview(location),
    ]);
    const commits = blameCommits
      ? await readCommits(location.repository.root, blameCommits.filter(Boolean))
      : new Map();
    const reviewed = reviewedHashes(review);
    for (const hash of extraReviewed) {
      reviewed.add(hash);
    }
    const lines = selectUnreviewedAgentLines({
      text: documentText,
      blame: blameCommits,
      commits,
      agentLines,
      reviewed,
      matchesAgent: createAgentMatcher(extraAgentNames),
    });
    return { lines, location };
  }

  // Records the given line texts as reviewed in the document's review file,
  // dropping reviews of lines `text` (the whole document) no longer has.
  // -> { hashes, written, reviewFile } — written is false when the document
  //    has no root to keep the file in, or the file is a newer version.
  async function markReviewed({ filePath, text, lineTexts, fallbackRoot = null, allowRoot }) {
    const hashes = [
      ...new Set(
        (Array.isArray(lineTexts) ? lineTexts : [])
          .filter((line) => typeof line === "string" && !isBlankLine(line))
          .map(hashLine),
      ),
    ];
    const location = await locate(filePath, { fallbackRoot, allowRoot });
    const reviewFile = location && reviewFileLocation(location);
    if (!reviewFile) {
      return { hashes, written: false, reviewFile: null };
    }
    let previousText = "";
    try {
      previousText = await readTextFile(reviewFile, location.root);
    } catch (error) {
      // The first review of this document.
    }
    const review = parseReviewFile(previousText, location.relativePath);
    if (review.newerVersion) {
      return { hashes, written: false, reviewFile };
    }
    const nextReview = pruneReviewed(
      addReviewed(review, hashes, now().toISOString()),
      String(text ?? ""),
    );
    const nextText = serializeReviewFile(nextReview);
    if (nextText !== previousText) {
      await writeTextFile(reviewFile, nextText, location.root);
    }
    return { hashes, written: true, reviewFile };
  }

  return { computeLines, locate, markReviewed, readReview };
}

module.exports = {
  createAiReviewSource,
};
