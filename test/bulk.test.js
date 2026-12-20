const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { assignGroup } = require('../server/grouping');
const { checkoutBranch, getRepoStatus, resolveSubmoduleUrl } = require('../server/gitOps');

test('branch rules match the current branch, never a detached repo', () => {
  const rules = [{ matchOn: 'branch', pattern: '^release/|.*-rc$', groupName: 'Releases' }];
  assert.equal(assignGroup({ currentBranch: 'release/1' }, rules), 'Releases');
  assert.equal(assignGroup({ currentBranch: 'main' }, rules), 'No remote');
  assert.equal(assignGroup({ currentBranch: null }, [{ ...rules[0], pattern: '.*' }]), 'No remote');
});

test('checkoutBranch only accepts real branches', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dash-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const up = path.join(dir, 'up');
  const repo = path.join(dir, 'repo');
  const git = (cwd, ...a) => execFileSync('git',
    ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();

  fs.mkdirSync(up);
  git(up, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(up, 'docs'), 'original');
  git(up, 'add', '.');
  git(up, 'commit', '-qm', 'one');
  git(up, 'branch', 'feature/x');
  git(up, 'tag', 'v1');
  git(dir, 'clone', '-q', up, repo);

  // "docs" is a file, not a branch: must fail without reverting the edit.
  fs.writeFileSync(path.join(repo, 'docs'), 'edited');
  await assert.rejects(checkoutBranch(repo, 'docs'), /No branch/);
  assert.equal(fs.readFileSync(path.join(repo, 'docs'), 'utf8'), 'edited');

  for (const bad of ['v1', 'feature', '--force']) await assert.rejects(checkoutBranch(repo, bad), /No branch/);

  await checkoutBranch(repo, 'feature/x'); // remote only
  assert.equal(git(repo, 'rev-parse', '--abbrev-ref', '@{u}'), 'origin/feature/x');
  await checkoutBranch(repo, 'main'); // local
  assert.equal(git(repo, 'branch', '--show-current'), 'main');
});

test('relative .gitmodules URLs resolve like git does', () => {
  const r = resolveSubmoduleUrl;
  assert.equal(r('https://h/x.git', 'https://h/a/b'), 'https://h/x.git');
  assert.equal(r('../x.git', 'https://h/a/b.git/'), 'https://h/a/x.git');
  assert.equal(r('../../c/x', 'git@h:a/b'), 'git@h:c/x');
  assert.equal(r('../x', 'git@h:b'), 'git@h:x');
  assert.equal(r('./x', '/srv/b'), '/srv/b/x');
});

test('submodule URL mismatch is reported, and cleared by submodule sync', async t => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dash-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const git = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t',
    '-c', 'protocol.file.allow=always', ...a], { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
  for (const r of ['sub', 'super']) {
    git(dir, 'init', '-q', '-b', 'main', r);
    git(path.join(dir, r), 'commit', '-q', '--allow-empty', '-m', 'one');
  }
  const top = path.join(dir, 'clone');
  const sub = path.join(top, 'lib');
  git(dir, 'clone', '-q', path.join(dir, 'super'), top);
  git(top, 'submodule', '--quiet', 'add', '../sub', 'lib');
  assert.equal((await getRepoStatus(sub)).urlMatchesRecorded, true);

  git(top, 'config', '-f', '.gitmodules', 'submodule.lib.url', '../moved');
  const s = await getRepoStatus(sub);
  assert.equal(s.urlMatchesRecorded, false);
  assert.equal(s.recordedUrl, path.join(dir, 'moved'));
  assert.equal(s.remoteUrl, path.join(dir, 'sub'));

  git(top, 'submodule', '--quiet', 'sync');
  assert.equal((await getRepoStatus(sub)).urlMatchesRecorded, true);
});
