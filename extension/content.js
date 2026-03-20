console.log("🚀 LeapHeal Extension is loaded!");

// --- Idempotent boot: wait for DOM then check once ---
function boot() {
  if (document.getElementById("leap-heal-btn")) return; // already injected
  if (isJenkinsFailure()) {
    console.log("LeapHeal: Build failure detected, injecting heal button");
    injectHealButton();
  }
}

function isJenkinsFailure() {
  const failureIcon = document.querySelector(
    'img[src*="error"], .icon-error, .build-status-icon__outer .icon-red'
  );
  const stageFailure = document.body.innerText.toLowerCase().includes("failed");
  return !!(failureIcon || stageFailure);
}

// Run after DOM is ready (handles dynamic Jenkins pages)
if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", boot);
} else {
  boot();
}

// ─────────────────────────────────────────────
// HEAL BUTTON
// ─────────────────────────────────────────────
function injectHealButton() {
  const btn = document.createElement("button");
  btn.id = "leap-heal-btn";
  btn.innerHTML = "✨ Heal with Claude";
  document.body.appendChild(btn);

  btn.onclick = async () => {
    btn.innerText = "🔍 Fetching Logs...";
    btn.disabled = true;

    try {
      // ✅ FIX: Use /consoleText for raw plain-text logs (not the HTML page)
      const buildBaseUrl = getBuildBaseUrl();
      const logUrl = `${buildBaseUrl}/consoleText`;
      console.log("LeapHeal: Fetching raw logs from:", logUrl);

      const logResponse = await fetch(logUrl);
      if (!logResponse.ok) throw new Error(`Jenkins returned ${logResponse.status} for logs`);

      const fullLogs = await logResponse.text();
      // Last 8000 chars — errors are always at the tail
      const slicedLogs = fullLogs.slice(-8000);
      console.log("LeapHeal: Log slice length:", slicedLogs.length);

      btn.innerText = "🤖 Claude is thinking...";

      const response = await fetch("http://localhost:3005/heal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ logs: slicedLogs }),
      });

      if (!response.ok) throw new Error(`Proxy server returned ${response.status}`);

      const data = await response.json();
      showModal(data);

    } catch (err) {
      console.error("LeapHeal Error:", err);
      alert(`LeapHeal failed: ${err.message}\nCheck console (F12) for details.`);
    } finally {
      btn.innerText = "✨ Heal with Claude";
      btn.disabled = false;
    }
  };
}

// ─────────────────────────────────────────────
// HELPERS
// ─────────────────────────────────────────────
function getBuildBaseUrl() {
  // Strips query params, hash, and trailing path segments like /console /parameters
  const clean = window.location.href.split(/[?#]/)[0];
  return clean.replace(/\/(console|parameters|configure|pipeline-overview|status)\/?$/, "").replace(/\/$/, "");
}

// ─────────────────────────────────────────────
// MODAL
// ─────────────────────────────────────────────
function showModal(data) {
  // Remove any existing modal (idempotent)
  document.getElementById("leap-heal-modal")?.remove();

  const { explanation, suggestedFix, errorType, codeChange } = data;

  // Build the "Auto Fix" section only if Claude returned a codeChange
  const autoFixSection = codeChange?.file
    ? `
      <div class="lh-section lh-diff">
        <div class="lh-label">📄 File to change: <code>${codeChange.file}</code></div>
        <div class="lh-diff-grid">
          <div>
            <div class="lh-diff-header lh-before">Before</div>
            <pre><code>${escapeHtml(codeChange.before)}</code></pre>
          </div>
          <div>
            <div class="lh-diff-header lh-after">After</div>
            <pre><code>${escapeHtml(codeChange.after)}</code></pre>
          </div>
        </div>
        <button id="lh-autofix-btn">🚀 Open Auto-Fix PR</button>
      </div>`
    : "";

  const modal = document.createElement("div");
  modal.id = "leap-heal-modal";
  modal.innerHTML = `
    <div class="lh-modal-content">
      <div class="lh-header">
        <span>🩺 Claude's Diagnosis</span>
        <button class="lh-close" id="lh-close-btn">✕</button>
      </div>

      ${errorType ? `<div class="lh-badge">${escapeHtml(errorType)}</div>` : ""}

      <div class="lh-section">
        <div class="lh-label">What broke</div>
        <p>${escapeHtml(explanation)}</p>
      </div>

      <div class="lh-section">
        <div class="lh-label">How to fix it</div>
        <pre><code>${escapeHtml(suggestedFix)}</code></pre>
      </div>

      ${autoFixSection}
    </div>
  `;

  document.body.appendChild(modal);

  // Close handlers
  document.getElementById("lh-close-btn").onclick = () => modal.remove();
  modal.onclick = (e) => { if (e.target === modal) modal.remove(); };

  // Auto-fix handler
  const autoFixBtn = document.getElementById("lh-autofix-btn");
  if (autoFixBtn) {
    autoFixBtn.onclick = () => triggerAutoFix(data, autoFixBtn);
  }
}

// ─────────────────────────────────────────────
// AUTO-FIX → GitHub PR
// ─────────────────────────────────────────────
async function triggerAutoFix(data, btn) {
  btn.innerText = "⏳ Creating PR...";
  btn.disabled = true;

  try {
    const buildUrl = window.location.href;

    const response = await fetch("http://localhost:3005/apply-fix", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        codeChange: data.codeChange,
        errorType: data.errorType,
        explanation: data.explanation,
        buildUrl,
      }),
    });

    if (!response.ok) throw new Error(`apply-fix returned ${response.status}`);

    const result = await response.json();

    if (result.prUrl) {
      btn.innerText = "✅ PR Created!";
      // Show a small toast with the PR link
      showToast(`PR opened: <a href="${result.prUrl}" target="_blank">View on GitHub →</a>`);
    } else {
      throw new Error(result.error || "Unknown error from server");
    }
  } catch (err) {
    console.error("AutoFix Error:", err);
    btn.innerText = "❌ Failed — check console";
    btn.disabled = false;
  }
}

function showToast(html) {
  const toast = document.createElement("div");
  toast.className = "lh-toast";
  toast.innerHTML = html;
  document.body.appendChild(toast);
  setTimeout(() => toast.remove(), 6000);
}

function escapeHtml(str = "") {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}