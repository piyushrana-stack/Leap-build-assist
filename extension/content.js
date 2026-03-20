// 1. Check if the build failed

console.log("🚀 LeapHeal Extension is loaded!");
function isJenkinsFailure() {
  // 1. Check for the red "X" icon (Screenshot 2)
  const failureIcon = document.querySelector('img[src*="error"], .icon-error, .build-status-icon__outer .icon-red');
  
  // 2. Check for the "failed" text in the Stage View (Screenshot 1)
  const stageFailure = document.body.innerText.toLowerCase().includes("failed");

  return failureIcon || stageFailure;
}
if (isJenkinsFailure()) {
  console.log("Build failed, injecting heal button");
  injectHealButton();
}

function injectHealButton() {
  const btn = document.createElement("button");
  btn.id = "leap-heal-btn";
  btn.innerHTML = "✨ Heal with Claude";
  document.body.appendChild(btn);

  btn.onclick = async () => {
      btn.innerText = "🔍 Fetching Logs...";
      btn.disabled = true;

      // 1. Get the base URL of the current build
      // This turns ".../job/Staging_Scholar/1297/parameters" into ".../job/Staging_Scholar/1297/"
      const currentUrl = window.location.href.split(/[?#]/)[0];
      const buildBaseUrl = currentUrl.replace(/\/(parameters|configure|pipeline-overview|status)?\/?$/, "");
      
      // 2. Construct the direct link to the raw text logs
      const logUrl = `${buildBaseUrl}`;
      console.log("LeapHeal: Fetching logs from:", logUrl);

      try {
          // 3. Fetch the actual logs from Jenkins
          const logResponse = await fetch(logUrl);
          if (!logResponse.ok) throw new Error("Could not reach Jenkins logs");
          
          const fullLogs = await logResponse.text();
          const slicedLogs = fullLogs.slice(-10000); // Take the last 4000 chars (the error is always at the end)

          console.log("LeapHeal: Logs found! Length:", slicedLogs.length);

          // 4. Send to your local Proxy Server
          btn.innerText = "🤖 Claude is thinking...";
          const response = await fetch("http://localhost:3005/heal", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ logs: slicedLogs })
          });
          
          const data = await response.json();
          showModal(data.explanation, data.suggestedFix);

      } catch (err) {
          console.error("LeapHeal Error:", err);
          alert("Failed to get logs. Check browser console (F12).");
      } finally {
          btn.innerText = "✨ Heal with Claude";
          btn.disabled = false;
      }
  };
}

function showModal(explanation, code) {
  const modal = document.createElement("div");
  modal.id = "leap-heal-modal";
  modal.innerHTML = `
      <div class="modal-content">
          <h3>Claude's Diagnosis</h3>
          <p>${explanation}</p>
          <pre><code>${code}</code></pre>
          <button onclick="this.parentElement.parentElement.remove()">Close</button>
      </div>
  `;
  document.body.appendChild(modal);
}