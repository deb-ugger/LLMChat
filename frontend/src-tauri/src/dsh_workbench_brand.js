(() => {
  const settings = window.__llmchatDshConfig || {};
  const entries = settings.picker?.entries || [];
  const modelIds = new Set(entries.map(model => model.id));
  const saved = settings.picker?.enabled?.filter(id => modelIds.has(id));
  const enabled = new Set(saved?.length ? saved : modelIds);
  const paletteTokens = {
    "bg-panel": ["alias-bg-base", "alias-bg-layer-1", "alias-bg-module-platform", "alias-hovercard-bg", "specific-input-major", "menu-surface-fill", "specific-menu"],
    "bg-app": ["specific-sidebar-fill", "specific-sidebar-tint", "specific-sidebar-glass-fill", "specific-sidebar-glass-collapsed-fill", "specific-sidebar-wash-top", "specific-sidebar-wash-bottom"],
    "bg-muted": ["alias-bg-layer-2", "alias-bg-layer-3", "alias-bg-skeleton", "alias-interactive-bg-active", "specific-sidebar-nav-item-active", "alias-menu-group-header-fill"],
    "bg-hover": ["alias-bg-layer-4", "alias-interactive-bg-hover", "alias-interactive-bg-hover-solid", "specific-sidebar-glass-hover", "specific-sidebar-glass-collapsed-hover"],
    "text": ["alias-label-primary", "alias-hovercard-label-primary"],
    "text-muted": ["alias-label-secondary", "alias-label-tertiary", "alias-label-quaternary", "alias-label-primary-dimmed", "alias-hovercard-label-secondary", "alias-hovercard-label-tertiary"],
    "border": ["alias-border-l1", "alias-border-l2", "alias-border-l2-darkmode-thin", "alias-border-l3", "alias-border-l4", "alias-separator-primary"],
    "border-strong": ["alias-scrollbar-fill-l1", "alias-scrollbar-fill-l2"],
    "accent": ["alias-brand-primary", "alias-brand-text", "alias-brand-primary-new-colorprimary-new-color", "alias-label-primary-bluish", "alias-state-business-primary"],
    "accent-soft": ["alias-brand-primary-light", "alias-turn-trigger-bg-hover", "specific-bubble", "specific-bubble-highlight", "specific-sidebar-nav-item-active-accent"],
    "action-primary-bg": ["alias-button-primary-fill"],
    "action-primary-fg": ["alias-label-primary-foreground", "alias-label-primary-inverted"],
    "action-primary-hover": ["alias-button-primary-hover"],
    "action-disabled-fg": ["alias-label-disabled"],
    "action-neutral-border": ["llmchat-control-border"],
    "danger": ["alias-state-error-primary", "alias-hovercard-state-error"],
    "warning": ["alias-state-warn-primary"],
    "success": ["alias-state-success-primary", "alias-hovercard-state-done"],
  };
  let currentTheme = settings.theme;
  const syncColorScheme = () => {
    const body = document.body;
    if (body && currentTheme && body.hasAttribute("data-ds-dark-theme") !== currentTheme.dark) {
      body.toggleAttribute("data-ds-dark-theme", currentTheme.dark);
    }
  };
  window.__llmchatDshApplyTheme = theme => {
    if (!theme) return;
    currentTheme = theme;
    syncColorScheme();
    // DSH declares its palette on body, so overriding only the document root is insufficient.
    for (const element of [document.documentElement, document.body]) {
      if (!element) continue;
      element.style.colorScheme = theme.dark ? "dark" : "light";
      for (const [key, aliases] of Object.entries(paletteTokens)) {
        const value = theme.colors?.[key];
        if (!value || !CSS.supports("color", value)) continue;
        for (const alias of aliases) element.style.setProperty("--dsw-" + alias, value, "important");
      }
      element.style.setProperty("--dsw-specific-sidebar-wash-top-clear", "transparent", "important");
      element.style.setProperty("--dsw-specific-sidebar-wash-bottom-clear", "transparent", "important");
    }
  };

  const init = () => {
    window.__llmchatDshApplyTheme(currentTheme);
    new MutationObserver(syncColorScheme).observe(document.body, { attributes: true, attributeFilter: ["data-ds-dark-theme"] });
    const style = document.createElement("style");
    // These suffixes are the component-local styles of the pinned DSH frontend.
    style.textContent = `
      [data-window-drag] > :has(> [class$="_brandIdentity"]),
      [data-sidebar-toggle] [class$="_railMark"],
      [class$="_headline"]:has(> [class$="_fishHitbox"]),
      [data-slot="settings.general.item"] > [data-slot-item]:has([class$="_cubeRow"]),
      [data-slot="settings.general.group.display.item"] > [data-plugin="@deepseek-ai/dsh-client-ui-settings-general"] [class$="_description"],
      [data-shortcut-modal="settings"] section[aria-labelledby$="-data"],
      [data-shortcut-modal="settings"] section[aria-labelledby$="-updates"],
      [data-model-menu] [data-menu-group-heading] {
        display: none !important;
      }
      [data-sidebar-toggle] [class$="_panelIcon"] { display: inline !important; }
      [data-composer-card] button[class$="_primary"] {
        --dsw-alias-button-info-fill: var(--dsw-alias-button-primary-fill);
        --dsw-alias-button-info-hover: var(--dsw-alias-button-primary-hover);
        --dsw-alias-label-on-color: var(--dsw-alias-label-primary-foreground);
      }
      button:disabled:not([role="switch"], [data-sending], [aria-busy="true"]),
      :is(input:not([type="checkbox"], [type="radio"]), select, textarea):disabled,
      :is([role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"])[aria-disabled="true"] {
        color: var(--dsw-alias-label-disabled) !important;
        opacity: 1 !important;
        --dsw-alias-menu-icon: var(--dsw-alias-label-disabled);
      }
      button:is([class$="_primary"], [class*="_primary "], [class$="_save"], [class*="_save "]):disabled:not([data-sending], [aria-busy="true"]) {
        background: var(--dsw-alias-bg-layer-2) !important;
        box-shadow: inset 0 0 0 1px var(--dsw-alias-border-l3);
      }
      label[class*="_checkbox"] input[type="checkbox"]:not(:checked):not(:indeterminate) {
        border-color: var(--dsw-llmchat-control-border);
      }
      label:has(input[type="checkbox"]:disabled) {
        color: var(--dsw-alias-label-disabled) !important;
        opacity: 1 !important;
      }
    `;
    document.head.append(style);

    const updateIdentity = () => {
      const title = document.title.replace(/DeepSeek Harness|DSH Local Build|DSH 本地构建/gu, "LLMChat");
      if (title !== document.title) document.title = title;
      for (const icon of document.querySelectorAll('link[rel~="icon"],link[rel="apple-touch-icon"]')) {
        if (icon.getAttribute("href") !== "data:,") icon.setAttribute("href", "data:,");
      }
    };
    updateIdentity();
    new MutationObserver(updateIdentity).observe(document.head, { subtree: true, childList: true, attributes: true, characterData: true });
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init, { once: true });
  else init();
})();
