// Writing a file at a path made from a repository's contents.
//
// The AI review files live under .richdown/reviews/ in the repository, so a
// repository could put a symbolic link there and make the editor write
// elsewhere. These helpers create the folders one at a time and refuse any
// symbolic link (or non-folder) on the way, and check with real paths that
// the result is still inside the root.

const fs = require("fs");
const path = require("path");

function isInside(child, root) {
  const relative = path.relative(root, child);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

async function assertNotLink(filePath) {
  try {
    if ((await fs.promises.lstat(filePath)).isSymbolicLink()) {
      throw new Error(`${filePath} is a symbolic link.`);
    }
  } catch (error) {
    if (error.code !== "ENOENT") {
      throw error;
    }
  }
}

async function readFileInsideRoot(root, filePath) {
  await assertNotLink(filePath);
  return fs.promises.readFile(filePath, "utf8");
}

async function writeFileInsideRoot(root, filePath, text) {
  const folder = path.dirname(filePath);
  if (!isInside(filePath, root) || filePath === root) {
    throw new Error(`${filePath} is outside ${root}.`);
  }
  let current = root;
  for (const segment of path.relative(root, folder).split(path.sep).filter(Boolean)) {
    current = path.join(current, segment);
    let info;
    try {
      info = await fs.promises.lstat(current);
    } catch (error) {
      if (error.code !== "ENOENT") {
        throw error;
      }
      await fs.promises.mkdir(current);
      continue;
    }
    if (info.isSymbolicLink() || !info.isDirectory()) {
      throw new Error(`${current} is not a folder.`);
    }
  }
  await assertNotLink(filePath);
  const [realRoot, realFolder] = await Promise.all([
    fs.promises.realpath(root),
    fs.promises.realpath(folder),
  ]);
  if (!isInside(realFolder, realRoot)) {
    throw new Error(`${filePath} is outside ${root}.`);
  }
  await fs.promises.writeFile(filePath, text, "utf8");
}

module.exports = { readFileInsideRoot, writeFileInsideRoot };
