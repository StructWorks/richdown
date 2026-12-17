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

// Checks that `target` is a folder (or, with `file`, a plain file) under
// `root` reached without any symbolic link on the way, and that its real path
// is still inside the root's. Rejects otherwise, and when it is missing.
async function assertReachableInsideRoot(root, target, { file = false } = {}) {
  if (!isInside(target, root) || target === root) {
    throw new Error(`${target} is outside ${root}.`);
  }
  let current = root;
  const segments = path.relative(root, target).split(path.sep).filter(Boolean);
  for (const [index, segment] of segments.entries()) {
    current = path.join(current, segment);
    const info = await fs.promises.lstat(current);
    const last = index === segments.length - 1;
    if (info.isSymbolicLink()) {
      throw new Error(`${current} is a symbolic link.`);
    }
    if ((last && file) ? !info.isFile() : !info.isDirectory()) {
      throw new Error(`${current} is not a ${(last && file) ? "file" : "folder"}.`);
    }
  }
  const [realRoot, realTarget] = await Promise.all([
    fs.promises.realpath(root),
    fs.promises.realpath(target),
  ]);
  if (!isInside(realTarget, realRoot)) {
    throw new Error(`${target} is outside ${root}.`);
  }
}

// The names of the plain files (not links, not folders) in `folder`, which
// must be inside `root` with no symbolic link on the way.
async function listFilesInsideRoot(root, folder) {
  await assertReachableInsideRoot(root, folder);
  const entries = await fs.promises.readdir(folder, { withFileTypes: true });
  return entries.filter((entry) => entry.isFile()).map((entry) => entry.name);
}

// Reads a plain file inside `root`, refusing a symbolic link anywhere on the
// way to it (readFileInsideRoot checks only the file itself).
async function readFileStrictlyInsideRoot(root, filePath) {
  await assertReachableInsideRoot(root, filePath, { file: true });
  return fs.promises.readFile(filePath, "utf8");
}

module.exports = {
  listFilesInsideRoot,
  readFileInsideRoot,
  readFileStrictlyInsideRoot,
  writeFileInsideRoot,
};
