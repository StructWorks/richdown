// AI review marks inside an Orca editor frame.
//
// The frame has no Git and no file system, so the plugin's worker blames the
// document and keeps the review file (src/orca-worker/aiReview.js). This side
// remembers which uncommitted lines an agent wrote: Orca reports writes from
// outside the editor (an agent in a terminal changing the file) as session
// replacements, and the lines such a write added are kept, by text, for as
// long as the editor is open. They are sent with every request and stay
// marked until reviewed or committed.
//
// The marks are asked for when the editor is ready, shortly after edits,
// after outside writes, when the setting changes, and every few seconds while
// the frame is visible, since Orca tells an editor nothing about commits.
// Only a change is passed on to the editor, as an "aiReview" message.
import { changedLines } from "../domain/aiReviewLines.js";

const OUTSIDE_AGENT = "an agent";

export function createOrcaAiReview({
  request,
  hasWorker,
  locateDocument,
  deliver,
  getText,
  isEnabled,
  editDelayMs = 800,
  pollMs = 20_000,
  maxAgentLines = 5000,
}) {
  // Trimmed line text -> agent, oldest first.
  const agentLines = new Map();
  // Trimmed texts reviewed where the worker could not save the review.
  const unsavedReviews = new Set();
  let timer = null;
  let pollTimer = null;
  let sequence = 0;
  let started = false;
  let lastDelivered = "[]";

  function recordOutsideChange(previousText, nextText) {
    const lines = changedLines(previousText, nextText);
    for (const line of lines) {
      const key = line.trimEnd();
      agentLines.delete(key);
      unsavedReviews.delete(key);
      agentLines.set(key, OUTSIDE_AGENT);
    }
    while (agentLines.size > maxAgentLines) {
      agentLines.delete(agentLines.keys().next().value);
    }
    if (lines.length > 0) {
      schedule(0);
    }
  }

  function schedule(delay = editDelayMs) {
    if (!started || !hasWorker()) {
      return;
    }
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      void run();
    }, delay);
  }

  function schedulePoll() {
    clearTimeout(pollTimer);
    pollTimer = setTimeout(() => {
      pollTimer = null;
      if (typeof document === "undefined" || !document.hidden) {
        schedule(0);
      } else {
        schedulePoll();
      }
    }, pollMs);
  }

  async function run() {
    const current = ++sequence;
    let lines = [];
    if (isEnabled()) {
      try {
        lines = await requestLines();
      } catch (error) {
        console.warn("[Richdown] Could not read the AI review marks", error);
        lines = [];
      }
    }
    if (current !== sequence) {
      return;
    }
    lines = lines.filter((entry) => !unsavedReviews.has(entry.text));
    const message = lines.map(({ line, agent, commit, subject }) => ({
      line,
      agent,
      commit: commit ?? null,
      subject: subject ?? null,
    }));
    const serialized = JSON.stringify(message);
    if (serialized !== lastDelivered) {
      lastDelivered = serialized;
      deliver({ type: "aiReview", lines: message });
    }
    if (isEnabled()) {
      schedulePoll();
    }
  }

  // The worker's answer, or, for a file the worker cannot find, the agent
  // lines this frame saw being written.
  async function requestLines() {
    const text = getText();
    const documentLines = text.split("\n");
    const withText = (entry) => ({ ...entry, text: (documentLines[entry.line] ?? "").trimEnd() });
    const { documentPaths, workspaceRoot } = await locateDocument();
    if (documentPaths.length === 0) {
      return documentLines
        .map((line, index) => ({ line: index, text: line.trimEnd() }))
        .filter((entry) => entry.text.trim() !== "" && agentLines.has(entry.text))
        .map((entry) => ({ ...entry, agent: agentLines.get(entry.text), commit: null, subject: null }));
    }
    const result = await request("richdown.aiReview", {
      documentPaths,
      workspaceRoot,
      text,
      agentLines: [...agentLines.keys()],
    });
    return (Array.isArray(result?.lines) ? result.lines : [])
      .filter((entry) => Number.isInteger(entry?.line))
      .map(withText);
  }

  async function markReviewed(message) {
    const texts = (Array.isArray(message?.texts) ? message.texts : []).filter(
      (text) => typeof text === "string" && text.trim() !== "",
    );
    if (texts.length === 0 || !hasWorker()) {
      return;
    }
    let saved = false;
    try {
      const { documentPaths, workspaceRoot } = await locateDocument();
      if (documentPaths.length > 0) {
        const result = await request("richdown.markReviewed", {
          documentPaths,
          workspaceRoot,
          text: getText(),
          texts,
        });
        saved = result?.saved === true;
      }
    } catch (error) {
      console.warn("[Richdown] Could not save the review", error);
    }
    if (!saved) {
      // Nowhere to keep it: reviewed until the editor closes.
      for (const text of texts) {
        unsavedReviews.add(text.trimEnd());
      }
    }
    schedule(0);
  }

  return {
    start() {
      if (started) {
        return;
      }
      started = true;
      // Coming back to the editor (after a commit in a terminal, say).
      globalThis.addEventListener?.("focus", () => schedule(0));
      schedule(0);
    },
    schedule,
    recordOutsideChange,
    markReviewed,
  };
}
