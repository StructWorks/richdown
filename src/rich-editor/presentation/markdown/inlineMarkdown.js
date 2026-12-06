// Inline Markdown preview support.
//
// This module renders small inline constructs used inside richer previews
// (details bodies, table cells, image replacements). It intentionally covers a
// practical subset of Markdown rather than acting as a full parser.
import { WidgetType } from "@codemirror/view";
import { findInlineCodeColor } from "../../../markdown/colorCodes.js";
import { normalizeReferenceLabel } from "../../../markdown/references.js";
import { findTags } from "../../../markdown/obsidian.js";
import { findInlineMath } from "../../../markdown/math.js";
import {
  findWikilinks,
  isImageTarget,
  wikilinkHref,
} from "../../../markdown/wikilinks.js";
import { createColorPreviewElement } from "../codemirror/widgets.js";
import { t } from "../i18n/uiStrings.js";

export function createInlineMarkdownSupport({
  postMessage,
  requestEditorMeasure,
  resolveImageSource: customResolveImageSource,
  getWikilinkStatus = () => undefined,
  // The document's reference index (markdown/references.js) and a way to
  // move to a footnote, for references inside tables, callouts and details.
  getReferenceIndex = () => null,
  revealFootnote = () => {},
  // Draws a formula into an element (math/mathRenderer.js), or null when
  // math is not drawn.
  getMathRenderer = () => null,
}) {
  // Text between the inline constructs, with Obsidian #tags drawn as chips.
  function appendPlainText(parent, text, from, to, tags) {
    let position = from;
    for (const tag of tags) {
      if (tag.from < position || tag.to > to) {
        continue;
      }
      if (tag.from > position) {
        parent.appendChild(document.createTextNode(text.slice(position, tag.from)));
      }
      parent.appendChild(createTagElement(tag.tag));
      position = tag.to;
    }
    if (position < to) {
      parent.appendChild(document.createTextNode(text.slice(position, to)));
    }
  }

  function createTagElement(tag) {
    const chip = document.createElement("span");
    chip.className = "cm-tag";
    chip.dataset.tag = tag;
    chip.textContent = `#${tag}`;
    chip.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      postMessage({ type: "openTag", tag });
    });
    return chip;
  }

  let imageRequestId = 0;
  const pendingImageRequests = new Map();

  function handleResolvedImage(message) {
    const pending = pendingImageRequests.get(message.requestId);
    if (!pending) {
      return false;
    }

    window.clearTimeout(pending.timeout);
    pendingImageRequests.delete(message.requestId);
    if (message.uri) {
      pending.resolve(message.uri);
    } else {
      pending.reject(new Error("Image could not be resolved."));
    }
    return true;
  }

  // Inline math first, so its "_" and "*" are not read as emphasis.
  function appendInlineMarkdown(parent, text, options = {}) {
    const renderer = text.includes("$") ? getMathRenderer() : null;
    const formulas = renderer ? findInlineMath(text) : [];
    if (formulas.length === 0) {
      appendInlineMarkdownText(parent, text, options);
      return;
    }
    let position = 0;
    for (const formula of formulas) {
      appendInlineMarkdownText(parent, text.slice(position, formula.from), options);
      const element = document.createElement("span");
      element.className = "cm-math cm-math-inline";
      renderer.render(element, formula.tex, {
        source: text.slice(formula.from, formula.to),
        onRendered: options.onImageReady,
      });
      parent.appendChild(element);
      position = formula.to;
    }
    appendInlineMarkdownText(parent, text.slice(position), options);
  }

  function appendInlineMarkdownText(parent, text, options = {}) {
    // A small token scanner is enough here because the editor source remains the
    // canonical Markdown. Full document parsing is handled elsewhere by
    // CodeMirror/Lezer.
    // Underscore emphasis cannot open or close inside a word. Keeping those
    // boundaries explicit prevents identifiers such as snake_case and
    // CONFIG__VALUE from losing underscores in table/details previews.
    // A table row cannot contain a newline, so GFM tables spell line breaks
    // as <br>; render it rather than leaving the tag as literal text.
    const pattern =
      /(?<wikilink>!?\[\[[^[\]\n]+?\]\])|==(?<highlight>[^=\s](?:[^=]*?[^=\s])?)==|%%(?<comment>.*?)%%|!\[(?<imageAlt>[^\]]*)\]\(\s*(?:<(?<imageSrcAngle>[^>]+)>|(?<imageSrc>[^)\s]+))(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)|`(?<code>[^`]+)`|(?<lineBreak><[Bb][Rr]\s*\/?>)|\*\*(?<boldStar>[^*]+)\*\*|(?<![\p{L}\p{N}\p{M}_])__(?<boldUnderscore>[^_\s](?:[^_]*?[^_\s])?)__(?![\p{L}\p{N}\p{M}_])|\*(?<italicStar>[^*\s][^*]*?)\*|(?<![\p{L}\p{N}\p{M}_])_(?<italicUnderscore>[^_\s](?:[^_]*?[^_\s])?)_(?![\p{L}\p{N}\p{M}_])|~~(?<strike>[^~]+)~~|\[(?<linkText>[^\]]+)\]\(\s*(?:<(?<linkHrefAngle>[^>]+)>|(?<linkHref>[^)\s]+))(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)|\^\[(?<inlineFootnote>[^\]]+)\]|\[\^(?<footnoteRef>[^\]\s]+)\]|\[(?<refText>[^\]]+)\](?:\[(?<refLabel>[^\]]*)\]|(?![([:]))|(?<bareUrl>https?:\/\/[^\s)]+)/gu;
    const references = getReferenceIndex();
    const tags = text.includes("#") ? findTags(text) : [];
    let lastIndex = 0;
  
    for (const match of text.matchAll(pattern)) {
      const groups = match.groups || {};
      if (match.index > lastIndex) {
        appendPlainText(parent, text, lastIndex, match.index, tags);
      }
  
      const wikilink = groups.wikilink ? findWikilinks(groups.wikilink)[0] : null;
      if (wikilink) {
        if (wikilink.embed && isImageTarget(wikilink.target) && options.renderImages) {
          parent.appendChild(
            createInlineMarkdownImage(wikilink.target, wikilink.alias, options.onImageReady, {
              wikilink: true,
              width: wikilink.width,
            }),
          );
        } else {
          parent.appendChild(createWikilinkElement(wikilink));
        }
      } else if (groups.wikilink) {
        parent.appendChild(document.createTextNode(match[0]));
      } else if (groups.imageAlt !== undefined) {
        const src = groups.imageSrcAngle || groups.imageSrc || "";
        if (options.renderImages) {
          parent.appendChild(
            createInlineMarkdownImage(src, groups.imageAlt, options.onImageReady),
          );
        } else {
          parent.appendChild(document.createTextNode(match[0]));
        }
      } else if (groups.code !== undefined) {
        const color = findInlineCodeColor(groups.code);
        if (color) {
          parent.appendChild(createColorPreviewElement(color));
        }
        const code = document.createElement("code");
        code.textContent = groups.code;
        parent.appendChild(code);
      } else if (groups.lineBreak !== undefined) {
        parent.appendChild(document.createElement("br"));
      } else if (
        groups.boldStar !== undefined ||
        groups.boldUnderscore !== undefined
      ) {
        const strong = document.createElement("strong");
        strong.textContent = groups.boldStar ?? groups.boldUnderscore;
        parent.appendChild(strong);
      } else if (
        groups.italicStar !== undefined ||
        groups.italicUnderscore !== undefined
      ) {
        const emphasis = document.createElement("em");
        emphasis.textContent = groups.italicStar ?? groups.italicUnderscore;
        parent.appendChild(emphasis);
      } else if (groups.strike !== undefined) {
        const strike = document.createElement("s");
        strike.textContent = groups.strike;
        parent.appendChild(strike);
      } else if (groups.highlight !== undefined) {
        const mark = document.createElement("mark");
        mark.className = "cm-highlight";
        mark.textContent = groups.highlight;
        parent.appendChild(mark);
      } else if (groups.comment !== undefined) {
        const comment = document.createElement("span");
        comment.className = "cm-obsidian-comment";
        comment.textContent = match[0];
        parent.appendChild(comment);
      } else if (groups.inlineFootnote !== undefined || groups.footnoteRef !== undefined) {
        parent.appendChild(createFootnoteElement(groups, references) ?? document.createTextNode(match[0]));
      } else if (groups.refText !== undefined) {
        const label = groups.refLabel?.trim() ? groups.refLabel : groups.refText;
        const target = references?.links?.get(normalizeReferenceLabel(label));
        if (target) {
          parent.appendChild(createLinkElement(groups.refText, target.url, target.title));
        } else {
          parent.appendChild(document.createTextNode(match[0]));
        }
      } else if (groups.linkText !== undefined || groups.bareUrl !== undefined) {
        const href =
          groups.bareUrl || groups.linkHrefAngle || groups.linkHref || "";
        const link = document.createElement("a");
        link.href = "#";
        link.textContent = groups.linkText || href;
        link.title = href;
        link.addEventListener("click", (event) => {
          event.preventDefault();
          event.stopPropagation();
          postMessage({ type: "openLink", href });
        });
        parent.appendChild(link);
      }
  
      lastIndex = match.index + match[0].length;
    }
  
    if (lastIndex < text.length) {
      appendPlainText(parent, text, lastIndex, text.length, tags);
    }
  }
  
  function createLinkElement(text, href, title) {
    const link = document.createElement("a");
    link.href = "#";
    link.textContent = text;
    link.title = title || href;
    link.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      postMessage({ type: "openLink", href });
    });
    return link;
  }

  // A footnote reference as a superscript number; null when it has no
  // definition, so it stays as written.
  function createFootnoteElement(groups, references) {
    let number;
    let text;
    let key = null;
    if (groups.inlineFootnote !== undefined) {
      text = groups.inlineFootnote;
      number = references?.inlineFootnotes?.find((note) => note.text === text)?.number;
    } else {
      key = normalizeReferenceLabel(groups.footnoteRef);
      const footnote = references?.footnotes?.get(key);
      if (!footnote) {
        return null;
      }
      text = footnote.text;
      number = references.numbers.get(key);
    }
    const sup = document.createElement("sup");
    sup.className = "cm-footnote-ref";
    sup.textContent = String(number ?? groups.footnoteRef ?? "*");
    sup.title = text;
    if (key) {
      sup.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        revealFootnote(key);
      });
    }
    return sup;
  }

  function createWikilinkElement(wikilink) {
    const link = document.createElement("a");
    link.href = "#";
    link.className = wikilinkClassName(wikilink.target);
    link.textContent = wikilink.label;
    link.title = wikilinkHref(wikilink);
    link.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      postMessage({ type: "openWikilink", href: wikilinkHref(wikilink) });
    });
    return link;
  }

  // An unresolved name gets its own look, like Obsidian's links to notes that
  // do not exist yet. Unknown (no host answered) looks like a plain link.
  function wikilinkClassName(target) {
    return getWikilinkStatus(target) === false
      ? "cm-wikilink cm-wikilink-unresolved"
      : "cm-wikilink";
  }

  function createInlineMarkdownImage(src, alt, onImageReady, imageOptions = {}) {
    const wrapper = document.createElement("span");
    wrapper.className = "cm-inline-markdown-image";
    wrapper.title = src;
  
    const image = document.createElement("img");
    image.alt = alt || src;
    if (imageOptions.width) {
      image.style.width = `${imageOptions.width}px`;
    }
  
    const error = document.createElement("span");
    error.className = "cm-inline-markdown-image-error";
    error.hidden = true;
    error.textContent = alt || src;
  
    resolveImageSource(src, imageOptions)
      .then((uri) => {
        image.src = uri;
        onImageReady?.();
      })
      .catch(() => {
        image.remove();
        error.hidden = false;
        onImageReady?.();
      });
  
    image.addEventListener("load", () => {
      onImageReady?.();
    });
    image.addEventListener("error", () => {
      image.remove();
      error.hidden = false;
      onImageReady?.();
    });
    image.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      postMessage({ type: "openLink", href: src });
    });
  
    wrapper.appendChild(image);
    wrapper.appendChild(error);
    return wrapper;
  }
  
  function findMarkdownImages(text) {
    const images = [];
    const pattern =
      /!\[([^\]]*)\]\(\s*(?:<([^>]+)>|([^)\s]+))(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g;
  
    for (const match of text.matchAll(pattern)) {
      images.push({
        from: match.index,
        to: match.index + match[0].length,
        alt: match[1] || "",
        src: match[2] || match[3] || "",
      });
    }
  
    return images;
  }
  
  function isRangeInsideRanges(from, to, ranges) {
    return ranges.some((range) => from >= range.from && to <= range.to);
  }
  
  // `options.wikilink` marks an Obsidian embed, whose src is a file name for
  // the host to find; `options.width` is its "|300" size.
  class ImagePreviewWidget extends WidgetType {
    constructor(src, alt, from, options = {}) {
      super();
      this.src = src;
      this.alt = alt;
      this.from = from;
      this.wikilink = Boolean(options.wikilink);
      this.width = options.width || null;
    }
  
    eq(other) {
      return (
        other.src === this.src &&
        other.alt === this.alt &&
        other.from === this.from &&
        other.wikilink === this.wikilink &&
        other.width === this.width
      );
    }

    // The real image height isn't known until it loads, so reserve a nominal
    // block. This advisory value reduces (not eliminates) scroll jump; the
    // load handler re-measures once the image arrives.
    get estimatedHeight() {
      return 240;
    }
  
    toDOM(view) {
      const wrapper = document.createElement("span");
      wrapper.className = "cm-image-preview";
      wrapper.title = this.src;
  
      const image = document.createElement("img");
      image.alt = this.alt || this.src;
      if (this.width) {
        image.style.width = `${this.width}px`;
      }
  
      const error = document.createElement("span");
      error.className = "cm-image-preview-error";
      error.hidden = true;
      error.textContent = t("image.notFound", { src: this.src });
  
      resolveImageSource(this.src, { wikilink: this.wikilink })
        .then((uri) => {
          image.src = uri;
          requestEditorMeasure(view);
        })
        .catch(() => {
          image.remove();
          error.hidden = false;
          requestEditorMeasure(view);
        });
  
      image.addEventListener("error", () => {
        image.remove();
        error.hidden = false;
        requestEditorMeasure(view);
      });
      image.addEventListener("load", () => {
        requestEditorMeasure(view);
      });
      image.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        postMessage(
          this.wikilink
            ? { type: "openWikilink", href: this.src }
            : { type: "openLink", href: this.src },
        );
      });
  
      wrapper.addEventListener("mousedown", (event) => {
        event.preventDefault();
      });
      wrapper.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        this.focusSource(view);
      });
  
      wrapper.appendChild(image);
      wrapper.appendChild(error);
      if (this.alt) {
        const caption = document.createElement("span");
        caption.className = "cm-image-preview-caption";
        caption.textContent = this.alt;
        wrapper.appendChild(caption);
      }
      return wrapper;
    }
  
    focusSource(view) {
      if (view.state.readOnly) {
        return;
      }
      view.dispatch({
        selection: { anchor: Math.min(this.from, view.state.doc.length) },
        scrollIntoView: true,
      });
      view.focus();
    }
  
    ignoreEvent() {
      return false;
    }
  }
  
  // Embeds are looked up by name: the host is asked with `wikilink: true`,
  // and a custom resolver (an export's image map, the Orca host) gets them as
  // "[[name]]". A custom resolver sees remote sources too, since a host
  // without network access has to fetch them itself.
  function resolveImageSource(src, { wikilink = false } = {}) {
    if (typeof customResolveImageSource === "function") {
      return customResolveImageSource(wikilink ? `[[${src}]]` : src);
    }

    if (!wikilink && /^(https?:|data:|blob:)/i.test(src)) {
      return Promise.resolve(src);
    }
  
    const requestId = String((imageRequestId += 1));
    postMessage(
      wikilink
        ? { type: "resolveImage", requestId, src, wikilink: true }
        : { type: "resolveImage", requestId, src },
    );
  
    return new Promise((resolve, reject) => {
      const timeout = window.setTimeout(() => {
        pendingImageRequests.delete(requestId);
        reject(new Error("Timed out resolving image."));
      }, 5000);
      pendingImageRequests.set(requestId, {
        resolve,
        reject,
        timeout,
      });
    });
  }

  return {
    appendInlineMarkdown,
    findMarkdownImages,
    wikilinkClassName,
    handleResolvedImage,
    ImagePreviewWidget,
    isRangeInsideRanges,
  };
}
