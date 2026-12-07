(() => {
  const { picker, selectionPath } = window.__llmchatDshConfig || {};
  const entries = picker?.entries || [];
  const ids = new Set(entries.map(model => model.id));
  const configured = picker?.enabled?.filter(id => ids.has(id));
  const collator = new Intl.Collator("zh-CN", { numeric: true, sensitivity: "base" });
  const models = [...entries].sort((left, right) =>
    collator.compare(left.label, right.label) || collator.compare(left.source, right.source) || collator.compare(left.id, right.id));
  const sources = ["Ollama", "llama.cpp", "本地服务"].filter(source => models.some(model => model.source === source));
  const pageSize = 6;
  const selection = new Set(configured?.length ? configured : ids);
  let pending;
  let renderPicker;

  function init() {
    const style = document.createElement("style");
    const menuFilter = document.createElement("style");
    style.textContent = `
      [data-llmchat-model-settings] { container-type: inline-size; min-inline-size: 0; }
      [data-llmchat-model-settings] button { cursor: pointer; font: inherit; color: inherit; }
      [data-llmchat-model-settings] button:disabled { cursor: default; }
      .llmchat-picker-card { background: var(--dsw-alias-bg-layer-1); }
      .llmchat-picker-summary, .llmchat-picker-footer {
        display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: .5rem;
        padding: .75rem 1rem; font-size: .8rem; color: var(--dsw-alias-label-secondary);
      }
      .llmchat-picker-summary { border-bottom: 1px solid var(--dsw-alias-border-l3); }
      .llmchat-picker-tally {
        padding: .25rem .6rem; border-radius: 2rem; color: var(--dsw-alias-brand-text); background: var(--dsw-alias-brand-primary-light);
        font-weight: 600; white-space: nowrap;
      }
      .llmchat-picker-main { display: grid; grid-template-columns: 8rem minmax(0, 1fr); }
      .llmchat-picker-sources {
        display: flex; flex-direction: column; align-items: stretch; gap: .2rem; padding: .65rem .55rem;
        background: var(--dsw-alias-bg-layer-2); border-inline-end: 1px solid var(--dsw-alias-border-l3);
      }
      .llmchat-picker-sources button {
        display: flex; justify-content: space-between; align-items: center; gap: .35rem;
        padding: .35rem .45rem; border: 1px solid transparent; border-radius: .4rem; background: transparent; font-size: .8rem;
      }
      .llmchat-picker-sources button[aria-pressed="true"], .llmchat-picker-filters button[aria-pressed="true"] {
        color: var(--dsw-alias-brand-text); background: var(--dsw-alias-brand-primary-light);
        border-color: var(--dsw-alias-border-l3); font-weight: 600;
      }
      .llmchat-picker-work { min-inline-size: 0; padding: .65rem .8rem; }
      .llmchat-picker-toolbar { display: flex; align-items: center; flex-wrap: wrap; gap: .35rem .5rem; }
      .llmchat-picker-search {
        flex: 1 1 13rem; min-inline-size: 0; block-size: 2rem; padding: .3rem .55rem;
        color: var(--dsw-alias-label-primary); background: var(--dsw-specific-input-major); font: inherit; font-size: .8rem;
        border: 1px solid var(--dsw-alias-border-l2); border-radius: .45rem;
      }
      .llmchat-picker-search::placeholder { color: var(--dsw-alias-label-secondary); }
      .llmchat-picker-filters, .llmchat-picker-actions { display: flex; gap: .3rem; align-items: center; }
      .llmchat-picker-filters button, .llmchat-picker-actions button, .llmchat-picker-page button {
        padding: .28rem .48rem; border: 1px solid var(--dsw-alias-border-l2); border-radius: .4rem;
        background: var(--dsw-alias-bg-layer-1); font-size: .8rem; white-space: nowrap;
      }
      .llmchat-picker-footer { border-top: 1px solid var(--dsw-alias-border-l3); }
      .llmchat-picker-actions .llmchat-picker-save:not(:disabled) {
        background: var(--dsw-alias-button-primary-fill); color: var(--dsw-alias-label-primary-foreground);
      }
      .llmchat-picker-result, .llmchat-picker-page {
        display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: .4rem;
        min-block-size: 2rem; font-size: .8rem;
      }
      .llmchat-picker-result { margin-top: .33rem; }
      .llmchat-picker-result button {
        border: 0; background: transparent; color: var(--dsw-alias-brand-text); padding: .25rem 0;
        font-size: .75rem; text-decoration: underline; text-underline-offset: .2em;
      }
      .llmchat-picker-columns, .llmchat-picker-row {
        display: grid; grid-template-columns: 1rem minmax(0, 1fr) minmax(3.6rem, 18%); align-items: center; gap: .45rem; padding: .3rem .45rem;
      }
      .llmchat-picker-columns {
        color: var(--dsw-alias-label-secondary); background: var(--dsw-alias-bg-layer-2); border-radius: .3rem .3rem 0 0; font-size: .75rem;
      }
      .llmchat-picker-columns span:first-child { grid-column: 2; }
      .llmchat-picker-row { min-block-size: 2.5rem; border-bottom: 1px solid var(--dsw-alias-border-l3); cursor: pointer; }
      .llmchat-picker-row:is(:hover,:focus-within), .llmchat-picker-sources button:hover {
        background: var(--dsw-alias-interactive-bg-hover);
      }
      .llmchat-picker-row input { inline-size: .9rem; block-size: .9rem; margin: 0; accent-color: var(--dsw-alias-brand-primary); }
      .llmchat-picker-row b { display: block; font-size: .9rem; font-weight: 600; overflow-wrap: anywhere; }
      .llmchat-picker-row small { color: var(--dsw-alias-label-secondary); overflow-wrap: anywhere; }
      .llmchat-picker-id { display: block; font: .72rem/1.45 "Cascadia Code", Consolas, monospace; }
      .llmchat-picker-empty { padding: 1rem .45rem; }
      .llmchat-picker-page { color: var(--dsw-alias-label-secondary); padding-top: .3rem; }
      .llmchat-picker-error { color: var(--dsw-alias-state-error-primary); }
      .llmchat-model-search-empty { padding: .5rem .65rem; color: var(--dsw-alias-label-secondary); font-size: .8rem; }
      [data-model-menu] button[role="menuitemradio"] [class$="_modelName"] { white-space: normal; overflow-wrap: anywhere; }
      @container (max-width: 475px) {
        .llmchat-picker-main { grid-template-columns: minmax(0,1fr); }
        .llmchat-picker-sources {
          flex-direction: row; flex-wrap: wrap; border-inline-end: 0; border-bottom: 1px solid var(--dsw-alias-border-l3);
        }
      }
    `;
    document.head.append(style, menuFilter);

    function syncMenu() {
      menuFilter.textContent = entries.filter(model => !selection.has(model.id)).map(model =>
        '[data-model-menu] [data-menu-group]:has(button[role="menuitemradio"] [data-provider-id="' + CSS.escape(model.provider) + '"]) { display:none !important; }'
      ).join("\n");
    }
    const providers = new Map(entries.map(model => [model.provider, model]));
    const enabledRow = row => {
      const model = providers.get(row.querySelector("[data-provider-id]")?.dataset.providerId);
      return !model || selection.has(model.id);
    };
    function syncMenuSearch() {
      for (const input of document.querySelectorAll('[data-model-menu] [role="searchbox"]')) {
        const menu = input.closest("[data-model-menu]");
        const rows = [...menu.querySelectorAll('button[role="menuitemradio"]')];
        let hint = menu.querySelector(".llmchat-model-search-empty");
        if (rows.length && !rows.some(enabledRow)) {
          if (!hint) {
            hint = document.createElement("p");
            hint.className = "llmchat-model-search-empty";
            hint.role = "status";
            hint.textContent = "没有匹配的已启用模型";
            menu.append(hint);
          }
          hint.hidden = false;
        } else if (hint) hint.hidden = true;
      }
    }
    window.__llmchatDshModelPickerSaved = error => {
      if (!pending) return;
      if (!error) {
        selection.clear();
        for (const id of pending) selection.add(id);
        syncMenu();
        syncMenuSearch();
      }
      pending = undefined;
      renderPicker?.(error || "已保存选择。", Boolean(error));
    };
    function showPicker() {
      const anchor = document.querySelector('[data-shortcut-modal="settings"] section[aria-labelledby$="-interaction"]');
      if (!anchor || anchor.parentElement.querySelector("[data-llmchat-model-settings]")) return;
      const section = document.createElement("section");
      section.dataset.llmchatModelSettings = "";
      section.className = anchor.className;
      section.setAttribute("aria-labelledby", "llmchat-local-models");
      section.innerHTML = `
        <h3 id="llmchat-local-models">对话可选模型</h3>
        <div class="llmchat-picker-card">
          <div class="llmchat-picker-summary"><span>勾选的模型会出现在对话页的切换列表中。</span><span class="llmchat-picker-tally" aria-live="polite"></span></div>
          <div class="llmchat-picker-main">
            <nav class="llmchat-picker-sources" aria-label="模型来源"></nav>
            <div class="llmchat-picker-work">
              <div class="llmchat-picker-toolbar">
                <input class="llmchat-picker-search" type="search" aria-label="搜索模型名称、ID、量化或来源" placeholder="搜索名称、ID、量化或来源">
                <div class="llmchat-picker-filters" role="group" aria-label="筛选勾选状态">
                  <button type="button" data-status="all">全部状态</button><button type="button" data-status="selected">已选</button><button type="button" data-status="unselected">未选</button>
                </div>
              </div>
              <div class="llmchat-picker-result"><strong aria-live="polite"></strong><button type="button" data-expand aria-expanded="false">显示全部</button></div>
              <div class="llmchat-picker-columns"><span>模型</span><span>来源</span></div>
              <div class="llmchat-picker-list"></div>
              <div class="llmchat-picker-page"><span aria-live="polite" data-range></span><div class="llmchat-picker-actions"><button type="button" data-prev>上一页</button><span data-page></span><button type="button" data-next>下一页</button></div></div>
            </div>
          </div>
          <div class="llmchat-picker-footer">
            <span aria-live="polite" data-feedback></span>
            <div class="llmchat-picker-actions"><button type="button" data-undo>撤销更改</button><button class="llmchat-picker-save" type="button" data-save>保存设置</button></div>
          </div>
        </div>`;
      const find = selector => section.querySelector(selector);
      find("h3").className = anchor.querySelector("h3")?.className || "";
      const cardStyle = anchor.querySelector(":scope > div")?.className;
      if (cardStyle) find(".llmchat-picker-card").className += " " + cardStyle;
      const nav = find(".llmchat-picker-sources"), search = find(".llmchat-picker-search");
      const list = find(".llmchat-picker-list"), expand = find("[data-expand]");
      const prev = find("[data-prev]"), next = find("[data-next]");
      const undo = find("[data-undo]"), save = find("[data-save]"), feedback = find("[data-feedback]");
      const sourceButtons = new Map();
      let draft = new Set(pending || selection);
      let source = "", status = "all", page = 1, expanded = false, feedbackTimer;
      for (const name of ["", ...sources]) {
        const button = document.createElement("button");
        button.type = "button";
        const label = document.createElement("span");
        const count = document.createElement("small");
        label.textContent = name || "全部模型";
        count.textContent = name ? models.filter(model => model.source === name).length : models.length;
        button.append(label, count);
        button.addEventListener("click", () => { source = name; page = 1; render(); });
        nav.append(button);
        sourceButtons.set(name, button);
      }
      const filters = [...section.querySelectorAll("button[data-status]")];
      const normalize = value => value.normalize("NFKC").toLowerCase();
      const makeRow = model => {
        const row = document.createElement("label");
        row.className = "llmchat-picker-row";
        const field = document.createElement("input");
        field.type = "checkbox";
        field.value = model.id;
        field.checked = draft.has(model.id);
        field.disabled = Boolean(pending) || (field.checked && draft.size === 1);
        field.setAttribute("aria-label", model.label + "，" + model.source + "，" + model.id);
        const copy = document.createElement("span");
        const label = document.createElement("b");
        label.textContent = model.label;
        copy.append(label);
        if (model.id !== model.label) {
          const id = document.createElement("small");
          id.className = "llmchat-picker-id";
          id.textContent = model.id;
          copy.append(id);
        }
        const origin = document.createElement("small");
        origin.textContent = model.source;
        row.append(field, copy, origin);
        return row;
      };
      function render(note, error = false, focus = "") {
        const words = normalize(search.value).trim().split(/\s+/).filter(Boolean);
        const results = models.filter(model => (!source || model.source === source) &&
          (status === "all" || draft.has(model.id) === (status === "selected")) &&
          words.every(word => normalize([model.label, model.id, model.source].join(" ")).includes(word)));
        const pages = Math.max(1, Math.ceil(results.length / pageSize));
        page = Math.min(page, pages);
        const start = expanded ? 0 : (page - 1) * pageSize;
        const end = expanded ? results.length : Math.min(start + pageSize, results.length);
        list.replaceChildren(...results.slice(start, end).map(makeRow));
        if (!results.length) {
          const empty = document.createElement("p");
          empty.className = "llmchat-picker-empty";
          empty.textContent = models.length ? "没有匹配的模型" : "请先在 LLMChat 的通用设置中配置本地模型。";
          list.append(empty);
        }
        for (const [name, button] of sourceButtons) button.setAttribute("aria-pressed", name === source);
        for (const button of filters) button.setAttribute("aria-pressed", button.dataset.status === status);
        find(".llmchat-picker-tally").textContent = "已选 " + draft.size + " / " + models.length;
        find(".llmchat-picker-result strong").textContent = (source || "全部模型") + " · " + results.length + " 个";
        find("[data-range]").textContent = results.length ? "显示 " + (start + 1) + "–" + end + "，共 " + results.length + " 个模型" : "共 0 个模型";
        find("[data-page]").textContent = page + " / " + pages;
        prev.parentElement.hidden = expanded || pages === 1;
        prev.disabled = page === 1;
        next.disabled = page === pages;
        expand.hidden = pages === 1 && !expanded;
        expand.textContent = expanded ? "恢复分页" : "显示全部";
        expand.setAttribute("aria-expanded", expanded);
        const dirty = draft.size !== selection.size || [...draft].some(id => !selection.has(id));
        undo.disabled = !dirty || Boolean(pending);
        save.disabled = !dirty || Boolean(pending) || !selectionPath;
        const state = pending ? "正在保存…" : dirty ? "有未保存的选择" : "";
        clearTimeout(feedbackTimer);
        feedback.classList.toggle("llmchat-picker-error", error);
        feedback.textContent = note || state;
        if (note) feedbackTimer = setTimeout(() => {
          feedback.classList.remove("llmchat-picker-error");
          feedback.textContent = state;
        }, error ? 5200 : 2800);
        if (focus) {
          const field = [...list.querySelectorAll("input")].find(input => input.value === focus && !input.disabled);
          (field || search).focus({ preventScroll: true });
        }
      }
      renderPicker = render;
      for (const button of filters) button.addEventListener("click", () => { status = button.dataset.status; page = 1; render(); });
      search.addEventListener("input", () => { page = 1; render(); });
      expand.addEventListener("click", () => { expanded = !expanded; page = 1; render(); });
      prev.addEventListener("click", () => { page--; render(); });
      next.addEventListener("click", () => { page++; render(); });
      list.addEventListener("change", event => {
        const { checked, value } = event.target;
        if (checked) draft.add(value);
        else if (draft.size > 1) draft.delete(value);
        render("", false, value);
      });
      undo.addEventListener("click", () => { draft = new Set(selection); render(); });
      save.addEventListener("click", () => {
        const url = new URL(selectionPath, location.origin);
        for (const model of entries) if (draft.has(model.id)) url.searchParams.append("model", model.id);
        pending = new Set(draft);
        render();
        location.assign(url);
      });
      anchor.after(section);
      render();
    }

    document.addEventListener("keydown", event => {
      const tabSelect = event.key === "Tab" && !event.shiftKey;
      if ((!tabSelect && !["ArrowDown", "ArrowUp", "Enter"].includes(event.key)) || event.isComposing ||
          event.ctrlKey || event.altKey || event.metaKey || !(event.target instanceof Element)) return;
      const menu = event.target.closest("[data-model-menu]");
      if (!menu || !event.target.closest('[role="searchbox"], button[role="menuitemradio"]')) return;
      const rows = [...menu.querySelectorAll('button[role="menuitemradio"]')];
      if (!rows.some(row => !enabledRow(row))) return;
      const visible = rows.filter(row => enabledRow(row) && !row.disabled && row.getClientRects().length);
      event.stopPropagation();
      if (!tabSelect || visible.length) event.preventDefault();
      if (!visible.length) return;
      const focused = visible.indexOf(document.activeElement);
      const current = focused >= 0 ? focused : visible.findIndex(row => row.hasAttribute("data-highlighted"));
      if (tabSelect || event.key === "Enter") { (visible[current] || visible[0]).click(); return; }
      const next = current < 0 ? (event.key === "ArrowDown" ? 0 : visible.length - 1)
        : (current + (event.key === "ArrowDown" ? 1 : -1) + visible.length) % visible.length;
      visible[next].focus();
    }, true);
    syncMenu();
    new MutationObserver(() => { showPicker(); syncMenuSearch(); }).observe(document.body, { subtree: true, childList: true });
    showPicker();
    syncMenuSearch();
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init, { once: true });
  else init();
})();
