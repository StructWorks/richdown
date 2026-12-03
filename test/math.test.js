// @vitest-environment jsdom
import { createRequire } from "node:module";
import katex from "katex";
import { afterEach, describe, expect, it, vi } from "vitest";

import { containsMath, findInlineMath, findMathBlocks } from "../src/markdown/math.js";
import { createMarkdownRenderer } from "../src/rich-diff/presentation/markdownRenderer.js";
import { createInlineMarkdownSupport } from "../src/rich-editor/presentation/markdown/inlineMarkdown.js";
import { createMathRenderer } from "../src/rich-editor/presentation/math/mathRenderer.js";
import { createPreviewHarness } from "./helpers/previewHarness.js";

const require = createRequire(import.meta.url);
const { containsMathSyntax, createHtmlExport } = require("../src/export/markdownExport.js");

let harness;
afterEach(() => {
  harness?.destroy();
  harness = null;
  delete window.__richdownKatex;
  document.head.querySelectorAll("script").forEach((script) => script.remove());
});

describe("findInlineMath", () => {
  const tex = (text) => findInlineMath(text).map((math) => math.tex);

  it("reads $...$ and $`...`$", () => {
    expect(tex("Euler: $e^{i\\pi} + 1 = 0$.")).toEqual(["e^{i\\pi} + 1 = 0"]);
    expect(tex("code-like $`a $ b`$ math")).toEqual(["a $ b"]);
    expect(findInlineMath("a $x$ b")).toEqual([{ from: 2, to: 5, tex: "x", texFrom: 3, texTo: 4 }]);
  });

  it("does not take money or prose for math, as GitHub does not", () => {
    expect(tex("$5 and $10")).toEqual([]);
    expect(tex("costs $5, or $ 10")).toEqual([]);
    expect(tex("$x $ and $ y$")).toEqual([]);
    expect(tex("$x$5 is not math")).toEqual([]);
    expect(tex("escaped \\$x\\$ dollars")).toEqual([]);
    expect(tex("$$display$$")).toEqual([]);
  });

  it("leaves code alone", () => {
    expect(tex("`$x$` and $y$")).toEqual(["y"]);
  });
});

describe("findMathBlocks", () => {
  it("finds $$ blocks, one-line $$ blocks and ```math fences", () => {
    const lines = [
      "$$",
      "a^2 + b^2",
      "= c^2",
      "$$",
      "",
      "$$ \\sum_i x_i $$",
      "",
      "```math",
      "\\frac{1}{2}",
      "```",
      "",
      "```js",
      "$$",
      "```",
      "$$ unclosed",
      "",
      "text",
    ];
    expect(findMathBlocks(lines)).toEqual([
      { fromLine: 0, toLine: 3, tex: "a^2 + b^2\n= c^2", kind: "dollars" },
      { fromLine: 5, toLine: 5, tex: "\\sum_i x_i", kind: "dollars" },
      { fromLine: 7, toLine: 9, tex: "\\frac{1}{2}", kind: "fence" },
    ]);
  });
});

describe("containsMath", () => {
  it.each([
    ["a $x$ b", true],
    ["$$\nx\n$$", true],
    ["```math\nx\n```", true],
    ["$5 and $10", false],
    ["```\n$x$\n```", false],
    ["no math", false],
  ])("%j -> %s, and the export check never says no when it is", (text, expected) => {
    expect(containsMath(text)).toBe(expected);
    if (expected) {
      expect(containsMathSyntax(text)).toBe(true);
    }
  });

  it("lets an export without math skip KaTeX", () => {
    expect(containsMathSyntax("Prices: $5 and $10.")).toBe(false);
    expect(containsMathSyntax("plain text")).toBe(false);
  });
});

describe("createMathRenderer", () => {
  it("draws with KaTeX once it is loaded, and shows errors as source", () => {
    window.__richdownKatex = katex;
    const renderer = createMathRenderer({ katexScriptUri: "katex.js" });
    const element = document.createElement("span");
    const onRendered = vi.fn();
    renderer.render(element, "x^2", { source: "$x^2$", onRendered });
    expect(element.querySelector(".katex")).not.toBeNull();
    expect(onRendered).toHaveBeenCalledTimes(1);

    const broken = document.createElement("span");
    renderer.render(broken, "\\frac{", { source: "$\\frac{$" });
    expect(broken.textContent).toBe("$\\frac{$");
    expect(broken.classList.contains("cm-math-error")).toBe(true);
    expect(broken.title).toMatch(/KaTeX parse error/);
  });

  it("loads KaTeX on first use only, showing the source meanwhile", async () => {
    const renderer = createMathRenderer({ katexScriptUri: "media/katex.js" });
    const first = document.createElement("span");
    const second = document.createElement("span");
    renderer.render(first, "a", { source: "$a$" });
    renderer.render(second, "b", { source: "$b$", displayMode: true });
    const scripts = document.head.querySelectorAll("script");
    expect(scripts).toHaveLength(1);
    expect(scripts[0].getAttribute("src")).toBe("media/katex.js");
    expect(first.classList.contains("cm-math-pending")).toBe(true);
    expect(first.textContent).toBe("$a$");

    window.__richdownKatex = katex;
    scripts[0].onload();
    await vi.waitFor(() => expect(second.querySelector(".katex-display")).not.toBeNull());
    expect(first.classList.contains("cm-math-pending")).toBe(false);
  });

  it("marks formulas when KaTeX cannot be loaded", async () => {
    const renderer = createMathRenderer({ katexScriptUri: "" });
    const element = document.createElement("span");
    renderer.render(element, "a", { source: "$a$" });
    await vi.waitFor(() => expect(element.classList.contains("cm-math-error")).toBe(true));
    expect(element.textContent).toBe("$a$");
  });
});

const DOC = [
  "Inline $x^2$ and $5 and $10.",
  "",
  "$$",
  "\\int_0^1 x\\,dx",
  "$$",
  "",
  "```math",
  "a + b",
  "```",
  "",
  "`$code$` end",
].join("\n");

describe("math in the editor", () => {
  const caretAtEnd = { anchor: DOC.length };
  const names = () => harness.widgetNames();

  it("draws inline math and blocks off the caret's line", () => {
    window.__richdownKatex = katex;
    harness = createPreviewHarness({ doc: DOC, selection: caretAtEnd });
    expect(names().filter((name) => name === "InlineMathWidget")).toHaveLength(1);
    const blocks = harness.entries().filter((entry) => entry.name === "MathBlockWidget");
    expect(blocks.map((entry) => entry.widget.block.tex)).toEqual(["\\int_0^1 x\\,dx", "a + b"]);
    const dom = blocks[0].widget.toDOM(harness.view);
    expect(dom.querySelector(".katex-display")).not.toBeNull();
  });

  it("shows the TeX on the caret's line and in the caret's block", () => {
    harness = createPreviewHarness({ doc: DOC, selection: { anchor: 3 } });
    expect(names()).not.toContain("InlineMathWidget");
    expect(harness.lineClasses()).toContain("cm-math-source");
    harness.view.dispatch({ selection: { anchor: DOC.indexOf("\\int") } });
    expect(harness.entries().filter((entry) => entry.name === "MathBlockWidget")).toHaveLength(1);
  });

  it("puts the caret into a block's source when it is clicked", () => {
    window.__richdownKatex = katex;
    harness = createPreviewHarness({ doc: DOC, selection: caretAtEnd, attach: true });
    const block = harness.entries().find((entry) => entry.name === "MathBlockWidget").widget;
    block.toDOM(harness.view).click();
    expect(harness.view.state.selection.main.head).toBe(DOC.indexOf("\\int"));
  });

  it("draws every block in read-only views", () => {
    harness = createPreviewHarness({ doc: DOC, readOnly: true, selection: { anchor: DOC.indexOf("\\int") } });
    expect(names().filter((name) => name === "MathBlockWidget")).toHaveLength(2);
  });

  it("draws nothing with the setting off", () => {
    harness = createPreviewHarness({ doc: DOC, selection: caretAtEnd, settings: { mathPreview: false } });
    expect(names().filter((name) => /Math/.test(name))).toEqual([]);
    harness.setSettings({ mathPreview: true });
    harness.preview.refresh(harness.view);
    expect(names().filter((name) => /Math/.test(name))).toHaveLength(3);
  });

  it("finds blocks again after an edit", () => {
    harness = createPreviewHarness({ doc: DOC, selection: caretAtEnd });
    harness.view.dispatch({ changes: { from: 0, insert: "$$ y $$\n\n" } });
    expect(names().filter((name) => name === "MathBlockWidget")).toHaveLength(3);
  });

  it("steps into a drawn block with the arrow keys", () => {
    harness = createPreviewHarness({ doc: DOC, selection: { anchor: DOC.indexOf("\n\n$$") + 1 }, attach: true });
    const handled = harness.preview.blockPreviewEntryKeymap[0].run(harness.view);
    expect(handled).toBe(true);
    expect(harness.view.state.doc.lineAt(harness.view.state.selection.main.head).text).toBe("\\int_0^1 x\\,dx");
  });
});

describe("math in tables, callouts and the diff", () => {
  it("draws formulas in inline Markdown before emphasis", () => {
    window.__richdownKatex = katex;
    const renderer = createMathRenderer({});
    const { appendInlineMarkdown } = createInlineMarkdownSupport({
      postMessage: () => {},
      requestEditorMeasure: () => {},
      getMathRenderer: () => renderer,
    });
    const cell = document.createElement("td");
    appendInlineMarkdown(cell, "**b** $a_1 * b_2$ _i_");
    expect(cell.querySelector("strong").textContent).toBe("b");
    expect(cell.querySelector(".cm-math .katex")).not.toBeNull();
    expect(cell.querySelector("em").textContent).toBe("i");
  });

  it("marks formulas in the diff for KaTeX", () => {
    const { analyzeMarkdownLines, renderMarkdownLine } = createMarkdownRenderer({
      hljs: { getLanguage: () => false },
      registerCopyPayload: () => "0",
    });
    const lines = ["a $x_1$ b", "$$", "y", "$$"];
    const meta = analyzeMarkdownLines(lines);
    const render = (index) => renderMarkdownLine(lines[index], meta.get(index + 1), meta.references);
    expect(render(0)).toBe('a <span class="rdiff-math" data-tex="x_1">$x_1$</span> b');
    expect(render(1)).toBe(
      '<div class="rdiff-math-block"><span class="rdiff-math" data-tex="y" data-display="true">$$</span></div>',
    );
    expect(render(2)).toBe('<span class="rdiff-math-source">y</span>');
  });
});

describe("math in exports", () => {
  it("passes the KaTeX script to the export page", () => {
    const html = createHtmlExport({
      markdown: "$x$",
      richEditorScriptHref: "a/richEditor.js",
      katexScriptHref: "a/katex.js",
      settings: {},
    });
    expect(html).toContain('<script type="application/json" id="katex-script-uri">"a/katex.js"</script>');
  });
});
