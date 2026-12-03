import { describe, expect, it } from "vitest";
import {
  changedLines,
  findHeadings,
  findSectionRange,
} from "../src/rich-editor/domain/aiReviewLines.js";

const lines = (text) => text.split("\n");

describe("AI review sections", () => {
  const doc = lines(
    [
      "intro", //            0
      "# One", //            1
      "one body", //         2
      "## One A", //         3
      "a body", //           4
      "```sh", //            5
      "# not a heading", //  6
      "```", //              7
      "### One A i", //      8
      "deep", //             9
      "## One B", //         10
      "b body", //           11
      "Two", //              12
      "===", //              13
      "two body", //         14
    ].join("\n"),
  );

  it("finds ATX and setext headings outside code blocks", () => {
    expect(findHeadings(doc)).toEqual([
      { line: 1, level: 1 },
      { line: 3, level: 2 },
      { line: 8, level: 3 },
      { line: 10, level: 2 },
      { line: 12, level: 1 },
    ]);
  });

  it("runs from the nearest heading to the next one of the same or a higher level", () => {
    expect(findSectionRange(doc, 4)).toEqual({ from: 3, to: 10 });
    expect(findSectionRange(doc, 6)).toEqual({ from: 3, to: 10 });
    expect(findSectionRange(doc, 9)).toEqual({ from: 8, to: 10 });
    expect(findSectionRange(doc, 2)).toEqual({ from: 1, to: 12 });
    expect(findSectionRange(doc, 1)).toEqual({ from: 1, to: 12 });
    expect(findSectionRange(doc, 14)).toEqual({ from: 12, to: 15 });
  });

  it("treats the lines before the first heading as a section", () => {
    expect(findSectionRange(doc, 0)).toEqual({ from: 0, to: 1 });
    expect(findSectionRange(lines("no\nheadings"), 1)).toEqual({ from: 0, to: 2 });
  });

  it("skips front matter, lists, thematic breaks and tilde fences", () => {
    const text = lines(
      [
        "---",
        "title: x",
        "---",
        "- item",
        "---",
        "",
        "---",
        "~~~",
        "## inside",
        "~~~",
        "Sub",
        "---",
        "####### seven",
      ].join("\n"),
    );
    expect(findHeadings(text)).toEqual([{ line: 10, level: 2 }]);
  });

  it("does not close a fence with a shorter or different fence", () => {
    const text = lines(["````", "```", "# no", "~~~~", "````", "# yes"].join("\n"));
    expect(findHeadings(text)).toEqual([{ line: 5, level: 1 }]);
  });
});

describe("lines an outside write added", () => {
  it("ignores moved, unchanged and blank lines", () => {
    expect(changedLines("a\nb\n", "x\na\n\nb  \ny\n")).toEqual(["x", "y"]);
    expect(changedLines(undefined, "a")).toEqual(["a"]);
  });
});
