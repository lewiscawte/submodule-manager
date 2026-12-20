const express = require('express');
const fs = require('fs');
const path = require('path');

const { loadConfig, saveConfig } = require('../config');
const { findRepos } = require('../scanner');
const { MATCH_ON, assignGroup, makeRuleId } = require('../grouping');
const gitOps = require('../gitOps');

const router = express.Router();

// ---- helpers ----------------------------------------------------------

function repoIdFor(relativePath) {
  return Buffer.from(relativePath, 'utf-8').toString('base64url');
}

function resolveRepoOrThrow(rootPath, repoId) {
  let relativePath;
  try {
    relativePath = Buffer.from(repoId, 'base64url').toString('utf-8');
  } catch (err) {
    throw Object.assign(new Error('Invalid repo id'), { status: 400 });
  }

  const absolutePath = path.resolve(rootPath, relativePath);
  const normalizedRoot = path.resolve(rootPath);

  // Guard against a crafted id escaping the configured root.
  if (absolutePath !== normalizedRoot && !absolutePath.startsWith(normalizedRoot + path.sep)) {
    throw Object.assign(new Error('Repo id resolves outside the configured root'), { status: 400 });
  }
  if (!fs.existsSync(absolutePath)) {
    throw Object.assign(new Error('Repo no longer exists at that path'), { status: 404 });
  }

  return { absolutePath, relativePath };
}

function requireRootPath(config) {
  if (!config.rootPath) {
    throw Object.assign(new Error('No root path configured yet. Set one first.'), { status: 400 });
  }
  if (!fs.existsSync(config.rootPath)) {
    throw Object.assign(new Error(`Configured root path does not exist: ${config.rootPath}`), { status: 400 });
  }
}

function asyncRoute(handler) {
  return (req, res) => {
    Promise.resolve(handler(req, res)).catch(err => {
      const status = err.status || 500;
      res.status(status).json({ error: err.message || 'Unexpected error' });
    });
  };
}

// ---- config -------------------------------------------------------------

router.get('/config', asyncRoute(async (req, res) => {
  res.json(loadConfig());
}));

router.post('/config', asyncRoute(async (req, res) => {
  const { rootPath } = req.body;
  if (typeof rootPath !== 'string' || !rootPath.trim()) {
    const err = new Error('rootPath is required');
    err.status = 400;
    throw err;
  }
  const resolved = path.resolve(rootPath.trim());
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
    const err = new Error(`Path does not exist or is not a directory: ${resolved}`);
    err.status = 400;
    throw err;
  }
  const config = loadConfig();
  config.rootPath = resolved;
  saveConfig(config);
  res.json(config);
}));

// ---- rules --------------------------------------------------------------

router.get('/rules', asyncRoute(async (req, res) => {
  res.json(loadConfig().rules);
}));

router.post('/rules', asyncRoute(async (req, res) => {
  const { matchOn, pattern, groupName } = req.body;
  if (!MATCH_ON.includes(matchOn) || !pattern || !groupName) {
    const err = new Error('matchOn ("remote", "path" or "branch"), pattern, and groupName are required');
    err.status = 400;
    throw err;
  }
  try { new RegExp(pattern); } catch (err) {
    const e = new Error(`Invalid regular expression: ${err.message}`);
    e.status = 400;
    throw e;
  }
  const config = loadConfig();
  const rule = { id: makeRuleId(), matchOn, pattern, groupName };
  config.rules.push(rule);
  saveConfig(config);
  res.json(rule);
}));

router.put('/rules/:id', asyncRoute(async (req, res) => {
  const { matchOn, pattern, groupName } = req.body;
  const config = loadConfig();
  const rule = config.rules.find(r => r.id === req.params.id);
  if (!rule) {
    const err = new Error('Rule not found');
    err.status = 404;
    throw err;
  }
  if (pattern) {
    try { new RegExp(pattern); } catch (err) {
      const e = new Error(`Invalid regular expression: ${err.message}`);
      e.status = 400;
      throw e;
    }
  }
  if (matchOn && !MATCH_ON.includes(matchOn)) {
    const err = new Error('matchOn must be "remote", "path" or "branch"');
    err.status = 400;
    throw err;
  }
  if (matchOn) rule.matchOn = matchOn;
  if (pattern) rule.pattern = pattern;
  if (groupName) rule.groupName = groupName;
  saveConfig(config);
  res.json(rule);
}));

router.delete('/rules/:id', asyncRoute(async (req, res) => {
  const config = loadConfig();
  config.rules = config.rules.filter(r => r.id !== req.params.id);
  saveConfig(config);
  res.json({ ok: true });
}));

// Replace the whole ordered list at once - used by the UI's up/down reorder
// controls, since rule priority is just array order.
router.put('/rules', asyncRoute(async (req, res) => {
  const { rules } = req.body;
  if (!Array.isArray(rules)) {
    const err = new Error('rules must be an array');
    err.status = 400;
    throw err;
  }
  const config = loadConfig();
  config.rules = rules;
  saveConfig(config);
  res.json(config.rules);
}));

// ---- repos ----------------------------------------------------------------

router.get('/repos', asyncRoute(async (req, res) => {
  const config = loadConfig();
  requireRootPath(config);

  const found = findRepos(config.rootPath);

  const repos = await Promise.all(found.map(async repo => {
    let statusInfo;
    let error = null;
    try {
      statusInfo = await gitOps.getRepoStatus(repo.absolutePath);
    } catch (err) {
      statusInfo = {};
      error = err.message;
    }
    const merged = { ...repo, ...statusInfo };
    return {
      id: repoIdFor(repo.relativePath),
      relativePath: repo.relativePath,
      absolutePath: repo.absolutePath,
      isSubmodule: repo.isSubmodule,
      group: assignGroup(merged, config.rules),
      error,
      ...statusInfo
    };
  }));

  repos.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
  res.json(repos);
}));

router.post('/repos/:id/fetch', asyncRoute(async (req, res) => {
  const config = loadConfig();
  requireRootPath(config);
  const { absolutePath } = resolveRepoOrThrow(config.rootPath, req.params.id);
  await gitOps.fetchRepo(absolutePath);
  const statusInfo = await gitOps.getRepoStatus(absolutePath);
  res.json(statusInfo);
}));

router.get('/repos/:id/branches', asyncRoute(async (req, res) => {
  const config = loadConfig();
  requireRootPath(config);
  const { absolutePath } = resolveRepoOrThrow(config.rootPath, req.params.id);
  const branches = await gitOps.listBranches(absolutePath);
  res.json(branches);
}));

router.post('/repos/:id/checkout-branch', asyncRoute(async (req, res) => {
  const config = loadConfig();
  requireRootPath(config);
  const { absolutePath } = resolveRepoOrThrow(config.rootPath, req.params.id);
  const { branch } = req.body;
  if (!branch) {
    const err = new Error('branch is required');
    err.status = 400;
    throw err;
  }
  await gitOps.checkoutBranch(absolutePath, branch);
  const statusInfo = await gitOps.getRepoStatus(absolutePath);
  res.json(statusInfo);
}));

router.post('/repos/:id/checkout-commit', asyncRoute(async (req, res) => {
  const config = loadConfig();
  requireRootPath(config);
  const { absolutePath } = resolveRepoOrThrow(config.rootPath, req.params.id);
  const { commit } = req.body;
  if (!commit || !/^[0-9a-fA-F]{4,40}$/.test(commit.trim())) {
    const err = new Error('A valid commit hash (4-40 hex chars) is required');
    err.status = 400;
    throw err;
  }
  await gitOps.checkoutCommit(absolutePath, commit.trim());
  const statusInfo = await gitOps.getRepoStatus(absolutePath);
  res.json(statusInfo);
}));

router.post('/repos/:id/update-latest', asyncRoute(async (req, res) => {
  const config = loadConfig();
  requireRootPath(config);
  const { absolutePath } = resolveRepoOrThrow(config.rootPath, req.params.id);
  await gitOps.updateToLatest(absolutePath);
  const statusInfo = await gitOps.getRepoStatus(absolutePath);
  res.json(statusInfo);
}));

module.exports = router;
