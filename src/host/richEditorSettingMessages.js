// Rich editor settings added after the first ones, saved by the message the
// editor's settings menu sends (see
// src/rich-editor/presentation/settings/settingsMenu.js): for each message, the
// editor's key, the `richdown.*` setting, its default and the values it
// accepts. extension.js reads the same keys for the editor's settings.
//
// Most are saved to the user's settings. A setting with its own `save` is
// saved by it instead: the annotations switch goes through the annotations
// controller (src/host/annotationsController.js), which saves it where it is
// set now (the workspace's settings when they have it), like the title bar
// button and the commands, so a workspace value does not keep overriding the
// switch in the menu.

function isBoolean(value) {
  return typeof value === "boolean";
}

function createRichEditorSettingMessages({ setAnnotationsEnabled }) {
  return {
    setMathPreview: { editorKey: "mathPreview", configKey: "mathPreview", defaultValue: true, accepts: isBoolean },
    setShowWhitespace: {
      editorKey: "showWhitespace",
      configKey: "showWhitespace",
      defaultValue: false,
      accepts: isBoolean,
    },
    setAiReviewMarks: {
      editorKey: "aiReviewMarks",
      configKey: "aiReview.enabled",
      defaultValue: true,
      accepts: isBoolean,
    },
    setAnnotationsVisible: {
      editorKey: "annotationsVisible",
      configKey: "annotations.enabled",
      defaultValue: true,
      accepts: isBoolean,
      save: (value) => setAnnotationsEnabled(value),
    },
    setAttachmentLinkFormat: {
      editorKey: "attachmentLinkFormat",
      configKey: "attachments.linkFormat",
      defaultValue: "markdown",
      accepts: (value) => value === "markdown" || value === "wikilink",
    },
  };
}

// Saves the setting a message from the editor names. False when the message
// is not one of these settings (or its value is not accepted), so the caller
// can go on with its other messages.
async function saveRichEditorSettingMessage(vscode, messages, event) {
  const setting = Object.prototype.hasOwnProperty.call(messages, event?.type)
    ? messages[event.type]
    : undefined;
  if (!setting) {
    return false;
  }
  if (!setting.accepts(event.value)) {
    return true;
  }
  if (setting.save) {
    await setting.save(event.value);
  } else {
    await vscode.workspace
      .getConfiguration("richdown")
      .update(setting.configKey, event.value, vscode.ConfigurationTarget.Global);
  }
  return true;
}

module.exports = {
  createRichEditorSettingMessages,
  saveRichEditorSettingMessage,
};
