// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { createOrcaEditorHost } from "../src/rich-editor/adapters/orcaEditorHost.js";
import { createOrcaAiReview } from "../src/rich-editor/adapters/orcaAiReview.js";
import { parseLinkFragment } from "../src/host/revealTarget.js";

const CLAUDE_LINE = { line: 2, agent: "Claude Opus 5.5", commit: "abc1234", subject: "Write" };

// The `orca` global of an editor frame, with a worker that answers the AI
// review requests from `answer(name, input)`.
function createFakeOrca({ text = "# Doc\r\n\r\nclaude\r\n", settings = {}, readOnly = false, answer, worker = true } = {}) {
  const replaceHandlers = [];
  const settingsHandlers = [];
  const stored = { ...settings };
  const session = {
    value: text,
    readOnly,
    change: vi.fn((next) => {
      session.value = next;
    }),
    onReplace(handler) {
      replaceHandlers.push(handler);
    },
  };
  const request = vi.fn(async (name, input) => {
    if (name === "richdown.locateDocument") {
      return { documentPaths: ["/ws/doc.md"], workspaceRoot: "/ws" };
    }
    return answer(name, input);
  });
  return {
    request,
    session,
    orca: {
      document: { session: async () => session },
      settings: {
        get: async () => ({ ...stored }),
        set: vi.fn(async (key, value) => {
          stored[key] = value;
        }),
        onDidChange(handler) {
          settingsHandlers.push(handler);
        },
      },
      ...(worker ? { plugin: { request } } : {}),
    },
    replace(value) {
      session.value = value;
      replaceHandlers.forEach((handler) => handler(value));
    },
    changeSetting(key, value) {
      stored[key] = value;
      settingsHandlers.forEach((handler) => handler({ key }));
    },
  };
}

async function createHost(fake) {
  const host = await createOrcaEditorHost({
    orca: fake.orca,
    lint: () => [],
    format: (text) => text,
    parseLinkFragment,
    mermaidScriptUri: "",
  });
  const received = [];
  host.onMessage((message) => received.push(message));
  return { host, received };
}

const aiMessages = (received) => received.filter((message) => message.type === "aiReview");
const calls = (fake, name) => fake.request.mock.calls.filter(([called]) => called === name);

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("AI review marks on the Orca host", () => {
  it("asks the worker when the editor is ready and passes the marks on", async () => {
    const fake = createFakeOrca({ answer: () => ({ lines: [CLAUDE_LINE] }) });
    const { host, received } = await createHost(fake);

    host.postMessage({ type: "ready" });
    await vi.waitFor(() => expect(aiMessages(received)).toHaveLength(1));

    expect(aiMessages(received)[0]).toEqual({ type: "aiReview", lines: [CLAUDE_LINE] });
    expect(calls(fake, "richdown.aiReview")[0][1]).toEqual({
      documentPaths: ["/ws/doc.md"],
      workspaceRoot: "/ws",
      // In the file's own line endings, so git blame lines it up.
      text: "# Doc\r\n\r\nclaude\r\n",
      agentLines: [],
    });
  });

  it("sends the lines of outside writes as agent lines", async () => {
    const fake = createFakeOrca({ text: "# Doc\n", answer: () => ({ lines: [] }) });
    const { host } = await createHost(fake);
    host.postMessage({ type: "ready" });
    await vi.waitFor(() => expect(calls(fake, "richdown.aiReview")).toHaveLength(1));

    fake.replace("# Doc\n\nwritten by an agent\n");
    await vi.waitFor(() => expect(calls(fake, "richdown.aiReview")).toHaveLength(2));

    expect(calls(fake, "richdown.aiReview")[1][1]).toMatchObject({
      text: "# Doc\n\nwritten by an agent\n",
      agentLines: ["written by an agent"],
    });
  });

  it("saves reviews through the worker and asks for the marks again", async () => {
    let lines = [CLAUDE_LINE];
    const fake = createFakeOrca({
      answer: (name) => {
        if (name === "richdown.markReviewed") {
          lines = [];
          return { reviewed: 1, saved: true };
        }
        return { lines };
      },
    });
    const { host, received } = await createHost(fake);
    host.postMessage({ type: "ready" });
    await vi.waitFor(() => expect(aiMessages(received)).toHaveLength(1));

    host.postMessage({ type: "markAiReviewed", scope: "line", lines: [2], texts: ["claude", " ", 3] });
    await vi.waitFor(() => expect(aiMessages(received)).toHaveLength(2));

    expect(calls(fake, "richdown.markReviewed")[0][1]).toEqual({
      documentPaths: ["/ws/doc.md"],
      workspaceRoot: "/ws",
      text: "# Doc\r\n\r\nclaude\r\n",
      texts: ["claude"],
    });
    expect(aiMessages(received)[1]).toEqual({ type: "aiReview", lines: [] });
  });

  it("keeps a review it could not save until the editor closes", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const fake = createFakeOrca({
      answer: (name) => {
        if (name === "richdown.markReviewed") {
          throw new Error("disk full");
        }
        return { lines: [CLAUDE_LINE] };
      },
    });
    const { host, received } = await createHost(fake);
    host.postMessage({ type: "ready" });
    await vi.waitFor(() => expect(aiMessages(received)).toHaveLength(1));

    host.postMessage({ type: "markAiReviewed", scope: "document", lines: [2], texts: ["claude"] });
    await vi.waitFor(() => expect(aiMessages(received)).toHaveLength(2));

    expect(aiMessages(received)[1].lines).toEqual([]);
    expect(console.warn).toHaveBeenCalled();
  });

  it("clears the marks and stops asking while the setting is off", async () => {
    const fake = createFakeOrca({ answer: () => ({ lines: [CLAUDE_LINE] }) });
    const { host, received } = await createHost(fake);
    host.postMessage({ type: "ready" });
    await vi.waitFor(() => expect(aiMessages(received)).toHaveLength(1));

    host.postMessage({ type: "setAiReviewMarks", value: false });
    await vi.waitFor(() => expect(aiMessages(received)).toHaveLength(2));
    expect(aiMessages(received)[1].lines).toEqual([]);
    expect(fake.orca.settings.set).toHaveBeenCalledWith("aiReviewMarks", false);
    expect(calls(fake, "richdown.aiReview")).toHaveLength(1);

    fake.changeSetting("aiReviewMarks", true);
    await vi.waitFor(() => expect(aiMessages(received)).toHaveLength(3));
    expect(aiMessages(received)[2].lines).toEqual([CLAUDE_LINE]);
  });

  it("asks nothing without a worker or for a read-only file", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const noWorker = createFakeOrca({ worker: false, answer: () => ({ lines: [CLAUDE_LINE] }) });
    const first = await createHost(noWorker);
    first.host.postMessage({ type: "ready" });
    first.host.postMessage({ type: "markAiReviewed", texts: ["claude"] });

    const readOnly = createFakeOrca({ readOnly: true, answer: () => ({ lines: [CLAUDE_LINE] }) });
    const second = await createHost(readOnly);
    second.host.postMessage({ type: "ready" });
    second.host.postMessage({ type: "edit", text: "x\n" });
    readOnly.replace("outside\n");

    await vi.advanceTimersByTimeAsync(60_000);
    expect(aiMessages(first.received)).toEqual([]);
    expect(aiMessages(second.received)).toEqual([]);
    expect(noWorker.request).not.toHaveBeenCalled();
    expect(calls(readOnly, "richdown.aiReview")).toEqual([]);
  });

  it("asks again after edits and while the frame stays open", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const fake = createFakeOrca({ answer: () => ({ lines: [] }) });
    const { host } = await createHost(fake);
    host.postMessage({ type: "ready" });
    await vi.advanceTimersByTimeAsync(0);
    expect(calls(fake, "richdown.aiReview")).toHaveLength(1);

    host.postMessage({ type: "edit", text: "# Doc\n\nclaude\nmine\n", version: 1 });
    await vi.advanceTimersByTimeAsync(799);
    expect(calls(fake, "richdown.aiReview")).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls(fake, "richdown.aiReview")).toHaveLength(2);

    // A hidden frame waits for its next turn.
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    await vi.advanceTimersByTimeAsync(20_001);
    expect(calls(fake, "richdown.aiReview")).toHaveLength(2);

    hidden.mockReturnValue(false);
    await vi.advanceTimersByTimeAsync(20_001);
    expect(calls(fake, "richdown.aiReview")).toHaveLength(3);
  });
});

describe("Orca AI review without a located file", () => {
  function create({ documentPaths = [], request = vi.fn(), enabled = true } = {}) {
    const delivered = [];
    let text = "# Doc\n";
    const review = createOrcaAiReview({
      request,
      hasWorker: () => true,
      locateDocument: async () => ({ documentPaths, workspaceRoot: null }),
      deliver: (message) => delivered.push(message),
      getText: () => text,
      isEnabled: () => enabled,
    });
    return {
      review,
      delivered,
      request,
      setText(next) {
        const previous = text;
        text = next;
        review.recordOutsideChange(previous, next);
      },
    };
  }

  it("marks the agent lines it saw written and forgets reviewed ones", async () => {
    const { review, delivered, request, setText } = create();
    review.start();
    review.start();
    setText("# Doc\n\nagent line\nagent line two\n");
    await vi.waitFor(() => expect(delivered).toHaveLength(1));
    expect(delivered[0]).toEqual({
      type: "aiReview",
      lines: [
        { line: 2, agent: "an agent", commit: null, subject: null },
        { line: 3, agent: "an agent", commit: null, subject: null },
      ],
    });

    await review.markReviewed({ texts: ["agent line"] });
    await vi.waitFor(() => expect(delivered).toHaveLength(2));
    expect(delivered[1].lines.map((entry) => entry.line)).toEqual([3]);
    expect(request).not.toHaveBeenCalled();

    await review.markReviewed({ texts: [] });
    await review.markReviewed(null);
    expect(request).not.toHaveBeenCalled();
  });

  it("reports a worker failure as no marks", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const request = vi.fn(async () => {
      throw new Error("worker gone");
    });
    const { review, delivered, setText } = create({ documentPaths: ["/ws/doc.md"], request });
    review.start();
    setText("# Doc\nagent\n");
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 0));
    // Nothing was shown before, so nothing changes.
    expect(delivered).toEqual([]);
    expect(console.warn).toHaveBeenCalled();
  });
});
