import { useMemo, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";
import { gameDuration } from "../gameModelPerformance";
import { jasnaCoverageLabels, jasnaCoveragePercent, jasnaOverviewColumnLabel, jasnaSummaryCoverage, renderJasnaOverviewSvg,
  type JasnaOverview, type JasnaCoverageCell } from "../benchmark/jasnaOverview";
import type { JasnaComparisonResult, JasnaImageComparison } from "../benchmark/jasnaImageComparisons";
import { showAppNotice } from "./AppNotice";
import "./JasnaResultOverview.css";

const nameOf = (path: string) => path.split(/[/\\]/).at(-1) || path;
export function JasnaResultOverview({ title, overview, audit, onOpen }: { title: string; overview: JasnaOverview;
  audit: { completed: number; total: number }; onOpen: (image: JasnaImageComparison, result?: JasnaComparisonResult) => void }) {
  const [search, setSearch] = useState(""), [filter, setFilter] = useState("all"), [column, setColumn] = useState("");
  const [problemFirst, setProblemFirst] = useState(true), [page, setPage] = useState(0), [exporting, setExporting] = useState(false);
  const indices = useMemo(() => overview.columns.flatMap((item, index) => !column || item.id === column ? [index] : []), [overview.columns, column]);
  const rows = useMemo(() => {
    const matches = (cell: JasnaCoverageCell) => filter === "all" || filter === "problems" && cell.problem
      || filter === "unchanged" && cell.unchanged.length > 0
      || filter === "failed" && ["failed", "missing", "skipped"].includes(cell.state)
      || filter === "unverified" && ["pending", "unverified"].includes(cell.state);
    const selected = overview.rows.filter(row => row.image.sample.file.toLowerCase().includes(search.toLowerCase())
      && indices.some(index => matches(row.cells[index])));
    if (problemFirst) selected.sort((a, b) => indices.filter(index => b.cells[index].problem).length - indices.filter(index => a.cells[index].problem).length);
    return selected;
  }, [overview.rows, indices, search, filter, problemFirst]);
  const pages = Math.max(1, Math.ceil(rows.length / 48)), currentPage = Math.min(page, pages - 1), shown = rows.slice(currentPage * 48, (currentPage + 1) * 48);
  const problemImages = overview.rows.filter(row => indices.some(index => row.cells[index].problem)).length;
  const auditing = audit.completed < audit.total || overview.summaries.some(summary => summary.pending > 0);
  async function exportFigure() {
    setExporting(true);
    try {
      const svg = renderJasnaOverviewSvg(title, overview, rows, indices), filename = "Jasna-结果总览.svg";
      if (isTauri()) {
        const path = await save({ title: "导出结果总览图", defaultPath: filename, filters: [{ name: "SVG 图像", extensions: ["svg"] }] });
        if (!path) return;
        await invoke("write_file_bytes", { path, contents: Array.from(new TextEncoder().encode(svg)) });
      } else {
        const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml;charset=utf-8" }));
        const link = document.createElement("a");link.href = url;link.download = filename;link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
      showAppNotice("总览图已导出", "success");
    } catch (error) { showAppNotice("导出总览图失败：" + String(error), "error"); }
    finally { setExporting(false); }
  }
  return <section className="jasna-overview" aria-label="配置覆盖总览">
    <div className="jasna-overview-controls">
      <label>图片<input type="search" aria-label="查找总览图片" placeholder="查找文件名" value={search} onChange={event => { setSearch(event.target.value);setPage(0); }} /></label>
      <label>筛选<select aria-label="总览图片筛选" value={filter} onChange={event => { setFilter(event.target.value);setPage(0); }}>
        <option value="all">全部图片</option><option value="problems">需复核图片</option><option value="unchanged">存在未改动蒙版</option>
        <option value="failed">生成失败或缺失</option><option value="unverified">待核验或无法核验</option>
      </select></label>
      <label>配置<select aria-label="总览配置筛选" value={column} onChange={event => { setColumn(event.target.value);setPage(0); }}>
        <option value="">全部配置</option>{overview.columns.map(item => <option key={item.id} value={item.id}>{jasnaOverviewColumnLabel(item)}</option>)}
      </select></label>
      <label className="jasna-overview-checkbox"><input type="checkbox" checked={problemFirst} onChange={event => { setProblemFirst(event.target.checked);setPage(0); }} />问题优先</label>
      <button type="button" className="unity-btn" disabled={!rows.length || auditing || exporting} data-tooltip={auditing ? "旧记录核验完成后可导出完整总览" : "导出当前筛选的全部图片，不限于当前页；SVG 可放大查看"}
        onClick={() => void exportFigure()}>{exporting ? "正在导出…" : "导出总览图"}</button>
    </div>
    <div className="jasna-overview-caption"><span>统计全部 {overview.rows.length} 张 · {problemImages} 张需复核 · 当前筛选 {rows.length} 张</span>
      {indices.length > 4 && <span className="jasna-overview-scroll-hint">可左右滚动查看其余配置</span>}
      {audit.total > 0 && <span role="status">旧记录核验 {audit.completed}/{audit.total} 张{auditing ? "…" : " · 完成"}</span>}</div>
    <div className="jasna-overview-scroll" tabIndex={0} aria-label="配置与图片覆盖矩阵">
      <table className="jasna-overview-matrix" style={{ minWidth: 240 + indices.length * 170 }}>
        <caption className="visually-hidden">每列是一项配置、轮次和种子的结果。点击单元格查看对应图片和问题。</caption>
        <colgroup><col style={{ width: 240 }} />{indices.map(index => <col key={overview.columns[index].id} />)}</colgroup>
        <thead><tr><th scope="col"><strong>图片 / 配置</strong><span>点击结果定位问题图片</span></th>{indices.map(index => {
          const item = overview.columns[index], summary = overview.summaries[index];
          return <th key={item.id} scope="col" data-config-id={item.id}>
            <strong title={item.label}>{item.label}</strong><span>第 {item.run.round} 轮 · {item.seed === undefined ? "变体 " + (item.variant + 1) : "种子 " + item.seed}</span>
            <div className="jasna-overview-coverage"><b>{jasnaSummaryCoverage(summary)}</b><span>{summary.covered}/{summary.total} 框有改动</span></div>
            <meter min={0} max={Math.max(1, summary.total)} value={summary.covered} aria-label={jasnaOverviewColumnLabel(item) + " 蒙版覆盖率"} aria-valuetext={jasnaSummaryCoverage(summary)} />
            <span>结果记录 {summary.outputs}/{summary.expected} · 需复核 {summary.problems}</span>
            <span>整轮 {gameDuration(item.run.performance.elapsedMs)}{summary.pending ? " · 待核验 " + summary.pending : ""}</span>
            {item.run.status !== "完成" && <span className="jasna-overview-error">任务{item.run.status}</span>}
            {item.archiveError && <span className="jasna-overview-error">记录读取失败</span>}
          </th>;
        })}</tr></thead>
        <tbody>{shown.map(row => <tr key={row.image.id} data-image-id={row.image.id}>
          <th scope="row"><button type="button" onClick={() => onOpen(row.image)} title={row.image.sample.file}><strong>{nameOf(row.image.sample.file)}</strong>
            <span>{row.image.sample.boxes?.length ?? 0} 个蒙版 · {indices.filter(index => row.cells[index].problem).length} 项需复核</span></button></th>
          {indices.map(index => {
            const cell = row.cells[index], measured = ["covered", "partial", "unchanged"].includes(cell.state);
            const label = nameOf(row.image.sample.file) + " · " + jasnaOverviewColumnLabel(overview.columns[index]) + " · " + jasnaCoverageLabels[cell.state] + " · " + cell.issue;
            return <td key={overview.columns[index].id} data-state={cell.state}><button type="button" disabled={cell.state === "excluded"} aria-label={label} title={label}
              onClick={() => onOpen(row.image, cell.result)}><strong>{measured ? jasnaCoveragePercent(cell.covered, cell.total) : jasnaCoverageLabels[cell.state]}</strong>
              <span>{measured ? cell.covered + "/" + cell.total + " 框" : ""}{cell.unchanged.length ? " · 未动 #" + cell.unchanged.join("、") : ""}</span></button></td>;
          })}
        </tr>)}</tbody>
      </table>
      {!rows.length && <p className="jasna-overview-empty">{overview.rows.length ? "没有符合筛选条件的图片。" : "没有可读取的逐图记录。"}</p>}
    </div>
    <footer className="jasna-overview-footer"><div className="jasna-overview-legend"><span data-tone="covered">全部有改动</span><span data-tone="partial">部分或全部未动</span><span data-tone="failed">失败 / 缺失</span><span data-tone="unknown">未核验 / 无蒙版 / 未纳入</span></div>
      <div className="jasna-overview-pagination"><button type="button" className="unity-btn" aria-label="上一页总览" disabled={!currentPage} onClick={() => setPage(currentPage - 1)}>‹</button>
        <span>{currentPage + 1} / {pages}</span><button type="button" className="unity-btn" aria-label="下一页总览" disabled={currentPage === pages - 1} onClick={() => setPage(currentPage + 1)}>›</button></div>
      <p>统计优先使用本次归档的逐框指标，旧记录自动核验。覆盖率按蒙版内是否有 RGB 像素改动计算；未核验不计为覆盖，像素改动不代表修复完成。</p>
    </footer>
  </section>;
}
