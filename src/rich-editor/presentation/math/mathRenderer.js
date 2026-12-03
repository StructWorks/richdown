// Draws TeX with KaTeX, loading media/katex.js the first time a formula is
// drawn, so documents without math never load it.
//
// A formula KaTeX cannot read keeps its source, marked as an error with
// KaTeX's message as the tooltip. While KaTeX loads, an element shows the
// source with the cm-math-pending class (PDF export waits for none to be
// left).

const CACHE_LIMIT = 400;

export function createMathRenderer({ katexScriptUri }) {
  let loading = null;
  // tex + mode -> KaTeX's HTML, or an Error.
  const cache = new Map();

  function load() {
    if (window.__richdownKatex) {
      return Promise.resolve(window.__richdownKatex);
    }
    if (!katexScriptUri) {
      return Promise.reject(new Error("KaTeX is not available here."));
    }
    loading ??= new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = katexScriptUri;
      script.onload = () => {
        if (window.__richdownKatex) {
          resolve(window.__richdownKatex);
        } else {
          reject(new Error("The KaTeX loader did not expose KaTeX."));
        }
      };
      script.onerror = () => {
        loading = null;
        reject(new Error("KaTeX could not be loaded."));
      };
      document.head.appendChild(script);
    });
    return loading;
  }

  function toHtml(katex, tex, displayMode) {
    const key = `${displayMode ? "D" : "I"}${tex}`;
    if (cache.has(key)) {
      return cache.get(key);
    }
    let result;
    try {
      result = katex.renderToString(tex, {
        displayMode,
        throwOnError: true,
        // Documents come from anywhere: no \href, \url or \htmlClass.
        trust: false,
        strict: "ignore",
        output: "htmlAndMathml",
      });
    } catch (error) {
      result = error instanceof Error ? error : new Error(String(error));
    }
    if (cache.size >= CACHE_LIMIT) {
      cache.delete(cache.keys().next().value);
    }
    cache.set(key, result);
    return result;
  }

  // Draws `tex` into `element`. `source` is the Markdown shown until KaTeX
  // has loaded, or when the formula has an error.
  function render(element, tex, { displayMode = false, source = tex, onRendered } = {}) {
    const draw = (katex) => {
      const html = toHtml(katex, tex, displayMode);
      element.classList.remove("cm-math-pending");
      if (html instanceof Error) {
        element.classList.add("cm-math-error");
        element.textContent = source;
        element.title = html.message;
      } else {
        element.classList.remove("cm-math-error");
        element.removeAttribute("title");
        element.innerHTML = html;
      }
      onRendered?.();
    };
    if (window.__richdownKatex) {
      draw(window.__richdownKatex);
      return;
    }
    element.classList.add("cm-math-pending");
    element.textContent = source;
    load().then(draw, (error) => {
      element.classList.remove("cm-math-pending");
      element.classList.add("cm-math-error");
      element.title = error.message;
      onRendered?.();
    });
  }

  return { load, render };
}
