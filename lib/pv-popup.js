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

if (typeof module !== "undefined") module.exports = { shortcutRows, extractionMessage };
