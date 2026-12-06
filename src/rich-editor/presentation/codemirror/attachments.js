// Pasting or dropping an image saves it as an attachment (#52).
//
// The editor only receives the image: it sends the bytes to the host
// ("saveAttachment"), which saves the file where the settings say and
// answers with the path ("attachmentSaved"). Meanwhile a placeholder shows
// where the link will go; it follows edits made in the meantime. Then the
// editor inserts ![](path) or ![[name]] (the `attachmentLinkFormat` setting),
// or removes the placeholder and shows the host's error.
//
// Hosts that cannot save files do not set `capabilities.saveAttachment`, and
// pasting or dropping images then does what it did before (nothing).
import { StateEffect, StateField } from "@codemirror/state";
import { Decoration, EditorView, WidgetType } from "@codemirror/view";
import { t } from "../i18n/uiStrings.js";

const MAX_BYTES = 20 * 1024 * 1024;
const TIMEOUT_MS = 60_000;

const addPlaceholder = StateEffect.define({
  map: (value, changes) => ({ ...value, pos: changes.mapPos(value.pos, 1) }),
});
const removePlaceholder = StateEffect.define();

const placeholderField = StateField.define({
  create: () => [],
  update(placeholders, transaction) {
    let next = transaction.docChanged
      ? placeholders.map((item) => ({ ...item, pos: transaction.changes.mapPos(item.pos, 1) }))
      : placeholders;
    for (const effect of transaction.effects) {
      if (effect.is(addPlaceholder)) {
        next = [...next, effect.value];
      } else if (effect.is(removePlaceholder)) {
        next = next.filter((item) => item.id !== effect.value);
      }
    }
    return next;
  },
  provide: (field) =>
    EditorView.decorations.from(field, (placeholders) =>
      Decoration.set(
        placeholders.map((item) =>
          Decoration.widget({ side: 1, widget: new PlaceholderWidget(item.name) }).range(item.pos),
        ),
        true,
      ),
    ),
});

class PlaceholderWidget extends WidgetType {
  constructor(name) {
    super();
    this.name = name;
  }

  eq(other) {
    return other.name === this.name;
  }

  toDOM() {
    const element = document.createElement("span");
    element.className = "cm-attachment-placeholder";
    element.textContent = this.name
      ? t("attachment.saving", { name: this.name })
      : t("attachment.savingUnnamed");
    return element;
  }
}

export function createAttachmentSupport({
  postMessage,
  canSave,
  getLinkFormat,
  showError = showErrorToast,
}) {
  let sequence = 0;
  const pending = new Map();

  function imageFiles(list) {
    return [...(list ?? [])].filter((file) => /^image\//i.test(file?.type ?? ""));
  }

  async function save(view, files, pos, source) {
    for (const [index, file] of files.entries()) {
      const id = `attachment-${(sequence += 1)}`;
      const name = source === "drop" && file.name ? file.name : `pasted ${index + 1}`;
      if (file.size > MAX_BYTES) {
        const size = MAX_BYTES / 1024 / 1024;
        showError(
          file.name
            ? t("attachment.tooLarge", { name: file.name, size })
            : t("attachment.tooLargeUnnamed", { size }),
        );
        continue;
      }
      view.dispatch({ effects: addPlaceholder.of({ id, pos, name: file.name || "" }) });
      let data;
      try {
        data = await readAsBase64(file);
      } catch (error) {
        finish(view, id, null, t("attachment.readFailed"));
        continue;
      }
      const timeout = setTimeout(() => finish(view, id, null, t("attachment.timedOut")), TIMEOUT_MS);
      pending.set(id, { view, timeout, separator: index > 0 ? "\n" : "" });
      postMessage({
        type: "saveAttachment",
        requestId: id,
        name,
        mimeType: file.type,
        data,
        source,
      });
    }
  }

  function finish(view, id, message, error) {
    const entry = pending.get(id);
    if (entry) {
      clearTimeout(entry.timeout);
      pending.delete(id);
    }
    const placeholder = view.state.field(placeholderField, false)?.find((item) => item.id === id);
    if (!placeholder) {
      return;
    }
    if (error || !message?.path) {
      view.dispatch({ effects: removePlaceholder.of(id) });
      showError(error || message?.error || t("attachment.saveFailed"));
      return;
    }
    const link =
      getLinkFormat() === "wikilink" && message.name
        ? `![[${message.name}]]`
        : `![](${message.path})`;
    const insert = `${entry?.separator ?? ""}${link}`;
    view.dispatch({
      changes: { from: placeholder.pos, insert },
      selection: { anchor: placeholder.pos + insert.length },
      effects: removePlaceholder.of(id),
      userEvent: "input.paste",
    });
  }

  function handleSaved(message) {
    const entry = pending.get(message?.requestId);
    if (!entry) {
      return false;
    }
    finish(entry.view, message.requestId, message, message.error);
    return true;
  }

  const handlers = EditorView.domEventHandlers({
    paste(event, view) {
      if (!canSave() || view.state.readOnly) {
        return false;
      }
      const files = imageFiles(event.clipboardData?.files);
      if (files.length === 0) {
        return false;
      }
      event.preventDefault();
      void save(view, files, view.state.selection.main.head, "paste");
      return true;
    },
    drop(event, view) {
      if (!canSave() || view.state.readOnly) {
        return false;
      }
      const files = imageFiles(event.dataTransfer?.files);
      if (files.length === 0) {
        return false;
      }
      event.preventDefault();
      const pos =
        view.posAtCoords({ x: event.clientX, y: event.clientY }) ?? view.state.selection.main.head;
      void save(view, files, pos, "drop");
      return true;
    },
  });

  return { extension: [placeholderField, handlers], handleSaved };
}

function readAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result ?? "");
      resolve(result.slice(result.indexOf(",") + 1));
    };
    reader.onerror = () => reject(reader.error ?? new Error("read failed"));
    reader.readAsDataURL(file);
  });
}

function showErrorToast(text) {
  const toast = document.createElement("div");
  toast.className = "cm-attachment-error";
  toast.setAttribute("role", "alert");
  toast.textContent = text;
  document.body.appendChild(toast);
  setTimeout(() => toast.remove(), 5000);
}
