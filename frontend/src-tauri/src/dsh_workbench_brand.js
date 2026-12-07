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
    const modelFilter = document.createElement("style");
    // These suffixes are the component-local styles of the pinned DSH frontend.
    style.textContent = `
      [data-window-drag] > :has(> [class$="_brandIdentity"]),
      [data-sidebar-toggle] [class$="_railMark"],
      [class$="_headline"]:has(> [class$="_fishHitbox"]),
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
      .llmchat-model-setting-list { max-block-size: 17rem; overflow: auto; display: grid; }
      .llmchat-model-setting-option {
        display: flex; align-items: center; gap: .7rem; padding: .5rem .85rem;
        color: var(--dsw-alias-label-primary); overflow-wrap: anywhere;
      }
      .llmchat-model-setting-option + .llmchat-model-setting-option { border-top: 1px solid var(--dsw-alias-border-l3); }
      .llmchat-model-setting-option input { accent-color: var(--dsw-alias-brand-primary); flex: none; }
      .llmchat-model-setting-empty, .llmchat-model-setting-error { margin: .65rem .85rem; }
      .llmchat-model-setting-error { color: var(--dsw-alias-state-error-primary); }
    `;
    document.head.append(style, modelFilter);

    const updateIdentity = () => {
      const title = document.title.replace(/DeepSeek Harness|DSH Local Build|DSH 本地构建/gu, "LLMChat");
      if (title !== document.title) document.title = title;
      for (const icon of document.querySelectorAll('link[rel~="icon"],link[rel="apple-touch-icon"]')) {
        if (icon.getAttribute("href") !== "data:,") icon.setAttribute("href", "data:,");
      }
    };
    updateIdentity();
    new MutationObserver(updateIdentity).observe(document.head, { subtree: true, childList: true, attributes: true, characterData: true });

    const syncMenu = () => {
      const hidden = entries.filter(model => !enabled.has(model.id)).map(model =>
        '[data-model-menu] [data-menu-group]:has(button[role="menuitemradio"] [data-provider-id="' + CSS.escape(model.provider) + '"])');
      modelFilter.textContent = hidden.length ? hidden.join(",") + " { display:none !important; }" : "";
      for (const field of document.querySelectorAll(".llmchat-model-setting-option input")) {
        field.disabled = field.checked && enabled.size === 1;
      }
    };
    const save = () => {
      if (!settings.selectionPath) return;
      const url = new URL(settings.selectionPath, location.origin);
      for (const model of entries) if (enabled.has(model.id)) url.searchParams.append("model", model.id);
      location.assign(url);
    };
    window.__llmchatDshModelPickerError = message => {
      const field = document.querySelector(".llmchat-model-setting-error");
      if (field) { field.textContent = message; field.hidden = false; }
    };
    const showPicker = () => {
      const anchor = document.querySelector('[data-shortcut-modal="settings"] section[aria-labelledby$="-interaction"]');
      if (!anchor || anchor.parentElement.querySelector("[data-llmchat-model-settings]")) return;
      const section = document.createElement("section");
      section.setAttribute("data-llmchat-model-settings", "");
      section.className = anchor.className;
      section.setAttribute("aria-labelledby", "llmchat-local-models");
      const heading = document.createElement("h3");
      heading.id = "llmchat-local-models";
      heading.className = anchor.querySelector("h3")?.className || "";
      heading.textContent = "对话可选模型";
      const card = document.createElement("div");
      card.className = anchor.querySelector(":scope > div")?.className || "";
      const list = document.createElement("div");
      list.className = "llmchat-model-setting-list";
      for (const model of entries) {
        const label = document.createElement("label");
        label.className = "llmchat-model-setting-option";
        const field = document.createElement("input");
        field.type = "checkbox";
        field.checked = enabled.has(model.id);
        field.addEventListener("change", () => {
          if (field.checked) enabled.add(model.id);
          else enabled.delete(model.id);
          syncMenu();
          save();
        });
        const name = document.createElement("span");
        name.textContent = model.label;
        label.append(field, name);
        list.append(label);
      }
      if (!entries.length) {
        const empty = document.createElement("p");
        empty.className = "llmchat-model-setting-empty";
        empty.textContent = "请先在 LLMChat 的通用设置中配置本地模型。";
        list.append(empty);
      }
      const error = document.createElement("p");
      error.className = "llmchat-model-setting-error";
      error.role = "status";
      error.hidden = true;
      card.append(list, error);
      section.append(heading, card);
      anchor.after(section);
      syncMenu();
    };
    document.addEventListener("keydown", event => {
      if (!['ArrowDown', 'ArrowUp', 'Enter'].includes(event.key) || event.isComposing ||
          event.ctrlKey || event.altKey || event.metaKey || !(event.target instanceof Element)) return;
      const menu = event.target.closest("[data-model-menu]");
      if (!menu) return;
      const rows = [...menu.querySelectorAll('button[role="menuitemradio"]')];
      const visible = rows.filter(row => !row.disabled && row.getClientRects().length);
      if (!visible.length || visible.length === rows.length) return;
      const focused = visible.indexOf(document.activeElement);
      const current = focused >= 0 ? focused : visible.findIndex(row => row.hasAttribute("data-highlighted"));
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Enter") { (visible[current] || visible[0]).click(); return; }
      const next = current < 0 ? (event.key === "ArrowDown" ? 0 : visible.length - 1)
        : (current + (event.key === "ArrowDown" ? 1 : -1) + visible.length) % visible.length;
      visible[next].focus();
    }, true);
    syncMenu();
    new MutationObserver(showPicker).observe(document.body, { subtree: true, childList: true });
    showPicker();
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init, { once: true });
  else init();
})();
