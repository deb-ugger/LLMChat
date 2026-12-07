(() => {
  const { sessionSelection, sessionSelectionPath } = window.__llmchatDshConfig || {};
  if (!sessionSelectionPath || window !== window.top) return;

  const key = "dsh.sessions.current";
  const storage = window.localStorage;
  const setItem = Storage.prototype.setItem;
  let lastSaved = sessionSelection ? JSON.stringify(sessionSelection) : null;
  // Seed DSH's own restoration store before it boots on a new loopback port.
  if (lastSaved !== null) setItem.call(storage, key, lastSaved);

  Storage.prototype.setItem = function (name, value) {
    setItem.call(this, name, value);
    if (this !== storage || name !== key || value === lastSaved) return;
    lastSaved = value;
    // The desktop host intercepts this local navigation without leaving the page.
    const url = new URL(sessionSelectionPath, location.origin);
    url.searchParams.set("value", value);
    location.assign(url);
  };
})();
