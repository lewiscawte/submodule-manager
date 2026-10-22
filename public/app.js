(() => {
  const state = {
    rootPath: '',
    rules: [],
    repos: [],
    collapsedGroups: new Set(JSON.parse(localStorage.getItem('collapsedGroups') || '[]'))
  };

  const el = {
    rootPathInput: document.getElementById('rootPathInput'),
    saveRootBtn: document.getElementById('saveRootBtn'),
    refreshBtn: document.getElementById('refreshBtn'),
    rulesBtn: document.getElementById('rulesBtn'),
    banner: document.getElementById('banner'),
    emptyState: document.getElementById('emptyState'),
    groups: document.getElementById('groups'),
    rulesDrawer: document.getElementById('rulesDrawer'),
    rulesBackdrop: document.getElementById('rulesBackdrop'),
    closeRulesBtn: document.getElementById('closeRulesBtn'),
    rulesBody: document.getElementById('rulesBody'),
    addRuleForm: document.getElementById('addRuleForm'),
    newRuleMatchOn: document.getElementById('newRuleMatchOn'),
    newRulePattern: document.getElementById('newRulePattern'),
    newRuleGroup: document.getElementById('newRuleGroup')
  };

  // ---- helpers ------------------------------------------------------

  async function api(path, options) {
    const res = await fetch(`/api${path}`, {
      headers: { 'Content-Type': 'application/json' },
      ...options
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return data;
  }

  function showBanner(type, message) {
    el.banner.textContent = message;
    el.banner.className = `banner ${type}`;
    el.banner.classList.remove('hidden');
    if (type !== 'error') {
      clearTimeout(showBanner._t);
      showBanner._t = setTimeout(() => el.banner.classList.add('hidden'), 3500);
    }
  }

  function escapeHtml(str) {
    return (str ?? '').replace(/[&<>"']/g, c => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }

  // ---- config / root path --------------------------------------------

  async function loadConfig() {
    const config = await api('/config');
    state.rootPath = config.rootPath || '';
    state.rules = config.rules || [];
    el.rootPathInput.value = state.rootPath;
    renderRules();
    if (state.rootPath) {
      await loadRepos();
    } else {
      el.emptyState.classList.remove('hidden');
    }
  }

  el.saveRootBtn.addEventListener('click', async () => {
    const value = el.rootPathInput.value.trim();
    if (!value) return;
    try {
      await api('/config', { method: 'POST', body: JSON.stringify({ rootPath: value }) });
      showBanner('success', 'Root folder set.');
      await loadRepos();
    } catch (err) {
      showBanner('error', err.message);
    }
  });

  el.refreshBtn.addEventListener('click', () => loadRepos());

  // ---- repos ----------------------------------------------------------

  async function loadRepos() {
    if (!state.rootPath) return;
    try {
      state.repos = await api('/repos');
      el.emptyState.classList.add('hidden');
      renderGroups();
    } catch (err) {
      showBanner('error', err.message);
    }
  }

  function groupRepos() {
    const groups = new Map();
    for (const repo of state.repos) {
      if (!groups.has(repo.group)) groups.set(repo.group, []);
      groups.get(repo.group).push(repo);
    }
    return [...groups.entries()].sort((a, b) => {
      if (a[0] === 'No remote') return 1;
      if (b[0] === 'No remote') return -1;
      return a[0].localeCompare(b[0]);
    });
  }

  function stateDotClass(repo) {
    if (repo.error) return 'state-error';
    if (repo.isSubmodule && repo.checkoutMatchesRecorded === false) return 'state-mismatch';
    if (repo.isDetached) return 'state-detached';
    if (repo.dirty) return 'state-dirty';
    return 'state-clean';
  }

  function stateTitle(repo) {
    if (repo.error) return `Error: ${repo.error}`;
    if (repo.isSubmodule && repo.checkoutMatchesRecorded === false) {
      return `Working copy is at ${repo.checkedOutCommitShort || '?'}, not the commit recorded in the superproject`;
    }
    if (repo.isDetached) return 'Detached HEAD';
    if (repo.dirty) return 'Uncommitted changes';
    return 'Clean';
  }

  // Label for the branch dropdown's current entry. Submodules show the
  // branch the superproject records (from .gitmodules, or the remote's
  // default branch when none is set) rather than the local checkout.
  function branchLabel(repo) {
    if (repo.isSubmodule) {
      if (!repo.currentBranch) return '(no branch recorded)';
      return repo.branchSource === 'remote-default' ? `${repo.currentBranch} (remote default)` : repo.currentBranch;
    }
    if (repo.isDetached) return '(detached)';
    return repo.currentBranch || '(unknown)';
  }

  function branchTitle(repo) {
    if (!repo.isSubmodule) return 'Checked-out branch';
    if (repo.branchSource === 'gitmodules') return 'Branch recorded in .gitmodules (submodule.<name>.branch)';
    if (repo.branchSource === 'remote-default') return 'No branch in .gitmodules - showing the remote\'s default branch, which is what "Update to latest" will track';
    return 'No branch recorded in .gitmodules and no remote default branch known';
  }

  function renderGroups() {
    el.groups.innerHTML = '';
    const groups = groupRepos();

    if (groups.length === 0) {
      el.emptyState.classList.remove('hidden');
      el.emptyState.querySelector('p').textContent = 'No git repositories found under this root.';
      return;
    }

    for (const [groupName, repos] of groups) {
      const collapsed = state.collapsedGroups.has(groupName);
      const groupEl = document.createElement('div');
      groupEl.className = `group${collapsed ? ' collapsed' : ''}`;

      const header = document.createElement('div');
      header.className = 'group-header';
      header.innerHTML = `
        <span class="group-chevron">&#9660;</span>
        <span class="group-title">${escapeHtml(groupName)}</span>
        <span class="group-count">${repos.length}</span>
      `;
      header.addEventListener('click', () => {
        groupEl.classList.toggle('collapsed');
        if (groupEl.classList.contains('collapsed')) state.collapsedGroups.add(groupName);
        else state.collapsedGroups.delete(groupName);
        localStorage.setItem('collapsedGroups', JSON.stringify([...state.collapsedGroups]));
      });

      const body = document.createElement('div');
      body.className = 'group-body';
      for (const repo of repos) body.appendChild(renderRepoRow(repo));

      groupEl.appendChild(header);
      groupEl.appendChild(body);
      el.groups.appendChild(groupEl);
    }
  }

  function renderRepoRow(repo) {
    const row = document.createElement('div');
    row.className = 'repo-row';
    row.dataset.id = repo.id;

    const identity = document.createElement('div');
    identity.className = 'repo-identity';
    identity.innerHTML = `
      <span class="repo-path" title="${escapeHtml(repo.absolutePath)}">${escapeHtml(repo.relativePath)}</span>
      <span class="repo-meta">
        <span class="badge ${repo.isSubmodule ? 'badge-submodule' : 'badge-repo'}">${repo.isSubmodule ? 'submodule' : 'repo'}</span>
        <span>${escapeHtml(repo.remoteUrl || 'no remote')}</span>
      </span>
    `;

    const branchCommit = document.createElement('div');
    branchCommit.className = 'branch-commit';

    const select = document.createElement('select');
    select.className = 'branch-select';
    select.innerHTML = `<option value="${escapeHtml(repo.currentBranch || '')}">${escapeHtml(branchLabel(repo))}</option>`;
    select.title = branchTitle(repo);
    select.dataset.loaded = 'false';

    select.addEventListener('focus', async () => {
      if (select.dataset.loaded === 'true') return;
      try {
        const branches = await api(`/repos/${repo.id}/branches`);
        const current = select.value;
        const options = [...new Set([...branches.local, ...branches.remoteOnly])].sort();
        select.innerHTML = options.map(b =>
          `<option value="${escapeHtml(b)}" ${b === current ? 'selected' : ''}>${escapeHtml(b)}${branches.remoteOnly.includes(b) && !branches.local.includes(b) ? ' (remote)' : ''}</option>`
        ).join('');
        select.dataset.loaded = 'true';
      } catch (err) {
        showBanner('error', `${repo.relativePath}: ${err.message}`);
      }
    });

    select.addEventListener('change', async () => {
      const branch = select.value;
      select.disabled = true;
      try {
        await api(`/repos/${repo.id}/checkout-branch`, { method: 'POST', body: JSON.stringify({ branch }) });
        showBanner('success', repo.isSubmodule
          ? `${repo.relativePath}: checked out ${branch} and recorded it in the superproject (staged, not committed)`
          : `${repo.relativePath}: checked out ${branch}`);
        await loadRepos();
      } catch (err) {
        showBanner('error', `${repo.relativePath}: ${err.message}`);
        select.disabled = false;
      }
    });

    const commitLine = document.createElement('div');
    commitLine.className = 'commit-line';
    const dot = `<span class="state-dot ${stateDotClass(repo)}" title="${escapeHtml(stateTitle(repo))}"></span>`;
    const commitTitle = repo.isSubmodule
      ? 'Commit recorded for this submodule in the superproject'
      : 'Checked-out commit';
    const stagedBadge = repo.recordedIsStaged
      ? `<span class="badge badge-staged" title="Recorded pointer is staged in the superproject but not committed yet (HEAD still has ${escapeHtml((repo.committedCommit || '').slice(0, 7))})">staged</span>`
      : '';
    commitLine.innerHTML = `
      ${dot}
      <code title="${escapeHtml(commitTitle)}">${escapeHtml(repo.currentCommitShort || '—')}</code>
      <button class="copy-hash" title="Copy full hash">⧉</button>
      ${stagedBadge}
    `;
    commitLine.querySelector('.copy-hash').addEventListener('click', () => {
      if (repo.currentCommit) {
        navigator.clipboard.writeText(repo.currentCommit);
        showBanner('info', 'Commit hash copied.');
      }
    });

    branchCommit.appendChild(select);
    branchCommit.appendChild(commitLine);

    // Secondary line: what's actually on disk, only when it disagrees
    // with the recorded pointer.
    if (repo.isSubmodule && repo.checkoutMatchesRecorded === false) {
      const note = document.createElement('div');
      note.className = 'checkout-note';
      const where = repo.checkedOutDetached
        ? `detached at ${repo.checkedOutCommitShort || '?'}`
        : `on ${repo.checkedOutBranch} at ${repo.checkedOutCommitShort || '?'}`;
      note.textContent = `working copy: ${where}`;
      note.title = 'The checked-out commit differs from the one the superproject records. "Checkout" a commit or branch here to re-record it.';
      branchCommit.appendChild(note);
    }

    const actions = document.createElement('div');
    actions.className = 'repo-actions';

    const fetchBtn = document.createElement('button');
    fetchBtn.className = 'btn btn-small';
    fetchBtn.textContent = 'Fetch';
    fetchBtn.addEventListener('click', async () => {
      fetchBtn.disabled = true;
      fetchBtn.textContent = 'Fetching…';
      try {
        await api(`/repos/${repo.id}/fetch`, { method: 'POST' });
        select.dataset.loaded = 'false';
        showBanner('success', `${repo.relativePath}: fetched.`);
        await loadRepos();
      } catch (err) {
        showBanner('error', `${repo.relativePath}: ${err.message}`);
      } finally {
        fetchBtn.disabled = false;
        fetchBtn.textContent = 'Fetch';
      }
    });

    const commitForm = document.createElement('form');
    commitForm.className = 'commit-form';
    commitForm.innerHTML = `
      <input class="commit-input" placeholder="commit sha" spellcheck="false">
      <button type="submit" class="btn btn-small">Checkout</button>
    `;
    commitForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const input = commitForm.querySelector('input');
      const commit = input.value.trim();
      if (!commit) return;
      try {
        await api(`/repos/${repo.id}/checkout-commit`, { method: 'POST', body: JSON.stringify({ commit }) });
        showBanner('success', repo.isSubmodule
          ? `${repo.relativePath}: checked out ${commit.slice(0, 12)} and recorded it in the superproject (staged, not committed)`
          : `${repo.relativePath}: checked out ${commit.slice(0, 12)}`);
        await loadRepos();
      } catch (err) {
        showBanner('error', `${repo.relativePath}: ${err.message}`);
      }
    });

    const latestBtn = document.createElement('button');
    latestBtn.className = 'btn btn-small btn-danger';
    latestBtn.textContent = 'Update to latest';
    latestBtn.title = repo.isSubmodule
      ? `Fetches and moves this submodule to the tip of its recorded branch (${repo.currentBranch || 'none recorded'}), then stages the new pointer in the superproject. Discards local commits/changes in the submodule.`
      : 'Fetches and hard-resets the current branch to match its remote tracking branch. Discards local commits/changes on that branch.';
    latestBtn.addEventListener('click', async () => {
      const target = repo.isSubmodule
        ? `the tip of its recorded branch (${repo.currentBranch || 'none recorded'})`
        : 'the latest commit on its remote branch';
      if (!confirm(`Update "${repo.relativePath}" to ${target}?\n\nThis does a forced reset and will discard any local commits or uncommitted changes in this repo.`)) return;
      latestBtn.disabled = true;
      try {
        await api(`/repos/${repo.id}/update-latest`, { method: 'POST' });
        showBanner('success', repo.isSubmodule
          ? `${repo.relativePath}: updated to latest and recorded in the superproject (staged, not committed).`
          : `${repo.relativePath}: updated to latest.`);
        await loadRepos();
      } catch (err) {
        showBanner('error', `${repo.relativePath}: ${err.message}`);
      } finally {
        latestBtn.disabled = false;
      }
    });

    actions.appendChild(fetchBtn);
    actions.appendChild(commitForm);
    actions.appendChild(latestBtn);

    row.appendChild(identity);
    row.appendChild(branchCommit);
    row.appendChild(document.createElement('div')); // spacer to match grid col
    row.appendChild(actions);

    if (repo.error) {
      const errEl = document.createElement('div');
      errEl.className = 'repo-error';
      errEl.textContent = repo.error;
      row.appendChild(errEl);
    }

    return row;
  }

  // ---- rules drawer -----------------------------------------------------

  function openRules() { el.rulesDrawer.classList.remove('hidden'); }
  function closeRules() { el.rulesDrawer.classList.add('hidden'); }

  el.rulesBtn.addEventListener('click', openRules);
  el.closeRulesBtn.addEventListener('click', closeRules);
  el.rulesBackdrop.addEventListener('click', closeRules);

  function renderRules() {
    el.rulesBody.innerHTML = '';
    state.rules.forEach((rule, idx) => {
      const tr = document.createElement('tr');

      const matchTd = document.createElement('td');
      const matchSelect = document.createElement('select');
      matchSelect.innerHTML = `
        <option value="remote" ${rule.matchOn === 'remote' ? 'selected' : ''}>Remote URL</option>
        <option value="path" ${rule.matchOn === 'path' ? 'selected' : ''}>Path</option>
      `;
      matchTd.appendChild(matchSelect);

      const patternTd = document.createElement('td');
      const patternInput = document.createElement('input');
      patternInput.value = rule.pattern;
      patternTd.appendChild(patternInput);

      const groupTd = document.createElement('td');
      const groupInput = document.createElement('input');
      groupInput.value = rule.groupName;
      groupTd.appendChild(groupInput);

      async function saveEdit() {
        try {
          await api(`/rules/${rule.id}`, {
            method: 'PUT',
            body: JSON.stringify({
              matchOn: matchSelect.value,
              pattern: patternInput.value,
              groupName: groupInput.value
            })
          });
          rule.matchOn = matchSelect.value;
          rule.pattern = patternInput.value;
          rule.groupName = groupInput.value;
          await loadRepos();
        } catch (err) {
          showBanner('error', err.message);
        }
      }
      matchSelect.addEventListener('change', saveEdit);
      patternInput.addEventListener('blur', saveEdit);
      groupInput.addEventListener('blur', saveEdit);

      const actionsTd = document.createElement('td');
      actionsTd.className = 'rule-actions';

      const upBtn = document.createElement('button');
      upBtn.className = 'icon-btn';
      upBtn.textContent = '↑';
      upBtn.title = 'Higher priority';
      upBtn.disabled = idx === 0;
      upBtn.addEventListener('click', () => reorderRule(idx, idx - 1));

      const downBtn = document.createElement('button');
      downBtn.className = 'icon-btn';
      downBtn.textContent = '↓';
      downBtn.title = 'Lower priority';
      downBtn.disabled = idx === state.rules.length - 1;
      downBtn.addEventListener('click', () => reorderRule(idx, idx + 1));

      const delBtn = document.createElement('button');
      delBtn.className = 'icon-btn';
      delBtn.textContent = '🗑';
      delBtn.title = 'Delete rule';
      delBtn.addEventListener('click', async () => {
        try {
          await api(`/rules/${rule.id}`, { method: 'DELETE' });
          state.rules.splice(idx, 1);
          renderRules();
          await loadRepos();
        } catch (err) {
          showBanner('error', err.message);
        }
      });

      actionsTd.appendChild(upBtn);
      actionsTd.appendChild(downBtn);
      actionsTd.appendChild(delBtn);

      tr.appendChild(matchTd);
      tr.appendChild(patternTd);
      tr.appendChild(groupTd);
      tr.appendChild(actionsTd);
      el.rulesBody.appendChild(tr);
    });
  }

  async function reorderRule(fromIdx, toIdx) {
    const rules = [...state.rules];
    const [moved] = rules.splice(fromIdx, 1);
    rules.splice(toIdx, 0, moved);
    try {
      await api('/rules', { method: 'PUT', body: JSON.stringify({ rules }) });
      state.rules = rules;
      renderRules();
      await loadRepos();
    } catch (err) {
      showBanner('error', err.message);
    }
  }

  el.addRuleForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const matchOn = el.newRuleMatchOn.value;
    const pattern = el.newRulePattern.value.trim();
    const groupName = el.newRuleGroup.value.trim();
    if (!pattern || !groupName) return;
    try {
      const rule = await api('/rules', { method: 'POST', body: JSON.stringify({ matchOn, pattern, groupName }) });
      state.rules.push(rule);
      renderRules();
      el.newRulePattern.value = '';
      el.newRuleGroup.value = '';
      await loadRepos();
    } catch (err) {
      showBanner('error', err.message);
    }
  });

  // ---- init -----------------------------------------------------------

  loadConfig().catch(err => showBanner('error', err.message));
})();
