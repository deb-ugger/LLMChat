import { useEffect, useRef, useState } from "react";
import { open as choose } from "@tauri-apps/plugin-dialog";
import { api } from "../api";
import { defaultJasnaOptions, loadJasnaConfig, saveJasnaConfig } from "../jasna";
import { openJasnaSchemeConfiguration, useJasnaSchemeHost } from "../jasnaSchemeConfiguration";
import { readDatasetCatalog } from "../benchmark/trainingDatasets";
import type { BenchmarkConfig } from "../gameTextBenchmark";
import { readImageBenchmarkDetails, type ImageBenchmarkDetails } from "../benchmark/imageBenchmarkHistory";
import { readFileBytes } from "../localDocFile";
import { DatasetSourceSelect } from "./DatasetImagePicker";
import { GameImageViewer } from "./GameImageViewer";
import { showAppNotice } from "./AppNotice";
import "./jasnaBenchmarkFields.css";

function ConfigHost({ config, locked, scope, onChange }: { config: BenchmarkConfig; locked: boolean; scope: string; onChange: (id: string, value: NonNullable<BenchmarkConfig["jasna"]>) => void }) {
  useJasnaSchemeHost({ load: async () => ({ options: structuredClone(config.jasna?.options ?? defaultJasnaOptions), config: config.jasna?.config ?? await loadJasnaConfig() }),
    save: value => { if (locked) throw new Error("当前配置已经开始运行，不能修改"); saveJasnaConfig(value.config); onChange(config.id, structuredClone(value)); } }, scope);
  return null;
}
export function JasnaBenchmarkConfigHosts({ configs, locked, started, context, onChange }: {
  configs: BenchmarkConfig[]; locked: boolean; context: string; started?: ReadonlySet<string>; onChange: (id: string, value: NonNullable<BenchmarkConfig["jasna"]>) => void;
}) {
  return <>{configs.map(config => <ConfigHost key={config.id} config={config} scope={context + "-" + config.id} locked={locked || !!started?.has(config.id)} onChange={onChange} />)}</>;
}
export function JasnaBenchmarkConfigFields({ config, locked, scope }: { config: BenchmarkConfig; locked: boolean; scope: string }) {
  const options = config.jasna?.options ?? defaultJasnaOptions;
  return <div className="jasna-task-config">
    <button type="button" className="unity-btn" disabled={locked} onClick={() => void openJasnaSchemeConfiguration(scope).catch(error => showAppNotice(String(error), "error"))}>配置 Jasna</button>
    <span>SD 1.5 · 步数 {options.steps} · 强度 {options.strength} · 种子 {options.seed} · {String(options.cli?.["--sd15-variants"] ?? 1)} 个变体</span>
  </div>;
}
export function JasnaBenchmarkSources({ path, imagePaths, onDataset, onImages, onBrowse, disabled }: {
  path: string; imagePaths: string[]; onDataset: (path: string) => void; onImages: (paths: string[]) => void; onBrowse: () => void; disabled: boolean;
}) {
  const [catalog, setCatalog] = useState(readDatasetCatalog);
  useEffect(() => { const refresh = () => setCatalog(readDatasetCatalog()); window.addEventListener("llmchat-training-datasets-changed", refresh); window.addEventListener("storage", refresh);
    return () => { window.removeEventListener("llmchat-training-datasets-changed", refresh); window.removeEventListener("storage", refresh); }; }, []);
  return <section className="jasna-task-sources" aria-label="Jasna 测试图片">
    <div className="jasna-task-source-actions"><strong>测试图片</strong><DatasetSourceSelect catalog={catalog} value={path} disabled={disabled} onChange={onDataset} />
      <button type="button" className="unity-btn" disabled={disabled} onClick={onBrowse}>浏览测试集</button>
      <button type="button" className="unity-btn" disabled={disabled} onClick={() => void (async () => {
        try { const paths = await choose({ multiple: true, title: "添加 Jasna 测试图片", filters: [{ name: "图片", extensions: ["png", "jpg", "jpeg", "webp", "bmp", "tif", "tiff"] }] });
          if (paths) onImages([...new Set([...imagePaths, ...(typeof paths === "string" ? [paths] : paths)])]);
        } catch (error) { showAppNotice("选择图片失败：" + String(error), "error"); }
      })()}>添加图片</button><span>另添加 {imagePaths.length} 张</span></div>
    {!!imagePaths.length && <ul className="jasna-task-file-list">{imagePaths.map(path => <li key={path}><span title={path}>{path.split(/[/\\]/).at(-1)}</span>
      <button type="button" className="unity-btn" disabled={disabled} aria-label={"移除图片 " + path.split(/[/\\]/).at(-1)} onClick={() => onImages(imagePaths.filter(value => value !== path))}>移除</button></li>)}</ul>}
  </section>;
}
export function JasnaBenchmarkArchive({ queueId, runId }: { queueId: string; runId: string }) {
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [details, setDetails] = useState<ImageBenchmarkDetails>();
  const [error, setError] = useState("");
  useEffect(() => {
    const parent = panel.current?.closest("details");
    if (!parent) return;
    const toggle = () => setOpen(parent.open);
    toggle();
    parent.addEventListener("toggle", toggle);
    return () => parent.removeEventListener("toggle", toggle);
  }, []);
  useEffect(() => {
    if (!open || details) return;
    let live = true;
    setError("");
    void readImageBenchmarkDetails(queueId, runId).then(value => {
      if (live) { if (value) setDetails(value); else setError("未找到逐图结果记录"); }
    }).catch(reason => { if (live) setError("读取测试结果失败：" + String(reason)); });
    return () => { live = false; };
  }, [open, details, queueId, runId]);
  return <div ref={panel}>{details ? <JasnaBenchmarkResults details={details} /> : open &&
    <p className="hint" role={error ? "alert" : "status"}>{error || "正在读取生成结果…"}</p>}</div>;
}

export function JasnaBenchmarkResults({ details }: { details: ImageBenchmarkDetails }) {
  const [viewer, setViewer] = useState<{ src: Blob; width: number; height: number; label: string }>();
  const firstOutput = Object.values(details.results).flatMap(result => result.outputs ?? [])[0];
  return <section className="jasna-task-outputs" aria-label="Jasna 归档图片"><strong>生成结果</strong>
    {details.samples.map((sample, index) => <div key={sample.id}>
      {!details.results[index] && <span className="hint">{sample.file.split(/[/\\]/).at(-1)} · 尚未完成</span>}
      {details.results[index]?.status === "失败" && <span className="jasna-task-output-error" role="alert">{sample.file.split(/[/\\]/).at(-1)}：{details.results[index].reason || "处理失败"}</span>}
      {(details.results[index]?.outputs ?? []).map((path, variant) => <button type="button" className="unity-btn" key={path} title={path} onClick={() => void (async () => {
      try { setViewer({ src: new Blob([await readFileBytes(path)]), width: sample.width, height: sample.height, label: sample.file.split(/[/\\]/).at(-1) + " · " + (variant + 1) }); }
      catch (error) { showAppNotice("读取测试结果失败：" + String(error), "error"); }
    })()}>{sample.file.split(/[/\\]/).at(-1)} · 结果 {variant + 1}</button>)}</div>)}
    {viewer && <GameImageViewer title={viewer.label} views={[viewer]} onClose={() => setViewer(undefined)} />}
    <button type="button" className="unity-btn" disabled={!firstOutput} onClick={() => void api.revealPath(firstOutput).catch(error => showAppNotice(String(error), "error"))}>打开结果位置</button>
  </section>;
}
