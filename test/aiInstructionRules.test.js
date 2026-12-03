import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const { lintMarkdown, lintRules } = require("../src/host/markdownLinter.js");
const { resolveLintConfig } = require("../src/host/markdownQualityConfig.js");
const {
  defaultAiInstructionFiles,
  describeLintedFile,
  joinPath,
  matchesAiInstructionFile,
  normalizeInstruction,
} = require("../src/host/aiInstructionRules.js");
const {
  computeMarkdownStatistics,
  estimateTokens,
  formatTokenCount,
} = require("../src/host/markdownStatistics.js");

const aiRuleNames = lintRules.filter((rule) => rule.aiInstructions).map((rule) => rule.name);

// A workspace at /work with these files; the linted file is /work/CLAUDE.md
// unless a test says otherwise.
function createFileSystem(files = []) {
  const existing = new Set(files);
  return (filePath) => existing.has(filePath);
}

function lintFile(
  text,
  { config = {}, filePath = "/work/CLAUDE.md", files = [], ...options } = {},
) {
  const lintConfig = resolveLintConfig(config);
  return lintMarkdown(text, lintConfig.rules, {
    filePath,
    workspaceRoot: "/work",
    fileExists: createFileSystem(files),
    aiInstructionFiles: lintConfig.aiInstructionFiles,
    ...options,
  }).filter((diagnostic) => aiRuleNames.includes(diagnostic.rule));
}

function lintRule(name, text, options = {}) {
  const { value = true, ...rest } = options;
  return lintFile(text, {
    config: { lint: { default: false, rules: { [name]: value } } },
    ...rest,
  });
}

const summarize = (diagnostics) =>
  diagnostics.map((diagnostic) => `${diagnostic.line + 1}:${diagnostic.rule}`);
const messages = (diagnostics) => diagnostics.map((diagnostic) => diagnostic.message);

describe("AI instruction file targeting", () => {
  it.each([
    "/work/CLAUDE.md",
    "/work/claude.md",
    "/work/CLAUDE.local.md",
    "/work/packages/app/AGENTS.md",
    "/work/AGENT.md",
    "/work/GEMINI.md",
    "/work/.claude/skills/pdf/SKILL.md",
    "/work/.github/copilot-instructions.md",
    "/work/.github/instructions/react.instructions.md",
    "/work/.claude/agents/reviewer.md",
    "/work/.claude/commands/release.md",
    "/work/.claude/commands/git/commit.md",
    "/work/.cursor/rules/style.mdc",
    "/work/.cursor/rules/nested/style.md",
    "/work/.windsurf/rules/style.md",
    "C:\\work\\.github\\copilot-instructions.md",
  ])("treats %s as an instruction file", (filePath) => {
    expect(matchesAiInstructionFile(filePath)).toBe(true);
  });

  it.each([
    "/work/README.md",
    "/work/docs/CLAUDE.md.bak",
    "/work/MYCLAUDE.md",
    "/work/copilot-instructions.md",
    "/work/.github/instructions/react.md",
    "/work/.claude/agents/nested/reviewer.md",
    "/work/.cursor/rules/style.txt",
  ])("does not treat %s as an instruction file", (filePath) => {
    expect(matchesAiInstructionFile(filePath)).toBe(false);
  });

  it("matches custom names and globs, ignoring case and a leading ./", () => {
    expect(matchesAiInstructionFile("/work/docs/agents/a.md", ["docs/agents/*.md"])).toBe(true);
    expect(matchesAiInstructionFile("/work/docs/agents/x/a.md", ["docs/agents/*.md"])).toBe(false);
    // Patterns come from the repository: they are matched without regular
    // expressions, and long or broken patterns match nothing.
    expect(matchesAiInstructionFile("/work/a/b/c.md", ["**/**/**/**/**/**/**/**/c.md"])).toBe(true);
    expect(matchesAiInstructionFile("/work/a/b/c.md", ["a/**/c.md", "x/**/c.md"])).toBe(true);
    expect(matchesAiInstructionFile("/work/a.md", ["{a,b.md"])).toBe(false);
    expect(matchesAiInstructionFile("/work/b.md", ["{a,b}.md"])).toBe(true);
    expect(matchesAiInstructionFile("/work/a.md", [`${"a*".repeat(200)}.md`])).toBe(false);
    expect(matchesAiInstructionFile("/work/aaaaaaaaa.md", ["a*a*a*a*a*a*a*a*a*.md"])).toBe(true);
    expect(matchesAiInstructionFile("/work/x.md", ["{a,b}{c,d}{e,f}{g,h}{i,j}{k,l}.md"])).toBe(false);
    // A path that would make a backtracking matcher blow up returns at once.
    const started = Date.now();
    expect(
      matchesAiInstructionFile(`/${"a".repeat(200)}b.md`, ["*a*a*a*a*a*a*a*a*a*a*a*a*a*a*c.md"]),
    ).toBe(false);
    expect(Date.now() - started).toBeLessThan(200);
    expect(matchesAiInstructionFile("/work/docs/agents/x/a.md", ["./docs/**/*.md"])).toBe(true);
    expect(matchesAiInstructionFile("/work/Prompt.MD", ["prompt.md"])).toBe(true);
    expect(matchesAiInstructionFile("/work/a+b.md", ["a+b.md"])).toBe(true);
    expect(matchesAiInstructionFile("/work/a1.md", ["a?.md"])).toBe(true);
    expect(matchesAiInstructionFile("/work/CLAUDE.md", [])).toBe(false);
    expect(matchesAiInstructionFile("/work/CLAUDE.md", ["", "  ", 3])).toBe(false);
    expect(matchesAiInstructionFile("/work/CLAUDE.md", null)).toBe(false);
    expect(matchesAiInstructionFile(null)).toBe(false);
  });

  it("only runs the ai-* rules on instruction files", () => {
    const text = "Read @docs/missing.md.\n";
    expect(summarize(lintFile(text))).toEqual(["1:ai-broken-reference"]);
    expect(lintFile(text, { filePath: "/work/README.md" })).toEqual([]);
    // Orca and other callers that pass no file path get none of them.
    expect(
      lintMarkdown(text, resolveLintConfig({}).rules).filter((diagnostic) =>
        aiRuleNames.includes(diagnostic.rule),
      ),
    ).toEqual([]);
    expect(lintMarkdown(text, resolveLintConfig({}).rules, null)).toEqual([]);
  });

  it("uses the files from the configuration", () => {
    const text = "Read @docs/missing.md.\n";
    const config = { lint: { aiInstructions: { files: ["README.md"] } } };
    expect(lintFile(text, { config })).toEqual([]);
    expect(summarize(lintFile(text, { config, filePath: "/work/README.md" }))).toEqual([
      "1:ai-broken-reference",
    ]);
    expect(lintFile(text, { config: { lint: { aiInstructions: false } } })).toEqual([]);
  });

  it("describes the linted file for the rules", () => {
    const file = describeLintedFile({
      filePath: "C:\\work\\skills\\pdf\\SKILL.md",
      workspaceRoot: "C:\\work",
      homeDir: "relative/home",
      fileExists: "not a function",
    });
    expect(file).toMatchObject({
      path: "C:/work/skills/pdf/SKILL.md",
      directory: "C:/work/skills/pdf",
      workspaceRoot: "C:/work",
      homeDir: null,
      fileExists: null,
      isAiInstructionFile: true,
      isSkill: true,
    });
    expect(describeLintedFile({ filePath: "CLAUDE.md" })).toMatchObject({
      directory: null,
      isAiInstructionFile: true,
      isSkill: false,
    });
    expect(describeLintedFile()).toMatchObject({ path: null, isAiInstructionFile: false });
  });
});

describe("joinPath", () => {
  it("joins and normalizes POSIX, Windows, and UNC paths", () => {
    expect(joinPath("/work/docs", "../a/./b.md")).toBe("/work/a/b.md");
    expect(joinPath("/work", "../../../a.md")).toBe("/a.md");
    expect(joinPath("C:\\work\\docs", "..\\a.md")).toBe("C:/work/a.md");
    expect(joinPath("//server/share/docs", "a.md")).toBe("//server/share/docs/a.md");
    expect(joinPath("/work", "/etc/hosts")).toBe("/etc/hosts");
    expect(joinPath("a", "../../b")).toBe("../b");
  });
});

describe("ai-broken-reference", () => {
  const files = [
    "/work/docs/guide.md",
    "/work/README.md",
    "/work/sub/local.md",
    "/home/me/notes.md",
    "/work/src/app.js",
  ];
  const check = (text, options = {}) =>
    lintRule("ai-broken-reference", text, { files, ...options });

  it("reports @imports that do not exist, relative to the file and then the workspace", () => {
    const text = [
      "See @docs/guide.md, @local.md and @README.md.",
      "Also @docs/missing.md and @./gone.md",
      "",
    ].join("\n");
    const diagnostics = check(text, { filePath: "/work/sub/CLAUDE.md" });
    expect(diagnostics).toEqual([
      {
        rule: "ai-broken-reference",
        severity: "warning",
        line: 1,
        from: 5,
        to: 21,
        message: 'Imported file "@docs/missing.md" does not exist.',
      },
      expect.objectContaining({ line: 1, message: 'Imported file "@./gone.md" does not exist.' }),
    ]);
  });

  it("leaves out mentions, emails, npm packages, aliases, and URLs", () => {
    const text = [
      "Ask @octocat or @john.doe, mail me@example.com.",
      "Install @types/node and @anthropic-ai/sdk, import from @/components or @/lib/utils.",
      "Not a file: @a*b/c.md @x:y/z.md @{name}/x.md @https://example.com/a.md @/ @",
      "",
    ].join("\n");
    expect(check(text)).toEqual([]);
  });

  it("treats paths with an extension, several folders, or ./ as imports", () => {
    const text = "@notes.txt @docs/guides/setup @./local.md @nested/dir/\n";
    expect(messages(check(text))).toEqual([
      'Imported file "@notes.txt" does not exist.',
      'Imported file "@docs/guides/setup" does not exist.',
      'Imported file "@./local.md" does not exist.',
      'Imported file "@nested/dir/" does not exist.',
    ]);
  });

  it("only looks up paths in the document's folder, the workspace or the home folder", () => {
    const looked = [];
    const fileExists = (filePath) => {
      looked.push(filePath);
      return false;
    };
    const text = [
      "@../outside.md @/abs/file.md @//server/share/x.md",
      "[a](../../etc/passwd) [b](//server/share/y.md) `../shared/config.json`",
      "@~/notes.md [c](docs/in.md)",
      "",
    ].join("\n");
    const diagnostics = check(text, { fileExists, homeDir: "/home/me" });
    expect(messages(diagnostics)).toEqual([
      'Imported file "@~/notes.md" does not exist.',
      'Linked file "docs/in.md" does not exist.',
    ]);
    expect(looked).toEqual(["/home/me/notes.md", "/work/docs/in.md"]);
  });

  it("looks up a network path only for a document on that share", () => {
    const looked = [];
    check("[a](sub/x.md)\n", {
      filePath: "//server/share/CLAUDE.md",
      workspaceRoot: "//server/share",
      fileExists: (filePath) => {
        looked.push(filePath);
        return false;
      },
    });
    expect(looked).toEqual(["//server/share/sub/x.md"]);
  });

  it("resolves ~/ imports in the home folder, and skips them without one", () => {
    const text = "@~/notes.md @~/missing.md\n";
    expect(messages(check(text, { homeDir: "/home/me" }))).toEqual([
      'Imported file "@~/missing.md" does not exist.',
    ]);
    expect(check(text)).toEqual([]);
  });

  it("does not check code spans for imports, or code blocks and front matter at all", () => {
    const text = [
      "---",
      "see: @docs/missing.md",
      "---",
      "",
      "Write `@docs/missing.md` to import.",
      "",
      "```md",
      "@docs/missing.md [x](missing.md) `src/missing.js`",
      "```",
      "",
      "    @docs/indented-code.md",
      "",
      "<!-- @docs/missing.md -->",
      "",
    ].join("\n");
    expect(check(text)).toEqual([]);
  });

  it("reports relative links and images, without fragments or queries", () => {
    const text = [
      "[Guide](docs/guide.md#setup) [Readme](/README.md) [Missing](docs/missing.md#x)",
      '![Shot](img/shot%201.png "title") [Spaced](<docs/my guide.md>) [Query](docs/guide.md?plain=1)',
      "[Web](https://example.com/x.md) [Mail](mailto:a@b.c) [Top](#top) [Proto](//cdn.example.com/a.js)",
      "[Root missing](/nope.md) [Empty fragment](#) [Only query](?x=1)",
      "",
      "[ref]: docs/missing-ref.md",
      "[^1]: Footnote text, not a link.",
      "",
    ].join("\n");
    const diagnostics = check(text);
    expect(messages(diagnostics)).toEqual([
      'Linked file "docs/missing.md" does not exist.',
      'Linked file "img/shot 1.png" does not exist.',
      'Linked file "docs/my guide.md" does not exist.',
      'Linked file "/nope.md" does not exist.',
      'Linked file "docs/missing-ref.md" does not exist.',
    ]);
    expect(diagnostics[0]).toMatchObject({ line: 0, from: 60, to: 77 });
  });

  it("keeps a link that is not valid percent-encoding as written", () => {
    expect(messages(check("[Bad](docs/100%.md)\n"))).toEqual([
      'Linked file "docs/100%.md" does not exist.',
    ]);
  });

  it("resolves root links against the workspace only when there is one", () => {
    // Without a workspace "/README.md" is outside every folder the rule reads.
    expect(check("[Readme](/README.md)\n", { workspaceRoot: undefined })).toHaveLength(0);
    expect(check("[Readme](/README.md)\n")).toHaveLength(0);
    expect(check("[Gone](/MISSING.md)\n")).toHaveLength(1);
  });

  it("reports code spans that clearly name a relative file", () => {
    const text = [
      "Edit `src/app.js`, `src/app.js:12:3`, `src/app.js#L4-L9`, and `src/missing.js:7`.",
      "Also `.github/workflows/ci.yml` and `../shared/config.json`.",
      "",
    ].join("\n");
    const diagnostics = check(text, { filePath: "/work/docs/CLAUDE.md" });
    expect(messages(diagnostics)).toEqual([
      'File "src/missing.js" does not exist.',
      'File ".github/workflows/ci.yml" does not exist.',
      'File "../shared/config.json" does not exist.',
    ]);
    expect(diagnostics[0]).toMatchObject({ line: 0, from: 63, to: 77 });
  });

  it("leaves out code spans that are not clearly relative file paths", () => {
    const text = [
      "`npm run build` `app.js` `src/**/*.ts` `src/{a,b}.js` `<dir>/file.md` `path/to/file.md`",
      "`/etc/hosts` `~/x/y.md` `@scope/pkg.js` `$HOME/a.md` `https://x.com/a.md` `example.com/page.html`",
      "`src/` `src//a.js` `a/b.c-d` `docs/v1.0` `a/.../b.md` `-r/x.md` `src/a.js and more`",
      "",
    ].join("\n");
    expect(check(text)).toEqual([]);
  });

  it("does nothing without a fileExists function or a file path", () => {
    const text = "Read @docs/missing.md.\n";
    expect(check(text, { fileExists: undefined })).toEqual([]);
    expect(
      lintMarkdown(text, resolveLintConfig({}).rules, {
        aiInstructionFiles: ["*"],
        fileExists: () => false,
      }),
    ).toEqual([]);
  });

  it("resolves only against the workspace when the file path is relative", () => {
    const text = "@docs/guide.md @docs/missing.md\n";
    expect(messages(check(text, { filePath: "CLAUDE.md" }))).toEqual([
      'Imported file "@docs/missing.md" does not exist.',
    ]);
    expect(check(text, { filePath: "CLAUDE.md", workspaceRoot: undefined })).toEqual([]);
  });

  it("does not report a reference the host cannot check", () => {
    const fileExists = () => {
      throw new Error("EACCES");
    };
    expect(check("Read @docs/missing.md.\n", { fileExists })).toEqual([]);
  });
});

describe("ai-skill-frontmatter", () => {
  const check = (text, filePath = "/work/.claude/skills/pdf/SKILL.md") =>
    lintRule("ai-skill-frontmatter", text, { filePath });

  it("accepts a valid SKILL.md", () => {
    const text = [
      "---",
      "name: pdf-tools2",
      "description: >",
      "  Extracts text and tables from PDF files.",
      "  Use when the user mentions PDFs.",
      "allowed-tools: Read, Bash",
      "metadata:",
      "  name: nested names are ignored",
      "---",
      "",
      "# PDF",
      "",
    ].join("\n");
    expect(check(text)).toEqual([]);
    expect(check("---\nname: \"pdf\"\ndescription: 'It''s for PDFs' # comment\n---\n")).toEqual([]);
    expect(
      check("---\nname: pdf\ndescription:\n  Plain text that goes on\n  over lines.\n---\n"),
    ).toEqual([]);
  });

  it("only checks files named SKILL.md", () => {
    expect(check("# No front matter\n", "/work/CLAUDE.md")).toEqual([]);
    expect(check("# No front matter\n", "/work/skill.md")).toHaveLength(1);
  });

  it("reports missing or unclosed front matter at the first line", () => {
    expect(check("# Skill\n")).toEqual([
      {
        rule: "ai-skill-frontmatter",
        severity: "error",
        line: 0,
        from: 0,
        to: 7,
        message: "SKILL.md must start with YAML front matter (---) that sets name and description.",
      },
    ]);
    expect(messages(check("---\nname: pdf\n"))).toEqual([
      "SKILL.md front matter is not closed; end it with a --- line.",
    ]);
    expect(messages(check(""))).toEqual([
      "SKILL.md must start with YAML front matter (---) that sets name and description.",
    ]);
  });

  it("reports a missing name and description", () => {
    expect(messages(check("---\ntitle: x\n---\n"))).toEqual([
      "SKILL.md front matter has no name.",
      "SKILL.md front matter has no description; agents use it to decide when to load the skill.",
    ]);
  });

  it("reports empty and malformed values on their own line", () => {
    const diagnostics = check(["---", "name: PDF_Tools", 'description: ""', "---", ""].join("\n"));
    expect(diagnostics).toEqual([
      expect.objectContaining({
        line: 1,
        from: 6,
        to: 15,
        message:
          'The skill name "PDF_Tools" may only use lowercase letters, digits, and single hyphens between them.',
      }),
      expect.objectContaining({
        line: 2,
        from: 13,
        to: 15,
        message: "The skill description is empty.",
      }),
    ]);
    expect(messages(check("---\nname:\ndescription: |\n---\n"))).toEqual([
      "The skill name is empty.",
      "The skill description is empty.",
    ]);
    expect(messages(check("---\nname: -pdf--tools-\ndescription: x\n---\n"))).toHaveLength(1);
  });

  it("enforces the length limits", () => {
    const name = "a".repeat(65);
    const description = "d".repeat(1025);
    expect(messages(check(`---\nname: ${name}\ndescription: ${description}\n---\n`))).toEqual([
      "The skill name is 65 characters long; the limit is 64.",
      "The skill description is 1,025 characters long; the limit is 1,024.",
    ]);
    expect(check(`---\nname: ${"a".repeat(64)}\ndescription: ${"d".repeat(1024)}\n---\n`)).toEqual(
      [],
    );
  });
});

describe("ai-duplicate-instruction", () => {
  const check = (text) => lintRule("ai-duplicate-instruction", text);

  it("reports the later copy of an instruction, ignoring case, markup, and punctuation", () => {
    const text = [
      "# Rules",
      "",
      "- Always run `npm test` before committing.",
      "- Use TypeScript for new files.",
      "",
      "## Again",
      "",
      "1. **ALWAYS** run npm test before committing!",
      "> Use [TypeScript](https://typescriptlang.org) for new files",
      "",
    ].join("\n");
    const diagnostics = check(text);
    expect(diagnostics).toEqual([
      {
        rule: "ai-duplicate-instruction",
        severity: "warning",
        line: 7,
        from: 3,
        to: 45,
        message: "Duplicate instruction; the same text is on line 3.",
      },
      expect.objectContaining({
        line: 8,
        message: "Duplicate instruction; the same text is on line 4.",
      }),
    ]);
  });

  it("reports nearly identical instructions that may conflict", () => {
    const text = [
      "Run the full test suite before every commit.",
      "",
      "Run the full test suites before every commit.",
      "",
      "Format the code before you open a pull request.",
      "",
    ].join("\n");
    expect(messages(check(text))).toEqual([
      "Nearly the same instruction as line 1; merge them, or make the difference explicit if they conflict.",
    ]);
  });

  it("compares sentences, and skips short ones, code, tables, and headings", () => {
    const text = [
      "Keep functions small. Prefer pure functions over classes.",
      "Prefer pure functions over classes. Keep functions small.",
      "",
      "| Prefer pure functions over classes |",
      "| --- |",
      "| Prefer pure functions over classes |",
      "",
      "```text",
      "Prefer pure functions over classes.",
      "```",
      "",
      "## Prefer pure functions over classes",
      "",
      "日本語の文章で同じ指示を書きます。日本語の文章で同じ指示を書きます。",
      "",
    ].join("\n");
    const diagnostics = check(text);
    expect(summarize(diagnostics)).toEqual([
      "2:ai-duplicate-instruction",
      "2:ai-duplicate-instruction",
      "14:ai-duplicate-instruction",
    ]);
    expect(diagnostics[0]).toMatchObject({ from: 0, to: 35 });
    expect(diagnostics[1]).toMatchObject({ from: 36, to: 57 });
    expect(diagnostics[2]).toMatchObject({ from: 17, to: 34 });
  });

  it("normalizes instructions for comparison", () => {
    expect(normalizeInstruction("  **Use** [pnpm](https://pnpm.io), <b>not</b> npm!  ")).toBe(
      "use pnpm not npm",
    );
  });

  it("stays fast on a large file", () => {
    // Sentences of words picked by a fixed pseudo-random sequence, so no two
    // are alike.
    const vocabulary =
      "alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima mike november oscar papa quebec romeo sierra tango uniform victor whiskey xray yankee zulu".split(
        " ",
      );
    let seed = 7;
    const nextWord = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return vocabulary[Math.floor(seed / 65536) % vocabulary.length];
    };
    const lines = Array.from(
      { length: 2000 },
      () => `- ${Array.from({ length: 10 }, nextWord).join(" ")}.`,
    );
    lines.push(lines[4], "");
    const started = performance.now();
    expect(summarize(check(lines.join("\n")))).toEqual(["2001:ai-duplicate-instruction"]);
    expect(performance.now() - started).toBeLessThan(2000);
  });
});

describe("ai-token-budget", () => {
  it("reports a file over the budget with its approximate token count", () => {
    const text = `# Rules\n\n${"word ".repeat(5000)}\n`;
    const [diagnostic] = lintRule("ai-token-budget", text);
    expect(diagnostic).toMatchObject({
      rule: "ai-token-budget",
      severity: "warning",
      line: 0,
      from: 0,
      to: 7,
    });
    expect(diagnostic.message).toContain("approximately 6,253 tokens");
    expect(diagnostic.message).toContain("the budget is 5,000");
  });

  it("uses the maxTokens option", () => {
    const text = "x".repeat(400);
    expect(lintRule("ai-token-budget", text, { value: { maxTokens: 100 } })).toEqual([]);
    expect(lintRule("ai-token-budget", text, { value: { maxTokens: 99 } })).toHaveLength(1);
    expect(lintRule("ai-token-budget", text)).toEqual([]);
  });
});

describe("ai-heading-structure", () => {
  const paragraph = (count) => Array.from({ length: count }, (_, index) => `Line ${index + 1}.`);

  it("reports headings deeper than maxDepth", () => {
    const text = "# A\n\n#### Four\n\n##### Five\n";
    expect(lintRule("ai-heading-structure", text)).toEqual([
      {
        rule: "ai-heading-structure",
        severity: "info",
        line: 4,
        from: 6,
        to: 10,
        message:
          "Heading level h5 is deeper than h4; flatten the structure so the instructions stay easy to follow.",
      },
    ]);
    expect(summarize(lintRule("ai-heading-structure", text, { value: { maxDepth: 3 } }))).toEqual([
      "3:ai-heading-structure",
      "5:ai-heading-structure",
    ]);
  });

  it("reports long stretches of text without a heading", () => {
    const text = [
      "---",
      "name: x",
      "---",
      ...paragraph(41),
      "",
      "# Section",
      "",
      ...paragraph(41),
      "",
      "## Short",
      "",
      ...paragraph(40),
      "",
    ].join("\n");
    const diagnostics = lintRule("ai-heading-structure", text);
    expect(diagnostics.map((diagnostic) => [diagnostic.line, diagnostic.message])).toEqual([
      [3, "41 lines without a heading; organize the instructions under headings."],
      [45, "This section has 41 lines without a subheading; split it into smaller sections."],
    ]);
  });

  it("does not count code, blank lines, or comments, and takes maxLinesWithoutHeading", () => {
    const text = [
      "Title",
      "=====",
      "",
      ...paragraph(5),
      "",
      "```js",
      ...paragraph(50),
      "```",
      "",
      ...paragraph(5).map((line) => `    ${line}`),
      "<!-- note -->",
      "",
    ].join("\n");
    expect(lintRule("ai-heading-structure", text)).toEqual([]);
    expect(
      lintRule("ai-heading-structure", text, { value: { maxLinesWithoutHeading: 4 } }).map(
        (diagnostic) => diagnostic.line,
      ),
    ).toEqual([0]);
  });
});

describe("AI rule configuration and suppression", () => {
  const text = "Read @docs/missing.md.\n";

  it("are on by default with their severities and options, except the token budget", () => {
    const { rules } = resolveLintConfig({});
    expect(rules["ai-broken-reference"]).toEqual({ severity: "warning", options: {} });
    expect(rules["ai-skill-frontmatter"].severity).toBe("error");
    expect(rules["ai-duplicate-instruction"].severity).toBe("warning");
    expect(rules["ai-token-budget"]).toBeNull();
    expect(resolveLintConfig({ lint: { rules: { "ai-token-budget": true } } }).rules["ai-token-budget"]).toEqual({
      severity: "warning",
      options: { maxTokens: 5000 },
    });
    expect(rules["ai-heading-structure"]).toEqual({
      severity: "info",
      options: { maxDepth: 4, maxLinesWithoutHeading: 40 },
    });
  });

  it("can be turned off or given a severity", () => {
    expect(
      lintFile(text, { config: { lint: { rules: { "ai-broken-reference": false } } } }),
    ).toEqual([]);
    expect(
      lintFile(text, { config: { lint: { rules: { "ai-broken-reference": "error" } } } })[0]
        .severity,
    ).toBe("error");
  });

  it("honor the suppression comments", () => {
    expect(
      lintFile(`<!-- richdown-lint-disable-next-line ai-broken-reference -->\n${text}`),
    ).toEqual([]);
    const duplicated = [
      "Always run the tests before committing.",
      "<!-- richdown-lint-disable ai-duplicate-instruction -->",
      "Always run the tests before committing.",
      "<!-- richdown-lint-enable ai-duplicate-instruction -->",
      "Always run the tests before committing.",
      "",
    ].join("\n");
    expect(summarize(lintFile(duplicated))).toEqual(["5:ai-duplicate-instruction"]);
  });
});

describe("estimateTokens", () => {
  it("counts ASCII at four characters per token", () => {
    expect(estimateTokens("")).toBe(0);
    expect(estimateTokens(null)).toBe(0);
    expect(estimateTokens("abcd")).toBe(1);
    expect(estimateTokens("abcde")).toBe(2);
    expect(estimateTokens("x".repeat(4000))).toBe(1000);
  });

  it("counts wide characters and emoji as one token each and other characters at two per token", () => {
    expect(estimateTokens("日本語のテキスト")).toBe(8);
    expect(estimateTokens("한국어")).toBe(3);
    expect(estimateTokens("😀")).toBe(1);
    expect(estimateTokens("éèüöäß")).toBe(3);
    expect(estimateTokens("Привет")).toBe(3);
    // Zero-width joiners, variation selectors, and combining marks add nothing.
    expect(estimateTokens("\u200d\ufe0f\u0301")).toBe(0);
    expect(estimateTokens("Hi 日本")).toBe(3);
  });

  it("is part of the document statistics", () => {
    expect(computeMarkdownStatistics("# Title\n\n日本語\n")).toEqual({
      characters: 10,
      lines: 3,
      tokens: 6,
    });
    expect(computeMarkdownStatistics("")).toEqual({ characters: 0, lines: 0, tokens: 0 });
    expect(computeMarkdownStatistics("a\r\nb")).toEqual({ characters: 2, lines: 2, tokens: 1 });
    expect(formatTokenCount(1)).toBe("~1 token");
    expect(formatTokenCount(12345)).toBe("~12,345 tokens");
  });
});

describe("default instruction files", () => {
  it("lists the common agent instruction files", () => {
    expect(defaultAiInstructionFiles).toEqual(
      expect.arrayContaining([
        "CLAUDE.md",
        "AGENTS.md",
        "SKILL.md",
        ".github/copilot-instructions.md",
      ]),
    );
  });
});
