require("dotenv").config();
const express = require("express");
const cors = require("cors");
const Anthropic = require("@anthropic-ai/sdk");
const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");

const app = express();
app.use(cors());
app.use(express.json({ limit: "1mb" }));

const anthropic = new Anthropic({ apiKey: process.env.CLAUDE_API_KEY });
const PORT = process.env.PORT || 3005;

// ─────────────────────────────────────────────────────────
// POST /heal  — Multi-error structured analysis
// ─────────────────────────────────────────────────────────
app.post("/heal", async (req, res) => {
  const { logs } = req.body;
  if (!logs) return res.status(400).json({ error: "No logs provided" });

  const trimmedLogs = logs.slice(-8000);

  try {
    const msg = await anthropic.messages.create({
      model: "claude-sonnet-4-5",
      max_tokens: 4096,
      system: `You are a CI/CD build failure analyst for a TypeScript/React frontend monorepo at Leap Finance.
Given Jenkins console logs, identify ALL errors and return ONLY a valid JSON object — no markdown, no backticks, no commentary.

JSON shape:
{
  "summary": "One sentence overall diagnosis",
  "health_score": <number 0-100, where 100=perfect build>,
  "errors": [
    {
      "id": <number>,
      "error_line": "The exact error line or message from the log",
      "severity": "critical" | "warning" | "info",
      "category": "dependency" | "build" | "test" | "deploy" | "config" | "network" | "permission" | "timeout" | "memory" | "syntax",
      "root_cause": "One-line plain English explanation of WHY this happened",
      "fix_summary": "One-line description of the fix",
      "fix_code": "The exact command or code change to fix this — must be copy-pasteable",
      "fix_type": "command" | "config" | "code" | "manual",
      "confidence": <number 0.0 to 1.0>,
      "codeChange": {
        "file": "relative path to the file, e.g. src/components/Foo.tsx",
        "before": "the exact broken code snippet",
        "after": "the corrected code snippet"
      }
    }
  ]
}

Rules:
- Return ONLY valid JSON, nothing else
- Sort errors by severity: critical first, then warning, then info
- Be specific in fix_code — real commands, real config changes, not placeholders
- For dependency errors: give exact install/upgrade commands
- For config errors: show the exact config line to change
- If no single-file code change applies for an error, set its codeChange to null
- If the build actually succeeded or has no errors, return health_score: 100 and empty errors array
- Maximum 15 errors, prioritize by severity`,
      messages: [
        { role: "user", content: `Analyze these Jenkins logs:\n\n${trimmedLogs}` },
      ],
    });

    const rawText = msg.content[0].text.trim();
    console.log("--- CLAUDE RAW OUTPUT ---\n", rawText, "\n---");

    const result = parseJson(rawText);
    res.json(result);

  } catch (err) {
    console.error("SERVER ERROR:", err.message);
    res.status(500).json({
      summary: "Failed to analyze logs: " + err.message,
      health_score: 0,
      errors: [],
    });
  }
});

// ─────────────────────────────────────────────────────────
// POST /explain  — Deep-dive on a single error
// ─────────────────────────────────────────────────────────
app.post("/explain", async (req, res) => {
  try {
    const { error, logContext } = req.body;
    if (!error) return res.status(400).json({ error: "No error provided" });

    const msg = await anthropic.messages.create({
      model: "claude-sonnet-4-5",
      max_tokens: 1500,
      messages: [
        {
          role: "user",
          content: `You are a DevOps expert at Leap Finance. A Jenkins build failed with this error:

Error: ${error.error_line}
Category: ${error.category}
Root Cause: ${error.root_cause}

Surrounding log context:
${logContext || "Not available"}

Give me:
1. A detailed explanation of why this happened (3-4 sentences)
2. Complete step-by-step fix with all commands needed
3. How to prevent this in the future (1-2 sentences)

Be concise and practical. No fluff. Return plain text, not JSON.`,
        },
      ],
    });

    res.json({ explanation: msg.content[0].text });
  } catch (err) {
    console.error("Explain error:", err.message);
    res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────
// POST /chat  — Ask anything about the build
// ─────────────────────────────────────────────────────────
app.post("/chat", async (req, res) => {
  try {
    const { question, errors, logs } = req.body;
    if (!question) return res.status(400).json({ error: "No question" });

    const errorSummary = (errors || [])
      .map(
        (e, i) =>
          `${i + 1}. [${e.severity.toUpperCase()}] ${e.category}: ${e.error_line}\n   Root cause: ${e.root_cause}\n   Fix: ${e.fix_summary}`
      )
      .join("\n\n");

    const msg = await anthropic.messages.create({
      model: "claude-sonnet-4-5",
      max_tokens: 2048,
      system: `You are a DevOps AI Co-pilot embedded in a Jenkins Chrome extension at Leap Finance.
You have full context of the current build log and all identified errors.
Be concise, practical, and give copy-pasteable solutions.
Format responses in plain text with clear sections. Keep it brief — the user reads this in a small panel.`,
      messages: [
        {
          role: "user",
          content: `BUILD ERRORS:\n${errorSummary || "None identified"}\n\nBUILD LOG (last 5000 chars):\n${(logs || "").slice(-5000)}\n\nQUESTION: ${question}`,
        },
      ],
    });

    res.json({ answer: msg.content[0].text });
  } catch (err) {
    console.error("Chat error:", err.message);
    res.status(500).json({ error: err.message });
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
    GITHUB_OWNER,
    GITHUB_REPO,
    BASE_BRANCH,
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
    const branchRes = await fetch(`${apiBase}/git/ref/heads/${baseBranch}`, { headers });
    if (!branchRes.ok) throw new Error(`Could not fetch base branch: ${branchRes.status}`);
    const { object: { sha: baseSha } } = await branchRes.json();

    const createBranchRes = await fetch(`${apiBase}/git/refs`, {
      method: "POST",
      headers,
      body: JSON.stringify({ ref: `refs/heads/${fixBranch}`, sha: baseSha }),
    });
    if (!createBranchRes.ok) throw new Error(`Could not create branch: ${createBranchRes.status}`);

    const fileRes = await fetch(`${apiBase}/contents/${codeChange.file}?ref=${baseBranch}`, { headers });
    if (!fileRes.ok) throw new Error(`Could not fetch file ${codeChange.file}: ${fileRes.status}`);
    const fileData = await fileRes.json();

    const currentContent = Buffer.from(fileData.content, "base64").toString("utf8");
    if (!currentContent.includes(codeChange.before)) {
      throw new Error(`Could not locate the 'before' snippet in ${codeChange.file}. The file may have changed.`);
    }
    const newContent = currentContent.replace(codeChange.before, codeChange.after);
    const newContentBase64 = Buffer.from(newContent).toString("base64");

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
function parseJson(text) {
  try { return JSON.parse(text); } catch (_) { /* fall through */ }

  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
  if (fenced) {
    try { return JSON.parse(fenced[1]); } catch (_) { /* fall through */ }
  }

  const first = text.indexOf("{");
  const last  = text.lastIndexOf("}");
  if (first !== -1 && last !== -1) {
    try { return JSON.parse(text.substring(first, last + 1)); } catch (_) { /* fall through */ }
  }

  throw new Error("Could not parse JSON from Claude response");
}

app.listen(PORT, () =>
  console.log(`🩺 LeapHeal Proxy running on http://localhost:${PORT}`)
);
