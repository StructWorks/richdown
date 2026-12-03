import { execFile } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAgentRepository, git, isGitAvailable } from "./helpers/agentRepository.js";

const require = createRequire(import.meta.url);
const { createAiReviewSource } = require("../src/host/aiReviewSource.js");
const { hashLine } = require("../src/host/aiReview.js");

function runGit(cwd, args, { input = "" } = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile("git", args, { cwd, encoding: "utf8" }, (error, stdout) =>
      error ? reject(error) : resolve(stdout),
    );
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

const gitAvailable = isGitAvailable();

let base;

function createSource(overrides = {}) {
  return createAiReviewSource({
    runGit,
    readTextFile: (filePath) => fs.promises.readFile(filePath, "utf8"),
    writeTextFile: vi.fn(async (filePath, text) => {
      await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
      await fs.promises.writeFile(filePath, text);
    }),
    now: () => new Date("2026-12-03T10:00:00.000Z"),
    ...overrides,
  });
}

beforeEach(() => {
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "richdown-ai-review-")));
});

afterEach(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

describe.skipIf(!gitAvailable)("AI review source", () => {
  it("marks the lines of agent commits, with unsaved edits lined up", async () => {
    const repo = createAgentRepository(base);
    const source = createSource();
    const filePath = path.join(repo, "docs/guide.md");

    const { lines, location } = await source.computeLines({
      filePath,
      text: "# Guide\n\ntyped above\nhuman line\nclaude line\nclaude second\n",
    });

    expect(location).toEqual({
      root: repo,
      relativePath: "docs/guide.md",
      repository: { root: repo, relativePath: "docs/guide.md" },
    });
    expect(lines.map(({ line, agent, subject }) => ({ line, agent, subject }))).toEqual([
      { line: 4, agent: "Claude Opus 5.5", subject: "Add the agent lines" },
      { line: 5, agent: "Claude Opus 5.5", subject: "Add the agent lines" },
    ]);
    expect(lines[0].commit).toMatch(/^[0-9a-f]{7}$/);
  });

  it("asks git log once per commit", async () => {
    const repo = createAgentRepository(base);
    const calls = [];
    const source = createSource({
      runGit: (cwd, args, options) => {
        // Every call turns off the repository's file system monitor first.
        expect(args.slice(0, 2)).toEqual(["-c", "core.fsmonitor=false"]);
        calls.push(args[2]);
        return runGit(cwd, args, options);
      },
    });
    const filePath = path.join(repo, "docs/guide.md");
    const text = fs.readFileSync(filePath, "utf8");

    await source.computeLines({ filePath, text });
    await source.computeLines({ filePath, text });

    expect(calls.filter((name) => name === "log")).toHaveLength(1);
    expect(calls.filter((name) => name === "blame")).toHaveLength(2);
  });

  it("writes reviews to .richdown/reviews and stops marking reviewed lines", async () => {
    const repo = createAgentRepository(base);
    const source = createSource();
    const filePath = path.join(repo, "docs/guide.md");
    const text = fs.readFileSync(filePath, "utf8");

    const result = await source.markReviewed({ filePath, text, lineTexts: ["claude line", "", "claude line"] });

    expect(result).toEqual({
      hashes: [hashLine("claude line")],
      written: true,
      reviewFile: path.join(repo, ".richdown/reviews/docs/guide.md.json"),
    });
    expect(JSON.parse(fs.readFileSync(result.reviewFile, "utf8"))).toEqual({
      version: 1,
      file: "docs/guide.md",
      reviewed: [{ hash: hashLine("claude line"), at: "2026-12-03T10:00:00.000Z" }],
    });
    const { lines } = await source.computeLines({ filePath, text });
    expect(lines.map((entry) => entry.line)).toEqual([4]);

    // The agent rewrites the reviewed line: its mark comes back, and the
    // review of the old text is pruned on the next write.
    const rewritten = text.replace("claude line", "claude line, rewritten");
    fs.writeFileSync(filePath, rewritten);
    git(repo, ["commit", "-q", "-a", "-m", "Rewrite\n\nCo-authored-by: Copilot <copilot@users.noreply.github.com>"]);
    const again = await source.computeLines({ filePath, text: rewritten });
    expect(again.lines.map(({ line, agent }) => ({ line, agent }))).toEqual([
      { line: 3, agent: "Copilot" },
      { line: 4, agent: "Claude Opus 5.5" },
    ]);
    await source.markReviewed({ filePath, text: rewritten, lineTexts: ["claude second"] });
    expect(JSON.parse(fs.readFileSync(result.reviewFile, "utf8")).reviewed).toEqual([
      { hash: hashLine("claude second"), at: "2026-12-03T10:00:00.000Z" },
    ]);
  });

  it("does not rewrite an unchanged review file or overwrite a newer version", async () => {
    const repo = createAgentRepository(base);
    const source = createSource();
    const filePath = path.join(repo, "docs/guide.md");
    const text = fs.readFileSync(filePath, "utf8");
    await source.markReviewed({ filePath, text, lineTexts: ["claude line"] });
    const writeTextFile = vi.fn();
    const quiet = createSource({ writeTextFile });

    await quiet.markReviewed({ filePath, text, lineTexts: ["claude line"] });
    expect(writeTextFile).not.toHaveBeenCalled();

    fs.writeFileSync(
      path.join(repo, ".richdown/reviews/docs/guide.md.json"),
      JSON.stringify({ version: 2, reviewed: [] }),
    );
    const newer = await quiet.markReviewed({ filePath, text, lineTexts: ["claude second"] });
    expect(newer.written).toBe(false);
    expect(writeTextFile).not.toHaveBeenCalled();
  });

  it("marks uncommitted agent lines of an untracked file", async () => {
    const repo = createAgentRepository(base);
    const filePath = path.join(repo, "notes.md");
    const source = createSource();

    const { lines } = await source.computeLines({
      filePath,
      text: "mine\nagent wrote this\n",
      agentLines: new Map([[hashLine("agent wrote this"), "Copilot"]]),
      extraReviewed: new Set([hashLine("never")]),
    });

    expect(lines).toEqual([
      { line: 1, agent: "Copilot", commit: null, subject: null, hash: hashLine("agent wrote this") },
    ]);
  });

  it("recognizes extra agent names from the settings", async () => {
    const repo = createAgentRepository(base);
    const filePath = path.join(repo, "docs/guide.md");
    fs.writeFileSync(filePath, "# Guide\n\nhuman line\nclaude line\nclaude second\nkiro line\n");
    git(repo, ["commit", "-q", "-a", "-m", "Kiro\n\nCo-authored-by: Kiro <kiro@example.com>"]);
    const text = fs.readFileSync(filePath, "utf8");

    const without = await createSource().computeLines({ filePath, text });
    const withName = await createSource().computeLines({ filePath, text, extraAgentNames: ["Kiro"] });

    expect(without.lines.map((entry) => entry.line)).toEqual([3, 4]);
    expect(withName.lines.map((entry) => entry.line)).toEqual([3, 4, 5]);
  });

  it("keeps reviews in the fallback root outside a repository", async () => {
    const folder = path.join(base, "plain");
    fs.mkdirSync(path.join(folder, "sub"), { recursive: true });
    const filePath = path.join(folder, "sub/note.md");
    const source = createSource();

    const location = await source.locate(filePath, { fallbackRoot: folder });
    expect(location).toEqual({ root: folder, relativePath: "sub/note.md", repository: null });
    expect(await source.locate(filePath)).toBeNull();
    expect(await source.locate(filePath, { fallbackRoot: path.join(base, "elsewhere") })).toBeNull();
    expect(await source.locate("relative.md")).toBeNull();

    const result = await source.markReviewed({
      filePath,
      text: "agent line\n",
      lineTexts: ["agent line"],
      fallbackRoot: folder,
    });
    expect(result.reviewFile).toBe(path.join(folder, ".richdown/reviews/sub/note.md.json"));
    expect(fs.existsSync(result.reviewFile)).toBe(true);

    const nowhere = await source.markReviewed({ filePath, text: "x\n", lineTexts: ["x"] });
    expect(nowhere).toEqual({ hashes: [hashLine("x")], written: false, reviewFile: null });
  });

  it("uses the fallback root when the repository root is refused", async () => {
    const repo = createAgentRepository(base);
    const filePath = path.join(repo, "docs/guide.md");
    const location = await createSource().locate(filePath, {
      fallbackRoot: path.join(repo, "docs"),
      allowRoot: () => false,
    });
    expect(location).toEqual({
      root: path.join(repo, "docs"),
      relativePath: "guide.md",
      repository: { root: repo, relativePath: "docs/guide.md" },
    });
  });
});

describe("writeFileInsideRoot", () => {
  const { readFileInsideRoot, writeFileInsideRoot } = require("../src/host/safeFiles.js");
  let root;
  let outside;
  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "richdown-safe-")));
    outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "richdown-outside-")));
  });
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  });

  it("creates the folders and writes inside the root", async () => {
    const file = path.join(root, ".richdown", "reviews", "a.md.json");
    await writeFileInsideRoot(root, file, "{}");
    expect(await readFileInsideRoot(root, file)).toBe("{}");
  });

  it("refuses symbolic links on the way or as the file", async () => {
    fs.symlinkSync(outside, path.join(root, ".richdown"));
    await expect(
      writeFileInsideRoot(root, path.join(root, ".richdown", "reviews", "a.json"), "x"),
    ).rejects.toThrow(/not a folder/);
    fs.rmSync(path.join(root, ".richdown"));
    fs.mkdirSync(path.join(root, ".richdown"));
    fs.symlinkSync(path.join(outside, "target.json"), path.join(root, ".richdown", "b.json"));
    await expect(writeFileInsideRoot(root, path.join(root, ".richdown", "b.json"), "x")).rejects.toThrow(
      /symbolic link/,
    );
    await expect(readFileInsideRoot(root, path.join(root, ".richdown", "b.json"))).rejects.toThrow(/symbolic link/);
    expect(fs.existsSync(path.join(outside, "target.json"))).toBe(false);
  });
});
