// Note embeds in the rich editor (#51): ![[note]], ![[note#Heading]] and
// ![[note#^id]] show that note (or its section or block) in a frame, drawn
// read-only by a nested Richdown editor, with the note's name as a header
// that opens it.
//
// The host reads the note: the editor asks with
//   { type: "readEmbed", requestId, target, subpath, chain }
// and the host answers
//   { type: "embedResolved", requestId, found, markdown, path, title,
//     cycle, missingSection, html }
// `chain` lists the paths of the notes the embed sits in, so the host can
// stop a note that embeds itself (`cycle`). A host that draws a kind of file
// itself (richdown-web: .base and .canvas) may answer with `html` instead of
// `markdown`; it is shown in a sandboxed frame that runs no scripts. When files change the host sends { type: "embedsChanged" } and
// the embeds are read again.
//
// An embed inside an embed is drawn one level deep; deeper ones show as
// links. The caret's line shows the Markdown, as for other previews.
import { EditorState, Facet } from "@codemirror/state";
import { WidgetType } from "@codemirror/view";

// How deep a view is nested in embeds, and the notes around it.
export const embedContext = Facet.define({
  combine: (values) => values[0] ?? { depth: 0, chain: [] },
});

export const MAX_EMBED_DEPTH = 2;

export function createNoteEmbeds({
  postMessage,
  // ({ parent, doc, extensions }) -> EditorView: a read-only Richdown view,
  // made by the composition root, which knows the editor's extensions.
  createEmbeddedView,
  requestEditorMeasure,
  onChange = () => {},
  timeoutMs = 8000,
}) {
  let sequence = 0;
  let version = 0;
  const cache = new Map();
  const pending = new Map();

  function request(target, subpath, chain) {
    const key = JSON.stringify([target, subpath, chain]);
    if (!cache.has(key)) {
      cache.set(
        key,
        new Promise((resolve) => {
          const requestId = `embed-${(sequence += 1)}`;
          const timer = setTimeout(() => {
            pending.delete(requestId);
            // A host that never answers has no embeds to give.
            resolve({ found: false, unanswered: true });
          }, timeoutMs);
          pending.set(requestId, (message) => {
            clearTimeout(timer);
            resolve(message ?? { found: false });
          });
          postMessage({ type: "readEmbed", requestId, target, subpath, chain });
        }),
      );
    }
    return cache.get(key);
  }

  function handleResolved(message) {
    const resolve = pending.get(message?.requestId);
    if (!resolve) {
      return false;
    }
    pending.delete(message.requestId);
    resolve(message);
    return true;
  }

  // The host said files changed: read every embed again.
  function invalidate() {
    cache.clear();
    version += 1;
    onChange();
  }

  class NoteEmbedWidget extends WidgetType {
    constructor(link, context) {
      super();
      this.target = link.target;
      this.subpath = link.heading || "";
      this.label = link.alias || (link.heading ? `${link.target} › ${link.heading}` : link.target);
      this.depth = context.depth;
      this.chain = context.chain;
      this.version = version;
    }

    eq(other) {
      return (
        other.target === this.target &&
        other.subpath === this.subpath &&
        other.label === this.label &&
        other.depth === this.depth &&
        other.version === this.version &&
        other.chain.join("\n") === this.chain.join("\n")
      );
    }

    get estimatedHeight() {
      return 120;
    }

    toDOM(view) {
      const wrapper = document.createElement("div");
      wrapper.className = "cm-embed";
      const header = document.createElement("a");
      header.className = "cm-embed-title cm-wikilink";
      header.href = "#";
      header.textContent = this.label;
      header.title = this.subpath ? `${this.target}#${this.subpath}` : this.target;
      header.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        postMessage({ type: "openWikilink", href: header.title });
      });
      const body = document.createElement("div");
      body.className = "cm-embed-body cm-embed-loading";
      body.textContent = "Loading…";
      wrapper.append(header, body);
      // The nested note's height settles after it draws (images, diagrams);
      // the document around it has to measure the embed again.
      if (typeof ResizeObserver === "function") {
        wrapper.resizeObserver = new ResizeObserver(() => requestEditorMeasure(view));
        wrapper.resizeObserver.observe(wrapper);
      }

      request(this.target, this.subpath, this.chain).then((response) => {
        body.classList.remove("cm-embed-loading");
        if (response.cycle) {
          body.className = "cm-embed-body cm-embed-note";
          body.textContent = "This note embeds itself.";
        } else if (!response.found) {
          wrapper.classList.add("cm-embed-missing");
          header.classList.add("cm-wikilink-unresolved");
          body.className = "cm-embed-body cm-embed-note";
          body.textContent = response.missingSection
            ? `“${this.subpath}” is not in ${this.target}.`
            : `No note named “${this.target}”.`;
        } else if (typeof response.html === "string") {
          // Drawn by the host (a .base or .canvas file in richdown-web): kept
          // in a sandboxed frame without scripts, apart from the editor.
          const frame = document.createElement("iframe");
          frame.className = "cm-embed-frame";
          frame.setAttribute("sandbox", "");
          frame.setAttribute("referrerpolicy", "no-referrer");
          frame.srcdoc = response.html;
          body.replaceChildren(frame);
        } else {
          body.textContent = "";
          wrapper.embeddedView =
            createEmbeddedView?.({
              parent: body,
              doc: response.markdown ?? "",
              extensions: [
                EditorState.readOnly.of(true),
                embedContext.of({
                  depth: this.depth + 1,
                  chain: [...this.chain, response.path].filter(Boolean),
                }),
              ],
            }) ?? null;
        }
        requestEditorMeasure(view);
      });
      return wrapper;
    }

    destroy(dom) {
      dom.resizeObserver?.disconnect();
      dom.embeddedView?.destroy();
    }

    // Clicks, selections and scrolling inside the embed belong to the nested
    // editor (or the header), not to the document around it.
    ignoreEvent() {
      return true;
    }
  }

  return { NoteEmbedWidget, handleResolved, invalidate, request };
}
