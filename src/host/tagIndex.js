// The Obsidian tags used across a workspace, for "#" completion.
//
// Each Markdown file is read once and again only when its modification time
// changes, so asking again after the first time costs a stat per file. The
// file list and the file reads come from the host (VS Code's workspace, the
// Orca worker's folder walk).

const { documentTags } = require("./obsidianTags");

const STAT_BATCH = 64;

function createTagIndex({ listMarkdownFiles, readText, statMtime, maxFiles = 4000 }) {
  const cache = new Map();

  async function readTags(file) {
    let mtime;
    try {
      mtime = await statMtime(file);
    } catch (error) {
      cache.delete(file);
      return [];
    }
    const cached = cache.get(file);
    if (cached && cached.mtime === mtime) {
      return cached.tags;
    }
    try {
      const tags = documentTags(await readText(file));
      cache.set(file, { mtime, tags });
      return tags;
    } catch (error) {
      return [];
    }
  }

  // [{ label, detail }], the most used tags first.
  async function collect() {
    const files = (await listMarkdownFiles()).slice(0, maxFiles);
    const counts = new Map();
    for (let start = 0; start < files.length; start += STAT_BATCH) {
      const batch = await Promise.all(files.slice(start, start + STAT_BATCH).map(readTags));
      for (const tags of batch) {
        for (const tag of tags) {
          counts.set(tag, (counts.get(tag) || 0) + 1);
        }
      }
    }
    return [...counts]
      .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
      .map(([label, count]) => ({ label, detail: count === 1 ? "1 file" : `${count} files` }));
  }

  return { collect };
}

// A search for a tag in VS Code's Search view: the tag and its nested tags
// (#parent matches #parent/child), not longer names (#parentage).
function tagSearchQuery(tag) {
  const escaped = String(tag).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return `(^|\\s)#${escaped}($|[^\\p{L}\\p{N}_-])`;
}

module.exports = {
  createTagIndex,
  tagSearchQuery,
};
