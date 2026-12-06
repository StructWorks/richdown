// Markdown renderer used by the rich diff webview.
//
// The renderer works line-by-line because diff rows are line-based. A first
// analysis pass records multi-line context such as fenced code blocks and
// tables, then renderMarkdownLine can output richer HTML for each row.
import { escapeAttribute, escapeHtml } from "./htmlEscape.js";
import { calloutIconSvg, findCallouts } from "../../markdown/callouts.js";
import { splitMarkdownTableCells } from "../../markdown/tableCells.js";
import { findWikilinks, isImageTarget, wikilinkHref } from "../../markdown/wikilinks.js";
import { collectReferences, normalizeReferenceLabel } from "../../markdown/references.js";
import { findComments, findTags } from "../../markdown/obsidian.js";
import { findInlineMath, findMathBlocks } from "../../markdown/math.js";
import { t } from "../../rich-editor/presentation/i18n/uiStrings.js";

const LANGUAGE_ALIASES = new Map([
  ["bf", "brainfuck"],
  ["c++", "cpp"],
  ["c#", "csharp"],
  ["cc", "cpp"],
  ["cl", "lisp"],
  ["clj", "clojure"],
  ["cljc", "clojure"],
  ["cljs", "clojure"],
  ["commonlisp", "lisp"],
  ["cr", "crystal"],
  ["cs", "csharp"],
  ["cxx", "cpp"],
  ["dartlang", "dart"],
  ["ex", "elixir"],
  ["exs", "elixir"],
  ["erl", "erlang"],
  ["f#", "fsharp"],
  ["f90", "fortran"],
  ["f95", "fortran"],
  ["fish", "bash"],
  ["flutter", "dart"],
  ["fs", "fsharp"],
  ["fsi", "fsharp"],
  ["fsx", "fsharp"],
  ["gql", "graphql"],
  ["golang", "go"],
  ["h", "cpp"],
  ["hh", "cpp"],
  ["hs", "haskell"],
  ["hpp", "cpp"],
  ["hxx", "cpp"],
  ["jl", "julia"],
  ["kt", "kotlin"],
  ["kts", "kotlin"],
  ["make", "makefile"],
  ["md", "markdown"],
  ["ml", "ocaml"],
  ["mli", "ocaml"],
  ["mysql", "sql"],
  ["objc", "objectivec"],
  ["objective-c", "objectivec"],
  ["octave", "matlab"],
  ["postgres", "sql"],
  ["postgresql", "sql"],
  ["proto", "protobuf"],
  ["ps1", "powershell"],
  ["pwsh", "powershell"],
  ["py", "python"],
  ["rb", "ruby"],
  ["rs", "rust"],
  ["rscript", "r"],
  ["sass", "scss"],
  ["scm", "scheme"],
  ["sh", "bash"],
  ["shell", "bash"],
  ["sqlite", "sql"],
  ["sv", "verilog"],
  ["systemverilog", "verilog"],
  ["terminal", "bash"],
  ["tex", "latex"],
  ["ttl", "turtle"],
  ["vb", "vbnet"],
  ["vhd", "vhdl"],
  ["visualbasic", "vbnet"],
  ["wat", "wasm"],
  ["wast", "wasm"],
  ["yml", "yaml"],
  ["zsh", "bash"],
]);

export function createMarkdownRenderer({ hljs, registerCopyPayload }) {
  // Line number -> meta. The map also carries `references`, the side's
  // reference link and footnote definitions, for renderMarkdownLine.
  function analyzeMarkdownLines(lines) {
    const meta = new Map();
    collectCodeBlockMeta(lines, meta);
    collectTableMeta(lines, meta);
    collectCalloutMeta(lines, meta);
    collectCommentMeta(lines, meta);
    collectMathMeta(lines, meta);
    meta.references = collectReferences(lines);
    return meta;
  }

  // A math block draws its formula on its first row; the rows after it show
  // the TeX, so a changed line of a formula still shows as a changed row.
  function collectMathMeta(lines, meta) {
    for (const block of findMathBlocks(lines)) {
      meta.set(block.fromLine + 1, { kind: "math", role: "open", tex: block.tex });
      for (let index = block.fromLine + 1; index <= block.toLine; index += 1) {
        meta.set(index + 1, { kind: "math", role: "source" });
      }
    }
  }

  // Lines an Obsidian %% comment runs over are drawn faded as written; a
  // comment within one line is left to the inline renderer.
  function collectCommentMeta(lines, meta) {
    for (const comment of findComments(lines)) {
      if (comment.fromLine === comment.toLine) {
        continue;
      }
      for (let index = comment.fromLine; index <= comment.toLine; index += 1) {
        meta.set(index + 1, { kind: "comment" });
      }
    }
  }

  // Callout lines carry the callouts they sit in, outermost first, so each row
  // can draw its own share of the box. Diff rows show every line, so folded
  // callouts are drawn open.
  function collectCalloutMeta(lines, meta, indexes = lines.map((_, index) => index), levels = []) {
    for (const callout of findCallouts(lines)) {
      const level = { color: callout.marker.color, github: callout.marker.github };
      const nested = [...levels, level];
      meta.set(indexes[callout.start] + 1, {
        kind: "callout",
        role: "title",
        levels: nested,
        marker: callout.marker,
      });
      for (const line of callout.body) {
        meta.set(indexes[line.index] + 1, { kind: "callout", role: "body", levels: nested });
      }
      collectCalloutMeta(
        callout.body.map((line) => line.text),
        meta,
        callout.body.map((line) => indexes[line.index]),
        nested,
      );
    }
  }
  
  function collectCodeBlockMeta(lines, meta) {
    let block = null;
  
    for (let index = 0; index < lines.length; index += 1) {
      const text = lines[index];
      const fence = text.match(/^\s{0,3}(`{3,}|~{3,})(.*)$/);
  
      if (!block && fence) {
        const language = normalizeLanguage(
          fence[2].trim().split(/\s+/)[0] || "",
        );
        block = {
          marker: fence[1][0],
          length: fence[1].length,
          start: index + 1,
          language,
          code: [],
        };
        meta.set(index + 1, {
          kind: "codeFence",
          role: "open",
          language,
          code: "",
        });
        continue;
      }
  
      if (block) {
        const closing =
          fence &&
          fence[1][0] === block.marker &&
          fence[1].length >= block.length &&
          !fence[2].trim();
  
        if (closing) {
          const code = block.code.join("\n");
          meta.set(block.start, {
            ...meta.get(block.start),
            code,
          });
          meta.set(index + 1, {
            kind: "codeFence",
            role: "close",
            language: block.language,
            code,
          });
          block = null;
          continue;
        }
  
        block.code.push(text);
        meta.set(index + 1, {
          kind: "code",
          language: block.language,
        });
      }
    }
  
    if (block) {
      const code = block.code.join("\n");
      meta.set(block.start, {
        ...meta.get(block.start),
        code,
      });
    }
  }
  
  function collectTableMeta(lines, meta) {
    let index = 0;
    while (index < lines.length - 1) {
      if (!isTableContentLine(lines[index]) || !isTableDelimiterLine(lines[index + 1])) {
        index += 1;
        continue;
      }
  
      // Mark the delimiter separately. The renderer turns it into a subtle rule
      // so Markdown table syntax does not dominate the diff.
      meta.set(index + 1, { kind: "table", role: "header" });
      meta.set(index + 2, { kind: "table", role: "delimiter" });
      index += 2;
      while (index < lines.length && isTableRowLine(lines[index])) {
        meta.set(index + 1, { kind: "table", role: "body" });
        index += 1;
      }
    }
  }
  
  function normalizeLanguage(language) {
    const lower = language.toLowerCase().replace(/^language-/, "");
    if (lower === "jsx" || lower === "mjs" || lower === "cjs") return "javascript";
    if (lower === "json5") return "json";
    if (lower === "tsx") return "typescript";
    return LANGUAGE_ALIASES.get(lower) || lower;
  }
  
  function renderMarkdownLine(text, meta, references = null) {
    if (!text.trim()) {
      return '<span class="rdiff-blank-line" aria-hidden="true">&nbsp;</span>';
    }
  
    if (meta?.kind === "codeFence") {
      return renderCodeFence(text, meta);
    }

    if (meta?.kind === "math") {
      return meta.role === "open"
        ? `<div class="rdiff-math-block">${mathElement(meta.tex, text, true)}</div>`
        : `<span class="rdiff-math-source">${escapeHtml(text)}</span>`;
    }

    if (meta?.kind === "comment") {
      return `<span class="rdiff-comment">${escapeHtml(text)}</span>`;
    }
  
    if (meta?.kind === "code") {
      return renderCodeLine(text, meta.language);
    }
  
    if (meta?.kind === "table") {
      return renderTableLine(text, meta.role, references);
    }

    if (meta?.kind === "callout") {
      return renderCalloutLine(text, meta, references);
    }

    const footnote = text.match(/^ {0,3}\[\^([^\]\s]+)\]:[ \t]?(.*)$/);
    if (footnote) {
      const number = references?.numbers?.get(normalizeReferenceLabel(footnote[1]));
      return `<div class="rdiff-footnote-definition"><span class="rdiff-footnote-label">${escapeHtml(String(number ?? footnote[1]))}.</span> ${renderInlineMarkdown(footnote[2], references)}</div>`;
    }
  
    if (isThematicBreakLine(text)) {
      return '<hr class="rdiff-hr">';
    }
  
    const heading = text.match(/^\s{0,3}(#{1,6})\s+(.*)$/);
    if (heading) {
      return `<div class="rdiff-heading rdiff-heading-${heading[1].length}">${renderInlineMarkdown(heading[2].trim(), references)}</div>`;
    }
  
    const quote = text.match(/^\s{0,3}>\s?(.*)$/);
    if (quote) {
      return `<blockquote class="rdiff-quote">${renderInlineMarkdown(quote[1], references)}</blockquote>`;
    }
  
    const task = text.match(/^(\s*)[-+*]\s+\[([ xX])\]\s+(.*)$/);
    if (task) {
      const depth = Math.min(Math.floor(countIndentColumns(task[1]) / 2), 4);
      const checked = task[2].toLowerCase() === "x";
      return `<div class="rdiff-list rdiff-list-depth-${depth}"><span class="rdiff-task ${checked ? "is-checked" : ""}"></span><span>${renderInlineMarkdown(task[3], references)}</span></div>`;
    }
  
    const listMarker = parseListMarker(text);
    if (listMarker) {
      const content = text.slice(listMarker.markerTo);
      const markerClass = listMarker.ordered ? "is-ordered" : "is-unordered";
      return `<div class="rdiff-list rdiff-list-depth-${Math.min(listMarker.level, 4)}"><span class="rdiff-list-marker ${markerClass}">${escapeHtml(listMarker.marker)}</span><span>${renderInlineMarkdown(content, references)}</span></div>`;
    }
  
    return renderInlineMarkdown(text, references);
  }
  
  function renderCalloutLine(text, meta, references) {
    let content = text;
    for (let depth = 0; depth < meta.levels.length; depth += 1) {
      content = content.replace(/^ {0,3}> ?/, "");
    }
    const marker = meta.marker;
    let html =
      meta.role === "title"
        ? `<span class="rdiff-callout-title">${calloutIconSvg(marker.icon, "rdiff-callout-icon")}<span>${renderInlineMarkdown(marker.title, references)}</span>${marker.foldable ? '<span class="rdiff-callout-fold" aria-hidden="true">›</span>' : ""}</span>`
        : content.trim()
          ? renderMarkdownLine(content, null, references)
          : '<span class="rdiff-blank-line" aria-hidden="true">&nbsp;</span>';
    for (let depth = meta.levels.length - 1; depth >= 0; depth -= 1) {
      const level = meta.levels[depth];
      const style = level.github ? "rdiff-callout-github" : "rdiff-callout-obsidian";
      html = `<div class="rdiff-callout rdiff-callout-${level.color} ${style}">${html}</div>`;
    }
    return html;
  }

  function renderCodeFence(text, meta) {
    const copyId = registerCopyPayload(meta.code || "");
    const label = meta.role === "open" && meta.language ? meta.language : "";
    return `
      <div class="rdiff-code-fence">
        <span>${escapeHtml(text.trim())}</span>
        ${label ? `<span class="rdiff-code-lang">${escapeHtml(label)}</span>` : ""}
        ${meta.role === "open" && meta.code ? `<button type="button" class="rdiff-copy" data-copy-id="${copyId}">${escapeHtml(t("code.copy"))}</button>` : ""}
      </div>
    `;
  }
  
  function renderCodeLine(text, language) {
    return `<pre class="rdiff-code-line"><code>${highlightCode(text, language)}</code></pre>`;
  }
  
  function highlightCode(text, language) {
    if (!language) {
      return escapeHtml(text);
    }
    try {
      if (hljs.getLanguage(language)) {
        return hljs.highlight(text, { language, ignoreIllegals: true }).value;
      }
    } catch (error) {
      // Keep the diff readable even if highlight.js rejects a language grammar.
    }
    return escapeHtml(text);
  }
  
  function renderTableLine(text, role, references) {
    if (role === "delimiter") {
      return '<div class="rdiff-table-rule"></div>';
    }
  
    const cells = splitTableCells(text);
    const tag = role === "header" ? "th" : "td";
    return `
      <table class="rdiff-table rdiff-table-${role}">
        <tbody>
          <tr>${cells.map((cell) => `<${tag}>${renderInlineMarkdown(cell.trim(), references)}</${tag}>`).join("")}</tr>
        </tbody>
      </table>
    `;
  }
  
  // Plain text, with Obsidian #tags drawn as chips.
  function renderPlainText(text, from, to, tags) {
    let html = "";
    let position = from;
    for (const tag of tags) {
      if (tag.from < position || tag.to > to) {
        continue;
      }
      html += escapeHtml(text.slice(position, tag.from));
      html += `<span class="rdiff-tag">${escapeHtml(text.slice(tag.from, tag.to))}</span>`;
      position = tag.to;
    }
    return html + escapeHtml(text.slice(position, to));
  }

  // A formula for the diff webview to draw with KaTeX (see richDiff.js);
  // until then, or without KaTeX, it shows its Markdown.
  function mathElement(tex, source, displayMode) {
    return `<span class="rdiff-math" data-tex="${escapeAttribute(tex)}"${displayMode ? ' data-display="true"' : ""}>${escapeHtml(source)}</span>`;
  }

  // Inline math first, so its "_" and "*" are not read as emphasis.
  function renderInlineMarkdown(text, references = null) {
    const formulas = text.includes("$") ? findInlineMath(text) : [];
    if (formulas.length === 0) {
      return renderInlineMarkdownText(text, references);
    }
    let html = "";
    let position = 0;
    for (const formula of formulas) {
      html += renderInlineMarkdownText(text.slice(position, formula.from), references);
      html += mathElement(formula.tex, text.slice(formula.from, formula.to), false);
      position = formula.to;
    }
    return html + renderInlineMarkdownText(text.slice(position), references);
  }

  function renderInlineMarkdownText(text, references = null) {
    const tags = text.includes("#") ? findTags(text) : [];
    const pattern =
      /(?<wikilink>!?\[\[[^[\]\n]+?\]\])|==(?<highlight>[^=\s](?:[^=]*?[^=\s])?)==|%%(?<comment>.*?)%%|!\[(?<imageAlt>[^\]]*)\]\(\s*(?:<(?<imageSrcAngle>[^>]+)>|(?<imageSrc>[^)\s]+))(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)|`(?<code>[^`]+)`|(?<lineBreak><[Bb][Rr]\s*\/?>)|\*\*(?<boldStar>[^*]+)\*\*|__(?<boldUnderscore>[^_]+)__|\*(?<italicStar>[^*\s][^*]*?)\*|_(?<italicUnderscore>[^_\s][^_]*?)_|~~(?<strike>[^~]+)~~|\[(?<linkText>[^\]]+)\]\(\s*(?:<(?<linkHrefAngle>[^>]+)>|(?<linkHref>[^)\s]+))(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)|\^\[(?<inlineFootnote>[^\]]+)\]|\[\^(?<footnoteRef>[^\]\s]+)\]|\[(?<refText>[^\]]+)\](?:\[(?<refLabel>[^\]]*)\]|(?![([:]))|(?<bareUrl>https?:\/\/[^\s<>"')\]]+)/g;
    let html = "";
    let lastIndex = 0;

    for (const match of text.matchAll(pattern)) {
      const groups = match.groups || {};
      html += renderPlainText(text, lastIndex, match.index, tags);

      const wikilink = groups.wikilink ? findWikilinks(groups.wikilink)[0] : null;
      if (wikilink && wikilink.embed && isImageTarget(wikilink.target)) {
        const width = wikilink.width ? ` data-image-width="${wikilink.width}"` : "";
        html += `<span class="rdiff-image" data-image-src="${escapeAttribute(wikilink.target)}" data-image-alt="${escapeAttribute(wikilink.alias)}" data-wikilink="true"${width}><span class="rdiff-image-loading">${escapeHtml(wikilink.alias || wikilink.target)}</span></span>`;
      } else if (wikilink) {
        html += `<a href="#" class="rdiff-wikilink" data-wikilink="${escapeAttribute(wikilinkHref(wikilink))}">${escapeHtml(wikilink.label)}</a>`;
      } else if (groups.wikilink) {
        html += escapeHtml(groups.wikilink);
      } else if (groups.imageAlt !== undefined) {
        const src = groups.imageSrcAngle || groups.imageSrc || "";
        html += `<span class="rdiff-image" data-image-src="${escapeAttribute(src)}" data-image-alt="${escapeAttribute(groups.imageAlt)}"><span class="rdiff-image-loading">${escapeHtml(groups.imageAlt || "Loading image")}</span></span>`;
      } else if (groups.code !== undefined) {
        html += `<code>${escapeHtml(groups.code)}</code>`;
      } else if (groups.lineBreak !== undefined) {
        html += "<br>";
      } else if (
        groups.boldStar !== undefined ||
        groups.boldUnderscore !== undefined
      ) {
        html += `<strong>${escapeHtml(groups.boldStar ?? groups.boldUnderscore)}</strong>`;
      } else if (
        groups.italicStar !== undefined ||
        groups.italicUnderscore !== undefined
      ) {
        html += `<em>${escapeHtml(groups.italicStar ?? groups.italicUnderscore)}</em>`;
      } else if (groups.strike !== undefined) {
        html += `<del>${escapeHtml(groups.strike)}</del>`;
      } else if (groups.highlight !== undefined) {
        html += `<mark class="rdiff-highlight">${escapeHtml(groups.highlight)}</mark>`;
      } else if (groups.comment !== undefined) {
        html += `<span class="rdiff-comment">${escapeHtml(match[0])}</span>`;
      } else if (groups.inlineFootnote !== undefined) {
        const number = references?.inlineFootnotes?.find((note) => note.text === groups.inlineFootnote)?.number;
        html += `<sup class="rdiff-footnote" title="${escapeAttribute(groups.inlineFootnote)}">${escapeHtml(String(number ?? "*"))}</sup>`;
      } else if (groups.footnoteRef !== undefined) {
        const key = normalizeReferenceLabel(groups.footnoteRef);
        const footnote = references?.footnotes?.get(key);
        html += footnote
          ? `<sup class="rdiff-footnote" title="${escapeAttribute(footnote.text)}">${escapeHtml(String(references.numbers.get(key) ?? groups.footnoteRef))}</sup>`
          : escapeHtml(match[0]);
      } else if (groups.refText !== undefined) {
        const label = groups.refLabel?.trim() ? groups.refLabel : groups.refText;
        const target = references?.links?.get(normalizeReferenceLabel(label));
        html += target
          ? `<a href="#" data-href="${escapeAttribute(target.url)}" title="${escapeAttribute(target.title || target.url)}">${escapeHtml(groups.refText)}</a>`
          : escapeHtml(match[0]);
      } else if (groups.linkText !== undefined || groups.bareUrl !== undefined) {
        const href =
          groups.bareUrl || groups.linkHrefAngle || groups.linkHref || "";
        const label = groups.bareUrl || groups.linkText || href;
        html += `<a href="#" data-href="${escapeAttribute(href)}">${escapeHtml(label)}</a>`;
      }

      lastIndex = match.index + match[0].length;
    }

    html += renderPlainText(text, lastIndex, text.length, tags);
    return html;
  }

  function isThematicBreakLine(text) {
    return /^\s{0,3}(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,})$/.test(text);
  }
  
  function parseListMarker(text) {
    const match = text.match(/^(\s*)((?:[-+*])|(?:\d+[.)]))(\s+)/);
    if (!match) return null;
    const indentColumns = countIndentColumns(match[1]);
    return {
      marker: match[2],
      ordered: /^\d/.test(match[2]),
      level: Math.max(0, Math.floor(indentColumns / 2)),
      markerTo: match[1].length + match[2].length + match[3].length,
    };
  }
  
  function countIndentColumns(text) {
    let columns = 0;
    for (const character of text) {
      columns += character === "\t" ? 4 - (columns % 4) : 1;
    }
    return columns;
  }
  
  function isTableContentLine(text) {
    if (!isTableRowLine(text)) {
      return false;
    }
    return splitTableCells(text).some((cell) => cell.trim());
  }

  function isTableRowLine(text) {
    if (!text.includes("|") || isTableDelimiterLine(text)) {
      return false;
    }
    return splitTableCells(text).length >= 1;
  }
  
  function isTableDelimiterLine(text) {
    if (!text.includes("|")) {
      return false;
    }
    // GFM delimiter cells need only one dash (":-", "-:", ":-:").
    return /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/.test(text);
  }
  
  function splitTableCells(text) {
    return splitMarkdownTableCells(text, { unescapePipes: true });
  }

  return {
    analyzeMarkdownLines,
    renderMarkdownLine,
  };
}
