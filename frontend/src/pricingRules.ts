import type { ModelPreset } from "./modelPresets";
import {
  DEFAULT_DAY_PARTS,
  DEFAULT_VENDOR_CURRENCIES,
  defaultSubRules,
  defaultVendorCurrency,
  emptyRates,
  lockNewModels,
  newRuleId,
  normalizePeakWeekdays,
  normalizePeakWindows,
  parseTimeToMinutes,
  syncLegacyRates,
  type PeakWindow,
  type PricingCurrency,
  type PricingDayParts,
  type PricingRule,
  type PricingSubRule,
  type PricingTable,
  type TokenRates,
} from "./pricingDefaults";

export function todayIso(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function addDaysIso(iso: string, days: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  if (!m) return iso;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Convert legacy half-open adjacency (next.from === prev.to) to inclusive. */
function migrateHalfOpenRules(rules: PricingRule[]): PricingRule[] {
  const byModel = new Map<string, PricingRule[]>();
  for (const r of rules) {
    const id = r.model.trim();
    if (!id) continue;
    if (!byModel.has(id)) byModel.set(id, []);
    byModel.get(id)!.push({ ...r });
  }
  const out: PricingRule[] = [];
  for (const list of byModel.values()) {
    list.sort((a, b) =>
      (a.from || "0000-01-01").localeCompare(b.from || "0000-01-01"),
    );
    for (let i = 0; i + 1 < list.length; i++) {
      const cur = list[i];
      const next = list[i + 1];
      if (cur.to && next.from && next.from === cur.to) {
        cur.to = addDaysIso(cur.to, -1);
      }
    }
    out.push(...list);
  }
  // preserve rules without model
  for (const r of rules) {
    if (!r.model.trim()) out.push(r);
  }
  return out;
}

function normalizeTable(raw: Partial<PricingTable> & {
  rules?: Array<
    Partial<PricingRule> & {
      cny?: TokenRates;
      usd?: TokenRates;
      rates?: TokenRates;
      idleRates?: TokenRates;
      peakWindows?: PeakWindow[];
      peakWeekdays?: number[];
    }
  >;
  lockedModels?: string[];
  dayParts?: Partial<PricingDayParts>;
} | null | undefined): PricingTable {
  const displayCurrency: PricingCurrency =
    raw?.displayCurrency === "USD" ? "USD" : "CNY";
  const vendorCurrencies: Record<string, PricingCurrency> = {};
  const rawVc = raw?.vendorCurrencies ?? {};
  for (const [k, v] of Object.entries(rawVc)) {
    const vendor = k.trim();
    if (!vendor) continue;
    vendorCurrencies[vendor] = v === "USD" ? "USD" : "CNY";
  }

  const idleFrom =
    (raw?.dayParts?.idleFrom || DEFAULT_DAY_PARTS.idleFrom).trim() ||
    DEFAULT_DAY_PARTS.idleFrom;
  const idleTo =
    (raw?.dayParts?.idleTo || DEFAULT_DAY_PARTS.idleTo).trim() ||
    DEFAULT_DAY_PARTS.idleTo;
  const dayParts: PricingDayParts = {
    idleFrom:
      parseTimeToMinutes(idleFrom) >= 0 ? idleFrom : DEFAULT_DAY_PARTS.idleFrom,
    idleTo: parseTimeToMinutes(idleTo) >= 0 ? idleTo : DEFAULT_DAY_PARTS.idleTo,
  };
  const hasLegacyDayParts = !!raw?.dayParts;

  const modelIdsFromRules = new Set<string>();

  const rules = Array.isArray(raw?.rules)
    ? raw!.rules.map((r) => {
        const vendor = (r.vendor || "").trim();
        let cur =
          vendorCurrencies[vendor] ?? defaultVendorCurrency(vendor);
        if (vendor && !(vendor in vendorCurrencies)) {
          vendorCurrencies[vendor] = cur;
        }
        let rates: TokenRates;
        if (r.rates) {
          rates = { ...emptyRates(), ...r.rates };
        } else {
          const legacy =
            cur === "USD"
              ? (r as { usd?: TokenRates }).usd
              : (r as { cny?: TokenRates }).cny;
          rates = { ...emptyRates(), ...(legacy || {}) };
        }
        const idleRates = r.idleRates
          ? { ...emptyRates(), ...r.idleRates }
          : { ...rates };
        const peakWindows = normalizePeakWindows(
          r.peakWindows,
          rates,
          idleRates,
          hasLegacyDayParts && r.peakWindows === undefined
            ? dayParts
            : undefined,
        );
        const model = (r.model || "").trim();
        if (model) modelIdsFromRules.add(model);
        // Level-2: explicit flag, otherwise default locked
        const locked = typeof r.locked === "boolean" ? r.locked : true;
        return syncLegacyRates({
          id: (r.id || "").trim() || newRuleId(),
          vendor,
          model,
          from: (r.from || "").trim(),
          to: (r.to || "").trim(),
          rates,
          idleRates,
          peakWindows,
          peakWeekdays: normalizePeakWeekdays(
            (r as { peakWeekdays?: number[] }).peakWeekdays,
          ),
          subRules: Array.isArray((r as { subRules?: PricingSubRule[] }).subRules)
            ? (r as { subRules: PricingSubRule[] }).subRules
            : [],
          locked,
        });
      })
    : [];

  // Level-1: explicit list, otherwise lock every model by default
  let lockedModels: string[];
  if (Array.isArray(raw?.lockedModels)) {
    lockedModels = [
      ...new Set(
        raw!.lockedModels
          .map((s) => String(s || "").trim())
          .filter(Boolean),
      ),
    ];
  } else {
    lockedModels = [...modelIdsFromRules];
  }

  return {
    displayCurrency,
    vendorCurrencies,
    lockedModels,
    rules,
  };
}

/** Level-2: lock one date-interval. */
function lockInterval(rules: PricingRule[], ruleId: string): PricingRule[] {
  return rules.map((r) => (r.id === ruleId ? { ...r, locked: true } : r));
}

/** Level-2: lock every interval of a model (called by level-1 lock). */
function lockIntervalsForModel(
  rules: PricingRule[],
  model: string,
): PricingRule[] {
  const id = model.trim();
  let next = rules;
  for (const r of rules) {
    if (r.model.trim() === id) next = lockInterval(next, r.id);
  }
  return next;
}

/** Level-1: lock a model and all of its intervals. */
export function lockModel(table: PricingTable, model: string): PricingTable {
  const id = model.trim();
  if (!id) return table;
  const locked = new Set(table.lockedModels.map((m) => m.trim()).filter(Boolean));
  locked.add(id);
  return {
    ...table,
    lockedModels: [...locked],
    rules: lockIntervalsForModel(table.rules, id),
  };
}

/** Lock every model via level-1 (which locks level-2). */
function lockAllModels(table: PricingTable): PricingTable {
  const ids = [
    ...new Set(table.rules.map((r) => r.model.trim()).filter(Boolean)),
  ];
  return ids.reduce((acc, id) => lockModel(acc, id), table);
}

/** After syncing presets, level-2-lock any newly appeared model intervals. */
function lockNewModelRules(
  prevRules: PricingRule[],
  nextRules: PricingRule[],
): PricingRule[] {
  const prev = new Set(prevRules.map((r) => r.model).filter(Boolean));
  return nextRules.map((r) => {
    const id = r.model.trim();
    if (id && !prev.has(id)) return { ...r, locked: true };
    return r;
  });
}

function syncRulesToPresets(
  rules: PricingRule[],
  presets: ModelPreset[],
  vendorCurrencies: Record<string, PricingCurrency>,
): PricingRule[] {
  const byModel = new Map<string, PricingRule[]>();
  for (const r of rules) {
    const id = r.model.trim();
    if (!id) continue;
    if (!byModel.has(id)) byModel.set(id, []);
    byModel.get(id)!.push(r);
  }

  const out: PricingRule[] = [];
  const seen = new Set<string>();
  for (const p of presets) {
    const id = p.model.trim();
    if (id) seen.add(id);
    const existing = byModel.get(id);
    if (existing && existing.length > 0) {
      for (const r of existing) {
        out.push({ ...r, vendor: p.group || r.vendor, model: id });
      }
      continue;
    }
    out.push(
      syncLegacyRates({
        id: newRuleId(),
        vendor: p.group,
        model: p.model,
        from: "",
        to: "",
        rates: emptyRates(),
        idleRates: emptyRates(),
        peakWindows: [],
        peakWeekdays: [],
        subRules: defaultSubRules(),
        locked: true,
      }),
    );
    if (!(p.group in vendorCurrencies)) {
      vendorCurrencies[p.group] =
        DEFAULT_VENDOR_CURRENCIES[p.group] ?? defaultVendorCurrency(p.group);
    }
  }
  // Keep retired models (no longer in 通用) so historical usage can still be priced.
  for (const r of rules) {
    const id = r.model.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const leftover = byModel.get(id);
    if (!leftover?.length) continue;
    out.push(...leftover);
  }
  return out;
}

function syncPricingTable(
  cur: PricingTable,
  presets: ModelPreset[],
  prevRulesForLock: PricingRule[] = cur.rules,
): PricingTable {
  const vendorCurrencies = { ...cur.vendorCurrencies };
  const syncedRules = lockNewModelRules(
    prevRulesForLock,
    syncRulesToPresets(cur.rules, presets, vendorCurrencies),
  );
  return {
    displayCurrency: cur.displayCurrency,
    vendorCurrencies,
    lockedModels: lockNewModels(
      prevRulesForLock,
      syncedRules,
      cur.lockedModels,
    ),
    rules: syncedRules,
  };
}

export function defaultPricingTable(presets: ModelPreset[]): PricingTable {
  const vendorCurrencies = { ...DEFAULT_VENDOR_CURRENCIES };
  const rules = syncRulesToPresets([], presets, vendorCurrencies);
  return normalizeTable({ displayCurrency: "CNY", vendorCurrencies, rules });
}

export function restorePricingTable(raw: Parameters<typeof normalizeTable>[0], presets: ModelPreset[]) {
  const base = normalizeTable(raw);
  const restored = { ...base, rules: migrateHalfOpenRules(base.rules) };
  return normalizeTable(syncPricingTable(restored, presets, base.rules));
}

export function mergeTableWithPresets(table: PricingTable, presets: ModelPreset[]) {
  return normalizeTable(syncPricingTable(table, presets));
}

export function pricingTableToSave(table: PricingTable, presets: ModelPreset[]) {
  return lockAllModels(syncPricingTable(table, presets));
}

export function savedPricingTable(raw: Parameters<typeof normalizeTable>[0], presets: ModelPreset[]) {
  return lockAllModels(mergeTableWithPresets(normalizeTable(raw), presets));
}

export function modelSetSignature(presets: ModelPreset[]): string {
  return presets
    .map((p) => p.model.trim())
    .filter(Boolean)
    .sort()
    .join("\0");
}

/** Inclusive range keys; empty from=-∞, empty to=+∞ */
export function rangeStartKey(from: string): string {
  return from.trim() || "0000-01-01";
}
function rangeEndKey(to: string): string {
  return to.trim() || "9999-12-31";
}

/** Inclusive [from, to] overlap */
function rangesOverlap(
  a: { from: string; to: string },
  b: { from: string; to: string },
): boolean {
  return (
    rangeStartKey(a.from) <= rangeEndKey(b.to) &&
    rangeStartKey(b.from) <= rangeEndKey(a.to)
  );
}

function isIsoDate(s: string): boolean {
  return !s || /^\d{4}-\d{2}-\d{2}$/.test(s);
}

/**
 * Validate single-rule shape + no overlap + day continuity per model.
 * Continuity: sorted by from, adjacent must satisfy next.from === prev.to + 1 day
 * (open-start only allowed as first; open-end only as last).
 */
export function validateRules(rules: PricingRule[]): void {
  for (const r of rules) {
    if (!r.model.trim()) throw new Error("每条规则必须有模型 ID");
    for (const w of r.peakWindows || []) {
      if (parseTimeToMinutes(w.from) < 0 || parseTimeToMinutes(w.to) < 0) {
        throw new Error(
          `模型 ${r.model}：高峰时段须为 HH:MM（当前 ${w.from}–${w.to}）`,
        );
      }
    }
    if (!isIsoDate(r.from)) {
      throw new Error(`模型 ${r.model}：起始日期格式无效`);
    }
    if (!isIsoDate(r.to)) {
      throw new Error(`模型 ${r.model}：结束日期格式无效`);
    }
    // Inclusive: same day allowed; only reject to < from
    if (r.from && r.to && r.to < r.from) {
      throw new Error(`模型 ${r.model}：结束日期不能早于起始日期`);
    }
  }

  for (let i = 0; i < rules.length; i++) {
    for (let j = i + 1; j < rules.length; j++) {
      if (rules[i].model !== rules[j].model) continue;
      if (rangesOverlap(rules[i], rules[j])) {
        throw new Error(
          `模型 ${rules[i].model}：日期区间重叠，请调整起始/结束`,
        );
      }
    }
  }

  const byModel = new Map<string, PricingRule[]>();
  for (const r of rules) {
    const id = r.model.trim();
    if (!byModel.has(id)) byModel.set(id, []);
    byModel.get(id)!.push(r);
  }
  for (const [model, list] of byModel) {
    const sorted = [...list].sort((a, b) =>
      rangeStartKey(a.from).localeCompare(rangeStartKey(b.from)),
    );
    for (let i = 0; i < sorted.length; i++) {
      const cur = sorted[i];
      if (i === 0) {
        // open start ok
      } else if (!cur.from) {
        throw new Error(`模型 ${model}：仅第一段可以「不限起始」`);
      }
      if (i < sorted.length - 1 && !cur.to) {
        throw new Error(
          `模型 ${model}：中间区间不能「不限结束」，否则无法衔接后续`,
        );
      }
      if (i > 0) {
        const prev = sorted[i - 1];
        if (!prev.to) {
          throw new Error(`模型 ${model}：上一段不限结束，无法衔接`);
        }
        const expect = addDaysIso(prev.to, 1);
        if (cur.from !== expect) {
          throw new Error(
            `模型 ${model}：区间不连贯（上一段结束 ${prev.to}，下一段起始应为 ${expect}，当前为 ${cur.from || "不限"}）`,
          );
        }
      }
    }
  }
}

export function maxIsoDate(a: string, b: string): string {
  if (!a) return b;
  if (!b) return a;
  return a >= b ? a : b;
}
