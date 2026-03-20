require("dotenv").config();
const express = require("express");
const cors = require("cors");
const Anthropic = require("@anthropic-ai/sdk");

const app = express();
app.use(cors());
app.use(express.json({ limit: "1mb" }));

const anthropic = new Anthropic({ apiKey: process.env.CLAUDE_API_KEY });

// ─────────────────────────────────────────────────────────
// POST /heal  — Analyze Jenkins logs with Claude
// ─────────────────────────────────────────────────────────
app.post("/heal", async (req, res) => {
  const { logs } = req.body;
  if (!logs) return res.status(400).json({ error: "No logs provided" });

  // Always trim to last 8000 chars — errors are at the tail
  const trimmedLogs = logs.slice(-8000);

  try {
    const msg = await anthropic.messages.create({
      model: "claude-sonnet-4-5",
      max_tokens: 1500,
      system: `You are a CI/CD build failure analyst for a TypeScript/React frontend monorepo.
Given Jenkins console logs, identify the root cause and return ONLY a valid JSON object — no markdown, no backticks, no commentary.

JSON shape:
{
  "errorType": "short label, e.g. TypeScript Error / ESLint / Missing Dependency",
  "explanation": "1-3 sentence plain-English description of what broke and why",
  "suggestedFix": "step-by-step fix instructions as a plain string",
  "codeChange": {
    "file": "relative path to the file, e.g. src/components/Foo.tsx",
    "before": "the exact broken code snippet",
    "after": "the corrected code snippet"
  }
}

If no single-file code change is applicable (e.g. dependency issue), set codeChange to null.`,
      messages: [{ role: "user", content: `Analyze these Jenkins logs:\n\n${trimmedLogs}` }],
    });

    const rawText = msg.content[0].text.trim();
    console.log("--- CLAUDE RAW OUTPUT ---\n", rawText, "\n---");

    const result = parseJson(rawText);
    res.json(result);

  } catch (err) {
    console.error("SERVER ERROR:", err.message);
    res.status(500).json({
      errorType: "Server Error",
      explanation: "Failed to analyze logs.",
      suggestedFix: err.message,
      codeChange: null,
    });
  }
});

// ─────────────────────────────────────────────────────────
// POST /apply-fix  — Open a GitHub PR with Claude's fix
// ─────────────────────────────────────────────────────────
app.post("/apply-fix", async (req, res) => {
  const { codeChange, errorType, explanation, buildUrl } = req.body;

  if (!codeChange?.file || !codeChange.after) {
    return res.status(400).json({ error: "No valid codeChange provided" });
  }

  const {
    GITHUB_TOKEN,
    GITHUB_OWNER,   // e.g. "leapfinance"
    GITHUB_REPO,    // e.g. "frontend-monorepo"
    BASE_BRANCH,    // e.g. "main" or "develop"
  } = process.env;

  if (!GITHUB_TOKEN || !GITHUB_OWNER || !GITHUB_REPO) {
    return res.status(500).json({ error: "Missing GitHub env vars (GITHUB_TOKEN, GITHUB_OWNER, GITHUB_REPO)" });
  }

  const baseBranch = BASE_BRANCH || "main";
  const fixBranch  = `leapheal/fix-${Date.now()}`;
  const apiBase    = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}`;
  const headers    = {
    Authorization: `Bearer ${GITHUB_TOKEN}`,
    Accept: "application/vnd.github+json",
    "Content-Type": "application/json",
    "X-GitHub-Api-Version": "2022-11-28",
  };

  try {
    // 1. Get SHA of base branch HEAD
    const branchRes = await fetch(`${apiBase}/git/ref/heads/${baseBranch}`, { headers });
    if (!branchRes.ok) throw new Error(`Could not fetch base branch: ${branchRes.status}`);
    const { object: { sha: baseSha } } = await branchRes.json();

    // 2. Create new branch
    const createBranchRes = await fetch(`${apiBase}/git/refs`, {
      method: "POST",
      headers,
      body: JSON.stringify({ ref: `refs/heads/${fixBranch}`, sha: baseSha }),
    });
    if (!createBranchRes.ok) throw new Error(`Could not create branch: ${createBranchRes.status}`);

    // 3. Get current file SHA (needed for update)
    const fileRes = await fetch(`${apiBase}/contents/${codeChange.file}?ref=${baseBranch}`, { headers });
    if (!fileRes.ok) throw new Error(`Could not fetch file ${codeChange.file}: ${fileRes.status}`);
    const fileData = await fileRes.json();

    // 4. Get current file content and apply the fix
    const currentContent = Buffer.from(fileData.content, "base64").toString("utf8");
    if (!currentContent.includes(codeChange.before)) {
      throw new Error(`Could not locate the 'before' snippet in ${codeChange.file}. The file may have changed.`);
    }
    const newContent = currentContent.replace(codeChange.before, codeChange.after);
    const newContentBase64 = Buffer.from(newContent).toString("base64");

    // 5. Commit the fix
    const commitMessage = `fix: ${errorType || "LeapHeal auto-fix"}\n\n${explanation}\n\nTriggered by: ${buildUrl || "LeapHeal"}`;
    const updateRes = await fetch(`${apiBase}/contents/${codeChange.file}`, {
      method: "PUT",
      headers,
      body: JSON.stringify({
        message: commitMessage,
        content: newContentBase64,
        sha: fileData.sha,
        branch: fixBranch,
      }),
    });
    if (!updateRes.ok) {
      const errBody = await updateRes.json();
      throw new Error(`Could not commit fix: ${JSON.stringify(errBody)}`);
    }

    // 6. Open the PR
    const prRes = await fetch(`${apiBase}/pulls`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        title: `[LeapHeal] Fix: ${errorType || "Build failure"}`,
        body: `## 🩺 LeapHeal Auto-Fix\n\n**Error type:** ${errorType}\n\n**What broke:**\n${explanation}\n\n**File changed:** \`${codeChange.file}\`\n\n**Jenkins build:** ${buildUrl || "N/A"}\n\n---\n*Created automatically by LeapHeal*`,
        head: fixBranch,
        base: baseBranch,
      }),
    });
    if (!prRes.ok) {
      const errBody = await prRes.json();
      throw new Error(`Could not create PR: ${JSON.stringify(errBody)}`);
    }

    const pr = await prRes.json();
    console.log("LeapHeal: PR created →", pr.html_url);
    res.json({ prUrl: pr.html_url, branch: fixBranch });

  } catch (err) {
    console.error("APPLY-FIX ERROR:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────

/** Robustly extract JSON from Claude's response, even if wrapped in markdown fences */
function parseJson(text) {
  // Try 1: clean JSON (ideal case)
  try { return JSON.parse(text); } catch (_) { /* fall through */ }

  // Try 2: strip ```json ... ``` fences
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
  if (fenced) {
    try { return JSON.parse(fenced[1]); } catch (_) { /* fall through */ }
  }

  // Try 3: find outermost { ... }
  const first = text.indexOf("{");
  const last  = text.lastIndexOf("}");
  if (first !== -1 && last !== -1) {
    try { return JSON.parse(text.substring(first, last + 1)); } catch (_) { /* fall through */ }
  }

  throw new Error("Could not parse JSON from Claude response");
}

app.listen(process.env.PORT || 3005, () =>
  console.log(`🩺 LeapHeal Proxy running on http://localhost:${process.env.PORT || 3005}`)
);