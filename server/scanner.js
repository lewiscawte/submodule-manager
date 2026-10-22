const fs = require('fs');
const path = require('path');

// Directories we never descend into while scanning.
const SKIP_DIRS = new Set(['node_modules', '.git', '.hg', '.svn', '.cache', 'dist', 'build']);

function hasGitEntry(dirPath) {
  return fs.existsSync(path.join(dirPath, '.git'));
}

// Submodules get a `.git` *file* (a pointer to the superproject's
// .git/modules/<name> dir). Regular repos and the top-level repo get a
// `.git` *directory*. That's the cheapest reliable way to tell them apart
// without shelling out to git for every single directory.
function looksLikeSubmodule(dirPath) {
  try {
    const stat = fs.lstatSync(path.join(dirPath, '.git'));
    return stat.isFile();
  } catch (err) {
    return false;
  }
}

/**
 * Recursively finds every git repo (top-level or submodule, at any depth)
 * under rootPath, including nested submodules-of-submodules.
 */
function findRepos(rootPath) {
  const results = [];

  if (hasGitEntry(rootPath)) {
    results.push({
      absolutePath: rootPath,
      relativePath: '.',
      isSubmodule: looksLikeSubmodule(rootPath)
    });
  }

  function walk(currentPath) {
    let entries;
    try {
      entries = fs.readdirSync(currentPath, { withFileTypes: true });
    } catch (err) {
      return; // permission errors etc. - skip silently
    }

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (SKIP_DIRS.has(entry.name)) continue;

      const fullPath = path.join(currentPath, entry.name);

      if (hasGitEntry(fullPath)) {
        results.push({
          absolutePath: fullPath,
          relativePath: path.relative(rootPath, fullPath),
          isSubmodule: looksLikeSubmodule(fullPath)
        });
      }

      // Keep descending even into repos we just found, so nested
      // submodules (submodules-of-submodules) are also discovered.
      walk(fullPath);
    }
  }

  walk(rootPath);
  return results;
}

module.exports = { findRepos };
