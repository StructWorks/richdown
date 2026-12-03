// The Orca worker's side of the AI review marks (see src/host/aiReview.js).
//
//   richdown.aiReview { documentPaths, workspaceRoot, text, agentLines }
//     -> { lines: [{ line, agent, commit, subject }] }: the unreviewed lines
//        of `text` an agent wrote. `agentLines` are the texts of uncommitted
//        lines the frame saw an agent write (outside changes merged into the
//        open file); committed lines are judged by git blame and the
//        commits' trailers.
//   richdown.markReviewed { documentPaths, workspaceRoot, text, texts }
//     -> { reviewed, saved }: records `texts` as reviewed in
//        .richdown/reviews/<document path>.json.
//
// The document is the first of `documentPaths` that is a Markdown file inside
// one of the local workspaces; the frame's paths are checked again here, as
// readImage does. Git runs in the document's repository wherever it is, but
// the review file is written in that repository's root only when the root is
// inside a workspace; otherwise it goes to the workspace folder holding the
// document, with the path relative to that folder.
import { execFile } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { createAgentLineMemory } from "../host/aiReview.js";
import { createAiReviewSource } from "../host/aiReviewSource.js";
import { isInsideFolder, isMarkdownPath } from "./workspaceFiles.js";

const MAX_AGENT_LINES = 5000;

export function runGitProcess(cwd, args, { input = "" } = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      "git",
      args,
      {
        cwd,
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
        windowsHide: true,
        // Reading history must not take the index lock from a running commit.
        env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
      },
      (error, stdout, stderr) => {
        if (error) {
          error.stderr = stderr;
          reject(error);
          return;
        }
        resolve(stdout);
      },
    );
    child.stdin?.on("error", () => {});
    child.stdin?.end(input);
  });
}

export function createWorkerAiReview({
  workspaceRoots,
  runGit = runGitProcess,
  now = () => new Date(),
}) {
  const source = createAiReviewSource({
    runGit,
    readTextFile: (filePath) => readFile(filePath, "utf8"),
    writeTextFile: async (filePath, text) => {
      await mkdir(path.dirname(filePath), { recursive: true });
      await writeFile(filePath, text, "utf8");
    },
    now,
  });

  // The document and the workspace holding it, or null when the frame's
  // paths are not Markdown files inside a local workspace.
  async function resolveDocument(input) {
    const { roots } = await workspaceRoots();
    const candidates = Array.isArray(input?.documentPaths) ? input.documentPaths : [];
    for (const documentPath of candidates) {
      if (
        typeof documentPath !== "string" ||
        !path.isAbsolute(documentPath) ||
        !isMarkdownPath(documentPath)
      ) {
        continue;
      }
      const root = roots.find((candidate) => isInsideFolder(documentPath, candidate));
      if (root) {
        return {
          filePath: documentPath,
          fallbackRoot: root,
          allowRoot: (repositoryRoot) =>
            roots.some((candidate) => isWithin(repositoryRoot, candidate)),
        };
      }
    }
    return null;
  }

  async function lines(input) {
    const document = await resolveDocument(input);
    if (!document || typeof input?.text !== "string") {
      return { lines: [] };
    }
    const memory = createAgentLineMemory({ maxEntries: MAX_AGENT_LINES });
    memory.recordLines(
      (Array.isArray(input.agentLines) ? input.agentLines : [])
        .filter((line) => typeof line === "string")
        .slice(0, MAX_AGENT_LINES),
    );
    const result = await source.computeLines({
      ...document,
      text: input.text,
      agentLines: memory.agents,
    });
    return {
      lines: result.lines.map(({ line, agent, commit, subject }) => ({
        line,
        agent,
        commit,
        subject,
      })),
    };
  }

  async function markReviewed(input) {
    const document = await resolveDocument(input);
    const texts = Array.isArray(input?.texts)
      ? input.texts.filter((text) => typeof text === "string")
      : [];
    if (!document || typeof input?.text !== "string" || texts.length === 0) {
      return { reviewed: 0, saved: false };
    }
    const result = await source.markReviewed({
      ...document,
      text: input.text,
      lineTexts: texts,
    });
    return { reviewed: result.hashes.length, saved: result.written };
  }

  return { lines, markReviewed };
}

// Whether `folder` is `root` or inside it. Unlike isInsideFolder, hidden
// folders on the way are fine: this only checks a repository root.
function isWithin(folder, root) {
  const relative = path.relative(root, folder);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}
