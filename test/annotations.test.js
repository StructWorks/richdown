import { execFile } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { git, isGitAvailable } from "./helpers/agentRepository.js";

const require = createRequire(import.meta.url);
const {
  ANNOTATIONS_DIR,
  annotationDir,
  authorIdOf,
  createAnnotationsSource,
  parseAnnotationFile,
  parseAnnotationFilePath,
  readResolution,
} = require("../src/host/annotations.js");
const {
  listFilesInsideRoot,
  readFileStrictlyInsideRoot,
} = require("../src/host/safeFiles.js");

function runGit(cwd, args) {
  return new Promise((resolve, reject) => {
    execFile("git", args, { cwd, encoding: "utf8" }, (error, stdout) =>
      error ? reject(error) : resolve(stdout),
    );
  });
}

const STROKE = { color: "#e53935", width: 0.006, points: [0.1, 0.2, 0.5, 0.3, 0.2, 0.6] };

function fileText({ version = 2, name = "Yo", id = "3f9c2a7b1e04", annotations }) {
  return JSON.stringify({ version, author: { id, name }, annotations });
}

function ink(id, text, extra = {}) {
  return {
    id,
    anchor: { type: "Paragraph", text, section: "", occurrence: 0 },
    strokes: [STROKE],
    ...extra,
  };
}

function write(filePath, text) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, text);
}

function createSource(overrides = {}) {
  return createAnnotationsSource({
    runGit,
    listFiles: (folder, root) => listFilesInsideRoot(root, folder),
    readTextFile: (filePath, root) => readFileStrictlyInsideRoot(root, filePath),
    ...overrides,
  });
}

const gitAvailable = isGitAvailable();
let base;

beforeEach(() => {
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "richdown-annotations-")));
});

afterEach(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

describe("annotation file names", () => {
  it("takes the writer's id from a file name of 6 to 40 letters and digits", () => {
    expect(authorIdOf("3F9C2A7B1E04.json")).toBe("3f9c2a7b1e04");
    expect(authorIdOf("docs/a.md/abcdef.json")).toBe("abcdef");
    expect(authorIdOf("abcde.json")).toBeNull();
    expect(authorIdOf(`${"a".repeat(41)}.json`)).toBeNull();
    expect(authorIdOf("notes-1.json")).toBeNull();
    expect(authorIdOf("abcdef.txt")).toBeNull();
    expect(authorIdOf(undefined)).toBeNull();
  });

  it("keeps a document's folder inside the annotations folder", () => {
    expect(annotationDir("docs/a.md")).toBe(`${ANNOTATIONS_DIR}/docs/a.md`);
    expect(annotationDir("../a.md")).toBeNull();
    expect(annotationDir("docs/../../a.md")).toBeNull();
    expect(annotationDir("docs//a.md")).toBeNull();
    expect(annotationDir("")).toBeNull();
  });

  it("tells which document and writer a watched file is", () => {
    expect(parseAnnotationFilePath(".richdown/annotations/docs/a.md/abcdef12.json")).toEqual({
      documentPath: "docs/a.md",
      authorId: "abcdef12",
    });
    expect(parseAnnotationFilePath(".richdown/annotations/a.md/abc.json")).toBeNull();
    expect(parseAnnotationFilePath(".richdown/annotations/abcdef12.json")).toBeNull();
    expect(parseAnnotationFilePath(".richdown/reviews/a.md/abcdef12.json")).toBeNull();
  });
});

describe("readResolution", () => {
  it("normalizes resolutions as richdown-web does", () => {
    expect(readResolution(true)).toEqual({ status: "fixed" });
    expect(readResolution("  Removed it. ")).toEqual({ status: "fixed", comment: "Removed it." });
    expect(readResolution("   ")).toBeNull();
    expect(readResolution({ status: "open", comment: "later" })).toBeNull();
    expect(readResolution({ status: "Open" })).toBeNull();
    expect(readResolution({ status: "declined", comment: " No. ", by: " Ken ", extra: 1 })).toEqual({
      status: "declined",
      comment: "No.",
      by: "Ken",
    });
    expect(readResolution({ comment: "Done" })).toEqual({ status: "fixed", comment: "Done" });
    expect(readResolution({ status: "Deferred" })).toEqual({ status: "deferred" });
    expect(readResolution(false)).toBeNull();
    expect(readResolution(null)).toBeNull();
    expect(readResolution(["fixed"])).toBeNull();
    expect(readResolution(3)).toBeNull();
  });
});

describe("parseAnnotationFile", () => {
  it("reads version 1 and version 2 files with comments, notes and resolutions", () => {
    const v1 = parseAnnotationFile(
      JSON.stringify({ author: { id: "abcdef", name: "A" }, annotations: [ink("a1", "Hello")] }),
    );
    expect(v1).toEqual({
      version: 1,
      author: { id: "abcdef", name: "A" },
      annotations: [
        {
          id: "a1",
          anchor: { type: "Paragraph", text: "Hello", section: "", occurrence: 0 },
          strokes: [STROKE],
        },
      ],
    });

    const v2 = parseAnnotationFile(
      fileText({
        annotations: [
          ink("a1", "Hello", {
            note: " shorter ",
            marks: [{ kind: "strike", exact: "very", prefix: "a ", suffix: " b" }, { kind: "weird", exact: "x" }, { nope: 1 }],
            layout: { width: 912, lineHeight: 27 },
            resolution: "Removed it.",
          }),
          {
            id: "c1",
            kind: "comment",
            anchor: { type: "Paragraph", text: "Hello", occurrence: -1 },
            marks: [{ kind: "comment", exact: "Hello", partial: true }],
            note: "Say how soon.",
            resolution: { status: "declined", by: "Ken" },
            strokes: [],
          },
        ],
      }),
    );
    expect(v2.version).toBe(2);
    expect(v2.annotations[0]).toMatchObject({
      note: "shorter",
      marks: [
        { kind: "strike", exact: "very", prefix: "a ", suffix: " b" },
        { kind: "other", exact: "x", prefix: "", suffix: "" },
      ],
      layout: { width: 912, lineHeight: 27 },
      resolution: { status: "fixed", comment: "Removed it." },
    });
    expect(v2.annotations[1]).toEqual({
      id: "c1",
      kind: "comment",
      anchor: { type: "Paragraph", text: "Hello", section: "", occurrence: 0 },
      marks: [{ kind: "comment", exact: "Hello", prefix: "", suffix: "", partial: true }],
      note: "Say how soon.",
      resolution: { status: "declined", by: "Ken" },
      strokes: [],
    });
  });

  it("leaves out annotations and strokes that are not well formed", () => {
    const parsed = parseAnnotationFile(
      fileText({
        annotations: [
          ink("a1", "Hello", {
            strokes: [
              STROKE,
              { color: "red", width: 1, points: [0, 0, 0] },
              { color: "#000000", width: 1, points: [0, 0] },
              { color: "#000000", width: 1, points: [0, true, 0] },
            ],
            layout: { width: 20 },
          }),
          { id: "no-anchor", strokes: [] },
          { anchor: {}, strokes: [] },
          { id: "no-strokes", anchor: {} },
          null,
        ],
      }),
    );
    expect(parsed.annotations).toHaveLength(1);
    expect(parsed.annotations[0].strokes).toEqual([STROKE]);
    expect(parsed.annotations[0].layout).toBeUndefined();
  });

  it("skips files that are not JSON, not annotations, or from a newer version", () => {
    expect(parseAnnotationFile("{ not json")).toBeNull();
    expect(parseAnnotationFile("")).toBeNull();
    expect(parseAnnotationFile("[]")).toBeNull();
    expect(parseAnnotationFile(JSON.stringify({ version: 2 }))).toBeNull();
    expect(parseAnnotationFile(fileText({ version: 3, annotations: [] }))).toBeNull();
    expect(parseAnnotationFile(fileText({ version: "2", annotations: [] }))).toBeNull();
    expect(parseAnnotationFile(fileText({ version: 0, annotations: [] }))).toBeNull();
  });
});

describe("annotations source", () => {
  function workspaceFixture() {
    const root = path.join(base, "work");
    write(path.join(root, "docs/a.md"), "Hello\n");
    const folder = path.join(root, ".richdown/annotations/docs/a.md");
    write(
      path.join(folder, "bbbbbb22.json"),
      fileText({ name: "Ken", id: "whatever", annotations: [ink("k1", "Hello", { resolution: true })] }),
    );
    write(path.join(folder, "aaaaaa11.json"), fileText({ name: "Yo", annotations: [ink("y1", "Hello")] }));
    write(path.join(folder, "cccccc33.json"), "{ broken");
    write(path.join(folder, "dddddd44.json"), fileText({ version: 3, annotations: [ink("n1", "Hello")] }));
    write(path.join(folder, "notes.json"), fileText({ annotations: [ink("x1", "Hello")] }));
    write(path.join(folder, "eeeeee55.txt"), fileText({ annotations: [ink("x2", "Hello")] }));
    return { root, folder, filePath: path.join(root, "docs/a.md") };
  }

  it("reads every writer's file of the document from the workspace folder outside Git", async () => {
    const { root, filePath } = workspaceFixture();
    const failingGit = vi.fn(async () => {
      throw new Error("not a git repository");
    });
    const source = createSource({ runGit: failingGit });

    const { location, sets } = await source.load(filePath, { fallbackRoot: root });

    expect(failingGit).toHaveBeenCalled();
    expect(location).toEqual({ root, relativePath: "docs/a.md", git: false });
    expect(sets).toEqual([
      {
        author: { id: "aaaaaa11", name: "Yo" },
        annotations: [expect.objectContaining({ id: "y1" })],
      },
      {
        author: { id: "bbbbbb22", name: "Ken" },
        annotations: [expect.objectContaining({ id: "k1", resolution: { status: "fixed" } })],
      },
    ]);
  });

  it("does not ask Git in an untrusted workspace", async () => {
    const { root, filePath } = workspaceFixture();
    const spyGit = vi.fn(runGit);
    const source = createSource({ runGit: spyGit });

    const { location, sets } = await source.load(filePath, { fallbackRoot: root, trusted: false });

    expect(spyGit).not.toHaveBeenCalled();
    expect(location.root).toBe(root);
    expect(sets.map((set) => set.author.id)).toEqual(["aaaaaa11", "bbbbbb22"]);
  });

  it("has nothing for a document without a root or without annotations", async () => {
    const { root } = workspaceFixture();
    const source = createSource({ runGit: async () => Promise.reject(new Error("no git")) });

    expect(await source.load("relative.md", { fallbackRoot: root })).toEqual({ location: null, sets: [] });
    expect(await source.load(path.join(base, "elsewhere/x.md"), { fallbackRoot: root })).toEqual({
      location: null,
      sets: [],
    });
    expect(await source.load(path.join(root, "x.md"), { fallbackRoot: "relative" })).toEqual({
      location: null,
      sets: [],
    });
    write(path.join(root, "docs/b.md"), "B\n");
    expect((await source.load(path.join(root, "docs/b.md"), { fallbackRoot: root })).sets).toEqual([]);
  });

  it("skips a file that cannot be read", async () => {
    const { root, filePath } = workspaceFixture();
    const source = createSource({
      runGit: async () => Promise.reject(new Error("no git")),
      readTextFile: async (file, fileRoot) => {
        if (file.endsWith("aaaaaa11.json")) throw new Error("EACCES");
        return readFileStrictlyInsideRoot(fileRoot, file);
      },
    });
    const { sets } = await source.load(filePath, { fallbackRoot: root });
    expect(sets.map((set) => set.author.id)).toEqual(["bbbbbb22"]);
  });

  it("refuses symbolic links on the way to the annotations", async () => {
    const outside = path.join(base, "outside");
    write(path.join(outside, "annotations/docs/a.md/aaaaaa11.json"), fileText({ annotations: [ink("o1", "Hello")] }));
    write(path.join(outside, "secret.json"), fileText({ annotations: [ink("s1", "Hello")] }));
    const source = createSource({ runGit: async () => Promise.reject(new Error("no git")) });

    // .richdown itself is a link out of the workspace.
    const linkedRoot = path.join(base, "linked");
    write(path.join(linkedRoot, "docs/a.md"), "Hello\n");
    fs.symlinkSync(outside, path.join(linkedRoot, ".richdown"));
    expect(
      (await source.load(path.join(linkedRoot, "docs/a.md"), { fallbackRoot: linkedRoot })).sets,
    ).toEqual([]);

    // The document's folder is a link.
    const folderRoot = path.join(base, "folder-link");
    write(path.join(folderRoot, "docs/a.md"), "Hello\n");
    fs.mkdirSync(path.join(folderRoot, ".richdown/annotations/docs"), { recursive: true });
    fs.symlinkSync(
      path.join(outside, "annotations/docs/a.md"),
      path.join(folderRoot, ".richdown/annotations/docs/a.md"),
    );
    expect(
      (await source.load(path.join(folderRoot, "docs/a.md"), { fallbackRoot: folderRoot })).sets,
    ).toEqual([]);

    // One writer's file is a link: only that one is left out.
    const { root, folder, filePath } = workspaceFixture();
    fs.symlinkSync(path.join(outside, "secret.json"), path.join(folder, "ffffff66.json"));
    const { sets } = await source.load(filePath, { fallbackRoot: root });
    expect(sets.map((set) => set.author.id)).toEqual(["aaaaaa11", "bbbbbb22"]);
  });

  it.skipIf(!gitAvailable)("reads from the repository's root, above the workspace folder", async () => {
    const repo = path.join(base, "repo");
    write(path.join(repo, "packages/site/docs/a.md"), "Hello\n");
    git(repo, ["init", "-q"]);
    write(
      path.join(repo, ".richdown/annotations/packages/site/docs/a.md/aaaaaa11.json"),
      fileText({ annotations: [ink("r1", "Hello")] }),
    );
    // A folder-rooted copy that must not be read when Git knows better.
    write(
      path.join(repo, "packages/site/.richdown/annotations/docs/a.md/bbbbbb22.json"),
      fileText({ annotations: [ink("w1", "Hello")] }),
    );
    const source = createSource();

    const { location, sets } = await source.load(path.join(repo, "packages/site/docs/a.md"), {
      fallbackRoot: path.join(repo, "packages/site"),
    });

    expect(location).toEqual({ root: repo, relativePath: "packages/site/docs/a.md", git: true });
    expect(sets).toEqual([
      { author: { id: "aaaaaa11", name: "Yo" }, annotations: [expect.objectContaining({ id: "r1" })] },
    ]);
  });
});

describe("safe annotation reads", () => {
  it("lists only plain files in a folder inside the root", async () => {
    const root = path.join(base, "root");
    write(path.join(root, "a/one.json"), "1");
    fs.mkdirSync(path.join(root, "a/sub"));
    fs.symlinkSync(path.join(root, "a/one.json"), path.join(root, "a/link.json"));
    expect(await listFilesInsideRoot(root, path.join(root, "a"))).toEqual(["one.json"]);
    await expect(listFilesInsideRoot(root, root)).rejects.toThrow(/outside/);
    await expect(listFilesInsideRoot(root, path.join(base, "other"))).rejects.toThrow(/outside/);
    await expect(listFilesInsideRoot(root, path.join(root, "missing"))).rejects.toThrow();
    await expect(listFilesInsideRoot(root, path.join(root, "a/one.json"))).rejects.toThrow(/not a folder/);
  });

  it("reads a file only when nothing on the way is a link", async () => {
    const root = path.join(base, "root");
    write(path.join(root, "a/one.json"), "1");
    fs.symlinkSync(path.join(root, "a"), path.join(root, "b"));
    expect(await readFileStrictlyInsideRoot(root, path.join(root, "a/one.json"))).toBe("1");
    await expect(readFileStrictlyInsideRoot(root, path.join(root, "b/one.json"))).rejects.toThrow(/symbolic link/);
    await expect(readFileStrictlyInsideRoot(root, path.join(root, "a"))).rejects.toThrow(/not a file/);
    await expect(readFileStrictlyInsideRoot(root, path.join(root, "../x.json"))).rejects.toThrow(/outside/);
  });
});
