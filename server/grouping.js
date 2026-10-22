const crypto = require('crypto');

function makeRuleId() {
  return crypto.randomBytes(6).toString('hex');
}

// Handles both URL-style (https://host/path, ssh://host/path) and
// scp-like (git@host:path) remote URL formats.
function parseRemoteHost(remoteUrl) {
  if (!remoteUrl) return null;

  const scpMatch = remoteUrl.match(/^[^@\/\s]+@([^:\/\s]+):/);
  if (scpMatch) return scpMatch[1];

  try {
    const normalized = remoteUrl.includes('://') ? remoteUrl : `ssh://${remoteUrl}`;
    const parsed = new URL(normalized);
    return parsed.hostname || null;
  } catch (err) {
    return null;
  }
}

function ruleMatches(rule, repo) {
  const target = rule.matchOn === 'path' ? repo.relativePath : (repo.remoteUrl || '');
  try {
    const re = new RegExp(rule.pattern);
    return re.test(target);
  } catch (err) {
    // Invalid regex in a saved rule shouldn't crash a scan.
    return false;
  }
}

function assignGroup(repo, rules) {
  for (const rule of rules) {
    if (ruleMatches(rule, repo)) return rule.groupName;
  }
  const host = parseRemoteHost(repo.remoteUrl);
  return host || 'No remote';
}

module.exports = { parseRemoteHost, assignGroup, ruleMatches, makeRuleId };
