// Keep the four player actions in display order, including missing bindings.
function shortcutRows(commands) {
  const actions = [
    ["read-from-here", "Read from here"],
    ["play-pause", "Play or pause"],
    ["stop", "Stop"],
    ["save-to-queue", "Save to queue"],
  ];
  return actions.map(([name, label]) => {
    const key = commands?.find(command => command.name === name)?.shortcut?.trim();
    return { label, key: key || "Not set" };
  });
}

function extractionMessage(result) {
  if (result?.code === "pdf-viewer") {
    return "This PDF is open in the browser’s viewer. Use Import PDF to add it to your listening queue, or drag the file onto a web page.";
  }
  return result?.error || "Could not extract text — try refreshing the page.";
}

function resumeLabel(item, tab) {
  if (!item) return "";
  const pdf = item.url?.startsWith("pdf:");
  const sameTab = Number.isInteger(item.tabId) && item.tabId === tab?.id;
  const sameUrl = item.url && item.url === tab?.url;
  if (!pdf && (Number.isInteger(item.tabId)
    ? sameTab && (!item.url || !tab.url || sameUrl)
    : sameUrl)) return "";

  let source = pdf ? "PDF" : "";
  if (!pdf && item.url) {
    try { source = new URL(item.url).hostname; } catch { /* Title alone is enough. */ }
  }
  const title = Array.from(item.title?.trim() || "");
  const short = title.length > 48 ? title.slice(0, 47).join("") + "…" : title.join("");
  return [short, source].filter(Boolean).join(" · ") || "Previous reading";
}

if (typeof module !== "undefined") module.exports = { shortcutRows, extractionMessage, resumeLabel };
