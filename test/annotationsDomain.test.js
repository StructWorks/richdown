import { markdown } from "@codemirror/lang-markdown";
import { yamlFrontmatter } from "@codemirror/lang-yaml";
import { EditorState, Text } from "@codemirror/state";
import { GFM } from "@lezer/markdown";
import { describe, expect, it } from "vitest";
import {
  MIN_SIMILARITY,
  anchorFor,
  describeResolution,
  documentBlocks,
  findQuote,
  isComment,
  normalizeAnnotationSets,
  placeAnnotations,
  similarity,
  strokeOutline,
  strokeWidth,
} from "../src/rich-editor/domain/annotations.js";
import { codeLanguages } from "../src/rich-editor/presentation/codemirror/language.js";

// The Rich Editor's own language stack (src/richEditor.js).
function stateOf(doc) {
  return EditorState.create({
    doc,
    extensions: [yamlFrontmatter({ content: markdown({ extensions: GFM, codeLanguages }) })],
  });
}

const BODY = [
  "# Intro",
  "",
  "The first words are very long.",
  "",
  "- one item",
  "- two  item",
  "",
  "1. first",
  "2. second",
  "",
  "[ref]: https://example.com",
  "",
  "<!-- a comment -->",
  "",
  "## Next",
  "",
  "| a | b |",
  "| - | - |",
  "| 1 | 2 |",
  "",
  "Same text.",
  "",
  "Same text.",
  "",
].join("\n");

const EXPECTED_BLOCKS = [
  { type: "ATXHeading1", text: "# Intro", section: "" },
  { type: "Paragraph", text: "The first words are very long.", section: "# Intro" },
  { type: "ListItem", text: "- one item", section: "# Intro" },
  { type: "ListItem", text: "- two item", section: "# Intro" },
  { type: "ListItem", text: "1. first", section: "# Intro" },
  { type: "ListItem", text: "2. second", section: "# Intro" },
  { type: "ATXHeading2", text: "## Next", section: "# Intro" },
  { type: "Table", text: "| a | b | | - | - | | 1 | 2 |", section: "## Next" },
  { type: "Paragraph", text: "Same text.", section: "## Next" },
  { type: "Paragraph", text: "Same text.", section: "## Next" },
];

describe("documentBlocks", () => {
  it("splits a document without front matter into blocks and list items", () => {
    const state = stateOf(BODY);
    const blocks = documentBlocks(state);
    expect(blocks.map(({ type, text, section }) => ({ type, text, section }))).toEqual(EXPECTED_BLOCKS);
    // Positions are the document's.
    expect(state.doc.sliceString(blocks[1].from, blocks[1].to)).toBe("The first words are very long.");
  });

  it("reads the inner Markdown document under front matter, leaving the front matter out", () => {
    const front = "---\ntitle: Notes\ntags: [a]\n---\n";
    const state = stateOf(front + BODY);
    const blocks = documentBlocks(state);
    expect(blocks.map(({ type, text, section }) => ({ type, text, section }))).toEqual(EXPECTED_BLOCKS);
    expect(blocks[0].from).toBe(front.length);
    expect(state.doc.sliceString(blocks[2].from, blocks[2].to)).toBe("- one item");
  });

  it("finds the same blocks with and without front matter, so anchors match in both", () => {
    const without = documentBlocks(stateOf(BODY)).map(({ text }) => text);
    const withFront = documentBlocks(stateOf(`---\na: 1\n---\n${BODY}`)).map(({ text }) => text);
    expect(withFront).toEqual(without);
  });

  it("uses a setext heading as the section and cuts long block text to 200 characters", () => {
    const long = "x".repeat(250);
    const blocks = documentBlocks(stateOf(`Title\n=====\n\n${long}\n`));
    expect(blocks[0]).toMatchObject({ type: "SetextHeading1", text: "Title =====" });
    expect(blocks[1]).toMatchObject({ section: "Title =====", text: "x".repeat(200) });
  });

  it("has no blocks for an empty document", () => {
    expect(documentBlocks(stateOf(""))).toEqual([]);
  });
});

describe("anchorFor and placeAnnotations", () => {
  const blocks = documentBlocks(stateOf(BODY));
  const annotation = (anchor) => ({ id: "a", anchor, strokes: [] });

  it("counts earlier blocks with the same text in the anchor", () => {
    expect(anchorFor(blocks, 9)).toEqual({ type: "Paragraph", text: "Same text.", section: "## Next", occurrence: 1 });
    expect(anchorFor(blocks, 1).occurrence).toBe(0);
  });

  it("places an annotation on the block with the same text", () => {
    expect(placeAnnotations(blocks, [annotation(anchorFor(blocks, 3))])).toEqual([3]);
    expect(placeAnnotations(blocks, [annotation({ text: "## Next" })])).toEqual([6]);
  });

  it("uses the occurrence among blocks with the same text, clamped to the last", () => {
    expect(
      placeAnnotations(blocks, [
        annotation({ text: "Same text.", occurrence: 0 }),
        annotation({ text: "Same text.", occurrence: 1 }),
        annotation({ text: "Same text.", occurrence: 5 }),
      ]),
    ).toEqual([8, 9, 9]);
  });

  it("falls back to the most alike block when the text was edited a little", () => {
    const edited = { type: "Paragraph", text: "The first words are very, very long!", section: "# Intro", occurrence: 0 };
    expect(similarity(edited.text, blocks[1].text)).toBeGreaterThanOrEqual(MIN_SIMILARITY);
    expect(placeAnnotations(blocks, [annotation(edited)])).toEqual([1]);
  });

  it("breaks a tie with the block of the same type and section", () => {
    const tied = [
      { from: 0, to: 1, type: "Paragraph", text: "alpha beta gamma", section: "A" },
      { from: 2, to: 3, type: "ListItem", text: "alpha beta gamma", section: "B" },
    ];
    // Not the same text, equally alike to both.
    const anchor = { type: "ListItem", text: "alpha beta gamm", section: "B", occurrence: 0 };
    expect(placeAnnotations(tied, [annotation(anchor)])).toEqual([1]);
    expect(placeAnnotations(tied, [annotation({ ...anchor, type: "Paragraph", section: "A" })])).toEqual([0]);
  });

  it("leaves an annotation whose block is gone without a place (an orphan)", () => {
    expect(
      placeAnnotations(blocks, [
        annotation({ type: "Paragraph", text: "Something entirely different that was removed." }),
        annotation({ text: "" }),
        annotation({}),
      ]),
    ).toEqual([null, null, null]);
    expect(placeAnnotations([], [annotation({ text: "x" })])).toEqual([null]);
  });
});

describe("similarity", () => {
  it("is Dice's coefficient of letter pairs", () => {
    expect(similarity("abc", "abc")).toBe(1);
    expect(similarity("a", "ab")).toBe(0);
    expect(similarity("night", "nacht")).toBeCloseTo(0.25);
    expect(similarity("aaaa", "aa")).toBeCloseTo(0.5);
    expect(similarity("今日は晴れです", "今日は晴れでした")).toBeGreaterThan(0.6);
  });
});

describe("findQuote", () => {
  const doc = Text.of(["Say it very soon, very very clearly."]);
  const block = { from: 0, to: doc.length };

  it("finds the quoted passage in its block", () => {
    expect(findQuote(doc, block, { exact: "soon" })).toEqual({ from: 12, to: 16 });
  });

  it("chooses among repeats by the text either side", () => {
    const second = findQuote(doc, block, { exact: "very", prefix: "soon, ", suffix: " very" });
    expect(second).toEqual({ from: 18, to: 22 });
    const third = findQuote(doc, block, { exact: "very", prefix: "very ", suffix: " clearly" });
    expect(third).toEqual({ from: 23, to: 27 });
    // Without context the first wins.
    expect(findQuote(doc, block, { exact: "very" })).toEqual({ from: 7, to: 11 });
  });

  it("is null when the passage has gone or nothing is quoted", () => {
    expect(findQuote(doc, block, { exact: "later" })).toBeNull();
    expect(findQuote(doc, block, { exact: "" })).toBeNull();
    expect(findQuote(doc, block, undefined)).toBeNull();
    expect(findQuote(doc, null, { exact: "soon" })).toBeNull();
  });

  it("looks only in its block, though a passage may run on past its end", () => {
    const two = Text.of(["First block.", "", "Second block."]);
    const first = { from: 0, to: 12 };
    expect(findQuote(two, first, { exact: "Second" })).toBeNull();
    expect(findQuote(two, first, { exact: "block.\n\nSecond" })).toEqual({ from: 6, to: 20 });
  });
});

describe("describeResolution", () => {
  it("says what was done in a few words", () => {
    expect(describeResolution(null)).toBe("");
    expect(describeResolution({ status: "fixed" })).toBe("✓ Fixed");
    expect(describeResolution({ status: "fixed", comment: "Removed “very”." })).toBe("✓ Fixed: Removed “very”.");
    expect(describeResolution({ status: "declined", comment: "Keep it", by: "Ken" })).toBe("✕ Declined: Keep it");
    expect(describeResolution({ status: "deferred" })).toBe("✓ Deferred");
    expect(describeResolution({ status: "" })).toBe("✓ Resolved");
    expect(describeResolution({ status: "fixed", comment: "abcdefghij" }, { max: 4 })).toBe("✓ Fixed: abcd…");
  });
});

describe("strokes", () => {
  it("widens a stroke with pressure", () => {
    expect(strokeWidth(10, 0)).toBeCloseTo(6);
    expect(strokeWidth(10, 1)).toBeCloseTo(15);
    expect(strokeWidth(10, 4)).toBeCloseTo(15);
    expect(strokeWidth(10, Number.NaN)).toBeCloseTo(6 + 9 * Math.sqrt(0.5));
  });

  it("outlines a line with round caps, and a dot for a stroke that hardly moves", () => {
    const line = strokeOutline([
      { x: 0, y: 0, width: 2 },
      { x: 10, y: 0, width: 2 },
      { x: 20, y: 5, width: 2 },
    ]);
    expect(line).toMatch(/^M[-\d. ]+Q.+L.+A.+L.+A.+Z$/);
    const dot = strokeOutline([{ x: 5, y: 5, width: 4 }, { x: 5.1, y: 5, width: 4 }]);
    expect(dot).toBe("M3 5A2 2 0 0 0 7 5A2 2 0 0 0 3 5Z");
    expect(strokeOutline([{ x: Number.NaN, y: 0, width: 1 }])).toBe("");
  });
});

describe("normalizeAnnotationSets and isComment", () => {
  it("keeps only sets and annotations that can be drawn", () => {
    const good = { id: "a", anchor: { text: "x" } };
    expect(
      normalizeAnnotationSets([
        { author: { id: "aaaaaa", name: "Yo" }, annotations: [good, { id: 1, anchor: {} }, { id: "b" }, null] },
        { author: { id: "bbbbbb" }, annotations: [] },
        { annotations: [{ ...good, strokes: [1] }] },
        null,
        "set",
      ]),
    ).toEqual([
      { author: { id: "aaaaaa", name: "Yo" }, annotations: [{ ...good, strokes: [] }] },
      { author: { id: "", name: "" }, annotations: [{ ...good, strokes: [1] }] },
    ]);
    expect(normalizeAnnotationSets(undefined)).toEqual([]);
    expect(isComment({ kind: "comment" })).toBe(true);
    expect(isComment({})).toBe(false);
    expect(isComment(null)).toBe(false);
  });
});
