const path = require('path');
const { simpleGit } = require('simple-git');

function git(absolutePath) {
  return simpleGit({ baseDir: absolutePath });
}

function toPosix(p) {
  return p.split(path.sep).join('/');
}

// ---- superproject / recorded state -----------------------------------------
//
// For a submodule, the source of truth is what the *superproject* has
// stored, not whatever happens to be checked out on disk:
//
//   - the commit is the gitlink entry in the superproject's index (which
//     equals its HEAD tree unless a new pointer has been staged), and
//   - the branch is `submodule.<name>.branch` in .gitmodules (falling back
//     to the remote's default branch, which is what `git submodule update
//     --remote` tracks when no branch is configured).
//
// The local checkout is usually a detached HEAD at (or near) that commit,
// so it's only reported as secondary "is the working copy in sync?" info.

/**
 * Finds the superproject that owns absolutePath (if any) and reads the
 * submodule's recorded commit and branch from it. Returns null when the
 * path is not a submodule of anything (plain repo, or a worktree checkout
 * whose `.git` is also a file).
 */
async function getSuperprojectInfo(absolutePath) {
  const g = git(absolutePath);

  let superprojectPath;
  try {
    superprojectPath = (await g.raw(['rev-parse', '--show-superproject-working-tree'])).trim();
  } catch (err) {
    return null;
  }
  if (!superprojectPath) return null;

  const superGit = git(superprojectPath);
  const submodulePath = toPosix(path.relative(superprojectPath, absolutePath));

  // Recorded commit: index gitlink (160000 <sha> 0\t<path>).
  let recordedCommit = null;
  try {
    const out = await superGit.raw(['ls-files', '-s', '--', submodulePath]);
    const m = out.match(/^160000\s+([0-9a-f]{40})\s/m);
    if (m) recordedCommit = m[1];
  } catch (err) { /* ignore */ }

  // Committed commit: HEAD tree gitlink (160000 commit <sha>\t<path>).
  let committedCommit = null;
  try {
    const out = await superGit.raw(['ls-tree', 'HEAD', '--', submodulePath]);
    const m = out.match(/^160000\s+commit\s+([0-9a-f]{40})\s/m);
    if (m) committedCommit = m[1];
  } catch (err) { /* unborn HEAD etc. */ }

  if (!recordedCommit && !committedCommit) {
    // Superproject knows nothing about this path as a submodule.
    return null;
  }
  if (!recordedCommit) recordedCommit = committedCommit;

  // .gitmodules: map path -> submodule name, then read its branch.
  let submoduleName = null;
  let recordedBranch = null;
  let branchSource = null;
  try {
    const out = await superGit.raw(['config', '-f', '.gitmodules', '--get-regexp', '^submodule\\..*\\.path$']);
    for (const line of out.split('\n')) {
      const m = line.match(/^submodule\.(.+)\.path\s+(.*)$/);
      if (m && m[2] === submodulePath) {
        submoduleName = m[1];
        break;
      }
    }
  } catch (err) { /* no .gitmodules */ }

  if (submoduleName) {
    try {
      const out = (await superGit.raw(['config', '-f', '.gitmodules', `submodule.${submoduleName}.branch`])).trim();
      if (out && out !== '.') {
        recordedBranch = out;
        branchSource = 'gitmodules';
      }
    } catch (err) { /* branch not set */ }
  }

  if (!recordedBranch) {
    const remoteDefault = await getRemoteDefaultBranch(absolutePath);
    if (remoteDefault) {
      recordedBranch = remoteDefault;
      branchSource = 'remote-default';
    }
  }

  let recordedCommitShort = recordedCommit.slice(0, 7);
  try {
    recordedCommitShort = (await g.revparse(['--short', recordedCommit])).trim();
  } catch (err) {
    // Object not present locally (superproject points at something we
    // haven't fetched yet) - the truncated sha is fine.
  }

  return {
    superprojectPath,
    submodulePath,
    submoduleName,
    recordedCommit,
    recordedCommitShort,
    committedCommit,
    recordedIsStaged: Boolean(committedCommit) && committedCommit !== recordedCommit,
    recordedBranch,
    branchSource
  };
}

/**
 * The branch origin/HEAD points at (e.g. "main"), or null if the remote
 * HEAD symref isn't known locally.
 */
async function getRemoteDefaultBranch(absolutePath) {
  const g = git(absolutePath);
  try {
    const remoteName = await pickRemoteName(g);
    if (!remoteName) return null;
    const ref = (await g.raw(['symbolic-ref', '-q', `refs/remotes/${remoteName}/HEAD`])).trim();
    const prefix = `refs/remotes/${remoteName}/`;
    return ref.startsWith(prefix) ? ref.slice(prefix.length) : null;
  } catch (err) {
    return null;
  }
}

async function pickRemoteName(g) {
  const remotes = await g.getRemotes().catch(() => []);
  if (remotes.find(r => r.name === 'origin')) return 'origin';
  return remotes[0] ? remotes[0].name : null;
}

// Config value or null. Raw on purpose: `git remote -v` applies
// url.<base>.insteadOf, which would look like a mismatch.
async function getConfig(g, ...args) {
  try {
    return (await g.raw(['config', ...args])).trim() || null;
  } catch (err) {
    return null;
  }
}

// Same rules git uses for ./ and ../ URLs in .gitmodules: relative to the
// superproject's remote URL, dropping one path segment per ../ .
function resolveSubmoduleUrl(url, base) {
  if (!/^\.\.?\//.test(url)) return url;
  base = base.replace(/\/+$/, '');
  let sep = '/';
  while (true) {
    if (url.startsWith('./')) {
      url = url.slice(2);
    } else if (url.startsWith('../')) {
      url = url.slice(3);
      const slash = base.lastIndexOf('/');
      const cut = slash >= 0 ? slash : base.lastIndexOf(':'); // git@host:repo
      if (cut < 0) return null;
      sep = base[cut];
      base = base.slice(0, cut);
    } else {
      return base + sep + url;
    }
  }
}

/**
 * Compares the submodule's configured remote URL with the one in
 * .gitmodules. They drift when .gitmodules changes without a
 * `git submodule sync`, or after a local `git remote set-url`.
 */
async function getUrlInfo(absolutePath, remoteName, superInfo) {
  const superGit = git(superInfo.superprojectPath);
  const recorded = superInfo.submoduleName &&
    await getConfig(superGit, '-f', '.gitmodules', `submodule.${superInfo.submoduleName}.url`);
  const local = remoteName && await getConfig(git(absolutePath), '--get', `remote.${remoteName}.url`);
  if (!recorded || !local) return { recordedUrl: null, urlMatchesRecorded: true };

  const branch = (await superGit.raw(['branch', '--show-current'])).trim();
  const superRemote = (branch && await getConfig(superGit, '--get', `branch.${branch}.remote`)) || await pickRemoteName(superGit);
  const base = (superRemote && await getConfig(superGit, '--get', `remote.${superRemote}.url`)) || superInfo.superprojectPath;
  const recordedUrl = resolveSubmoduleUrl(recorded, base);

  const trim = u => u.replace(/\/+$/, '');
  return { recordedUrl, urlMatchesRecorded: !recordedUrl || trim(recordedUrl) === trim(local) };
}

async function refExists(g, ref) {
  // for-each-ref rather than show-ref: a missing ref is empty output, not an
  // error. It also matches refs *under* the name, hence the exact compare.
  const out = await g.raw(['for-each-ref', '--format=%(refname)', ref]);
  return out.split('\n').includes(ref);
}

// ---- status ------------------------------------------------------------------

/**
 * Reads remote/branch/commit/dirty status for a repo without changing
 * anything or hitting the network. For submodules, `currentBranch` and
 * `currentCommit` describe what the superproject has recorded; the local
 * checkout is reported under `checkedOut*`.
 */
async function getRepoStatus(absolutePath) {
  const g = git(absolutePath);

  const [remotes, status, branchSummary, superInfo] = await Promise.all([
    g.getRemotes(true).catch(() => []),
    g.status().catch(() => null),
    g.branch().catch(() => null),
    getSuperprojectInfo(absolutePath).catch(() => null)
  ]);

  const origin = remotes.find(r => r.name === 'origin') || remotes[0] || null;
  const remoteUrl = origin ? (origin.refs.fetch || origin.refs.push || null) : null;

  const checkedOutDetached = !branchSummary || branchSummary.detached;
  const checkedOutBranch = checkedOutDetached ? null : (branchSummary ? branchSummary.current : null);

  let checkedOutCommit = null;
  let checkedOutCommitShort = null;
  try {
    checkedOutCommit = (await g.revparse(['HEAD'])).trim();
    checkedOutCommitShort = (await g.revparse(['--short', 'HEAD'])).trim();
  } catch (err) {
    // empty repo with no commits yet
  }

  const base = {
    remoteUrl,
    remoteName: origin ? origin.name : null,
    dirty: status ? !status.isClean() : false,
    ahead: status ? status.ahead : 0,
    behind: status ? status.behind : 0,
    checkedOutBranch,
    checkedOutDetached,
    checkedOutCommit,
    checkedOutCommitShort
  };

  if (superInfo) {
    const urlInfo = await getUrlInfo(absolutePath, base.remoteName, superInfo)
      .catch(() => ({ recordedUrl: null, urlMatchesRecorded: true }));
    return {
      ...base,
      ...urlInfo,
      isSubmodule: true,
      currentBranch: superInfo.recordedBranch,
      branchSource: superInfo.branchSource,
      // A detached checkout is the normal state for a submodule; the
      // recorded pointer is what matters, so never flag it as detached.
      isDetached: false,
      currentCommit: superInfo.recordedCommit,
      currentCommitShort: superInfo.recordedCommitShort,
      committedCommit: superInfo.committedCommit,
      recordedIsStaged: superInfo.recordedIsStaged,
      checkoutMatchesRecorded: checkedOutCommit === superInfo.recordedCommit,
      superprojectPath: superInfo.superprojectPath,
      submodulePath: superInfo.submodulePath,
      submoduleName: superInfo.submoduleName
    };
  }

  return {
    ...base,
    isSubmodule: false,
    currentBranch: checkedOutBranch,
    branchSource: checkedOutDetached ? null : 'checkout',
    isDetached: checkedOutDetached,
    currentCommit: checkedOutCommit,
    currentCommitShort: checkedOutCommitShort,
    committedCommit: null,
    recordedIsStaged: false,
    checkoutMatchesRecorded: true,
    recordedUrl: null,
    urlMatchesRecorded: true,
    superprojectPath: null,
    submodulePath: null,
    submoduleName: null
  };
}

async function fetchRepo(absolutePath) {
  const g = git(absolutePath);
  await g.fetch(['--all', '--prune']);
}

/**
 * Returns local branch names and remote-only branch names (origin/* with
 * the remote prefix stripped and de-duplicated against locals), so the UI
 * can offer a single flat dropdown. `current` is the branch the repo is
 * considered to be on - for submodules that's the recorded branch.
 */
async function listBranches(absolutePath) {
  const g = git(absolutePath);
  const [summary, superInfo] = await Promise.all([
    g.branch(['-a']),
    getSuperprojectInfo(absolutePath).catch(() => null)
  ]);

  const local = [];
  const remoteSet = new Set();

  for (const name of Object.keys(summary.branches)) {
    // A detached checkout shows up as a pseudo-branch named after the
    // short hash ("(HEAD detached at abc1234)"); it isn't a real branch.
    if (summary.detached && summary.branches[name].current) continue;
    if (name.startsWith('remotes/')) {
      const parts = name.split('/'); // remotes/origin/feature/x
      const branchName = parts.slice(2).join('/');
      if (branchName && branchName !== 'HEAD') remoteSet.add(branchName);
    } else {
      local.push(name);
    }
  }

  const remoteOnly = [...remoteSet].filter(b => !local.includes(b));

  return {
    local: local.sort(),
    remoteOnly: remoteOnly.sort(),
    current: superInfo ? superInfo.recordedBranch : (summary.detached ? null : summary.current)
  };
}

// ---- superproject write helpers -----------------------------------------------

/**
 * Stages the submodule's current HEAD as the gitlink in the superproject
 * so the recorded commit follows what was just checked out. Leaves the
 * commit itself to the user.
 */
async function recordSubmoduleCommit(superInfo) {
  const superGit = git(superInfo.superprojectPath);
  await superGit.add(['--', superInfo.submodulePath]);
}

/**
 * Writes submodule.<name>.branch in .gitmodules (and stages it) so the
 * recorded branch changes with the checkout.
 */
async function recordSubmoduleBranch(superInfo, branchName) {
  if (!superInfo.submoduleName) return;
  const superGit = git(superInfo.superprojectPath);
  await superGit.raw(['submodule', 'set-branch', '--branch', branchName, '--', superInfo.submodulePath]);
  await superGit.add(['--', '.gitmodules']);
}

// ---- actions ------------------------------------------------------------------

/**
 * Checks out a branch by name. If there's no local branch yet but a
 * matching origin/<branch> exists, creates a local tracking branch. For a
 * submodule this also records the branch in .gitmodules and stages the
 * new commit pointer in the superproject.
 */
async function checkoutBranch(absolutePath, branchName) {
  const g = git(absolutePath);
  const superInfo = await getSuperprojectInfo(absolutePath).catch(() => null);

  // Resolve the name to a real branch first. A bare `git checkout <name>`
  // falls back to treating it as a *path* (silently discarding changes to
  // it) or a tag when no such branch exists.
  if (await refExists(g, `refs/heads/${branchName}`)) {
    await g.checkout([branchName, '--']);
  } else {
    const preferred = await pickRemoteName(g);
    const others = (await g.getRemotes()).map(r => r.name).filter(n => n !== preferred);
    let remoteName = null;
    for (const name of [preferred, ...others]) {
      if (name && await refExists(g, `refs/remotes/${name}/${branchName}`)) {
        remoteName = name;
        break;
      }
    }
    if (!remoteName) {
      throw new Error(`No branch "${branchName}" locally or on the remote (as of the last fetch).`);
    }
    await g.checkout(['-b', branchName, '--track', `${remoteName}/${branchName}`]);
  }

  if (superInfo) {
    await recordSubmoduleBranch(superInfo, branchName);
    await recordSubmoduleCommit(superInfo);
  }
}

/**
 * Checks out a commit. For a submodule this also stages the new pointer
 * in the superproject.
 */
async function checkoutCommit(absolutePath, commitHash) {
  const g = git(absolutePath);
  const superInfo = await getSuperprojectInfo(absolutePath).catch(() => null);

  await g.checkout(commitHash);

  if (superInfo) {
    await recordSubmoduleCommit(superInfo);
  }
}

/**
 * Moves the repo to the tip of its remote branch (fetch + forced reset).
 * This is destructive to local commits/changes on that branch by design -
 * it's meant for "pin this submodule to latest", not for preserving
 * in-progress work.
 *
 * Which branch counts as "its" branch:
 *   - submodule: the recorded branch (.gitmodules, else the remote's
 *     default branch), regardless of the local checkout being detached.
 *     The new commit is then staged in the superproject.
 *   - plain repo: the checked-out branch.
 */
async function updateToLatest(absolutePath) {
  const g = git(absolutePath);
  const superInfo = await getSuperprojectInfo(absolutePath).catch(() => null);

  const remoteName = await pickRemoteName(g);
  if (!remoteName) {
    throw new Error('No remote configured for this repository.');
  }

  await g.fetch(['--all', '--prune']);

  if (superInfo) {
    let branchName = superInfo.recordedBranch;
    if (!branchName) {
      // Remote HEAD may only be known after the fetch we just did.
      branchName = await getRemoteDefaultBranch(absolutePath);
    }
    if (!branchName) {
      throw new Error('No branch recorded in .gitmodules and the remote has no default branch. Set a branch first.');
    }
    // -f discards local changes, -B (re)creates the local branch at the
    // remote tip - same end state as a hard reset, but works from a
    // detached HEAD too.
    await g.checkout(['-f', '-B', branchName, `${remoteName}/${branchName}`]);
    await recordSubmoduleCommit(superInfo);
    return branchName;
  }

  const branchSummary = await g.branch();
  if (branchSummary.detached || !branchSummary.current) {
    throw new Error('Repository is in a detached HEAD state. Check out a branch first.');
  }
  const branchName = branchSummary.current;
  await g.reset(['--hard', `${remoteName}/${branchName}`]);
  return branchName;
}

module.exports = {
  getRepoStatus,
  getSuperprojectInfo,
  resolveSubmoduleUrl,
  fetchRepo,
  listBranches,
  checkoutBranch,
  checkoutCommit,
  updateToLatest
};
