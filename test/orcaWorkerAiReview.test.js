import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRichdownWorker } from "../src/orca-worker/richdownWorker.js";
import { createWorkspaceFileIndex } from "../src/orca-worker/workspaceFiles.js";
import { runGitProcess } from "../src/orca-worker/aiReview.js";
import { createAgentRepository, git, isGitAvailable } from "./helpers/agentRepository.js";

let base;
let repo;

// The worker's `orca.host` with one local workspace: `root`.
function createWorker(root, options = {}) {
  return createRichdownWorker({
    host: {
      call: vi.fn(async (method) => {
        if (method === "workspace.readContext") {
          return { workspaceId: "ws-1" };
        }
        if (method === "workspace.list") {
          return { workspaces: [{ id: "ws-1", name: "repo", path: root, hostId: "local" }] };
        }
        throw new Error(`unexpected ${method}`);
      }),
    },
    listFiles: createWorkspaceFileIndex({ ttlMs: 0 }).list,
    ...options,
  });
}

beforeEach(() => {
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "richdown-orca-ai-")));
});

afterEach(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

describe.skipIf(!isGitAvailable())("Orca worker AI review", () => {
  beforeEach(() => {
    repo = createAgentRepository(base);
  });

  it("answers the unreviewed agent lines of the open document", async () => {
    const worker = createWorker(repo);
    const documentPath = path.join(repo, "docs/guide.md");

    const result = await worker.aiReview({
      documentPaths: [documentPath],
      workspaceRoot: repo,
      text: "# Guide\n\nhuman line\nclaude line\nclaude second\nagent wrote this\n",
      agentLines: ["agent wrote this", 42],
    });

    expect(result.lines).toEqual([
      { line: 3, agent: "Claude Opus 5.5", commit: expect.stringMatching(/^[0-9a-f]{7}$/), subject: "Add the agent lines" },
      { line: 4, agent: "Claude Opus 5.5", commit: expect.any(String), subject: "Add the agent lines" },
      { line: 5, agent: "an agent", commit: null, subject: null },
    ]);
  });

  it("records reviews in the repository and stops marking them", async () => {
    const worker = createWorker(repo);
    const documentPath = path.join(repo, "docs/guide.md");
    const text = fs.readFileSync(documentPath, "utf8");

    expect(
      await worker.markReviewed({ documentPaths: [documentPath], text, texts: ["claude line", 7] }),
    ).toEqual({ reviewed: 1, saved: true });

    const review = JSON.parse(
      fs.readFileSync(path.join(repo, ".richdown/reviews/docs/guide.md.json"), "utf8"),
    );
    expect(review).toMatchObject({ version: 1, file: "docs/guide.md" });
    expect(review.reviewed).toHaveLength(1);
    const { lines } = await worker.aiReview({ documentPaths: [documentPath], text });
    expect(lines.map((entry) => entry.line)).toEqual([4]);
  });

  it("keeps reviews in the workspace when the repository root is outside it", async () => {
    const docs = path.join(repo, "docs");
    const worker = createWorker(docs);
    const documentPath = path.join(docs, "guide.md");
    const text = fs.readFileSync(documentPath, "utf8");

    // Git still blames in the repository; only the review file moves.
    const { lines } = await worker.aiReview({ documentPaths: [documentPath], text });
    expect(lines.map((entry) => entry.line)).toEqual([3, 4]);
    expect(await worker.markReviewed({ documentPaths: [documentPath], text, texts: ["claude line"] })).toEqual({
      reviewed: 1,
      saved: true,
    });
    expect(fs.existsSync(path.join(docs, ".richdown/reviews/guide.md.json"))).toBe(true);
    expect(fs.existsSync(path.join(repo, ".richdown"))).toBe(false);
    const after = await worker.aiReview({ documentPaths: [documentPath], text });
    expect(after.lines.map((entry) => entry.line)).toEqual([4]);
  });

  it("refuses documents outside the workspaces and bad input", async () => {
    const worker = createWorker(repo);
    const outside = path.join(base, "outside.md");
    fs.writeFileSync(outside, "x\n");
    const hidden = path.join(repo, ".git", "notes.md");

    for (const documentPaths of [[outside], [hidden], ["relative.md"], [path.join(repo, "a.txt")], "nope", undefined]) {
      expect(await worker.aiReview({ documentPaths, text: "x" })).toEqual({ lines: [] });
      expect(await worker.markReviewed({ documentPaths, text: "x", texts: ["x"] })).toEqual({
        reviewed: 0,
        saved: false,
      });
    }
    const documentPath = path.join(repo, "docs/guide.md");
    expect(await worker.aiReview({ documentPaths: [documentPath] })).toEqual({ lines: [] });
    expect(await worker.markReviewed({ documentPaths: [documentPath], text: "x", texts: [] })).toEqual({
      reviewed: 0,
      saved: false,
    });
  });

  it("runs git with the text on stdin and reports failures", async () => {
    await expect(runGitProcess(repo, ["hash-object", "--stdin"], { input: "x" })).resolves.toMatch(/^[0-9a-f]{40}\n$/);
    await expect(runGitProcess(base, ["rev-parse", "--show-toplevel"])).rejects.toMatchObject({
      stderr: expect.stringMatching(/not a git repository/i),
    });
    git(repo, ["status"]);
  });
});
