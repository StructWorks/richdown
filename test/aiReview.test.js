import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const {
  addReviewed,
  changedLines,
  createAgentLineMemory,
  createAgentMatcher,
  documentLineHashes,
  findCommitAgent,
  hashLine,
  mapBlameToText,
  parseBlameEntries,
  parseCommitLog,
  parseReviewFile,
  parseTrailers,
  pruneReviewed,
  reviewFilePath,
  selectUnreviewedAgentLines,
  serializeReviewFile,
  sha256Hex,
  splitIdentity,
} = require("../src/host/aiReview.js");

const sha = (text) => createHash("sha256").update(text, "utf8").digest("hex");
const HASH_A = "a".repeat(40);
const HASH_B = "b".repeat(40);
const ZERO = "0".repeat(40);

describe("line hashes", () => {
  it.each(["", "abc", "日本語の行", "x".repeat(55), "x".repeat(56), "y".repeat(200)])(
    "match node's SHA-256 for %j",
    (text) => {
      expect(sha256Hex(text)).toBe(sha(text));
    },
  );

  it("ignore trailing whitespace and carriage returns", () => {
    expect(hashLine("Some text  \r")).toBe(sha("Some text"));
    expect(hashLine("  indented")).toBe(sha("  indented"));
  });

  it("collect the document's non-blank lines only", () => {
    const hashes = documentLineHashes("one\n\n   \ntwo\n");
    expect([...hashes].sort()).toEqual([sha("one"), sha("two")].sort());
  });
});

describe("agent names", () => {
  it("match built-in agents as words, case ignored", () => {
    const matches = createAgentMatcher();
    expect(matches("Claude Opus 5.5")).toBe(true);
    expect(matches("copilot-swe-agent[bot]")).toBe(true);
    expect(matches("OPENAI codex")).toBe(true);
    expect(matches("Ampersand Smith")).toBe(false);
    expect(matches("Ada Lovelace")).toBe(false);
    expect(matches(undefined)).toBe(false);
  });

  it("add names from the settings and skip unusable ones", () => {
    const matches = createAgentMatcher(["Kiro", "  ", 7, "Tab.nine"]);
    expect(matches("Kiro Agent")).toBe(true);
    expect(matches("Tab.nine")).toBe(true);
    expect(matches("Tabxnine")).toBe(false);
    expect(createAgentMatcher("not a list")("Claude")).toBe(true);
  });

  it("split a trailer value into name and address", () => {
    expect(splitIdentity("Claude Opus 5.5 <noreply@anthropic.com>")).toEqual({
      name: "Claude Opus 5.5",
      email: "noreply@anthropic.com",
    });
    expect(splitIdentity("Copilot")).toEqual({ name: "Copilot", email: "" });
  });
});

describe("commit agents", () => {
  const matches = createAgentMatcher();

  it("read the agent from co-author, generated-by and assisted-by trailers", () => {
    expect(
      findCommitAgent(
        { trailers: "Signed-off-by: Ada <ada@example.com>\nCo-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" },
        matches,
      ),
    ).toBe("Claude Opus 5.5");
    expect(findCommitAgent({ trailers: "generated-by: Codex" }, matches)).toBe("Codex");
    expect(findCommitAgent({ trailers: "ASSISTED-BY: Gemini 3 Pro" }, matches)).toBe("Gemini 3 Pro");
  });

  it("ignore agents named in other trailers and people as co-authors", () => {
    expect(findCommitAgent({ trailers: "Reviewed-by: Claude" }, matches)).toBeNull();
    expect(findCommitAgent({ trailers: "Co-authored-by: Ada <ada@example.com>" }, matches)).toBeNull();
    expect(findCommitAgent(null, matches)).toBeNull();
  });

  it("recognize an agent's address in a trailer with another name", () => {
    expect(
      findCommitAgent({ trailers: "Co-authored-by: Assistant <noreply@anthropic.com>" }, matches),
    ).toBe("Assistant");
  });

  it("treat agent bot accounts and agent addresses as authors", () => {
    expect(
      findCommitAgent({ authorName: "copilot-swe-agent[bot]", authorEmail: "x@users.noreply.github.com" }, matches),
    ).toBe("copilot-swe-agent[bot]");
    expect(findCommitAgent({ authorName: "Claude", authorEmail: "NoReply@Anthropic.com" }, matches)).toBe("Claude");
    expect(findCommitAgent({ authorName: "", authorEmail: "noreply@anthropic.com" }, matches)).toBe("Claude");
    // A person named like an agent is still a person.
    expect(findCommitAgent({ authorName: "Devin Smith", authorEmail: "devin@example.com" }, matches)).toBeNull();
    expect(findCommitAgent({ authorName: "dependabot[bot]", authorEmail: "x@github.com" }, matches)).toBeNull();
  });

  it("parse trailer lines", () => {
    expect(parseTrailers("Co-authored-by: A\nnot a trailer\nKey:  value  \n")).toEqual([
      { key: "Co-authored-by", value: "A" },
      { key: "Key", value: "value" },
    ]);
  });
});

describe("git output", () => {
  it("reads git log records with their trailers", () => {
    const output =
      `${HASH_A}\x1fAda\x1fada@example.com\x1fAdd intro\x1fCo-authored-by: Claude <noreply@anthropic.com>\n\x1e\n` +
      `${HASH_B}\x1fBob\x1fbob@example.com\x1fFix typo\x1f\x1e\n` +
      "garbage\x1e";
    const commits = parseCommitLog(output);
    expect([...commits.keys()]).toEqual([HASH_A, HASH_B]);
    expect(commits.get(HASH_A)).toMatchObject({
      authorName: "Ada",
      subject: "Add intro",
      trailers: "Co-authored-by: Claude <noreply@anthropic.com>\n",
    });
    expect(commits.get(HASH_B).trailers).toBe("");
  });

  it("reads the commit of every line from blame's line porcelain", () => {
    const output = [
      `${HASH_A} 1 1 2`,
      "author Ada",
      "summary First",
      "filename a.md",
      "\t# Title",
      `${HASH_A} 2 2`,
      "author Ada",
      "filename a.md",
      `\t${HASH_B} 9 9 9`,
      `${ZERO} 3 3 1`,
      "author Not Committed Yet",
      "filename a.md",
      "\tnew line",
      "",
    ].join("\n");
    expect(parseBlameEntries(output)).toEqual([
      { hash: HASH_A, text: "# Title" },
      { hash: HASH_A, text: `${HASH_B} 9 9 9` },
      { hash: ZERO, text: "new line" },
    ]);
    expect(parseBlameEntries("")).toEqual([]);
  });

  it("maps the committed file's blame onto the editor's text", () => {
    const entries = [
      { hash: HASH_A, text: "a" },
      { hash: HASH_B, text: "b" },
      { hash: HASH_A, text: "c" },
      { hash: HASH_B, text: "d" },
    ];
    // An inserted line and a changed line are uncommitted; the rest keep
    // their commits, also after the insertion.
    expect(mapBlameToText(entries, "a\nnew\nb\nC\nd")).toEqual([HASH_A, ZERO, HASH_B, ZERO, HASH_B]);
    expect(mapBlameToText(entries, "a\nb\nc\nd")).toEqual([HASH_A, HASH_B, HASH_A, HASH_B]);
    expect(mapBlameToText([], "x")).toEqual([ZERO]);
  });
});

describe("agent lines that are not committed", () => {
  it("are the lines the new text gained, moved lines aside", () => {
    expect(changedLines("a\nb\nc\n", "new\na\nb changed\nc\n\n")).toEqual(["new", "b changed"]);
    expect(changedLines("a\na\n", "a\na\na\n")).toEqual(["a"]);
    expect(changedLines("a  \n", "a\n")).toEqual([]);
  });

  it("are remembered by hash, oldest dropped first", () => {
    const memory = createAgentLineMemory({ maxEntries: 2 });
    expect(memory.record("a\n", "a\nb\nc\nd\n", "Copilot")).toBe(3);
    expect([...memory.agents.keys()]).toEqual([hashLine("c"), hashLine("d")]);
    memory.recordLines(["e", "  "]);
    expect(memory.agents.get(hashLine("e"))).toBe("an agent");
    memory.forget([hashLine("e")]);
    expect(memory.agents.has(hashLine("e"))).toBe(false);
  });
});

describe("unreviewed agent lines", () => {
  const commits = new Map([
    [HASH_A, { hash: HASH_A, subject: "Write intro", trailers: "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>" }],
    [HASH_B, { hash: HASH_B, subject: "Human edit", trailers: "", authorName: "Ada" }],
  ]);

  it("mark committed agent lines and uncommitted agent writes, but not blank or reviewed ones", () => {
    const text = "# Intro\n\nagent line\nhuman line\nfresh agent line\nfresh human line\nreviewed line";
    const blame = [HASH_A, HASH_A, HASH_A, HASH_B, ZERO, ZERO, HASH_A];
    const lines = selectUnreviewedAgentLines({
      text,
      blame,
      commits,
      agentLines: new Map([[hashLine("fresh agent line"), "Copilot"]]),
      reviewed: new Set([hashLine("reviewed line")]),
    });
    expect(lines.map(({ hash, ...entry }) => entry)).toEqual([
      { line: 0, agent: "Claude Opus 5.5", commit: HASH_A.slice(0, 7), subject: "Write intro" },
      { line: 2, agent: "Claude Opus 5.5", commit: HASH_A.slice(0, 7), subject: "Write intro" },
      { line: 4, agent: "Copilot", commit: null, subject: null },
    ]);
    expect(lines[0].hash).toBe(hashLine("# Intro"));
  });

  it("treat every line as uncommitted without blame", () => {
    const lines = selectUnreviewedAgentLines({
      text: "one\ntwo\n",
      agentLines: new Map([[hashLine("two"), "an agent"]]),
    });
    expect(lines.map((entry) => entry.line)).toEqual([1]);
  });

  it("ignore commits git did not describe", () => {
    expect(
      selectUnreviewedAgentLines({ text: "one", blame: ["c".repeat(40)], commits }),
    ).toEqual([]);
  });
});

describe("review file", () => {
  it("lives under .richdown/reviews by the document's path", () => {
    expect(reviewFilePath("docs/guide.md")).toBe(".richdown/reviews/docs/guide.md.json");
    expect(reviewFilePath("docs\\guide.md")).toBe(".richdown/reviews/docs/guide.md.json");
    expect(reviewFilePath("../outside.md")).toBeNull();
    expect(reviewFilePath("")).toBeNull();
  });

  it("reads entries and tolerates broken files", () => {
    const text = JSON.stringify({
      version: 1,
      file: "docs/guide.md",
      reviewed: [
        { hash: sha("a").toUpperCase(), at: "2026-01-01T00:00:00.000Z" },
        { hash: sha("a"), at: "duplicate" },
        { hash: "not-a-hash" },
        { hash: sha("b") },
      ],
    });
    expect(parseReviewFile(text, "x.md")).toEqual({
      version: 1,
      file: "docs/guide.md",
      reviewed: [
        { hash: sha("a"), at: "2026-01-01T00:00:00.000Z" },
        { hash: sha("b"), at: "" },
      ],
    });
    for (const broken of [undefined, "", "{", "[]", "null"]) {
      expect(parseReviewFile(broken, "x.md")).toEqual({ version: 1, file: "x.md", reviewed: [] });
    }
    expect(parseReviewFile('{"version":2,"reviewed":[]}', "x.md")).toMatchObject({
      version: 2,
      file: "x.md",
      newerVersion: true,
    });
  });

  it("adds new hashes, keeps the first review time, prunes and sorts", () => {
    let review = parseReviewFile("", "a.md");
    review = addReviewed(review, [sha("two"), sha("one")], "T1");
    review = addReviewed(review, [sha("one"), sha("gone")], "T2");
    expect(review.reviewed).toEqual([
      { hash: sha("two"), at: "T1" },
      { hash: sha("one"), at: "T1" },
      { hash: sha("gone"), at: "T2" },
    ]);
    review = pruneReviewed(review, "one\ntwo   \n");
    const text = serializeReviewFile(review);
    expect(text.endsWith("\n")).toBe(true);
    const data = JSON.parse(text);
    expect(data).toEqual({
      version: 1,
      file: "a.md",
      reviewed: [sha("one"), sha("two")]
        .sort()
        .map((hash) => ({ hash, at: "T1" })),
    });
    expect(parseReviewFile(text, "a.md").reviewed).toHaveLength(2);
  });
});
