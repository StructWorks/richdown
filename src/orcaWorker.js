// Orca plugin worker entrypoint (bundled to orcaWorker.mjs in the Orca plugin;
// see scripts/build-orca-plugin.mjs).
//
// Orca runs this in Node when the Richdown editor frame first asks it for
// something. The frame has no file system, so the worker finds the file the
// frame has open and reads the images the document shows. See
// orca-worker/richdownWorker.js for the requests it answers.
import { createRichdownWorker } from "./orca-worker/richdownWorker.js";

export default function activate(orca) {
  const worker = createRichdownWorker({ host: orca.host });
  orca.panels.handle("richdown.locateDocument", (input) => worker.locate(input));
  orca.panels.handle("richdown.readImage", (input) => worker.readImage(input));
  orca.panels.handle("richdown.listTags", (input) => worker.listTags(input));
  orca.panels.handle("richdown.saveAttachment", (input) => worker.saveAttachment(input));
  orca.panels.handle("richdown.readEmbed", (input) => worker.readEmbed(input));
  orca.panels.handle("richdown.openNote", (input) => worker.openNote(input));
  orca.panels.handle("richdown.aiReview", (input) => worker.aiReview(input));
  orca.panels.handle("richdown.markReviewed", (input) => worker.markReviewed(input));
}
