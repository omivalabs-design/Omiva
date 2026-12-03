const state = {
  mediaItems: [],
  rules: [],
  mediaFilter: 'all',
  mediaSearch: '',
  editingRuleId: null,
  autoRefreshLogs: true,
  logTimer: null,
};

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function showBanner(message, type = 'info') {
  const el = document.getElementById('statusBanner');
  if (!el) return;
  el.className = `alert ${type === 'error' ? 'alert-error' : 'alert-info'}`;
  el.textContent = message;
  el.style.display = 'block';
}

function formatRemaining(expiresAtMs) {
  if (Number(expiresAtMs) === 0) return 'System User Token (No Expiry)';
  const diff = Number(expiresAtMs) - Date.now();
  if (!Number.isFinite(diff) || diff <= 0) return 'Expired';
  const days = Math.floor(diff / (1000 * 60 * 60 * 24));
  const hours = Math.floor((diff % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60));
  return `${days}d ${hours}h remaining`;
}

function formatShortDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso).slice(0, 10);
  return d.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

async function apiFetch(url, options = {}) {
  const res = await fetch(url, {
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401) {
      window.location.href = '/?error=session_expired';
    }
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

async function loadAccount() {
  const acc = await apiFetch('/api/account');
  document.getElementById('accUsername').textContent = `@${acc.username}`;
  document.getElementById('accId').textContent = `IG User ID: ${acc.ig_user_id}`;
  document.getElementById('accExpiry').textContent = `Token: ${formatRemaining(acc.expires_at)}`;
  document.getElementById('accMeta').textContent =
    `${acc.graph_host}/${acc.graph_api_version} (${acc.auth_mode}) • Host Mode: ${acc.host_mode.toUpperCase()} • Daily Reel Time: ${acc.publish_time_ist} IST`;
}

function updateSummaryStats() {
  const activeCount = state.rules.filter((r) => r.is_active).length;
  const matched = state.rules.reduce((sum, r) => sum + (Number(r.comments_matched) || 0), 0);
  const dmsSent = state.rules.reduce((sum, r) => sum + (Number(r.dms_sent) || 0), 0);

  document.getElementById('statMediaCount').textContent = String(state.mediaItems.length);
  document.getElementById('statActiveWorkflows').textContent = String(activeCount);
  document.getElementById('statMatched').textContent = String(matched);
  document.getElementById('statDmsSent').textContent = String(dmsSent);
}

function populateMediaDropdowns() {
  const targetSel = document.getElementById('wfMediaSelect');
  const cloneSel = document.getElementById('wfCloneTargetSelect');
  const logRuleFilter = document.getElementById('logRuleFilter');

  const currentTarget = targetSel.value;
  const mediaOptions = state.mediaItems
    .map((m) => {
      const labelType = m.media_product_type === 'REELS' ? 'REEL' : m.media_type;
      const snippet = (m.caption || 'No caption').replace(/\s+/g, ' ').slice(0, 48);
      return `<option value="${esc(m.id)}">[${esc(labelType)}] ${esc(snippet)} (${esc(m.id)})</option>`;
    })
    .join('');

  targetSel.innerHTML =
    `<option value="">Global Fallback (all posts without a dedicated workflow)</option>${mediaOptions}`;
  targetSel.value = currentTarget;

  cloneSel.innerHTML =
    `<option value="">Global Fallback</option>${mediaOptions}`;

  const currentLogRule = logRuleFilter.value;
  logRuleFilter.innerHTML =
    `<option value="">All Workflows</option>` +
    state.rules
      .map(
        (r) =>
          `<option value="${r.id}">#${r.id} ${esc(r.name || r.keyword)}</option>`
      )
      .join('');
  logRuleFilter.value = currentLogRule;
}

function renderMediaGallery() {
  const container = document.getElementById('mediaGallery');
  const query = state.mediaSearch.trim().toLowerCase();

  const filtered = state.mediaItems.filter((item) => {
    const workflows = item.workflows || [];
    const hasWorkflow = workflows.length > 0;
    const isReel =
      item.media_product_type === 'REELS' || item.media_type === 'VIDEO';

    if (state.mediaFilter === 'connected' && !hasWorkflow) return false;
    if (state.mediaFilter === 'unconfigured' && hasWorkflow) return false;
    if (state.mediaFilter === 'reels' && !isReel) return false;

    if (query) {
      const hay = `${item.caption || ''} ${item.id} ${workflows.map((w) => w.keyword).join(' ')}`.toLowerCase();
      if (!hay.includes(query)) return false;
    }
    return true;
  });

  if (state.mediaItems.length === 0) {
    container.innerHTML = `
      <div class="muted" style="grid-column: 1 / -1;">
        No posts synced yet. Click <strong>Sync Posts</strong> to load your Instagram Posts &amp; Reels.
      </div>`;
    return;
  }

  if (filtered.length === 0) {
    container.innerHTML = `
      <div class="muted" style="grid-column: 1 / -1;">
        No posts match your current filter.
      </div>`;
    return;
  }

  container.innerHTML = filtered
    .map((m) => {
      const workflows = m.workflows || [];
      const primaryWf = workflows[0] || null;
      const thumb = m.thumbnail_url || m.media_url || '';
      const typeLabel =
        m.media_product_type === 'REELS'
          ? 'REEL'
          : m.media_type === 'CAROUSEL_ALBUM'
            ? 'CAROUSEL'
            : 'POST';

      const wfSummaryHtml = primaryWf
        ? `
          <div class="media-workflow-box">
            <div class="actions-row" style="justify-content: space-between;">
              <span>
                ${primaryWf.is_active ? '<span class="badge badge-success">Active</span>' : '<span class="badge badge-warn">Paused</span>'}
                <code>${esc(primaryWf.keyword)}</code>
              </span>
              ${workflows.length > 1 ? `<span class="muted">+${workflows.length - 1} more</span>` : ''}
            </div>
            <div class="funnel-pills">
              <span class="funnel-pill">Matched: ${Number(primaryWf.comments_matched) || 0}</span>
              <span class="funnel-pill">Consent: ${Number(primaryWf.consent_taps) || 0}</span>
              <span class="funnel-pill">Sent: ${Number(primaryWf.dms_sent) || 0}</span>
            </div>
          </div>`
        : `<div class="media-workflow-box muted">No workflow attached yet</div>`;

      return `
        <article class="media-card ${primaryWf ? 'has-workflow' : ''}">
          <div class="media-thumb-wrap">
            ${
              thumb
                ? `<img class="media-thumb" src="${esc(thumb)}" alt="Instagram media" loading="lazy" onerror="this.style.display='none';this.nextElementSibling.style.display='flex';" />
                   <div class="media-thumb-fallback" style="display:none;">${esc(typeLabel)} Preview</div>`
                : `<div class="media-thumb-fallback">${esc(typeLabel)} Preview</div>`
            }
            <span class="media-type-pill">${esc(typeLabel)}</span>
            ${m.permalink ? `<a class="media-ext-link" href="${esc(m.permalink)}" target="_blank" rel="noopener">View on IG ↗</a>` : ''}
          </div>
          <div class="media-body">
            <div class="media-caption">${esc(m.caption || '(No caption)')}</div>
            <div class="media-meta-row">
              <span>${esc(formatShortDate(m.timestamp))}</span>
              <span>💬 ${Number(m.comments_count) || 0} · ♥ ${Number(m.like_count) || 0}</span>
            </div>
            ${wfSummaryHtml}
            <div class="media-actions">
              ${
                primaryWf
                  ? `<button class="btn btn-sm btn-primary" data-action="edit-rule" data-id="${primaryWf.id}">Manage Workflow</button>
                     <button class="btn btn-sm" data-action="new-for-media" data-media-id="${esc(m.id)}">+ Add</button>
                     <button class="btn btn-sm" data-action="toggle-rule" data-id="${primaryWf.id}">${primaryWf.is_active ? 'Pause' : 'Resume'}</button>`
                  : `<button class="btn btn-sm btn-primary" data-action="new-for-media" data-media-id="${esc(m.id)}">+ Connect Workflow</button>`
              }
              <button class="btn btn-sm" data-action="filter-logs-media" data-media-id="${esc(m.id)}">Logs</button>
            </div>
          </div>
        </article>
      `;
    })
    .join('');
}

async function loadMediaAndRules({ sync = false } = {}) {
  if (sync) {
    const syncResult = await apiFetch('/api/media/sync', { method: 'POST' });
    const rulesData = await apiFetch('/api/rules');
    state.mediaItems = syncResult.items || [];
    state.rules = rulesData.rules || [];
    showBanner(`Synced ${syncResult.syncedCount ?? state.mediaItems.length} posts & Reels from Instagram.`);
  } else {
    const [mediaData, rulesData] = await Promise.all([
      apiFetch('/api/media'),
      apiFetch('/api/rules'),
    ]);
    state.mediaItems = mediaData.items || [];
    state.rules = rulesData.rules || [];
    if (mediaData.syncError) {
      showBanner(`Post sync note: ${mediaData.syncError}`, 'error');
    }
  }

  populateMediaDropdowns();
  updateSummaryStats();
  renderMediaGallery();
  renderRulesTable();
}

function renderRulesTable() {
  const tbody = document.getElementById('rulesBody');

  if (!state.rules.length) {
    tbody.innerHTML =
      '<tr><td colspan="6" class="muted">No workflows yet. Click "+ Connect Workflow" on any post above or create a Global Fallback workflow.</td></tr>';
    return;
  }

  tbody.innerHTML = state.rules
    .map((r) => {
      const targetBadge = r.media_id
        ? `<div><span class="badge badge-primary">Post</span> ${
            r.media_permalink
              ? `<a href="${esc(r.media_permalink)}" target="_blank" rel="noopener">View on IG ↗</a>`
              : `<code>${esc(r.media_id)}</code>`
          }</div>
          <div class="muted">${esc((r.media_caption || r.media_id || '').slice(0, 50))}</div>`
        : '<span class="badge badge-neutral">Global Fallback</span>';

      return `
      <tr>
        <td>
          <strong>${esc(r.name || r.keyword)}</strong>
          ${targetBadge}
        </td>
        <td>
          <code>${esc(r.keyword)}</code>
          <div class="muted">Mode: ${esc(r.match_mode || 'contains')}</div>
        </td>
        <td>
          <div class="funnel-pills">
            <span class="funnel-pill">Matched: ${Number(r.comments_matched) || 0}</span>
            <span class="funnel-pill">Consent: ${Number(r.consent_taps) || 0}</span>
            <span class="funnel-pill">Verified: ${Number(r.follow_checks_passed) || 0}</span>
            <span class="funnel-pill">DMs: ${Number(r.dms_sent) || 0}</span>
          </div>
          <div class="muted" style="margin-top:4px;">CTA: <strong>${esc(r.dm_button_title || 'Open Link')}</strong> → <a href="${esc(r.dm_link_url)}" target="_blank" rel="noopener">${esc(r.dm_link_url)}</a></div>
        </td>
        <td>${r.require_follow ? '<span class="badge badge-success">Required</span>' : '<span class="badge badge-neutral">Optional</span>'}</td>
        <td>${r.is_active ? '<span class="badge badge-success">Active</span>' : '<span class="badge badge-warn">Paused</span>'}</td>
        <td>
          <div class="actions-row">
            <button class="btn btn-sm" data-action="edit-rule" data-id="${r.id}">Edit</button>
            <button class="btn btn-sm" data-action="toggle-rule" data-id="${r.id}">${r.is_active ? 'Pause' : 'Resume'}</button>
            <button class="btn btn-sm btn-danger" data-action="delete-rule" data-id="${r.id}">Delete</button>
          </div>
        </td>
      </tr>
    `;
    })
    .join('');
}

function openWorkflowModal({ rule = null, mediaId = '' } = {}) {
  const modal = document.getElementById('workflowModal');
  const form = document.getElementById('workflowForm');
  form.reset();

  if (rule) {
    state.editingRuleId = rule.id;
    document.getElementById('wfModalTitle').textContent = `Edit Workflow #${rule.id}`;
    document.getElementById('wfModalSubtitle').textContent = rule.media_id
      ? `Bound to Instagram media ${rule.media_id}`
      : 'Global Fallback Workflow';
    document.getElementById('wfName').value = rule.name || '';
    document.getElementById('wfMediaSelect').value = rule.media_id || '';
    document.getElementById('wfKeyword').value = rule.keyword || '';
    document.getElementById('wfMatchMode').value = rule.match_mode || 'contains';
    document.getElementById('wfPublicReply').value = rule.public_reply_text || '';
    document.getElementById('wfConsentPrompt').value =
      rule.consent_prompt_text ||
      "Hey there! 👋 So glad you stopped by — tap below and I'll send the link straight to you!";
    document.getElementById('wfConsentBtnTitle').value =
      rule.consent_button_title || 'Yes, send it! 🙌';
    document.getElementById('wfDmSuccessText').value = rule.dm_success_text || '';
    document.getElementById('wfDmBtnTitle').value = rule.dm_button_title || 'Open Link';
    document.getElementById('wfDmUrl').value = rule.dm_link_url || '';
    document.getElementById('wfTelegramUrl').value = rule.telegram_url || '';
    document.getElementById('wfRequireFollow').checked = Boolean(rule.require_follow);
    document.getElementById('wfIsActive').checked = Boolean(rule.is_active);
    document.getElementById('wfSubmitBtn').textContent = `Update Workflow #${rule.id}`;
    document.getElementById('wfCloneBar').style.display = 'block';
  } else {
    state.editingRuleId = null;
    const mediaItem = state.mediaItems.find((m) => m.id === mediaId);
    document.getElementById('wfModalTitle').textContent = mediaId
      ? 'Connect 4-Step Workflow to Post'
      : 'Create Global Fallback Workflow';
    document.getElementById('wfModalSubtitle').textContent = mediaItem
      ? `Selected post: ${(mediaItem.caption || mediaId).slice(0, 72)}`
      : 'Runs automatically on any post without its own dedicated workflow.';
    document.getElementById('wfMediaSelect').value = mediaId || '';
    document.getElementById('wfMatchMode').value = 'contains';
    document.getElementById('wfPublicReply').value =
      'Hey! Just slid into your DMs — check your inbox 💬✨\nSent it right over! Open your DMs to grab the link 🙌\nAll yours! Just dropped a quick message in your DMs 💌';
    document.getElementById('wfConsentPrompt').value =
      "Hey there! 👋 So glad you stopped by — tap below and I'll send the link straight to you!";
    document.getElementById('wfConsentBtnTitle').value = 'Yes, send it! 🙌';
    document.getElementById('wfDmSuccessText').value =
      "Welcome in! Here's the link I promised you 👇";
    document.getElementById('wfDmBtnTitle').value = 'Open Link';
    document.getElementById('wfTelegramUrl').value = '';
    document.getElementById('wfRequireFollow').checked = true;
    document.getElementById('wfIsActive').checked = true;
    document.getElementById('wfSubmitBtn').textContent = 'Save Connected Workflow';
    document.getElementById('wfCloneBar').style.display = 'none';
  }

  modal.classList.add('open');
}

function closeWorkflowModal() {
  document.getElementById('workflowModal').classList.remove('open');
  state.editingRuleId = null;
}

async function loadReels() {
  const data = await apiFetch('/api/reels');
  document.getElementById('todayIstLabel').textContent = `Today (IST): ${data.todayIst}`;

  const queuedBody = document.getElementById('queuedReelsBody');
  if (!data.queued?.length) {
    queuedBody.innerHTML =
      '<tr><td colspan="5" class="muted">No upcoming YYYY-MM-DD folders found in REELS_QUEUE_DIR.</td></tr>';
  } else {
    queuedBody.innerHTML = data.queued
      .map(
        (q) => `
      <tr>
        <td><code>${esc(q.folder)}</code></td>
        <td>
          ${q.hasVideo ? '<span class="badge badge-success">video.mp4</span>' : '<span class="badge badge-error">missing video.mp4</span>'}
          ${q.hasCaption ? '<span class="badge badge-success">caption.txt</span>' : '<span class="badge badge-error">missing caption.txt</span>'}
          ${q.hasDmConfig ? '<span class="badge badge-neutral">dm_config.json</span>' : ''}
        </td>
        <td class="muted">${esc(q.captionPreview || '—')}</td>
        <td>${q.dmConfig?.keyword ? `<code>${esc(q.dmConfig.keyword)}</code>` : '—'}</td>
        <td>
          <button class="btn btn-sm btn-primary" data-action="publish-folder" data-folder="${esc(q.folder)}" ${q.ready ? '' : 'disabled'}>
            Publish Now
          </button>
        </td>
      </tr>
    `
      )
      .join('');
  }

  const postedBody = document.getElementById('postedReelsBody');
  if (!data.posted?.length) {
    postedBody.innerHTML =
      '<tr><td colspan="4" class="muted">No posted folders yet.</td></tr>';
  } else {
    postedBody.innerHTML = data.posted
      .map(
        (p) => `
      <tr>
        <td><code>${esc(p.folder)}</code></td>
        <td><code>${esc(p.receipt?.media_id || '—')}</code></td>
        <td>${p.receipt?.dm_rule_id ? `Workflow #${esc(p.receipt.dm_rule_id)}` : '—'}</td>
        <td class="muted">${esc(p.receipt?.published_at || '—')}</td>
      </tr>
    `
      )
      .join('');
  }
}

function statusBadge(status) {
  if (status === 'success') return '<span class="badge badge-success">success</span>';
  if (status === 'duplicate') return '<span class="badge badge-warn">duplicate</span>';
  if (status === 'ignored') return '<span class="badge badge-neutral">ignored</span>';
  return `<span class="badge badge-error">${esc(status)}</span>`;
}

function followBadge(val) {
  if (val === 'true') return '<span class="badge badge-success">Following: true</span>';
  if (val === 'false') return '<span class="badge badge-warn">Following: false</span>';
  if (val === 'skipped') return '<span class="badge badge-neutral">Check skipped</span>';
  return '<span class="muted">—</span>';
}

async function loadLogs() {
  const params = new URLSearchParams({ limit: '100' });
  const ruleId = document.getElementById('logRuleFilter').value;
  const status = document.getElementById('logStatusFilter').value;
  if (ruleId) params.set('ruleId', ruleId);
  if (status) params.set('status', status);

  const data = await apiFetch(`/api/logs?${params.toString()}`);
  const tbody = document.getElementById('logsBody');
  const logs = data.logs || [];

  if (!logs.length) {
    tbody.innerHTML =
      '<tr><td colspan="7" class="muted">No matching webhook activity logged yet.</td></tr>';
    return;
  }

  tbody.innerHTML = logs
    .map(
      (l) => `
      <tr>
        <td class="muted">${esc(l.created_at)}</td>
        <td><code>${esc(l.event_type)}</code></td>
        <td>${l.sender_username ? `@${esc(l.sender_username)}` : esc(l.sender_id || '—')}</td>
        <td>${esc(l.comment_text || '—')}</td>
        <td>${followBadge(l.follow_status)}</td>
        <td>
          <code>${esc(l.action_taken)}</code>${l.matched_rule_id ? ` <span class="muted">(Workflow #${l.matched_rule_id})</span>` : ''}
          ${l.details_json ? `<div class="muted" style="font-size:0.75rem;margin-top:3px;word-break:break-word;">${esc(l.details_json)}</div>` : ''}
        </td>
        <td>${statusBadge(l.status)}</td>
      </tr>
    `
    )
    .join('');
}

async function handleActionClick(btn) {
  const action = btn.dataset.action;
  if (!action) return;

  if (action === 'new-for-media') {
    openWorkflowModal({ mediaId: btn.dataset.mediaId || '' });
    return;
  }

  if (action === 'filter-logs-media') {
    const mediaId = btn.dataset.mediaId;
    const matchingRule = state.rules.find((r) => r.media_id === mediaId);
    if (matchingRule) {
      document.getElementById('logRuleFilter').value = String(matchingRule.id);
    }
    await loadLogs();
    document.getElementById('logsBody').scrollIntoView({ behavior: 'smooth' });
    return;
  }

  const id = Number(btn.dataset.id);
  const rule = state.rules.find((r) => r.id === id);
  if (!rule) return;

  try {
    if (action === 'edit-rule') {
      openWorkflowModal({ rule });
    } else if (action === 'toggle-rule') {
      await apiFetch(`/api/rules/${id}`, {
        method: 'PUT',
        body: JSON.stringify({ is_active: !rule.is_active }),
      });
      await loadMediaAndRules();
    } else if (action === 'delete-rule') {
      if (!confirm(`Delete workflow "${rule.name || rule.keyword}"?`)) return;
      await apiFetch(`/api/rules/${id}`, { method: 'DELETE' });
      await loadMediaAndRules();
    }
  } catch (err) {
    showBanner(err.message, 'error');
  }
}

function setupEventListeners() {
  const triggerSync = async (btn) => {
    const originalText = btn.textContent;
    btn.disabled = true;
    btn.textContent = 'Syncing...';
    try {
      await loadMediaAndRules({ sync: true });
    } catch (err) {
      showBanner(err.message, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = originalText;
    }
  };

  document.getElementById('syncMediaBtn').addEventListener('click', (e) => triggerSync(e.currentTarget));
  document.getElementById('syncMediaTopBtn').addEventListener('click', (e) => triggerSync(e.currentTarget));

  document.getElementById('newGlobalWorkflowBtn').addEventListener('click', () => openWorkflowModal({}));
  document.getElementById('newWorkflowBtn').addEventListener('click', () => openWorkflowModal({}));
  document.getElementById('closeWorkflowModalBtn').addEventListener('click', closeWorkflowModal);
  document.getElementById('cancelWorkflowBtn').addEventListener('click', closeWorkflowModal);

  document.getElementById('workflowModal').addEventListener('click', (e) => {
    if (e.target.id === 'workflowModal') closeWorkflowModal();
  });

  document.getElementById('mediaFilterPills').addEventListener('click', (e) => {
    const pill = e.target.closest('button[data-filter]');
    if (!pill) return;
    state.mediaFilter = pill.dataset.filter;
    for (const el of document.querySelectorAll('#mediaFilterPills .pill-btn')) {
      el.classList.toggle('active', el === pill);
    }
    renderMediaGallery();
  });

  document.getElementById('mediaSearchInput').addEventListener('input', (e) => {
    state.mediaSearch = e.target.value;
    renderMediaGallery();
  });

  document.getElementById('mediaGallery').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-action]');
    if (btn) handleActionClick(btn);
  });

  document.getElementById('rulesBody').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-action]');
    if (btn) handleActionClick(btn);
  });

  document.getElementById('workflowForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const payload = {
      name: document.getElementById('wfName').value.trim(),
      media_id: document.getElementById('wfMediaSelect').value.trim() || null,
      keyword: document.getElementById('wfKeyword').value.trim(),
      match_mode: document.getElementById('wfMatchMode').value,
      public_reply_text: document.getElementById('wfPublicReply').value.trim(),
      consent_prompt_text: document.getElementById('wfConsentPrompt').value.trim(),
      consent_button_title: document.getElementById('wfConsentBtnTitle').value.trim(),
      dm_success_text: document.getElementById('wfDmSuccessText').value.trim(),
      dm_button_title: document.getElementById('wfDmBtnTitle').value.trim(),
      dm_link_url: document.getElementById('wfDmUrl').value.trim(),
      telegram_url: document.getElementById('wfTelegramUrl').value.trim(),
      require_follow: document.getElementById('wfRequireFollow').checked,
      is_active: document.getElementById('wfIsActive').checked,
    };

    try {
      if (state.editingRuleId) {
        await apiFetch(`/api/rules/${state.editingRuleId}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        showBanner(`Updated Connected Workflow #${state.editingRuleId}.`);
      } else {
        await apiFetch('/api/rules', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        showBanner('Connected Workflow saved and activated!');
      }
      closeWorkflowModal();
      await loadMediaAndRules();
    } catch (err) {
      showBanner(err.message, 'error');
    }
  });

  document.getElementById('wfCloneBtn').addEventListener('click', async () => {
    if (!state.editingRuleId) return;
    const targetMediaId = document.getElementById('wfCloneTargetSelect').value || null;
    try {
      const res = await apiFetch(`/api/rules/${state.editingRuleId}/clone`, {
        method: 'POST',
        body: JSON.stringify({ media_id: targetMediaId }),
      });
      closeWorkflowModal();
      await loadMediaAndRules();
      showBanner(`Cloned workflow as #${res.rule.id}.`);
    } catch (err) {
      showBanner(err.message, 'error');
    }
  });

  document.getElementById('refreshTokenBtn').addEventListener('click', async () => {
    try {
      const res = await apiFetch('/api/account/refresh-token', { method: 'POST' });
      await loadAccount();
      showBanner(
        res.status === 'system_user_token_no_refresh_needed'
          ? 'Unified Login System User tokens do not expire and do not require manual refresh.'
          : 'Long-lived Instagram token refreshed (+60 days).'
      );
    } catch (err) {
      showBanner(err.message, 'error');
    }
  });

  document.getElementById('disconnectBtn').addEventListener('click', async () => {
    if (!confirm('Disconnect this Instagram account and delete its stored token?')) return;
    try {
      await apiFetch('/api/account/disconnect', { method: 'POST' });
      window.location.href = '/?disconnected=1';
    } catch (err) {
      showBanner(err.message, 'error');
    }
  });

  document.getElementById('publishTodayBtn').addEventListener('click', async () => {
    const btn = document.getElementById('publishTodayBtn');
    btn.disabled = true;
    btn.textContent = 'Publishing...';
    try {
      const result = await apiFetch('/api/reels/publish-now', {
        method: 'POST',
        body: JSON.stringify({}),
      });
      showBanner(`Published today's Reel! Media ID: ${result.media_id}`);
      await Promise.all([loadReels(), loadMediaAndRules()]);
    } catch (err) {
      showBanner(err.message, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = "Publish Today's Reel Now";
    }
  });

  document.getElementById('queuedReelsBody').addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-action="publish-folder"]');
    if (!btn) return;
    const folder = btn.dataset.folder;
    btn.disabled = true;
    btn.textContent = 'Publishing...';
    try {
      const result = await apiFetch('/api/reels/publish-now', {
        method: 'POST',
        body: JSON.stringify({ folder }),
      });
      showBanner(`Published ${folder}! Media ID: ${result.media_id}`);
      await Promise.all([loadReels(), loadMediaAndRules()]);
    } catch (err) {
      showBanner(err.message, 'error');
      btn.disabled = false;
      btn.textContent = 'Publish Now';
    }
  });

  document.getElementById('logRuleFilter').addEventListener('change', loadLogs);
  document.getElementById('logStatusFilter').addEventListener('change', loadLogs);
  document.getElementById('pollCommentsBtn').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = 'Checking...';
    try {
      const res = await apiFetch('/api/comments/poll', {
        method: 'POST',
        body: JSON.stringify({ ignoreCutoff: false }),
      });
      await Promise.all([loadLogs(), loadMediaAndRules()]);
      if (res.errors?.length) {
        showBanner(`Check had errors: ${res.errors[0].error}`, 'error');
      } else {
        showBanner(
          `Checked ${res.checkedMedia ?? 0} post(s) & DM threads: triggered ${res.triggered ?? 0} comment(s), ${res.dmTriggered ?? 0} DM tap(s).`
        );
      }
    } catch (err) {
      showBanner(err.message, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = 'Check Comments Now';
    }
  });
  document.getElementById('refreshLogsBtn').addEventListener('click', loadLogs);
  document.getElementById('clearLogsBtn').addEventListener('click', async () => {
    await apiFetch('/api/logs', { method: 'DELETE' });
    await loadLogs();
  });

  document.getElementById('autoRefreshToggle').addEventListener('change', (e) => {
    state.autoRefreshLogs = e.target.checked;
  });
}

async function init() {
  setupEventListeners();
  try {
    await Promise.all([loadAccount(), loadMediaAndRules(), loadReels(), loadLogs()]);
  } catch (err) {
    showBanner(err.message, 'error');
  }

  state.logTimer = setInterval(() => {
    if (state.autoRefreshLogs) {
      loadLogs().catch(() => {});
    }
  }, 3500);
}

init();
