const fs = require('fs');
const path = require('path');

// Persisted config (root path + grouping rules) lives in DATA_DIR so it
// survives restarts. Override with the DASHBOARD_DATA_DIR env var if you
// want to keep it somewhere else (e.g. outside the project folder).
const DATA_DIR = process.env.DASHBOARD_DATA_DIR || path.join(__dirname, '..', 'data');
const CONFIG_PATH = path.join(DATA_DIR, 'config.json');

const DEFAULT_CONFIG = {
  rootPath: '',
  // Rules are evaluated in array order; the first match wins.
  // { id, matchOn: 'remote' | 'path' | 'branch', pattern: <regex string>, groupName }
  rules: []
};

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function loadConfig() {
  ensureDataDir();
  if (!fs.existsSync(CONFIG_PATH)) {
    saveConfig(DEFAULT_CONFIG);
    return { ...DEFAULT_CONFIG };
  }
  try {
    const raw = fs.readFileSync(CONFIG_PATH, 'utf-8');
    const parsed = JSON.parse(raw);
    return {
      ...DEFAULT_CONFIG,
      ...parsed,
      rules: Array.isArray(parsed.rules) ? parsed.rules : []
    };
  } catch (err) {
    console.error('Failed to read config.json, falling back to defaults:', err.message);
    return { ...DEFAULT_CONFIG };
  }
}

function saveConfig(config) {
  ensureDataDir();
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2), 'utf-8');
}

module.exports = { loadConfig, saveConfig, CONFIG_PATH, DATA_DIR };
