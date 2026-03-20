console.log("🚀 LeapHeal Extension is loaded!");

const API_BASE = "http://localhost:3005";

// ─── 1. Detect Jenkins Failure ───
function isJenkinsFailure() {
  const failureIcon = document.querySelector(
    'img[src*="error"], .icon-error, .build-status-icon__outer .icon-red'
  );
  const stageFailure = document.body.innerText.toLowerCase().includes("failed");
  return !!(failureIcon || stageFailure);
}

// ─── 2. Scrape Logs (raw plain-text via /consoleText) ───
function getBuildBaseUrl() {
  const clean = window.location.href.split(/[?#]/)[0];
  return clean
    .replace(/\/(console|parameters|configure|pipeline-overview|status)\/?$/, "")
    .replace(/\/$/, "");
}

async function scrapeLogs() {
  const logUrl = `${getBuildBaseUrl()}/consoleText`;
  console.log("LeapHeal: Fetching raw logs from:", logUrl);
  try {
    const resp = await fetch(logUrl);
    if (!resp.ok) throw new Error(`Jenkins returned ${resp.status}`);
    const text = await resp.text();
    const logs = text.slice(-8000);
    console.log("LeapHeal: Log slice length:", logs.length);
    return logs;
  } catch (e) {
    console.error("LeapHeal: Log scrape failed:", e);
    return "";
  }
}

// ─── 3. State ───
let STATE = {
  errors: [],
  logs: "",
  summary: "",
  healthScore: 0,
  loading: false,
  activeTab: "critical",
  chatMessages: [],
  chatLoading: false,
  panelOpen: false,
  expandedError: null,
  explainLoading: null,
  explanations: {},
};

// ─── 4. Severity / Category Config ───
const SEV = {
  critical: { bg: "#FEE2E2", border: "#EF4444", dot: "🔴", label: "CRITICAL" },
  warning:  { bg: "#FEF3C7", border: "#F59E0B", dot: "🟡", label: "WARNING" },
  info:     { bg: "#DBEAFE", border: "#3B82F6", dot: "🔵", label: "INFO" },
};
const CAT_ICON = {
  dependency: "📦", build: "🔨", test: "🧪", deploy: "🚀", config: "⚙️",
  network: "🌐", permission: "🔒", timeout: "⏱️", memory: "💾", syntax: "📝",
};

// ─── 5. API Calls ───
async function callHeal(logs) {
  const r = await fetch(`${API_BASE}/heal`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ logs }),
  });
  if (!r.ok) throw new Error(`Proxy server returned ${r.status}`);
  return r.json();
}

async function callExplain(error, logContext) {
  const r = await fetch(`${API_BASE}/explain`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ error, logContext }),
  });
  return r.json();
}

async function callChat(question, errors, logs) {
  const r = await fetch(`${API_BASE}/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ question, errors, logs }),
  });
  return r.json();
}

async function callApplyFix(error) {
  const r = await fetch(`${API_BASE}/apply-fix`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      codeChange: error.codeChange,
      errorType: `${error.category} — ${error.fix_summary}`,
      explanation: error.root_cause,
      buildUrl: window.location.href,
    }),
  });
  if (!r.ok) throw new Error(`apply-fix returned ${r.status}`);
  return r.json();
}

// ─── 6. Helpers ───
function esc(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function showToast(html) {
  const toast = document.createElement("div");
  toast.className = "lh-toast";
  toast.innerHTML = html;
  document.body.appendChild(toast);
  setTimeout(() => toast.remove(), 6000);
}

// ─── 7. Render Panel ───
function render() {
  let panel = document.getElementById("jac-panel");
  if (!panel) {
    panel = document.createElement("div");
    panel.id = "jac-panel";
    document.body.appendChild(panel);
  }

  if (!STATE.panelOpen) {
    const critCount = STATE.errors.filter((e) => e.severity === "critical").length;
    panel.innerHTML = `
      <div id="jac-fab" title="Open Jenkins AI Co-pilot">
        🤖
        ${critCount > 0 ? `<span class="jac-badge">${critCount}</span>` : ""}
      </div>`;
    document.getElementById("jac-fab").onclick = () => {
      STATE.panelOpen = true;
      render();
    };
    return;
  }

  const { errors, summary, healthScore, loading, activeTab } = STATE;
  const critical = errors.filter((e) => e.severity === "critical").length;
  const warnings = errors.filter((e) => e.severity === "warning").length;
  const infos    = errors.filter((e) => e.severity === "info").length;
  const autoFixable = errors.filter((e) => e.codeChange && e.codeChange.file).length;
  const hColor = healthScore >= 70 ? "#10B981" : healthScore >= 40 ? "#F59E0B" : "#EF4444";
  const hLabel = healthScore >= 70 ? "Healthy" : healthScore >= 40 ? "Needs Attention" : "Critical";

  const cats = {};
  errors.forEach((e) => (cats[e.category] = (cats[e.category] || 0) + 1));
  const catStr = Object.entries(cats).sort((a, b) => b[1] - a[1]).map(([c, n]) => `${c}(${n})`).join(" · ");

  panel.innerHTML = `
    <div class="jac-sidebar">
      <!-- Top Bar -->
      <div class="jac-topbar">
        <div class="jac-topbar-left">
          <span style="font-size:16px">🤖</span>
          <span class="jac-title">Jenkins AI Co-pilot</span>
          <span class="jac-powered">Powered by Claude</span>
        </div>
        <div class="jac-topbar-right">
          <button id="jac-reanalyze" class="jac-btn-sm" ${loading ? "disabled" : ""}>
            ${loading ? "⏳" : "🔄"} Re-analyze
          </button>
          <button id="jac-minimize" class="jac-btn-sm">─</button>
        </div>
      </div>

      ${loading
        ? `<div class="jac-loading">
            <div style="font-size:32px;margin-bottom:12px">🤖</div>
            <div style="font-weight:600">Analyzing build log with AI...</div>
            <div style="font-size:11px;color:#9CA3AF;margin-top:4px">Identifying errors · Finding root causes · Generating fixes</div>
          </div>`
        : `
      <div class="jac-body">
        <!-- Dashboard -->
        <div class="jac-dashboard">
          <div class="jac-dash-header">
            <span style="font-weight:700;font-size:14px">Build Analysis</span>
            <button id="jac-chat-toggle" class="jac-btn-chat">💬 Ask AI</button>
          </div>
          <div class="jac-stats-grid">
            <div class="jac-stat">
              <div class="jac-stat-num" style="color:${hColor}">${healthScore}</div>
              <div class="jac-stat-label">Health Score</div>
              <div class="jac-stat-tag" style="background:${hColor}22;color:${hColor}">${hLabel}</div>
            </div>
            <div class="jac-stat">
              <div class="jac-stat-num">${errors.length}</div>
              <div class="jac-stat-label">Total Issues</div>
              <div class="jac-stat-counts">
                ${critical ? `<span style="color:#FCA5A5">🔴 ${critical}</span>` : ""}
                ${warnings ? `<span style="color:#FCD34D">🟡 ${warnings}</span>` : ""}
                ${infos    ? `<span style="color:#93C5FD">🔵 ${infos}</span>` : ""}
              </div>
            </div>
            <div class="jac-stat">
              <div class="jac-stat-num" style="color:#34D399">${autoFixable}</div>
              <div class="jac-stat-label">Auto-fixable</div>
              <div class="jac-stat-tag" style="background:#DCFCE722;color:#166534">${errors.length > 0 ? Math.round((autoFixable / errors.length) * 100) : 0}% of issues</div>
            </div>
            <div class="jac-stat">
              <div class="jac-stat-num" style="font-size:14px">${catStr.split(" · ")[0] || "—"}</div>
              <div class="jac-stat-label">Top Issue</div>
              <div style="font-size:9px;color:#A5B4FC;margin-top:2px">${catStr || "—"}</div>
            </div>
          </div>
          ${summary ? `<div class="jac-summary">💡 <strong>AI:</strong> ${esc(summary)}</div>` : ""}
        </div>

        <!-- Chat Panel (hidden by default) -->
        <div id="jac-chat-panel" class="jac-chat-panel" style="display:none">
          <div class="jac-chat-title">💬 Ask anything about this build <span style="font-size:10px;color:#9CA3AF">Powered by Claude</span></div>
          <div id="jac-chat-messages" class="jac-chat-messages">
            <div class="jac-chat-hint">Try: "What caused this build to fail?" or "Generate a fix script for all errors"</div>
          </div>
          <div class="jac-chat-input-row">
            <input id="jac-chat-input" class="jac-chat-input" placeholder="Ask about errors, get fixes..." />
            <button id="jac-chat-send" class="jac-btn-send">Send</button>
          </div>
        </div>

        <!-- Tabs -->
        <div class="jac-tabs">
          ${critical > 0 ? `<button class="jac-tab ${activeTab === "critical" ? "active" : ""}" data-tab="critical">🔴 Errors (${critical})</button>` : ""}
          ${warnings > 0 ? `<button class="jac-tab ${activeTab === "warnings" ? "active" : ""}" data-tab="warnings">🟡 Warnings (${warnings})</button>` : ""}
          ${infos > 0 ? `<button class="jac-tab ${activeTab === "info" ? "active" : ""}" data-tab="info">🔵 Info (${infos})</button>` : ""}
          <button class="jac-tab ${activeTab === "bulkfix" ? "active" : ""}" data-tab="bulkfix">🛠️ Bulk Fix</button>
        </div>

        <!-- Errors Tab (Critical) -->
        <div id="jac-tab-critical" class="jac-tab-content" style="display:${activeTab === "critical" ? "block" : "none"}">
          ${critical === 0
            ? `<div class="jac-empty">
                <div style="font-size:32px;margin-bottom:8px">✅</div>
                <div style="font-weight:600;color:#10B981">No critical errors!</div>
              </div>`
            : renderErrorCards(errors, "critical")
          }
        </div>

        <!-- Warnings Tab -->
        <div id="jac-tab-warnings" class="jac-tab-content" style="display:${activeTab === "warnings" ? "block" : "none"}">
          ${warnings === 0
            ? `<div class="jac-empty">
                <div style="font-size:32px;margin-bottom:8px">👍</div>
                <div style="font-weight:600;color:#F59E0B">No warnings!</div>
              </div>`
            : renderErrorCards(errors, "warning")
          }
        </div>

        <!-- Info Tab -->
        <div id="jac-tab-info" class="jac-tab-content" style="display:${activeTab === "info" ? "block" : "none"}">
          ${infos === 0
            ? `<div class="jac-empty">
                <div style="font-size:32px;margin-bottom:8px">ℹ️</div>
                <div style="font-weight:600;color:#3B82F6">No info items!</div>
              </div>`
            : renderErrorCards(errors, "info")
          }
        </div>

        <!-- Bulk Fix Tab -->
        <div id="jac-tab-bulkfix" class="jac-tab-content" style="display:${activeTab === "bulkfix" ? "block" : "none"}">
          <div class="jac-bulkfix-header">
            <span style="font-size:12px;font-weight:600;color:#374151">
              Auto-generated fix script (${errors.filter((e) => e.fix_type === "command" || e.fix_type === "config").length} fixes)
            </span>
            <button id="jac-copy-bulk" class="jac-btn-copy-bulk">📋 Copy Script</button>
          </div>
          <pre class="jac-bulk-code">${esc(generateBulkScript(errors))}</pre>
        </div>
      </div>`
      }
    </div>`;

  bindEvents();
}

function renderErrorCards(errors, severity) {
  return errors
    .map((e, i) => ({ e, i }))
    .filter(({ e }) => e.severity === severity)
    .map(({ e, i }) => `
      <div class="jac-card" style="border-left:4px solid ${(SEV[e.severity] || SEV.info).border}">
        <div class="jac-card-header">
          <div class="jac-card-tags">
            <span class="jac-sev-tag" style="background:${(SEV[e.severity] || SEV.info).bg};color:${(SEV[e.severity] || SEV.info).border}">
              ${(SEV[e.severity] || SEV.info).dot} ${(SEV[e.severity] || SEV.info).label}
            </span>
            <span class="jac-cat-tag">${CAT_ICON[e.category] || "❓"} ${esc(e.category)}</span>
          </div>
          <span class="jac-confidence">${Math.round((e.confidence || 0) * 100)}%</span>
        </div>
        <div class="jac-section-label">What broke</div>
        <pre class="jac-error-line">${esc(e.error_line)}</pre>
        <div class="jac-root-cause"><strong>Why:</strong> ${esc(e.root_cause)}</div>
        <div class="jac-fix-box">
          <div class="jac-fix-header">
            <span class="jac-fix-title">✅ ${esc(e.fix_summary)}</span>
            <span class="jac-fix-type">${esc(e.fix_type)}</span>
          </div>
          <div class="jac-fix-code-wrap">
            <pre class="jac-fix-code">${esc(e.fix_code)}</pre>
            <button class="jac-copy-btn" data-copy="${esc(e.fix_code)}">Copy</button>
          </div>
        </div>
        ${e.codeChange && e.codeChange.file ? `
        <div class="jac-diff-section">
          <div class="jac-section-label">📄 File to change: <code>${esc(e.codeChange.file)}</code></div>
          <div class="lh-diff-grid">
            <div>
              <div class="lh-diff-header lh-before">Before</div>
              <pre class="jac-diff-pre">${esc(e.codeChange.before)}</pre>
            </div>
            <div>
              <div class="lh-diff-header lh-after">After</div>
              <pre class="jac-diff-pre">${esc(e.codeChange.after)}</pre>
            </div>
          </div>
          <button class="jac-autofix-btn" data-idx="${i}">🚀 Open Auto-Fix PR</button>
        </div>` : ""}
        <div class="jac-card-actions">
          <button class="jac-explain-btn" data-idx="${i}">
            ${STATE.explainLoading === i ? "⏳ Analyzing..." : "🔍 Explain More"}
          </button>
        </div>
        ${STATE.explanations[i]
          ? `<div class="jac-explanation">${esc(STATE.explanations[i])}</div>`
          : ""}
      </div>`).join("");
}

function generateBulkScript(errors) {
  const fixable = errors.filter((e) => e.fix_type === "command" || e.fix_type === "config");
  if (!fixable.length) return "# No auto-fixable errors found";
  let s = `#!/bin/bash\n# Jenkins AI Co-pilot — Auto-Fix Script\n# Generated: ${new Date().toISOString()}\n# Fixes: ${fixable.length} issues\n\nset -e\n\n`;
  fixable.forEach((e, i) => {
    s += `# --- Fix ${i + 1}: ${e.fix_summary} ---\n# Severity: ${e.severity} | Category: ${e.category}\n${e.fix_code}\n\n`;
  });
  s += `echo "✅ All ${fixable.length} fixes applied!"`;
  return s;
}

// ─── 8. Event Binding ───
function bindEvents() {
  // Minimize
  const minBtn = document.getElementById("jac-minimize");
  if (minBtn) minBtn.onclick = () => { STATE.panelOpen = false; render(); };

  // Re-analyze
  const reBtn = document.getElementById("jac-reanalyze");
  if (reBtn) reBtn.onclick = () => runAnalysis();

  // Tab switching
  document.querySelectorAll(".jac-tab").forEach((btn) => {
    btn.onclick = () => { STATE.activeTab = btn.dataset.tab; render(); };
  });

  // Copy buttons
  document.querySelectorAll(".jac-copy-btn").forEach((btn) => {
    btn.onclick = () => {
      navigator.clipboard.writeText(btn.dataset.copy);
      btn.textContent = "✓ Copied!";
      btn.style.background = "#10B981";
      setTimeout(() => { btn.textContent = "Copy"; btn.style.background = ""; }, 1500);
    };
  });

  // Copy bulk
  const bulkBtn = document.getElementById("jac-copy-bulk");
  if (bulkBtn) bulkBtn.onclick = () => {
    navigator.clipboard.writeText(generateBulkScript(STATE.errors));
    bulkBtn.textContent = "✓ Copied!";
    setTimeout(() => (bulkBtn.textContent = "📋 Copy Script"), 1500);
  };

  // Explain More
  document.querySelectorAll(".jac-explain-btn").forEach((btn) => {
    btn.onclick = async () => {
      const idx = parseInt(btn.dataset.idx);
      if (STATE.explanations[idx]) { delete STATE.explanations[idx]; render(); return; }
      STATE.explainLoading = idx;
      render();
      try {
        const error = STATE.errors[idx];
        const logIdx = STATE.logs.indexOf(error.error_line);
        const context = STATE.logs.slice(
          Math.max(0, logIdx - 300),
          Math.min(STATE.logs.length, logIdx + error.error_line.length + 300)
        );
        const data = await callExplain(error, context);
        STATE.explanations[idx] = data.explanation;
      } catch (e) {
        STATE.explanations[idx] = "Failed to get explanation. Try again.";
      }
      STATE.explainLoading = null;
      render();
    };
  });

  // Auto-fix PR buttons (per error)
  document.querySelectorAll(".jac-autofix-btn").forEach((btn) => {
    btn.onclick = async () => {
      const idx = parseInt(btn.dataset.idx);
      const error = STATE.errors[idx];
      btn.innerText = "⏳ Creating PR...";
      btn.disabled = true;
      try {
        const result = await callApplyFix(error);
        if (result.prUrl) {
          btn.innerText = "✅ PR Created!";
          showToast(`PR opened: <a href="${result.prUrl}" target="_blank">View on GitHub →</a>`);
        } else {
          throw new Error(result.error || "Unknown error");
        }
      } catch (err) {
        console.error("AutoFix Error:", err);
        btn.innerText = "❌ Failed — check console";
        btn.disabled = false;
      }
    };
  });

  // Chat toggle
  const chatToggle = document.getElementById("jac-chat-toggle");
  if (chatToggle) chatToggle.onclick = () => {
    const p = document.getElementById("jac-chat-panel");
    if (p) p.style.display = p.style.display === "none" ? "block" : "none";
  };

  // Chat send
  const chatSend = document.getElementById("jac-chat-send");
  const chatInput = document.getElementById("jac-chat-input");
  const sendChat = async () => {
    if (!chatInput || !chatInput.value.trim() || STATE.chatLoading) return;
    const q = chatInput.value.trim();
    chatInput.value = "";
    STATE.chatMessages.push({ role: "user", content: q });
    STATE.chatLoading = true;
    renderChat();
    try {
      const data = await callChat(q, STATE.errors, STATE.logs);
      STATE.chatMessages.push({ role: "ai", content: data.answer });
    } catch (e) {
      STATE.chatMessages.push({ role: "ai", content: "Error: " + e.message });
    }
    STATE.chatLoading = false;
    renderChat();
  };
  if (chatSend) {
    chatSend.onclick = sendChat;
    chatSend.disabled = STATE.chatLoading;
    if (STATE.chatLoading) chatSend.textContent = "⏳";
  }
  if (chatInput) {
    chatInput.onkeydown = (e) => { if (e.key === "Enter") sendChat(); };
    chatInput.disabled = STATE.chatLoading;
    if (STATE.chatLoading) chatInput.placeholder = "AI is thinking...";
  }
}

function renderChat() {
  const container = document.getElementById("jac-chat-messages");
  if (!container) return;
  let html = "";
  if (STATE.chatMessages.length === 0) {
    html = `<div class="jac-chat-hint">Try: "What caused this build to fail?" or "Generate a fix script"</div>`;
  } else {
    STATE.chatMessages.forEach((m) => {
      const isUser = m.role === "user";
      html += `<div class="jac-chat-msg ${isUser ? "jac-chat-user" : "jac-chat-ai"}">
        <strong style="font-size:10px;color:${isUser ? "#4F46E5" : "#10B981"}">${isUser ? "You" : "AI Co-pilot"}:</strong>
        <div style="margin-top:2px;white-space:pre-wrap">${esc(m.content)}</div>
      </div>`;
    });
    if (STATE.chatLoading) {
      html += `<div class="jac-chat-typing">
        <span></span><span></span><span></span>
        <span style="margin-left:4px;font-size:11px;width:auto;height:auto;background:none;animation:none">AI is thinking...</span>
      </div>`;
    }
  }
  container.innerHTML = html;
  container.scrollTop = container.scrollHeight;
}

// ─── 9. Main Analysis ───
async function runAnalysis() {
  STATE.loading = true;
  STATE.errors = [];
  STATE.explanations = {};
  STATE.chatMessages = [];
  render();

  const logs = await scrapeLogs();
  STATE.logs = logs;

  if (!logs) {
    STATE.loading = false;
    STATE.summary = "Could not scrape build logs.";
    STATE.healthScore = 0;
    render();
    return;
  }

  try {
    const data = await callHeal(logs);
    STATE.errors = data.errors || [];
    STATE.summary = data.summary || "";
    STATE.healthScore = data.health_score ?? 0;
    // Auto-select first non-empty tab
    const hasCritical = STATE.errors.some((e) => e.severity === "critical");
    const hasWarning  = STATE.errors.some((e) => e.severity === "warning");
    const hasInfo     = STATE.errors.some((e) => e.severity === "info");
    STATE.activeTab = hasCritical ? "critical" : hasWarning ? "warnings" : hasInfo ? "info" : "bulkfix";
  } catch (e) {
    console.error("LeapHeal: Analysis failed:", e);
    STATE.summary = "Analysis failed: " + e.message;
    STATE.healthScore = 0;
  }

  STATE.loading = false;
  render();
}

// ─── 10. Init ───
function init() {
  if (isJenkinsFailure()) {
    STATE.panelOpen = false;
    render();
    runAnalysis().then(() => {
      if (STATE.errors.length > 0) {
        STATE.panelOpen = true;
        render();
      }
    });
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", init);
} else {
  init();
}
