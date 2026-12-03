function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function layout(title, bodyHtml, { appName, showDashboardLink = false, showLogout = false } = {}) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${esc(title)} — ${esc(appName)}</title>
  <link rel="stylesheet" href="/public/styles.css" />
</head>
<body>
  <header class="topbar">
    <a class="brand" href="/">
      <span class="brand-dot"></span>
      <span>${esc(appName)}</span>
    </a>
    <nav class="nav-links">
      <a href="/">Home</a>
      ${showDashboardLink ? '<a href="/dashboard">Dashboard</a>' : ''}
      <a href="/privacy-policy">Privacy Policy</a>
      <a href="/terms">Terms</a>
      <a href="/data-deletion">Data Deletion</a>
      ${showLogout ? '<a href="/auth/logout" class="btn btn-sm">Log Out</a>' : ''}
    </nav>
  </header>
  <main class="container">
    ${bodyHtml}
    <footer>
      <span>${esc(appName)} • Zero-AI Instagram Business Automation</span>
      <span>
        <a href="/privacy-policy">Privacy Policy</a> ·
        <a href="/terms">Terms of Service</a> ·
        <a href="/data-deletion">Data Deletion</a>
      </span>
    </footer>
  </main>
</body>
</html>`;
}

export function renderLandingPage(config, { error = null, hasSession = false } = {}) {
  const errorBanner = error
    ? `<div class="alert alert-error">Notice: ${esc(error)}</div>`
    : '';

  const isUnified = config.authMode === 'unified';
  const apiLabel = isUnified
    ? `Instagram API with Unified Login (<code>graph.facebook.com/${esc(config.graphApiVersion)}</code>)`
    : `Instagram API with Instagram Login (<code>graph.instagram.com/${esc(config.graphApiVersion)}</code>)`;

  const scopesMarkup = isUnified
    ? `<code>instagram_basic</code>
       <code>instagram_manage_comments</code>
       <code>instagram_manage_messages</code>
       <code>instagram_content_publish</code>`
    : `<code>instagram_business_basic</code>
       <code>instagram_business_manage_comments</code>
       <code>instagram_business_manage_messages</code>
       <code>instagram_business_content_publish</code>`;

  const cta = hasSession
    ? `<a href="/dashboard" class="btn btn-primary">Open Dashboard →</a>
       <a href="/auth/instagram" class="btn">Reconnect Instagram Account</a>`
    : `<a href="/auth/instagram" class="btn btn-primary">Connect Instagram Account</a>`;

  const body = `
    <section class="hero">
      ${errorBanner}
      <h1>Zero-AI Instagram Connected Workflows &amp; Reel Scheduler</h1>
      <p>
        Sync your Posts &amp; Reels automatically, connect 4-step Comment-to-DM workflows
        with follow verification, and schedule daily Reels using the official
        <strong>${apiLabel}</strong>.
      </p>
      <div class="actions-row" style="justify-content: center;">
        ${cta}
      </div>
    </section>

    <section class="grid-2">
      <div class="card">
        <h2 class="card-title">Module A: Post-Connected Workflows &amp; Follow Gate</h2>
        <p class="muted">
          Pick any synced Post or Reel directly in the Dashboard, attach keywords + rotated
          public replies, send a Private Reply consent button, verify <code>is_user_follow_business</code>,
          and deliver clickable DM link buttons.
        </p>
      </div>
      <div class="card">
        <h2 class="card-title">Module B: Dated-Folder Reel Publisher</h2>
        <p class="muted">
          Publishes scheduled <code>YYYY-MM-DD</code> Reel folders (<code>video.mp4</code> +
          <code>caption.txt</code> + optional <code>dm_config.json</code>) daily at
          ${esc(config.publishTimeIst)} IST and auto-connects the new Reel to your Dashboard workflows.
        </p>
      </div>
    </section>

    <section class="card">
      <h2 class="card-title">Requested Instagram Business Permissions</h2>
      <p class="muted" style="margin-bottom: 10px;">
        This application requests only the 4 official Instagram permissions required for operation:
      </p>
      <div class="actions-row">
        ${scopesMarkup}
      </div>
    </section>
  `;

  return layout('Home', body, {
    appName: config.legal.appName,
    showDashboardLink: hasSession,
    showLogout: hasSession,
  });
}

export function renderDashboardPage(config, account) {
  const body = `
    <div id="statusBanner" style="display: none;"></div>

    <section class="card">
      <div class="account-bar">
        <div class="account-meta">
          <span class="badge badge-success">Connected</span>
          <strong id="accUsername">@${esc(account.username)}</strong>
          <span class="muted" id="accId">IG User ID: ${esc(account.ig_user_id)}</span>
          <span class="badge badge-neutral" id="accExpiry">Checking expiry...</span>
        </div>
        <div class="actions-row">
          <button id="syncMediaTopBtn" class="btn btn-primary btn-sm">Sync Posts &amp; Reels</button>
          <button id="refreshTokenBtn" class="btn btn-sm">Refresh Token</button>
          <button id="disconnectBtn" class="btn btn-sm btn-danger">Disconnect</button>
        </div>
      </div>
      <div class="muted" id="accMeta" style="margin-top: 8px;"></div>
    </section>

    <section class="stats-grid">
      <div class="stat-card">
        <div class="stat-label">Synced Posts &amp; Reels</div>
        <div class="stat-value" id="statMediaCount">—</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Active Workflows</div>
        <div class="stat-value" id="statActiveWorkflows">—</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Comments Matched</div>
        <div class="stat-value" id="statMatched">—</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">DMs Delivered</div>
        <div class="stat-value" id="statDmsSent">—</div>
      </div>
    </section>

    <section class="card">
      <div class="card-header">
        <div>
          <h2 class="card-title">Your Instagram Posts &amp; Connected Workflows</h2>
          <span class="muted">Click any post or Reel to attach a 4-step Comment-to-DM workflow—no manual IDs needed.</span>
        </div>
        <div class="actions-row">
          <button id="newGlobalWorkflowBtn" class="btn btn-sm">+ New Global Fallback Workflow</button>
          <button id="syncMediaBtn" class="btn btn-primary btn-sm">Sync Posts</button>
        </div>
      </div>

      <div class="toolbar">
        <div class="pill-group" id="mediaFilterPills">
          <button type="button" class="pill-btn active" data-filter="all">All Posts</button>
          <button type="button" class="pill-btn" data-filter="connected">Connected</button>
          <button type="button" class="pill-btn" data-filter="unconfigured">Not Configured</button>
          <button type="button" class="pill-btn" data-filter="reels">Reels Only</button>
        </div>
        <input id="mediaSearchInput" class="search-input" type="search" placeholder="Search caption or keyword..." />
      </div>

      <div id="mediaGallery" class="media-grid">
        <div class="muted">Loading your Instagram posts...</div>
      </div>
    </section>

    <section class="card">
      <div class="card-header">
        <div>
          <h2 class="card-title">All Connected Workflows &amp; Funnel Metrics</h2>
          <span class="muted">Post-specific workflows take priority over Global Fallback workflows.</span>
        </div>
        <button id="newWorkflowBtn" class="btn btn-primary btn-sm">+ Create Workflow</button>
      </div>

      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Workflow &amp; Target</th>
              <th>Trigger Keywords</th>
              <th>Funnel (Matched → Consent → Follow → DM)</th>
              <th>Follow Gate</th>
              <th>Status</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody id="rulesBody">
            <tr><td colspan="6" class="muted">Loading workflows...</td></tr>
          </tbody>
        </table>
      </div>
    </section>

    <section class="card">
      <div class="card-header">
        <div>
          <h2 class="card-title">Reel Queue Viewer (Dated Folders)</h2>
          <span class="muted" id="todayIstLabel">Today (IST): ...</span>
        </div>
        <button id="publishTodayBtn" class="btn btn-primary btn-sm">Publish Today's Reel Now</button>
      </div>

      <h3 style="font-size: 0.95rem; margin: 0 0 8px;">Upcoming Queue</h3>
      <div class="table-wrap" style="margin-bottom: 18px;">
        <table>
          <thead>
            <tr>
              <th>Date Folder</th>
              <th>Files</th>
              <th>Caption Preview</th>
              <th>Auto-DM Keyword</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody id="queuedReelsBody">
            <tr><td colspan="5" class="muted">Loading queue...</td></tr>
          </tbody>
        </table>
      </div>

      <h3 style="font-size: 0.95rem; margin: 0 0 8px;">Posted History</h3>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Posted Folder</th>
              <th>Published Media ID</th>
              <th>Linked Workflow</th>
              <th>Published At</th>
            </tr>
          </thead>
          <tbody id="postedReelsBody">
            <tr><td colspan="4" class="muted">Loading history...</td></tr>
          </tbody>
        </table>
      </div>
    </section>

    <section class="card">
      <div class="card-header">
        <div>
          <h2 class="card-title">Live Webhook Activity Log</h2>
          <span class="muted">Real-time audit trail of comments, follow verification checks, and CTA DMs sent.</span>
        </div>
        <div class="actions-row">
          <select id="logRuleFilter" class="select-input">
            <option value="">All Workflows</option>
          </select>
          <select id="logStatusFilter" class="select-input">
            <option value="">All Statuses</option>
            <option value="success">Success</option>
            <option value="duplicate">Duplicate</option>
            <option value="ignored">Ignored</option>
            <option value="error">Error</option>
          </select>
          <label class="checkbox-row" style="font-size: 0.84rem;">
            <input id="autoRefreshToggle" type="checkbox" checked />
            Auto-refresh
          </label>
          <button id="pollCommentsBtn" class="btn btn-primary btn-sm">Check Comments Now</button>
          <button id="refreshLogsBtn" class="btn btn-sm">Refresh</button>
          <button id="clearLogsBtn" class="btn btn-sm">Clear</button>
        </div>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Time (UTC)</th>
              <th>Event</th>
              <th>User</th>
              <th>Message / Comment</th>
              <th>Follow Check</th>
              <th>Action Taken</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody id="logsBody">
            <tr><td colspan="7" class="muted">Loading webhook logs...</td></tr>
          </tbody>
        </table>
      </div>
    </section>

    <!-- 4-Step Connected Workflow Builder Modal -->
    <div id="workflowModal" class="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="wfModalTitle">
      <div class="modal-panel">
        <div class="card-header" style="margin-bottom: 12px;">
          <div>
            <h2 class="card-title" id="wfModalTitle">Configure Connected Workflow</h2>
            <div class="muted" id="wfModalSubtitle">Connect triggers, public reply, consent gate, and DM CTA.</div>
          </div>
          <button id="closeWorkflowModalBtn" type="button" class="btn btn-sm">✕ Close</button>
        </div>

        <form id="workflowForm" class="workflow-steps">
          <div class="wf-step">
            <div class="wf-step-title">
              <span class="wf-step-num">1</span>
              <span>Trigger: Target Post &amp; Keywords</span>
            </div>
            <div class="form-grid">
              <div class="field">
                <label for="wfName">Workflow Name</label>
                <input id="wfName" type="text" placeholder="e.g. Resource Link Funnel" />
              </div>
              <div class="field">
                <label for="wfMediaSelect">Target Post / Reel</label>
                <select id="wfMediaSelect">
                  <option value="">Global Fallback (all posts without a dedicated workflow)</option>
                </select>
              </div>
              <div class="field">
                <label for="wfKeyword">Trigger Keywords (comma-separated, case-insensitive)</label>
                <input id="wfKeyword" type="text" placeholder="e.g. LINK, GUIDE, SEND" required />
              </div>
              <div class="field">
                <label for="wfMatchMode">Match Mode</label>
                <select id="wfMatchMode">
                  <option value="contains">Contains Keyword / Phrase</option>
                  <option value="exact">Exact Comment Only</option>
                </select>
              </div>
            </div>
          </div>

          <div class="wf-step">
            <div class="wf-step-title">
              <span class="wf-step-num">2</span>
              <span>Public Comment Reply (Deterministic Rotation)</span>
            </div>
            <div class="field">
              <label for="wfPublicReply">Reply Variations (one per line or separated by <code>|</code>)</label>
              <textarea id="wfPublicReply" rows="3" placeholder="Hey! Just slid into your DMs — check your inbox 💬✨&#10;Sent it right over! Open your DMs to grab the link 🙌&#10;All yours! Just dropped a quick message in your DMs 💌" required></textarea>
            </div>
          </div>

          <div class="wf-step">
            <div class="wf-step-title">
              <span class="wf-step-num">3</span>
              <span>Private Reply Consent Prompt (Fixes Meta Error #230)</span>
            </div>
            <div class="form-grid">
              <div class="field">
                <label for="wfConsentPrompt">Consent Message</label>
                <input id="wfConsentPrompt" type="text" value="Hey there! 👋 So glad you stopped by — tap below and I'll send the link straight to you!" required />
              </div>
              <div class="field">
                <label for="wfConsentBtnTitle">Quick Reply Button Label (max 20 chars)</label>
                <input id="wfConsentBtnTitle" type="text" maxlength="20" value="Yes, send it! 🙌" required />
              </div>
            </div>
          </div>

          <div class="wf-step">
            <div class="wf-step-title">
              <span class="wf-step-num">4</span>
              <span>Follow &amp; Telegram Gate → Final CTA DM Delivery</span>
            </div>
            <div class="form-grid">
              <div class="field">
                <label for="wfDmSuccessText">DM Success Message (shown after greeting)</label>
                <input id="wfDmSuccessText" type="text" placeholder="Welcome in! Here's the link I promised you 👇" required />
              </div>
              <div class="field">
                <label for="wfDmBtnTitle">DM CTA Button Label (max 20 chars)</label>
                <input id="wfDmBtnTitle" type="text" maxlength="20" value="Open Link" required />
              </div>
              <div class="field">
                <label for="wfDmUrl">Destination Link URL</label>
                <input id="wfDmUrl" type="url" placeholder="https://example.com/resource" required />
              </div>
              <div class="field">
                <label for="wfTelegramUrl">Telegram Channel URL (optional CTA button)</label>
                <input id="wfTelegramUrl" type="url" placeholder="https://t.me/yourchannel" />
              </div>
            </div>
            <div class="actions-row" style="margin-top: 10px; justify-content: space-between;">
              <label class="checkbox-row">
                <input id="wfRequireFollow" type="checkbox" checked />
                Verify user follows account (<code>is_user_follow_business</code>) before sending link
              </label>
              <label class="checkbox-row">
                <input id="wfIsActive" type="checkbox" checked />
                Workflow Active
              </label>
            </div>
          </div>

          <div id="wfCloneBar" class="media-workflow-box" style="display: none;">
            <div class="actions-row" style="justify-content: space-between;">
              <strong>Clone this workflow to another post:</strong>
              <div class="actions-row">
                <select id="wfCloneTargetSelect" class="select-input"></select>
                <button id="wfCloneBtn" type="button" class="btn btn-sm">Clone Workflow</button>
              </div>
            </div>
          </div>

          <div class="actions-row" style="justify-content: flex-end;">
            <button id="cancelWorkflowBtn" type="button" class="btn">Cancel</button>
            <button id="wfSubmitBtn" type="submit" class="btn btn-primary">Save Connected Workflow</button>
          </div>
        </form>
      </div>
    </div>

    <script type="module" src="/public/dashboard.js"></script>
  `;

  return layout('Dashboard', body, {
    appName: config.legal.appName,
    showDashboardLink: true,
    showLogout: true,
  });
}

export function renderPrivacyPolicyPage(config) {
  const body = `
    <article class="card">
      <h1>Privacy Policy</h1>
      <p class="muted">Last updated: ${new Date().toISOString().slice(0, 10)}</p>
      <p>
        <strong>${esc(config.legal.appName)}</strong> ("we", "our", or "the Service"), operated by
        ${esc(config.legal.companyName)}, provides creator-authorized Instagram Business automation
        using the official Meta Instagram API.
      </p>
      <h3>1. Data We Collect</h3>
      <ul>
        <li><strong>Instagram Account Identifiers &amp; OAuth Tokens:</strong> Your Instagram user ID, username, and stored OAuth access token solely to perform actions you configure.</li>
        <li><strong>Synced Post Metadata:</strong> Your published post IDs, captions, thumbnails, and permalinks cached in your dashboard so you can attach automation workflows.</li>
        <li><strong>Webhook Event Metadata:</strong> Comment IDs, comment text, sender Instagram-scoped IDs (IGSID), message IDs, and follow status (<code>is_user_follow_business</code>) processed in real time to fulfill your Comment-to-DM workflows and prevent duplicate messages.</li>
        <li><strong>Scheduled Media Assets:</strong> Video files and captions placed in your configured queue directory for scheduled Reel publishing.</li>
      </ul>
      <h3>2. How We Use Data</h3>
      <p>
        We do not sell, rent, or share your Instagram data with third parties, and we do not send data to external AI/LLM providers.
        Data is used strictly to authenticate your Instagram account, reply to comments/DMs per your workflows, and publish Reels you schedule.
      </p>
      <h3>3. Data Retention &amp; Deletion</h3>
      <p>
        You may disconnect your Instagram account at any time from the Dashboard, or submit a data deletion request via our
        <a href="/data-deletion">Data Deletion endpoint</a>. All stored tokens and account records are immediately deleted upon request.
      </p>
      <h3>4. Contact</h3>
      <p>Questions about this Privacy Policy? Contact <a href="mailto:${esc(config.legal.supportEmail)}">${esc(config.legal.supportEmail)}</a>.</p>
    </article>
  `;
  return layout('Privacy Policy', body, { appName: config.legal.appName });
}

export function renderTermsPage(config) {
  const body = `
    <article class="card">
      <h1>Terms of Service</h1>
      <p class="muted">Last updated: ${new Date().toISOString().slice(0, 10)}</p>
      <p>
        By connecting an Instagram Business or Creator account to <strong>${esc(config.legal.appName)}</strong>,
        you agree to comply with Meta's Platform Terms, Instagram Community Guidelines, and Messaging Policies.
      </p>
      <h3>1. Authorized Use</h3>
      <p>
        You represent that you own or have explicit authorization to manage the connected Instagram account
        and all media, captions, links, and automated replies configured in the Service.
      </p>
      <h3>2. Prohibited Conduct</h3>
      <p>
        You may not use this Service for unsolicited spam, deceptive links, or unauthorized data scraping.
        Automated Direct Messages are sent strictly in response to user comments and explicit quick-reply consent.
      </p>
      <h3>3. Limitation of Liability</h3>
      <p>
        The Service is provided "as is" without warranties of any kind. ${esc(config.legal.companyName)} is not
        responsible for Meta API outages, rate limits, or policy changes.
      </p>
      <h3>4. Contact</h3>
      <p>Support: <a href="mailto:${esc(config.legal.supportEmail)}">${esc(config.legal.supportEmail)}</a>.</p>
    </article>
  `;
  return layout('Terms of Service', body, { appName: config.legal.appName });
}

export function renderDataDeletionPage(config, { code = null, record = null } = {}) {
  let statusBlock = '';
  if (code) {
    if (record) {
      statusBlock = `
        <div class="alert alert-info">
          <strong>Confirmation Code:</strong> <code>${esc(record.confirmation_code)}</code><br />
          <strong>Status:</strong> ${esc(record.status)}<br />
          <strong>Processed At:</strong> ${esc(record.requested_at)} UTC
        </div>
      `;
    } else {
      statusBlock = `
        <div class="alert alert-error">
          No data deletion request was found for confirmation code <code>${esc(code)}</code>.
        </div>
      `;
    }
  }

  const body = `
    <article class="card">
      <h1>User Data Deletion Instructions &amp; Status</h1>
      ${statusBlock}
      <p>
        <strong>${esc(config.legal.appName)}</strong> respects your privacy and supports Meta's automated
        Data Deletion Request Callback at <code>POST /data-deletion</code>.
      </p>
      <h3>How to Delete Your Data</h3>
      <ol>
        <li>Open the <strong>Dashboard</strong> and click <strong>Disconnect</strong> to immediately erase your OAuth tokens and account record.</li>
        <li>Or remove the app from your Instagram settings under <em>Apps and Websites</em>; Meta will automatically notify our <code>/data-deletion</code> callback and provide a confirmation code.</li>
        <li>For manual deletion requests, email <a href="mailto:${esc(config.legal.supportEmail)}">${esc(config.legal.supportEmail)}</a> with your Instagram username.</li>
      </ol>
    </article>
  `;
  return layout('Data Deletion', body, { appName: config.legal.appName });
}
