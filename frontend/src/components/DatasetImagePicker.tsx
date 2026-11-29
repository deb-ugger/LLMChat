import { useRef, useState, type Dispatch, type Ref, type SetStateAction } from "react";
import { getFixedMenuPoint } from "../viewportLayout";
import type { AnnotatedImage } from "../benchmark/imageSampleSet";
import type { TrainingDataset, DatasetReference } from "../benchmark/trainingDatasets";
import { ImageListViewToggle, type ImageListLayout } from "./ImageBrowser";
import { SamplePicture } from "./TrainingDatasetImage";
import { FeatureIcon } from "./FeatureIcon";
import "../styles/trainingDatasets.css";
import "./datasetImagePicker.css";

export type DatasetBrowseSample = { image: AnnotatedImage; read: TrainingDataset["data"]["read"]; sourcePath?: string };
export const datasetBrowseSamples = (dataset: TrainingDataset): DatasetBrowseSample[] => dataset.data.images.map(image => ({ image, read: dataset.data.read,
  sourcePath: dataset.reference.path.replaceAll("\\", "/").replace(/[^/]+$/, "") + "images/" + image.sourceHash + ".png" }));

export const localUploadSource = "__local_uploads__";
export function openDatasetSourcePicker(button: HTMLButtonElement) {
  button.parentElement?.querySelector<HTMLSelectElement>(".dataset-picker-source select")?.showPicker();
}

export function DatasetSourceSelect({ catalog, value, disabled, onChange, uploadCount = 0 }: {
  catalog: DatasetReference[]; value: string; disabled?: boolean; onChange: (path: string) => void; uploadCount?: number;
}) {
  return <label className="dataset-picker-source"><select aria-label="数据集" value={value} disabled={disabled} onChange={event => onChange(event.target.value)}>
    <option value="">选择已有数据集</option>
    {!!uploadCount && <option value={localUploadSource}>本地上传 · {uploadCount} 张</option>}
    {value && value !== localUploadSource && !catalog.some(item => item.path === value) && <option value={value}>{value.replace(/[/\\]manifest\.json$/i, "").split(/[/\\]/).at(-1) || value}</option>}
    {catalog.map(item => <option key={item.path} value={item.path}>{item.displayTitle || item.title} · {item.count} 张</option>)}
  </select></label>;
}

export function DatasetImageList({ samples, shown, total, activeId, selected, setSelected, onActivate, layout, setLayout, search, onSearch,
  filter, onFilter, page, pages, onPage, busy, adding, canAdd, onAdd, onClose, onDownload, listRef, compactFilter = false }: {
  samples: DatasetBrowseSample[]; shown: DatasetBrowseSample[]; total: number; activeId: string; selected: Set<string>;
  setSelected: Dispatch<SetStateAction<Set<string>>>; onActivate: (id: string) => void; layout: ImageListLayout; setLayout: (layout: ImageListLayout) => void;
  search: string; onSearch: (search: string) => void; filter: string; onFilter: (filter: string) => void;
  page: number; pages: number; onPage: (page: number) => void; busy: boolean; adding: boolean; canAdd: boolean;
  onAdd: () => void; onClose: () => void; onDownload?: () => void; listRef?: Ref<HTMLUListElement>; compactFilter?: boolean;
}) {
  const activeInPage = shown.some(sample => sample.image.id === activeId);
  const popup = useRef<HTMLDivElement>(null);
  const [filterOpen, setFilterOpen] = useState(false);
  const filterFields = <label className="dataset-picker-filter">筛选<select aria-label="筛选图片" value={filter} onChange={event => onFilter(event.target.value)}>
    {([["all", "全部图片"], ["unqueued", "未加入队列"], ["queued", "已加入队列"], ["masks", "有蒙版"], ["no-masks", "无蒙版"], ["tested", "已测试"], ["untested", "未测试"]] as const).map(([value,label]) => <option key={value} value={value}>{label}</option>)}
  </select><span>{total} 张</span></label>;
  return <>
    <header className="training-dataset-list-head">
      <div className="dataset-picker-head"><h3 className="training-dataset-list-title">图片查看</h3><ImageListViewToggle value={layout} onChange={setLayout} />
        <button type="button" className="chat-icon-button dataset-picker-close" aria-label="关闭图片查看" data-tooltip="关闭图片查看" onClick={onClose}><FeatureIcon feature="close" size={16} /></button></div>
      <div className="training-dataset-pagination dataset-picker-batch" aria-label="批量选择">
        <button type="button" className="unity-btn" disabled={busy || !shown.length} onClick={() => setSelected(previous => new Set([...previous, ...shown.map(sample => sample.image.id)]))}>选中本页</button>
        <button type="button" className="unity-btn" disabled={busy} onClick={() => setSelected(new Set())}>取消选择</button>
        {onDownload && <button type="button" className="unity-btn" disabled={busy || !selected.size} onClick={onDownload}>下载已选</button>}
        <button type="button" className="unity-btn" disabled={busy || adding || !canAdd} onClick={onAdd}>{adding ? "正在加入…" : "加入任务队列"}</button>
        <span className="training-dataset-result-count" aria-live="polite">已选 {selected.size} 张</span>
      </div>
      <div className={compactFilter ? "dataset-picker-search-row" : undefined}>
        <label className="training-dataset-search-field" style={{ margin: compactFilter ? 0 : "0 8px 8px" }}><span className="training-dataset-search-icon" aria-hidden="true">⌕</span>
          <input type="search" aria-label="查找测试图片" placeholder="查找图片" disabled={busy} value={search} onChange={event => onSearch(event.target.value)} /></label>
        {compactFilter && <button type="button" className="chat-icon-button" aria-label="筛选图片" aria-expanded={filterOpen} aria-haspopup="dialog"
          data-tooltip="筛选图片" data-active={filter !== "all"} onClick={event => {
            if (!popup.current) return;
            if (filterOpen) { popup.current.hidePopover(); return; }
            popup.current.showPopover();
            const bounds = event.currentTarget.getBoundingClientRect(), point = getFixedMenuPoint(bounds.right - 240, bounds.bottom + 4, 240, popup.current.offsetHeight);
            popup.current.style.left = point.x + "px"; popup.current.style.top = point.y + "px";
            popup.current.querySelector("select")?.focus();
          }}><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><path d="M3 4h18l-7 8v7l-4 2v-9Z" /></svg></button>}
      </div>
      {compactFilter ? <div ref={popup} popover="auto" role="dialog" aria-label="图片筛选" className="dataset-picker-filter-popup"
        onToggle={event => setFilterOpen(event.currentTarget.matches(":popover-open"))}>{filterFields}</div> : filterFields}
    </header>
    <ul ref={listRef} className="training-dataset-images image-browser-items dataset-picker-images scheme-test-images" data-layout={layout} role="listbox" aria-multiselectable="true" aria-label="测试图片" aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight PageUp PageDown Home End Space">
      {shown.map((sample, index) => {
        const active = activeId === sample.image.id, picked = selected.has(sample.image.id);
        return <li key={sample.image.id} className="training-dataset-tile scheme-test-tile" data-image-id={sample.image.id} data-image-name={sample.image.name} data-active={active} data-selected={picked} role="option" aria-selected={picked}>
          <button type="button" className="training-dataset-sample" tabIndex={active || (!activeInPage && index === 0) ? 0 : -1} aria-current={active ? "true" : undefined} disabled={busy} onClick={() => onActivate(sample.image.id)}>
            <span className="training-dataset-thumbnail"><SamplePicture image={sample.image} read={sample.read} /></span><span className="training-dataset-tile-meta"><strong title={sample.image.name}>{sample.image.name}</strong><small>{sample.image.width} × {sample.image.height}</small></span>
          </button>
          <label className="dataset-picker-check"><input type="checkbox" aria-label={"选中 " + sample.image.name} checked={picked} disabled={busy} onChange={event => {
            const checked = event.target.checked; setSelected(previous => { const next = new Set(previous); if (checked) next.add(sample.image.id); else next.delete(sample.image.id); return next; });
          }} /></label>
        </li>;
      })}
      {!samples.length && <li className="hint dataset-picker-empty">选择数据集以浏览图片。</li>}
      {!!samples.length && !total && <li className="hint dataset-picker-empty">没有符合筛选条件的图片。</li>}
    </ul>
    <footer className="training-dataset-list-footer"><nav className="training-dataset-pagination training-dataset-list-footer-nav" aria-label="图片分页"><div className="training-dataset-page-controls">
      <button type="button" className="unity-btn" disabled={busy || !page} aria-label="上一页" onClick={() => onPage(page - 1)}>‹</button><span>{page + 1} / {pages}</span>
      <button type="button" className="unity-btn" disabled={busy || page + 1 >= pages} aria-label="下一页" onClick={() => onPage(page + 1)}>›</button>
    </div></nav></footer>
  </>;
}
