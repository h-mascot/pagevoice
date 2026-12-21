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

if (typeof module !== "undefined") module.exports = { shortcutRows };
