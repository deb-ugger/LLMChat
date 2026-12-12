import {
  todayIso,
  addDaysIso,
  lockModel,
  defaultPricingTable,
  restorePricingTable,
  mergeTableWithPresets,
  pricingTableToSave,
  savedPricingTable,
  modelSetSignature,
  rangeStartKey,
  validateRules,
  maxIsoDate,
} from "../pricingRules";
import {
  Fragment,
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
} from "react";
import { createPortal } from "react-dom";
import { api } from "../api";
import { toFriendlyError } from "../friendlyError";
import {
  DEFAULT_DEEPSEEK_PEAK_WINDOWS,
  currentRatesForModel,
  dateInInclusiveRange,
  defaultVendorCurrency,
  emptyRates,
  ensureSubRules,
  formatPeakWindowsHint,
  formatWeekdaysHint,
  newRuleId,
  newSubRuleId,
  normalizePeakWeekdays,
  syncLegacyRates,
  type PeakWindow,
  type PricingCurrency,
  type PricingRule,
  type PricingSubRule,
  type PricingTable,
} from "../pricingDefaults";
import {
  effectivePresets,
  groupModelPresets,
  type VendorModelsOverride,
} from "../modelPresets";

export type PricingPanelHandle = {
  save: () => Promise<void>;
  discard: () => Promise<void>;
  isDirty: () => boolean;
};

type Props = {
  active: boolean;
  /** Keeps pricing model rows in sync with 通用 vendor-models.json */
  vendorModelsOverride: VendorModelsOverride;
  scrollbarHost: HTMLDivElement | null;
  notify: (message: string, ok?: boolean) => void;
  onDirtyChange?: (dirty: boolean) => void;
};

function BoundDateField({
  kind,
  value,
  peerDate,
  disabled,
  onChange,
}: {
  kind: "from" | "to";
  value: string;
  /** For end date: start date used when defaulting */
  peerDate?: string;
  disabled?: boolean;
  onChange: (next: string) => void;
}) {
  const open = !value;
  const defaultDated = () => {
    if (kind === "to") {
      return maxIsoDate(todayIso(), (peerDate || "").trim());
    }
    return todayIso();
  };
  return (
    <div className={"pricing-bound" + (disabled ? " is-disabled" : "")}>
      <div className="pricing-bound-toggle" role="group">
        <button
          type="button"
          className={"pricing-bound-chip" + (open ? " is-active" : "")}
          disabled={disabled}
          onClick={() => onChange("")}
        >
          {kind === "from" ? "不限起始" : "不限结束"}
        </button>
        <button
          type="button"
          className={"pricing-bound-chip" + (!open ? " is-active" : "")}
          disabled={disabled}
          onClick={() => {
            if (!value) onChange(defaultDated());
          }}
        >
          指定日期
        </button>
      </div>
      {!open ? (
        <input
          type="date"
          className="pricing-date-input"
          value={value}
          min={kind === "to" && peerDate ? peerDate : undefined}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
        />
      ) : null}
    </div>
  );
}

const WEEKDAY_CHIPS: { n: number; label: string }[] = [
  { n: 1, label: "一" },
  { n: 2, label: "二" },
  { n: 3, label: "三" },
  { n: 4, label: "四" },
  { n: 5, label: "五" },
  { n: 6, label: "六" },
  { n: 7, label: "日" },
];

function WeekdayChips({
  value,
  disabled,
  compact,
  onChange,
}: {
  value: number[];
  disabled?: boolean;
  compact?: boolean;
  onChange: (next: number[]) => void;
}) {
  const days = normalizePeakWeekdays(value);
  const everyDay = days.length === 0;
  const toggleDay = (n: number) => {
    if (everyDay) {
      onChange([n]);
      return;
    }
    const set = new Set(days);
    if (set.has(n)) set.delete(n);
    else set.add(n);
    onChange(normalizePeakWeekdays([...set]));
  };
  return (
    <div
      className={"pricing-weekdays" + (compact ? " is-compact" : "")}
      role="group"
      aria-label="适用星期"
    >
      {compact ? null : (
        <span className="pricing-windows-label">适用星期</span>
      )}
      <button
        type="button"
        className={"pricing-weekday-chip" + (everyDay ? " is-active" : "")}
        disabled={disabled}
        onClick={() => onChange([])}
      >
        每天
      </button>
      {WEEKDAY_CHIPS.map((d) => (
        <button
          key={d.n}
          type="button"
          className={
            "pricing-weekday-chip" +
            (!everyDay && days.includes(d.n) ? " is-active" : "")
          }
          disabled={disabled}
          onClick={() => toggleDay(d.n)}
        >
          {d.label}
        </button>
      ))}
    </div>
  );
}

function normalizePriceOnBlur(raw: string, fallback: number): number {
  const t = raw.trim();
  if (t === "" || t === "." || t === "-") return fallback;
  const n = Number(t);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return n;
}

function PricingRateInput(props: {
  value: number;
  disabled?: boolean;
  className?: string;
  title?: string;
  onCommit: (n: number) => void;
}) {
  const { value, disabled, className, title, onCommit } = props;
  const [draft, setDraft] = useState<string | null>(null);
  const shown = draft !== null ? draft : String(value);
  return (
    <input
      type="text"
      inputMode="decimal"
      className={className}
      value={shown}
      disabled={disabled}
      data-tooltip={title}
      onFocus={() => setDraft(value === 0 ? "" : String(value))}
      onChange={(e) => {
        const raw = e.target.value;
        if (raw === "" || /^\d*\.?\d*$/.test(raw)) setDraft(raw);
      }}
      onBlur={() => {
        const next = normalizePriceOnBlur(draft ?? String(value), value);
        setDraft(null);
        if (next !== value) onCommit(next);
      }}
    />
  );
}

function PricingLockButton(props: {
  locked: boolean;
  level: 1 | 2;
  disabled?: boolean;
  label: string;
  onClick: () => void;
}) {
  const { locked, level, disabled, label, onClick } = props;
  const levelHint = level === 1 ? "一级（模型）" : "二级（区间）";
  return (
    <button
      type="button"
      className={
        "pricing-lock-btn" +
        (level === 1 ? " is-level1" : " is-level2") +
        (locked ? " is-locked" : " is-unlocked") +
        (disabled ? " is-disabled" : "")
      }
      disabled={disabled}
      data-tooltip={
        disabled
          ? "模型已一级锁定，请先解锁模型"
          : locked
            ? `已${levelHint}锁定：点击解锁`
            : `已${levelHint}解锁：点击锁定以防误改`
      }
      aria-label={label}
      onClick={(e) => {
        e.stopPropagation();
        if (!disabled) onClick();
      }}
    >
      {locked ? (
        <svg
          className="pricing-lock-icon"
          viewBox="0 0 24 24"
          width="16"
          height="16"
          aria-hidden="true"
        >
          <rect
            x="5"
            y="11"
            width="14"
            height="10"
            rx="2"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
          />
          <path
            d="M8 11V8a4 4 0 0 1 8 0v3"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
          />
          <circle cx="12" cy="16" r="1.25" fill="currentColor" />
        </svg>
      ) : (
        <svg
          className="pricing-lock-icon"
          viewBox="0 0 24 24"
          width="16"
          height="16"
          aria-hidden="true"
        >
          <rect
            x="5"
            y="11"
            width="14"
            height="10"
            rx="2"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
          />
          <path
            d="M8 11V8a4 4 0 0 1 7.5-2"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
          />
          <circle cx="12" cy="16" r="1.25" fill="currentColor" />
        </svg>
      )}
    </button>
  );
}

export const PricingPanel = forwardRef<PricingPanelHandle, Props>(
  function PricingPanel(
    {
      active,
      vendorModelsOverride,
      scrollbarHost,
      notify,
      onDirtyChange,
    },
    ref,
  ) {
    const [table, setTable] = useState<PricingTable>(() => defaultPricingTable(effectivePresets(vendorModelsOverride)));
    const [loading, setLoading] = useState(false);
    const [dirty, setDirtyState] = useState(false);
    const setDirty = useCallback(
      (next: boolean) => {
        setDirtyState(next);
        onDirtyChange?.(next);
      },
      [onDirtyChange],
    );
    const tableRef = useRef(table);
    const panelRef = useRef<HTMLDivElement>(null);
    const unifiedScrollRef = useRef<HTMLDivElement>(null);
    const unifiedSpacerRef = useRef<HTMLDivElement>(null);
    tableRef.current = table;
    const presetSigRef = useRef(
      modelSetSignature(effectivePresets(vendorModelsOverride)),
    );
    const [editorModel, setEditorModel] = useState<string | null>(null);
    const [subEditorIntervalId, setSubEditorIntervalId] = useState<
      string | null
    >(null);
    const [selectedSubId, setSelectedSubId] = useState<string | null>(null);
    const [modalToast, setModalToast] = useState<{
      message: string;
      ok: boolean;
    } | null>(null);
    const modalToastTimerRef = useRef<number | null>(null);
    const editorModelRef = useRef<string | null>(null);
    const subEditorRef = useRef<string | null>(null);
    const [nowTick, setNowTick] = useState(() => Date.now());
    useEffect(() => {
      if (!active) return;
      setNowTick(Date.now());
      const t = window.setInterval(() => setNowTick(Date.now()), 30000);
      return () => window.clearInterval(t);
    }, [active]);
    editorModelRef.current = editorModel;
    subEditorRef.current = subEditorIntervalId;
    const flash = useCallback(
      (message: string, ok = true) => {
        if (editorModelRef.current || subEditorRef.current) {
          setModalToast({ message, ok });
          if (modalToastTimerRef.current) {
            window.clearTimeout(modalToastTimerRef.current);
          }
          modalToastTimerRef.current = window.setTimeout(() => {
            setModalToast(null);
            modalToastTimerRef.current = null;
          }, 2800);
          return;
        }
        notify(message, ok);
      },
      [notify],
    );
    const closeSubEditor = useCallback(() => {
      setSubEditorIntervalId(null);
      setSelectedSubId(null);
    }, []);
    const closeRuleEditor = useCallback(() => {
      closeSubEditor();
      setEditorModel(null);
    }, [closeSubEditor]);
    useEffect(() => {
      if (!editorModel) return;
      const onKey = (e: KeyboardEvent) => {
        if (e.key !== "Escape") return;
        if (subEditorIntervalId) closeSubEditor();
        else closeRuleEditor();
      };
      window.addEventListener("keydown", onKey);
      return () => window.removeEventListener("keydown", onKey);
    }, [editorModel, subEditorIntervalId, closeRuleEditor, closeSubEditor]);

    const applyLocal = useCallback((next: PricingTable) => {
      setTable(next);
      tableRef.current = next;
      setDirty(true);
    }, []);

    const load = useCallback(async () => {
      setLoading(true);
      try {
        const res = await api.getPricing();
        const presets = effectivePresets(vendorModelsOverride);
        const synced = restorePricingTable(res, presets);
        setTable(synced);
        tableRef.current = synced;
        presetSigRef.current = modelSetSignature(presets);
        setDirty(false);
      } finally {
        setLoading(false);
      }
    }, [vendorModelsOverride]);

    useEffect(() => {
      if (active) void load();
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [active]);

    useEffect(() => {
      if (!active || loading) return;
      const presets = effectivePresets(vendorModelsOverride);
      const sig = modelSetSignature(presets);
      if (sig === presetSigRef.current) return;
      const prevSig = presetSigRef.current;
      presetSigRef.current = sig;
      const cur = tableRef.current;
      const synced = mergeTableWithPresets(cur, presets);
      setTable(synced);
      tableRef.current = synced;
      const added = presets.filter(
        (p) =>
          !cur.rules.some((r) => r.model.trim() === p.model.trim()),
      );
      const retired = [
        ...new Set(
          cur.rules
            .map((r) => r.model.trim())
            .filter(
              (id) =>
                id && !presets.some((p) => p.model.trim() === id),
            ),
        ),
      ];
      if (added.length > 0 || retired.length > 0) {
        setDirty(true);
        const parts: string[] = [];
        if (added.length > 0) {
          parts.push(`新增 ${added.map((p) => p.model).join("、")}`);
        }
        if (retired.length > 0) {
          parts.push(`已下架保留 ${retired.join("、")}`);
        }
        flash(`模型列表已与「通用」同步（${parts.join("；")}），请保存价目表`);
      } else if (prevSig) {
        // Vendor reassignment only — still refresh table rows
        setDirty(true);
      }
    }, [vendorModelsOverride, active, loading, notify, setDirty]);

    const save = useCallback(async () => {
      const presets = effectivePresets(vendorModelsOverride);
      const body = pricingTableToSave(tableRef.current, presets);
      try {
        validateRules(body.rules);
      } catch (e) {
        flash(e instanceof Error ? e.message : "价目表不符合规则", false);
        throw e;
      }
      const res = await api.putPricing(body);
      const synced = savedPricingTable(res, presets);
      setTable(synced);
      tableRef.current = synced;
      setDirty(false);
      flash("已保存计费价目表");
    }, [notify, vendorModelsOverride]);

    useImperativeHandle(
      ref,
      () => ({
        save,
        discard: async () => {
          setLoading(true);
          try {
            const res = await api.getPricing();
            const presets = effectivePresets(vendorModelsOverride);
            const synced = restorePricingTable(res, presets);
            setTable(synced);
            tableRef.current = synced;
            setDirty(false);
            flash("已取消修改，已恢复为已保存的价目表");
          } catch (e) {
            flash(toFriendlyError(e, "取消修改失败"), false);
            throw e;
          } finally {
            setLoading(false);
          }
        },
        isDirty: () => tableRef.current !== undefined && dirty,
      }),
      [save, notify, dirty, vendorModelsOverride],
    );

    const activePresets = useMemo(
      () => effectivePresets(vendorModelsOverride),
      [vendorModelsOverride],
    );

    const rulesByModel = useMemo(() => {
      const map = new Map<string, PricingRule[]>();
      for (const r of table.rules) {
        const id = r.model.trim();
        if (!id) continue;
        if (!map.has(id)) map.set(id, []);
        map.get(id)!.push(r);
      }
      for (const list of map.values()) {
        list.sort((a, b) =>
          rangeStartKey(a.from).localeCompare(rangeStartKey(b.from)),
        );
      }
      return map;
    }, [table.rules]);

    const vendorGroups = useMemo(() => {
      const activeIds = new Set(
        activePresets.map((p) => p.model.trim()).filter(Boolean),
      );
      const vendorOf = new Map<string, string>();
      const ruleOrder: string[] = [];
      for (const r of table.rules) {
        const id = r.model.trim();
        if (!id || vendorOf.has(id)) continue;
        vendorOf.set(id, (r.vendor || "").trim() || "其他");
        ruleOrder.push(id);
      }
      const retiredByVendor = new Map<string, string[]>();
      for (const id of ruleOrder) {
        if (activeIds.has(id)) continue;
        const vendor = vendorOf.get(id) || "其他";
        if (!retiredByVendor.has(vendor)) retiredByVendor.set(vendor, []);
        retiredByVendor.get(vendor)!.push(id);
      }
      const seen = new Set<string>();
      const out: { vendor: string; models: { id: string; retired: boolean }[] }[] =
        [];
      for (const g of groupModelPresets(activePresets)) {
        seen.add(g.group);
        const models = [
          ...g.models
            .map((p) => p.model.trim())
            .filter(Boolean)
            .map((id) => ({ id, retired: false })),
          ...(retiredByVendor.get(g.group) || []).map((id) => ({
            id,
            retired: true,
          })),
        ];
        if (models.length) out.push({ vendor: g.group, models });
      }
      for (const [vendor, ids] of retiredByVendor) {
        if (seen.has(vendor)) continue;
        out.push({
          vendor,
          models: ids.map((id) => ({ id, retired: true })),
        });
      }
      return out;
    }, [activePresets, table.rules]);

    const syncVendorScrolls = useCallback((scrollLeft: number) => {
      const root = panelRef.current;
      if (!root) return;
      root
        .querySelectorAll<HTMLElement>(".pricing-table-vendor-scroll")
        .forEach((scroll) => {
          if (scroll.scrollLeft !== scrollLeft) scroll.scrollLeft = scrollLeft;
        });
      const unified = unifiedScrollRef.current;
      if (unified && unified.scrollLeft !== scrollLeft) {
        unified.scrollLeft = scrollLeft;
      }
    }, []);

    useLayoutEffect(() => {
      const root = panelRef.current;
      const unified = unifiedScrollRef.current;
      const spacer = unifiedSpacerRef.current;
      if (!root || !unified || !spacer || !scrollbarHost) return;

      const vendorScrolls = Array.from(
        root.querySelectorAll<HTMLElement>(".pricing-table-vendor-scroll"),
      );
      const update = () => {
        const maxScrollWidth = vendorScrolls.reduce(
          (width, scroll) => Math.max(width, scroll.scrollWidth),
          0,
        );
        const minClientWidth = vendorScrolls.reduce(
          (width, scroll) => Math.min(width, scroll.clientWidth),
          Number.POSITIVE_INFINITY,
        );
        spacer.style.width = `${maxScrollWidth}px`;
        scrollbarHost.hidden =
          vendorScrolls.length === 0 ||
          maxScrollWidth <= minClientWidth + 1;
        if (!scrollbarHost.hidden) syncVendorScrolls(unified.scrollLeft);
      };

      const observer = new ResizeObserver(update);
      observer.observe(root);
      vendorScrolls.forEach((scroll) => {
        observer.observe(scroll);
        const table = scroll.firstElementChild;
        if (table) observer.observe(table);
      });
      update();
      return () => {
        observer.disconnect();
        scrollbarHost.hidden = false;
      };
    }, [loading, scrollbarHost, syncVendorScrolls, vendorGroups]);

    const now = useMemo(() => new Date(nowTick), [nowTick]);

    const isModelLocked = (model: string) =>
      tableRef.current.lockedModels.includes(model.trim());

    const editBlockReason = (rule: PricingRule): string | null => {
      if (isModelLocked(rule.model)) {
        return `「${rule.model}」已一级锁定，请先解锁模型`;
      }
      if (rule.locked) {
        return "该日期区间已二级锁定，请先解锁区间";
      }
      return null;
    };

    const editableRule = (id: string) => {
      const rule = tableRef.current.rules.find(item => item.id === id);
      if (!rule) return;
      const block = editBlockReason(rule);
      if (block) {
        flash(block, false);
        return;
      }
      return rule;
    };

    const tryPatchRule = (
      id: string,
      change: Partial<PricingRule> | ((current: PricingRule) => Partial<PricingRule>),
    ) => {
      const cur = tableRef.current;
      const target = editableRule(id);
      if (!target) return;
      const patch = typeof change === "function" ? change(target) : change;
      const nextRules = cur.rules.map(rule => rule.id === id ? { ...rule, ...patch } : rule);
      try {
        validateRules(nextRules);
      } catch (e) {
        flash(e instanceof Error ? e.message : "日期不符合规则", false);
        // still apply so user can continue editing toward a valid state
      }
      applyLocal({ ...cur, rules: nextRules });
    };

    const addPeakWindow = (id: string) => tryPatchRule(id, rule => {
      const windows = rule.peakWindows || [];
      const { from, to } = windows.at(-1) ?? DEFAULT_DEEPSEEK_PEAK_WINDOWS[0]!;
      return { peakWindows: [...windows, { from, to }] };
    });

    const patchPeakWindow = (id: string, index: number, patch: Partial<PeakWindow>) =>
      tryPatchRule(id, rule => ({
        peakWindows: (rule.peakWindows || []).map((window, i) => i === index ? { ...window, ...patch } : window),
      }));

    const removePeakWindow = (id: string, index: number) =>
      tryPatchRule(id, rule => ({ peakWindows: (rule.peakWindows || []).filter((_, i) => i !== index) }));

    const patchInterval = (id: string, next: PricingRule) => {
      const cur = tableRef.current;
      applyLocal({
        ...cur,
        rules: cur.rules.map((r) => (r.id === id ? syncLegacyRates(next) : r)),
      });
    };

    const patchSubRule = (
      intervalId: string,
      subId: string,
      patch: Partial<PricingSubRule>,
    ) => {
      const rule = editableRule(intervalId);
      if (!rule) return;
      const subs = ensureSubRules(rule).map((s) =>
        s.id === subId ? { ...s, ...patch } : s,
      );
      patchInterval(intervalId, { ...rule, subRules: subs });
    };

    const copySubRule = (intervalId: string, subId: string) => {
      const rule = editableRule(intervalId);
      if (!rule) return;
      const subs = ensureSubRules(rule);
      const src = subs.find((s) => s.id === subId);
      if (!src) {
        flash("请先选中一条子规则，再复制", false);
        return;
      }
      const next: PricingSubRule = {
        id: newSubRuleId(),
        peakWeekdays: [...(src.peakWeekdays || [])],
        band: src.band,
        rates: { ...src.rates },
      };
      patchInterval(intervalId, { ...rule, subRules: [next, ...subs] });
      setSubEditorIntervalId(intervalId);
      setSelectedSubId(next.id);
      flash("已复制到列表顶部（优先级最高），请点「保存价目表」写入");
    };

    const addSubRule = (intervalId: string) => {
      const rule = editableRule(intervalId);
      if (!rule) return;
      const subs = ensureSubRules(rule);
      const seed = subs[0];
      const next: PricingSubRule = {
        id: newSubRuleId(),
        peakWeekdays: seed ? [...(seed.peakWeekdays || [])] : [],
        band: seed?.band === "peak" ? "idle" : "peak",
        rates: seed ? { ...seed.rates } : emptyRates(),
      };
      patchInterval(intervalId, { ...rule, subRules: [next, ...subs] });
      setSubEditorIntervalId(intervalId);
      setSelectedSubId(next.id);
      flash("已在列表顶部新增子规则（优先级最高），请点「保存价目表」写入");
    };

    const moveSubRule = (intervalId: string, fromIndex: number, toIndex: number) => {
      const rule = editableRule(intervalId);
      if (!rule) return;
      const subs = ensureSubRules(rule);
      if (
        fromIndex === toIndex ||
        fromIndex < 0 ||
        toIndex < 0 ||
        fromIndex >= subs.length ||
        toIndex >= subs.length
      ) {
        return;
      }
      const next = [...subs];
      const [item] = next.splice(fromIndex, 1);
      next.splice(toIndex, 0, item);
      patchInterval(intervalId, { ...rule, subRules: next });
    };

    const removeSubRule = (intervalId: string, subId: string) => {
      const rule = editableRule(intervalId);
      if (!rule) return;
      const subs = ensureSubRules(rule);
      if (subs.length <= 1) {
        flash("至少保留一条子规则", false);
        return;
      }
      patchInterval(intervalId, {
        ...rule,
        subRules: subs.filter((s) => s.id !== subId),
      });
      flash("已暂存删除子规则，请点「保存价目表」写入");
    };

    const setVendorCurrency = (vendor: string, currency: PricingCurrency) => {
      const cur = tableRef.current;
      applyLocal({
        ...cur,
        vendorCurrencies: {
          ...cur.vendorCurrencies,
          [vendor]: currency,
        },
      });
    };

    /** Level-1: lock/unlock whole model. Locking calls level-2 lock on all intervals. */
    const toggleModelLock = (model: string) => {
      const id = model.trim();
      if (!id) return;
      const cur = tableRef.current;
      if (cur.lockedModels.includes(id)) {
        applyLocal({
          ...cur,
          lockedModels: cur.lockedModels.filter((m) => m.trim() !== id),
        });
        return;
      }
      applyLocal(lockModel(cur, id));
    };

    /** Level-2: lock/unlock one date-interval (blocked while model is L1-locked). */
    const toggleRuleLock = (ruleId: string) => {
      const cur = tableRef.current;
      const target = cur.rules.find((r) => r.id === ruleId);
      if (!target) return;
      if (isModelLocked(target.model)) {
        flash(`「${target.model}」已一级锁定，请先解锁模型`, false);
        return;
      }
      const nextRules = cur.rules.map((r) =>
        r.id === ruleId ? { ...r, locked: !r.locked } : r,
      );
      applyLocal({ ...cur, rules: nextRules });
    };

    /** Local only until save. New start = previous inclusive end + 1 day. */
    const addNewRange = (src: PricingRule) => {
      const block = editBlockReason(src);
      if (block) {
        flash(block, false);
        return;
      }
      const cur = tableRef.current;
      if (!src.to) {
        flash(
          `「${src.model}」当前为「不限结束」（此后全部适用）。请先指定结束日期，保存前再新增区间。`,
          false,
        );
        return;
      }
      const newFrom = addDaysIso(src.to, 1);
      if (src.from && newFrom < src.from) {
        flash("结束日期无效，无法衔接新区间", false);
        return;
      }

      const right: PricingRule = syncLegacyRates({
        id: newRuleId(),
        vendor: src.vendor,
        model: src.model,
        from: newFrom,
        to: "",
        rates: { ...src.rates },
        idleRates: { ...(src.idleRates || src.rates) },
        peakWindows: (src.peakWindows || []).map((w) => ({ ...w })),
        peakWeekdays: normalizePeakWeekdays(src.peakWeekdays),
        subRules: ensureSubRules(src).map((s) => ({
          id: newSubRuleId(),
          peakWeekdays: [...(s.peakWeekdays || [])],
          band: s.band,
          rates: { ...s.rates },
        })),
        locked: false,
      });
      const nextRules = [...cur.rules, right];
      try {
        validateRules(nextRules);
      } catch (e) {
        flash(e instanceof Error ? e.message : "无法新增区间", false);
        return;
      }
      applyLocal({ ...cur, rules: nextRules });
      flash(`已暂存新区间（自 ${newFrom} 起），请点「保存价目表」写入`);
    };

    const removeInterval = (rule: PricingRule, intervalCount: number) => {
      if (intervalCount <= 1) return;
      const block = editBlockReason(rule);
      if (block) {
        flash(block, false);
        return;
      }
      const cur = tableRef.current;
      if (subEditorIntervalId === rule.id) closeSubEditor();
      applyLocal({
        ...cur,
        rules: cur.rules.filter((r) => r.id !== rule.id),
      });
      flash(`已暂存删除，请点「保存价目表」写入`);
    };

    const RATE_FIELDS = [
      "cacheRead",
      "input",
      "cacheWrite",
      "output",
    ] as const;

    const renderPeakWindowEditor = (rule: PricingRule, locked: boolean) => {
      const peakWindows = rule.peakWindows || [];
      return (
        <div
          className="pricing-windows-inline"
          onClick={(e) => e.stopPropagation()}
        >
          {peakWindows.length === 0 ? (
            <span
              className="pricing-windows-empty"
              data-tooltip="未配置时按列表优先级，不区分钟点"
            >
              未配置
            </span>
          ) : (
            peakWindows.map((w, wi) => (
              <span key={wi} className="pricing-window-chip">
                <input
                  type="time"
                  className="pricing-time-input"
                  value={(w.from || "").slice(0, 5)}
                  disabled={locked}
                  data-tooltip="高峰起始（含）"
                  onChange={(e) =>
                    patchPeakWindow(rule.id, wi, {
                      from: e.target.value || "00:00",
                    })
                  }
                />
                <span className="pricing-window-sep">–</span>
                <input
                  type="time"
                  className="pricing-time-input"
                  value={(w.to || "").slice(0, 5)}
                  disabled={locked}
                  data-tooltip="高峰结束（不含）"
                  onChange={(e) =>
                    patchPeakWindow(rule.id, wi, {
                      to: e.target.value || "00:00",
                    })
                  }
                />
                <button
                  type="button"
                  className="pricing-window-remove"
                  data-tooltip="删除此时段" aria-label="删除此时段"
                  disabled={locked}
                  onClick={() => removePeakWindow(rule.id, wi)}
                >
                  ×
                </button>
              </span>
            ))
          )}
          <button
            type="button"
            className="pricing-btn pricing-btn-secondary pricing-btn-sm"
            disabled={locked}
            data-tooltip={locked ? "已锁定，请先解锁" : "添加高峰时段"} aria-label={locked ? "已锁定，请先解锁" : "添加高峰时段"}
            onClick={() => addPeakWindow(rule.id)}
          >
            添加时段
          </button>
        </div>
      );
    };

    const renderIntervalEditor = (model: string) => {
      const list = rulesByModel.get(model) ?? [];
      const modelLocked = table.lockedModels.includes(model.trim());
      return list.map((r, idx) => {
        const intervalLocked = !!r.locked;
        const locked = modelLocked || intervalLocked;
        const peakWindows = r.peakWindows || [];
        const intervalCount = list.length;
        const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
        const showCurrent = dateInInclusiveRange(today, r.from, r.to);
        const snapAt = (() => {
          if (showCurrent) return now;
          const raw = (r.from || today).trim();
          const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
          if (!m) return now;
          const d = new Date(now);
          d.setFullYear(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
          return d;
        })();
        const live = currentRatesForModel([r], r.model, snapAt);
        const showSnap = !!live;
        const showWindows = live?.band === "peak";
        const span = (showSnap ? 1 : 0) + (showWindows ? 1 : 0) + 1;
        const rowClass =
          "pricing-row" +
          (idx === 0 ? " is-model-start" : " is-interval-cont") +
          (locked ? " is-locked" : "");
        const lockHint = modelLocked
          ? "已一级锁定，请先解锁模型"
          : intervalLocked
            ? "已二级锁定，请先解锁区间"
            : null;
        const dateCells = (
          <>
            <td rowSpan={span}>
              <BoundDateField
                kind="from"
                value={r.from}
                disabled={locked}
                onChange={(from) => tryPatchRule(r.id, { from })}
              />
            </td>
            <td className="pricing-date-end" rowSpan={span}>
              <BoundDateField
                kind="to"
                value={r.to}
                peerDate={r.from}
                disabled={locked}
                onChange={(to) => tryPatchRule(r.id, { to })}
              />
            </td>
          </>
        );
        const actionCell = (
          <td className="pricing-row-actions" rowSpan={span}>
            <div className="pricing-row-actions-inner">
              <PricingLockButton
                level={2}
                locked={intervalLocked}
                disabled={modelLocked}
                label={
                  intervalLocked
                    ? `二级解锁区间 ${r.model}`
                    : `二级锁定区间 ${r.model}`
                }
                onClick={() => toggleRuleLock(r.id)}
              />
              <button
                type="button"
                className="pricing-btn pricing-btn-accent pricing-btn-sm"
                data-tooltip={
                  lockHint || "暂存：上一段结束日+1 起新增不限结束区间"
                } aria-label={
                  lockHint || "暂存：上一段结束日+1 起新增不限结束区间"
                }
                disabled={locked}
                onClick={() => addNewRange(r)}
              >
                新增区间
              </button>
              {intervalCount > 1 ? (
                <button
                  type="button"
                  className="pricing-btn pricing-btn-danger pricing-btn-sm"
                  data-tooltip={lockHint || undefined} aria-label={lockHint || undefined}
                  disabled={locked}
                  onClick={() => removeInterval(r, intervalCount)}
                >
                  删除区间
                </button>
              ) : null}
            </div>
          </td>
        );
        return (
          <Fragment key={r.id}>
            {idx > 0 ? (
              <tr className="pricing-interval-sep" aria-hidden>
                <td colSpan={9} />
              </tr>
            ) : null}
            {showSnap && live ? (
              <tr
                className={
                  rowClass +
                  " pricing-current-now" +
                  (showWindows ? " pricing-split-windows" : "")
                }
              >
                {dateCells}
                <td
                  className={
                    "pricing-weekday-cell pricing-band-cell is-band-top-left is-" +
                    live.band
                  }
                >
                  {showCurrent ? (
                    <span className="pricing-current-chip">当前</span>
                  ) : null}
                  {formatWeekdaysHint(live.subRule?.peakWeekdays)}
                </td>
                <td
                  className={
                    "pricing-part-col pricing-rates-start pricing-band-cell is-" +
                    live.band
                  }
                >
                  <span className={"pricing-part-tag is-" + live.band}>
                    {live.band === "idle" ? "闲时" : "高峰"}
                  </span>
                </td>
                {RATE_FIELDS.map((field, fi) => (
                  <td
                    key={field}
                    className={
                      "pricing-band-cell is-" +
                      live.band +
                      (fi === RATE_FIELDS.length - 1
                        ? " pricing-rates-end is-band-top-right"
                        : "")
                    }
                  >
                    <span className="pricing-current-value">
                      {live.rates[field]}
                    </span>
                  </td>
                ))}
                {actionCell}
              </tr>
            ) : null}
            {showWindows ? (
              <tr
                className={"pricing-windows-row" + (locked ? " is-locked" : "")}
              >
                {showSnap ? null : dateCells}
                <td
                  className={
                    "pricing-windows-cell pricing-band-cell is-peak" +
                    (showSnap ? "" : " is-band-top-left is-band-top-right")
                  }
                  colSpan={6}
                >
                  <div className="pricing-windows-inner">
                    <span className="pricing-windows-label">高峰时段</span>
                    <span className="pricing-windows-empty">
                      {formatPeakWindowsHint(peakWindows)}
                    </span>
                  </div>
                </td>
                {showSnap ? null : actionCell}
              </tr>
            ) : null}
            <tr className={rowClass + " pricing-edit-sub-row"}>
              {showSnap || showWindows ? null : dateCells}
              <td
                className={
                  "pricing-edit-sub-cell" +
                  (showSnap || showWindows ? " is-band-bottom" : " is-band-only")
                }
                colSpan={6}
              >
                <button
                  type="button"
                  className="pricing-edit-sub-btn"
                  data-tooltip="打开子规则列表，修改或新增价格规则" aria-label="打开子规则列表，修改或新增价格规则"
                  onClick={() => setSubEditorIntervalId(r.id)}
                >
                  修改/新增价格规则
                  <span className="pricing-edit-sub-plus" aria-hidden>
                    +
                  </span>
                </button>
              </td>
              {showSnap || showWindows ? null : actionCell}
            </tr>
          </Fragment>
        );
      });
    };

    const editorRules = editorModel
      ? (rulesByModel.get(editorModel) ?? [])
      : [];
    const editorSubRule = subEditorIntervalId
      ? table.rules.find((r) => r.id === subEditorIntervalId) || null
      : null;

    return (
      <div ref={panelRef} className="pricing-panel">
        <div className="pricing-sync-banner" role="note">
          <strong>模型列表与「通用」同步</strong>
          <span>
            已下架模型保留在列表底部，用于历史计费。修改价格需解锁模型与规则，并保存生效。
          </span>
        </div>

        {loading ? (
          <p className="hint">加载价目表…</p>
        ) : (
          <>
            <section className="settings-card">
              <div className="settings-card-head">
                <h2>显示与编辑</h2>
              </div>
              <div className="pricing-toolbar">
                <label className="settings-half">
                  统计页默认货币
                  <select
                    value={table.displayCurrency}
                    onChange={(e) =>
                      applyLocal({
                        ...tableRef.current,
                        displayCurrency:
                          e.target.value === "USD" ? "USD" : "CNY",
                      })
                    }
                  >
                    <option value="CNY">人民币 (CNY)</option>
                    <option value="USD">美元 (USD)</option>
                  </select>
                </label>
                <div className="pricing-toolbar-actions">
                  {dirty ? (
                    <span className="pricing-dirty-hint">有未保存修改</span>
                  ) : null}
                </div>
              </div>
              <p className="hint">
                计费货币按厂商设置。主表价格按当前日期、钟点与适用星期匹配区间。子规则可重叠，按列表从上到下取第一条命中。日期区间须闭区间衔接。
              </p>
            </section>

            {vendorGroups.every((g) => g.models.length === 0) ? (
              <div className="settings-card">
                <p className="hint">
                  通用中尚无可用模型。请先在「通用」配置厂商与模型。
                </p>
              </div>
            ) : (
              vendorGroups.map(({ vendor, models }) => {
                if (models.length === 0) return null;
                const vendorCur =
                  table.vendorCurrencies[vendor] ??
                  defaultVendorCurrency(vendor);
                const unitShort = vendorCur === "USD" ? "$/1M" : "¥/1M";
                return (
                  <section
                    key={vendor}
                    className="settings-card pricing-vendor"
                  >
                    <div className="settings-card-head pricing-vendor-head">
                      <h2>{vendor}</h2>
                      <label className="pricing-vendor-currency">
                        <span className="pricing-vendor-currency-label">
                          计费货币
                        </span>
                        <select
                          value={vendorCur}
                          onChange={(e) =>
                            setVendorCurrency(
                              vendor,
                              e.target.value === "USD" ? "USD" : "CNY",
                            )
                          }
                        >
                          <option value="CNY">人民币 (CNY)</option>
                          <option value="USD">美元 (USD)</option>
                        </select>
                      </label>
                    </div>
                    <div
                      className="pricing-table-scroll pricing-table-vendor-scroll"
                      onScroll={(event) =>
                        syncVendorScrolls(event.currentTarget.scrollLeft)
                      }
                    >
                      <table className="pricing-table pricing-table-current">
                        <thead>
                          <tr>
                            <th>模型 ID</th>
                            <th data-tooltip="百万tokens输入（缓存命中）">
                              <span className="pricing-th-main">Cache Read</span>
                              <span className="pricing-th-unit">{unitShort}</span>
                            </th>
                            <th data-tooltip="百万tokens输入（缓存未命中）">
                              <span className="pricing-th-main">Input</span>
                              <span className="pricing-th-unit">{unitShort}</span>
                            </th>
                            <th data-tooltip="百万tokens缓存写入">
                              <span className="pricing-th-main">Cache Write</span>
                              <span className="pricing-th-unit">{unitShort}</span>
                            </th>
                            <th data-tooltip="百万tokens输出">
                              <span className="pricing-th-main">Output</span>
                              <span className="pricing-th-unit">{unitShort}</span>
                            </th>
                            <th>操作</th>
                          </tr>
                        </thead>
                        <tbody>
                          {models.map(({ id: model, retired }) => {
                            const modelLocked = table.lockedModels.includes(
                              model.trim(),
                            );
                            const current = currentRatesForModel(
                              rulesByModel.get(model.trim()) ?? [],
                              model,
                              now,
                            );
                            const rates = current?.rates ?? emptyRates();
                            const band = current?.band;
                            return (
                              <tr
                                key={model}
                                className={
                                  "pricing-row pricing-current-row" +
                                  (modelLocked ? " is-locked" : "") +
                                  (retired ? " is-retired" : "") +
                                  (band === "idle"
                                    ? " is-idle"
                                    : band === "peak"
                                      ? " is-peak"
                                      : " is-miss")
                                }
                              >
                                <td className="pricing-model-cell">
                                  <div className="pricing-model-cell-inner">
                                    <PricingLockButton
                                      level={1}
                                      locked={modelLocked}
                                      label={
                                        modelLocked
                                          ? `一级解锁 ${model}`
                                          : `一级锁定 ${model}`
                                      }
                                      onClick={() => toggleModelLock(model)}
                                    />
                                    <span
                                      className="pricing-model-id"
                                      data-tooltip={
                                        retired
                                          ? `${model}（通用已下架，保留计费）`
                                          : model
                                      }
                                    >
                                      {model}
                                    </span>
                                    {retired ? (
                                      <span
                                        className="pricing-band-pill is-retired"
                                        data-tooltip="该模型已不在通用列表中，保留以免历史用量无法计价"
                                      >
                                        已下架
                                      </span>
                                    ) : null}
                                    <span
                                      className={
                                        "pricing-band-pill is-" + (band || "miss")
                                      }
                                    >
                                      {band === "idle"
                                        ? "闲时"
                                        : band === "peak"
                                          ? "高峰"
                                          : "无匹配"}
                                    </span>
                                  </div>
                                </td>
                                {RATE_FIELDS.map((field) => (
                                  <td key={field} className="pricing-current-cell">
                                    <span className="pricing-current-value">
                                      {rates[field]}
                                    </span>
                                  </td>
                                ))}
                                <td className="pricing-row-actions">
                                  <div className="pricing-row-actions-inner">
                                    <button
                                      type="button"
                                      className="pricing-btn pricing-btn-accent pricing-btn-sm"
                                      onClick={() => setEditorModel(model)}
                                    >
                                      修改规则
                                    </button>
                                  </div>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </section>
                );
              })
            )}
          </>
        )}

        {editorModel
          ? createPortal(
              <div
                className="pricing-rule-backdrop"
                role="presentation"
                onClick={(e) => {
                  if (e.target === e.currentTarget) closeRuleEditor();
                }}
              >
                <div
                  className="pricing-rule-modal"
                  role="dialog"
                  aria-modal="true"
                  aria-labelledby="pricing-rule-title"
                >
                  {modalToast && !editorSubRule ? (
                    <div
                      className={
                        "pricing-modal-toast" +
                        (modalToast.ok ? " is-ok" : " is-fail")
                      }
                      role="status"
                    >
                      {modalToast.message}
                    </div>
                  ) : null}
                  <header className="pricing-rule-modal-head">
                    <h3 id="pricing-rule-title">{editorModel}</h3>
                    <button
                      type="button"
                      className="pricing-btn pricing-btn-secondary pricing-btn-sm"
                      onClick={closeRuleEditor}
                    >
                      关闭
                    </button>
                  </header>
                  <div className="pricing-rule-modal-body">
                    {editorRules.length === 0 ? (
                      <p className="hint">该模型尚无区间。</p>
                    ) : (
                      <div className="pricing-table-scroll">
                        <table className="pricing-table">
                          <thead>
                            <tr>
                              <th>起始</th>
                              <th className="pricing-date-end">结束</th>
                              <th>适用星期</th>
                              <th className="pricing-part-col pricing-rates-start">
                                时段
                              </th>
                              <th>
                                <span className="pricing-th-main">
                                  Cache Read
                                </span>
                              </th>
                              <th>
                                <span className="pricing-th-main">Input</span>
                              </th>
                              <th>
                                <span className="pricing-th-main">
                                  Cache Write
                                </span>
                              </th>
                              <th className="pricing-rates-end">
                                <span className="pricing-th-main">Output</span>
                              </th>
                              <th className="pricing-row-actions">操作</th>
                            </tr>
                          </thead>
                          <tbody>{renderIntervalEditor(editorModel)}</tbody>
                        </table>
                      </div>
                    )}
                  </div>
                </div>
              </div>,
              document.body,
            )
          : null}

        {editorSubRule
          ? createPortal(
              <div
                className="pricing-rule-backdrop pricing-sub-backdrop"
                role="presentation"
                onClick={(e) => {
                  if (e.target === e.currentTarget) closeSubEditor();
                }}
              >
                <div
                  className="pricing-rule-modal pricing-sub-modal"
                  role="dialog"
                  aria-modal="true"
                  aria-labelledby="pricing-sub-title"
                >
                  {modalToast ? (
                    <div
                      className={
                        "pricing-modal-toast" +
                        (modalToast.ok ? " is-ok" : " is-fail")
                      }
                      role="status"
                    >
                      {modalToast.message}
                    </div>
                  ) : null}
                  <header className="pricing-rule-modal-head">
                    <div>
                      <h3 id="pricing-sub-title">
                        价格规则 · {editorSubRule.model}
                      </h3>
                      <p className="hint pricing-sub-hint">
                        越靠上优先级越高。高峰行下方为高峰时段；未配置时按列表优先级，不区分钟点。再点选中行可取消选中。
                      </p>
                    </div>
                    <button
                      type="button"
                      className="pricing-btn pricing-btn-secondary pricing-btn-sm"
                      onClick={closeSubEditor}
                    >
                      关闭
                    </button>
                  </header>
                  <div className="pricing-rule-modal-body">
                    {(() => {
                      const rule = editorSubRule;
                      const modelLocked = table.lockedModels.includes(
                        rule.model.trim(),
                      );
                      const locked = modelLocked || !!rule.locked;
                      const lockHint = modelLocked
                        ? "已一级锁定，请先解锁模型"
                        : rule.locked
                          ? "已二级锁定，请先解锁区间"
                          : null;
                      const subs = ensureSubRules(rule);
                      const live = currentRatesForModel(
                        [rule],
                        rule.model,
                        now,
                      );
                      const liveId = live?.subRule?.id;
                      const selectedIndex = selectedSubId
                        ? subs.findIndex((s) => s.id === selectedSubId)
                        : -1;
                      const hasSelection = selectedIndex >= 0;
                      const requireSelect = (label: string) => {
                        if (hasSelection) return true;
                        flash(`请先选中一条子规则，再${label}`, false);
                        return false;
                      };
                      return (
                        <div className="pricing-sub-editor">
                        <div className="pricing-sub-layout">
                          <div className="pricing-table-scroll">
                            <table className="pricing-table pricing-sub-table">
                              <thead>
                                <tr>
                                  <th className="pricing-prio-col">当前有效</th>
                                  <th>适用星期</th>
                                  <th className="pricing-part-col pricing-rates-start">
                                    时段
                                  </th>
                                  <th>
                                    <span className="pricing-th-main">
                                      Cache Read
                                    </span>
                                  </th>
                                  <th>
                                    <span className="pricing-th-main">Input</span>
                                  </th>
                                  <th>
                                    <span className="pricing-th-main">
                                      Cache Write
                                    </span>
                                  </th>
                                  <th className="pricing-rates-end">
                                    <span className="pricing-th-main">Output</span>
                                  </th>
                                </tr>
                              </thead>
                              <tbody>
                                {subs.map((sub, index) => {
                                  const selected = selectedSubId === sub.id;
                                  const showPeakWindows = sub.band === "peak";
                                  const onRowClick = (
                                    e: MouseEvent<HTMLTableRowElement>,
                                  ) => {
                                    const el = e.target as HTMLElement;
                                    if (
                                      el.closest(
                                        "input, select, button, .pricing-weekday-chip",
                                      )
                                    ) {
                                      setSelectedSubId(sub.id);
                                      return;
                                    }
                                    setSelectedSubId((cur) =>
                                      cur === sub.id ? null : sub.id,
                                    );
                                  };
                                  return (
                                    <Fragment key={sub.id}>
                                  {index > 0 ? (
                                    <tr
                                      className="pricing-sub-gap"
                                      aria-hidden
                                    >
                                      <td colSpan={7} />
                                    </tr>
                                  ) : null}
                                  <tr
                                    className={
                                      "pricing-row pricing-sub-row pricing-band-" +
                                      sub.band +
                                      (liveId === sub.id ? " is-live" : "") +
                                      (selected ? " is-selected" : "") +
                                      (showPeakWindows
                                        ? " has-windows pricing-split-windows"
                                        : "")
                                    }
                                    onClick={onRowClick}
                                  >
                                    <td
                                      className={
                                        "pricing-prio-cell" +
                                        (liveId === sub.id
                                          ? " is-live-status"
                                          : "")
                                      }
                                      rowSpan={showPeakWindows ? 2 : 1}
                                    >
                                      {liveId === sub.id ? (
                                        <span className="pricing-live-status">
                                          <span
                                            className="pricing-live-dot"
                                            aria-hidden
                                          />
                                          生效中
                                        </span>
                                      ) : (
                                        <span className="pricing-current-empty">
                                          未生效
                                        </span>
                                      )}
                                    </td>
                                    <td
                                      className={
                                        "pricing-weekday-cell pricing-band-cell is-" +
                                        sub.band +
                                        (showPeakWindows
                                          ? " is-soft-top-left"
                                          : " is-soft-left")
                                      }
                                    >
                                      <WeekdayChips
                                        compact
                                        value={sub.peakWeekdays || []}
                                        disabled={locked}
                                        onChange={(next) =>
                                          patchSubRule(rule.id, sub.id, {
                                            peakWeekdays: next,
                                          })
                                        }
                                      />
                                    </td>
                                    <td
                                      className={
                                        "pricing-part-col pricing-rates-start pricing-band-cell is-" +
                                        sub.band
                                      }
                                    >
                                      <select
                                        className={
                                          "pricing-band-select is-" + sub.band
                                        }
                                        value={sub.band}
                                        disabled={locked}
                                        onChange={(e) =>
                                          patchSubRule(rule.id, sub.id, {
                                            band:
                                              e.target.value === "idle"
                                                ? "idle"
                                                : "peak",
                                          })
                                        }
                                      >
                                        <option value="idle">闲时</option>
                                        <option value="peak">高峰</option>
                                      </select>
                                    </td>
                                    {RATE_FIELDS.map((field, fi) => (
                                      <td
                                        key={field}
                                        className={
                                          "pricing-band-cell is-" +
                                          sub.band +
                                          (fi === RATE_FIELDS.length - 1
                                            ? " pricing-rates-end" +
                                              (showPeakWindows
                                                ? " is-soft-top-right"
                                                : " is-soft-right")
                                            : "")
                                        }
                                      >
                                        <PricingRateInput
                                          className={
                                            "pricing-rate-input is-" + sub.band
                                          }
                                          value={sub.rates[field]}
                                          disabled={locked}
                                          title={lockHint || "单价"}
                                          onCommit={(n) =>
                                            patchSubRule(rule.id, sub.id, {
                                              rates: {
                                                ...sub.rates,
                                                [field]: n,
                                              },
                                            })
                                          }
                                        />
                                      </td>
                                    ))}
                                  </tr>
                                  {showPeakWindows ? (
                                    <tr
                                      className={
                                        "pricing-windows-row" +
                                        (selected ? " is-selected" : "")
                                      }
                                      onClick={onRowClick}
                                    >
                                      <td
                                        className="pricing-windows-cell pricing-band-cell is-peak is-soft-bottom"
                                        colSpan={6}
                                      >
                                        <div className="pricing-windows-inner">
                                          <span className="pricing-windows-label">
                                            高峰时段
                                          </span>
                                          {renderPeakWindowEditor(
                                            rule,
                                            locked,
                                          )}
                                        </div>
                                      </td>
                                    </tr>
                                  ) : null}
                                    </Fragment>
                                  );
                                })}
                              </tbody>
                            </table>
                          </div>
                          <aside
                            className="pricing-sub-side"
                            aria-label="价格规则操作"
                          >
                            <button
                              type="button"
                              className="pricing-btn pricing-btn-secondary"
                              disabled={!hasSelection || selectedIndex === 0}
                              data-tooltip={
                                hasSelection
                                  ? "上移（提高优先级）"
                                  : "请先选中一条价格规则"
                              } aria-label={
                                hasSelection
                                  ? "上移（提高优先级）"
                                  : "请先选中一条价格规则"
                              }
                              onClick={() => {
                                if (lockHint) {
                                  flash(lockHint, false);
                                  return;
                                }
                                if (!requireSelect("上移")) return;
                                moveSubRule(
                                  rule.id,
                                  selectedIndex,
                                  selectedIndex - 1,
                                );
                              }}
                            >
                              上移
                            </button>
                            <button
                              type="button"
                              className="pricing-btn pricing-btn-secondary"
                              disabled={
                                !hasSelection ||
                                selectedIndex === subs.length - 1
                              }
                              data-tooltip={
                                hasSelection
                                  ? "下移（降低优先级）"
                                  : "请先选中一条价格规则"
                              } aria-label={
                                hasSelection
                                  ? "下移（降低优先级）"
                                  : "请先选中一条价格规则"
                              }
                              onClick={() => {
                                if (lockHint) {
                                  flash(lockHint, false);
                                  return;
                                }
                                if (!requireSelect("下移")) return;
                                moveSubRule(
                                  rule.id,
                                  selectedIndex,
                                  selectedIndex + 1,
                                );
                              }}
                            >
                              下移
                            </button>
                            <button
                              type="button"
                              className="pricing-btn pricing-btn-danger"
                              disabled={!hasSelection || subs.length <= 1}
                              data-tooltip={
                                hasSelection
                                  ? "删除选中的价格规则"
                                  : "请先选中一条价格规则"
                              } aria-label={
                                hasSelection
                                  ? "删除选中的价格规则"
                                  : "请先选中一条价格规则"
                              }
                              onClick={() => {
                                if (lockHint) {
                                  flash(lockHint, false);
                                  return;
                                }
                                if (!requireSelect("删除")) return;
                                const id = selectedSubId;
                                if (!id) return;
                                const nextSel =
                                  subs[selectedIndex + 1]?.id ||
                                  subs[selectedIndex - 1]?.id ||
                                  null;
                                removeSubRule(rule.id, id);
                                setSelectedSubId(
                                  nextSel === id ? null : nextSel,
                                );
                              }}
                            >
                              删除
                            </button>
                            <button
                              type="button"
                              className="pricing-btn pricing-btn-secondary"
                              disabled={!hasSelection}
                              data-tooltip={
                                hasSelection
                                  ? "复制选中的价格规则到列表顶部"
                                  : "请先选中一条价格规则"
                              } aria-label={
                                hasSelection
                                  ? "复制选中的价格规则到列表顶部"
                                  : "请先选中一条价格规则"
                              }
                              onClick={() => {
                                if (lockHint) {
                                  flash(lockHint, false);
                                  return;
                                }
                                if (!requireSelect("复制")) return;
                                if (!selectedSubId) return;
                                copySubRule(rule.id, selectedSubId);
                              }}
                            >
                              复制
                            </button>
                            <button
                              type="button"
                              className="pricing-btn pricing-btn-accent"
                              data-tooltip="在列表顶部新增一条价格规则" aria-label="在列表顶部新增一条价格规则"
                              onClick={() => {
                                if (lockHint) {
                                  flash(lockHint, false);
                                  return;
                                }
                                addSubRule(rule.id);
                              }}
                            >
                              新增
                            </button>
                          </aside>
                        </div>
                        </div>
                      );
                    })()}
                  </div>
                </div>
              </div>,
              document.body,
            )
          : null}
        {scrollbarHost
          ? createPortal(
              <div
                ref={unifiedScrollRef}
                className="pricing-unified-scroll"
                aria-label="横向滚动全部厂商价目表"
                tabIndex={0}
                onScroll={(event) =>
                  syncVendorScrolls(event.currentTarget.scrollLeft)
                }
              >
                <div
                  ref={unifiedSpacerRef}
                  className="pricing-unified-scroll-spacer"
                />
              </div>,
              scrollbarHost,
            )
          : null}
      </div>
    );
  },
);
