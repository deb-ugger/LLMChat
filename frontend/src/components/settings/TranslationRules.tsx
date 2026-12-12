import { useEffect, useMemo, useRef, useState } from "react";
import type { Settings } from "../../api";
import { DEFAULT_LIT_PROMPT_GENERAL, resolveLiteraturePromptState, stringifyLiteraturePromptCatalog } from "../../literaturePrompt";
import { DEFAULT_MTOOL_PROMPT, DEFAULT_SUBTITLE_PROMPT, DEFAULT_SUBTITLE_RETIME_TRANSLATE_PROMPT,
  DEFAULT_TEXT_PROMPT, parseJsonArray, stringifyRules, type GlossaryEntry, type ReplaceRule } from "../../textTranslate";
import { LiteraturePromptPanel } from "../LiteraturePromptPanel";

export type FormEditor = {
  form: Settings;
  commitForm: (next: Settings, autoSave?: boolean, message?: string | null) => void;
};

export function MaxLengthInput({
  value,
  onCommit,
  min = 0,
  max = 50000,
}: {
  value: number;
  onCommit: (n: number) => void;
  min?: number;
  max?: number;
}) {
  const [draft, setDraft] = useState(() => String(value));
  const focusedRef = useRef(false);

  useEffect(() => {
    if (!focusedRef.current) setDraft(String(value));
  }, [value]);

  const normalize = (raw: string, fallback: number) => {
    const trimmed = raw.trim();
    if (!trimmed) return fallback;
    const parsed = Number.parseInt(trimmed, 10);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.min(max, Math.max(min, parsed));
  };

  return (
    <input
      type="text"
      inputMode="numeric"
      autoComplete="off"
      spellCheck={false}
      value={draft}
      onFocus={() => {
        focusedRef.current = true;
      }}
      onChange={(e) => {
        const next = e.target.value;
        if (next === "" || /^\d+$/.test(next)) setDraft(next);
      }}
      onBlur={() => {
        focusedRef.current = false;
        const n = normalize(draft, value);
        setDraft(String(n));
        if (n !== value) onCommit(n);
      }}
    />
  );
}

function ReplaceTable({
  title,
  hint,
  rows,
  onChange,
  showInfo,
  showEnabled,
}: {
  title: string;
  hint: string;
  rows: GlossaryEntry[];
  onChange: (rows: GlossaryEntry[]) => void;
  showInfo?: boolean;
  showEnabled?: boolean;
}) {
  const rowClass = [
    showEnabled ? "has-enabled" : "",
    showInfo ? "has-info" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div className="settings-rule-block">
      <div className="settings-rule-head">
        <h3>{title}</h3>
        <button
          type="button"
          className="settings-test-btn"
          onClick={() =>
            onChange([
              ...rows,
              {
                src: "",
                dst: "",
                info: "",
                enabled: true,
              },
            ])
          }
        >
          添加行
        </button>
      </div>
      <p className="hint">{hint}</p>
      {rows.length === 0 ? (
        <p className="hint">暂无条目</p>
      ) : (
        <div className="settings-rule-table-wrap">
          <table className={`settings-rule-table ${rowClass}`.trim()}>
            <thead>
              <tr>
                {showEnabled && <th className="settings-rule-enabled-col">启用</th>}
                <th>原文</th>
                <th>译文</th>
                {showInfo && <th>备注</th>}
                <th className="settings-rule-action-col" aria-label="操作" />
              </tr>
            </thead>
            <tbody>
              {rows.map((row, i) => (
                <tr
                  key={i}
                  className={showEnabled && row.enabled === false ? "is-disabled" : undefined}
                >
                  {showEnabled && (
                    <td className="settings-rule-enabled-col">
                      <input
                        type="checkbox"
                        className="settings-rule-enable"
                        checked={row.enabled !== false}
                        data-tooltip={row.enabled === false ? "启用此术语" : "停用此术语"}
                        aria-label="启用此术语"
                        onChange={(e) => {
                          const next = [...rows];
                          next[i] = { ...next[i], enabled: e.target.checked };
                          onChange(next);
                        }}
                      />
                    </td>
                  )}
                  <td>
                    <input
                      value={row.src}
                      placeholder="原文"
                      onChange={(e) => {
                        const next = [...rows];
                        next[i] = { ...next[i], src: e.target.value };
                        onChange(next);
                      }}
                    />
                  </td>
                  <td>
                    <input
                      value={row.dst}
                      placeholder="译文"
                      onChange={(e) => {
                        const next = [...rows];
                        next[i] = { ...next[i], dst: e.target.value };
                        onChange(next);
                      }}
                    />
                  </td>
                  {showInfo && (
                    <td>
                      <input
                        value={row.info ?? ""}
                        placeholder="可选"
                        onChange={(e) => {
                          const next = [...rows];
                          next[i] = { ...next[i], info: e.target.value };
                          onChange(next);
                        }}
                      />
                    </td>
                  )}
                  <td className="settings-rule-action-col">
                    <button
                      type="button"
                      className="settings-rule-del"
                      data-tooltip="删除此行"
                      aria-label="删除此行"
                      onClick={() => onChange(rows.filter((_, j) => j !== i))}
                    >
                      <svg viewBox="0 0 24 24" aria-hidden="true">
                        <path d="M4 7h16M9 7V4h6v3m3 0-1 13H7L6 7m4 4v5m4-5v5" />
                      </svg>
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}


export function LiteratureRules({form,commitForm}: FormEditor) {
  const litGlossaryRows = useMemo(
    () => parseJsonArray<GlossaryEntry>(form.translateGlossary, []),
    [form.translateGlossary],
  );
  const prompts = resolveLiteraturePromptState({
    catalogRaw: form.translatePromptCatalog, activeIdRaw: form.translatePromptId,
    legacyKind: form.translatePromptKind, legacyPrompt: form.translatePrompt,
  });
  return (
    <div
      className="settings-mode-llm-extra"
      onClick={(e) => e.stopPropagation()}
    >
      <div className="settings-field">
        <span className="settings-field-label">
          上下文段落数（0=关闭）
        </span>
        <p className="hint">
          将本次阅读中已翻译的前 N
          段原文与译文一并发送，便于术语与文风衔接。切换文档后会清空历史。
        </p>
        <div className="settings-row settings-row-controls">
          <MaxLengthInput
            value={form.translateContextParagraphs}
            min={0}
            max={20}
            onCommit={value => commitForm({...form, translateContextParagraphs: value}, false)}
          />
        </div>
      </div>
      <ReplaceTable
        title="文献术语表"
        hint="注入大模型提示词，保证整篇文档专有名词译法一致。与「文本翻译」术语表相互独立。"
        showInfo
        showEnabled
        rows={litGlossaryRows}
        onChange={rows => commitForm({...form, translateGlossary: stringifyRules(rows)}, rows.length !== litGlossaryRows.length)}
      />
      <div className="settings-rule-block">
        <div className="settings-rule-head">
          <h3>文献翻译提示词</h3>
        </div>
        <p className="hint">
          选择类型即可切换；修改内容后需点「保存」，自定义需填写标题后点「新增」。文献页工具栏「提示词」按钮可同样管理。
        </p>
        <LiteraturePromptPanel
          catalog={prompts.catalog}
          activeId={prompts.activeId}
          onCommit={({ catalog, activeId }) => {
            const prompt =
              catalog.find((c) => c.id === activeId)?.prompt ||
              DEFAULT_LIT_PROMPT_GENERAL;
            commitForm(
              {
                ...form,
                translatePromptCatalog:
                  stringifyLiteraturePromptCatalog(catalog),
                translatePromptId: activeId,
                translatePromptKind: activeId,
                translatePrompt: prompt,
              },
              true,
              null,
            );
          }}
        />
      </div>
    </div>
  );
}

export function TextRules({form,commitForm}: FormEditor) {
  type PromptTab =
    | "plain"
    | "mtool"
    | "subtitle"
    | "subtitleRetime";
  const [promptTab, setPromptTab] = useState<PromptTab>("plain");
  const glossaryRows = useMemo(
    () => parseJsonArray<GlossaryEntry>(form.textGlossary, []),
    [form.textGlossary],
  );
  const preRows = useMemo(
    () => parseJsonArray<ReplaceRule>(form.textPreReplace, []),
    [form.textPreReplace],
  );
  const postRows = useMemo(
    () => parseJsonArray<ReplaceRule>(form.textPostReplace, []),
    [form.textPostReplace],
  );
  const editRules = (key: "textGlossary" | "textPreReplace" | "textPostReplace", before: number, rows: GlossaryEntry[]) => {
    const value = stringifyRules(rows.filter(row => row.src.trim() || row.dst.trim()));
    commitForm({...form,[key]:value}, rows.length !== before);
  };
  return <>
    <section className="settings-card">
      <h2>翻译提示词</h2>
      <p className="hint">
        按导入场景分别配置系统提示词。新建工程时会写入对应场景；字幕开启「重组时间轴」后使用重组专用提示词。
      </p>
      {(() => {
        const promptItems = [
          {
            id: "plain" as const,
            key: "textTranslatePrompt" as const,
            title: "纯文本",
            hint: "用于 .txt 等普通文本分段翻译。",
            fallback: DEFAULT_TEXT_PROMPT,
          },
          {
            id: "mtool" as const,
            key: "textPromptMtool" as const,
            title: "MTool",
            hint: "用于 JSON 字串表；请强调占位符与转义符原样保留。",
            fallback: DEFAULT_MTOOL_PROMPT,
          },
          {
            id: "subtitle" as const,
            key: "textPromptSubtitle" as const,
            title: "字幕（不重组）",
            hint: "用于 SRT/ASS 按原时间轴翻译（可能含 ASR 碎句/多行并译）。",
            fallback: DEFAULT_SUBTITLE_PROMPT,
          },
          {
            id: "subtitleRetime" as const,
            key: "textPromptSubtitleRetime" as const,
            title: "字幕（重组后）",
            hint: "用于已完成时间轴重组、每行已是完整句子后的字幕翻译。",
            fallback: DEFAULT_SUBTITLE_RETIME_TRANSLATE_PROMPT,
          },
        ];
        const active =
          promptItems.find((item) => item.id === promptTab) ||
          promptItems[0];
        return (
          <>
            <div className="settings-subtabs" role="tablist">
              {promptItems.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={promptTab === item.id}
                  className={
                    "settings-subtab" +
                    (promptTab === item.id ? " active" : "")
                  }
                  onClick={() => setPromptTab(item.id)}
                >
                  {item.title}
                </button>
              ))}
            </div>
            <div className="settings-subtab-panel" role="tabpanel">
              <div className="settings-subtab-panel-head">
                <p className="hint">{active.hint}</p>
                <button
                  type="button"
                  className="settings-test-btn"
                  onClick={() =>
                    commitForm({
                      ...form,
                      [active.key]: active.fallback,
                    })
                  }
                >
                  恢复默认
                </button>
              </div>
              <textarea
                className="settings-prompt"
                rows={7}
                value={form[active.key]}
                onChange={(e) => {
                  const next = {
                    ...form,
                    [active.key]: e.target.value,
                  };
                  commitForm(next, false);
                }}
              />
            </div>
          </>
        );
      })()}
    </section>

    <ReplaceTable title="术语表" hint="翻译时注入大模型提示，保证专有名词一致。" showInfo
      rows={glossaryRows} onChange={rows=>editRules("textGlossary",glossaryRows.length,rows)} />
    <ReplaceTable title="译前替换" hint="翻译前对原文做精确替换（按词长优先）。"
      rows={preRows} onChange={rows=>editRules("textPreReplace",preRows.length,rows)} />
    <ReplaceTable title="译后替换" hint="翻译完成后对译文做精确替换。"
      rows={postRows} onChange={rows=>editRules("textPostReplace",postRows.length,rows)} />
  </>;
}
