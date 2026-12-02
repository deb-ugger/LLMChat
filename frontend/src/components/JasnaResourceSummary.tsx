import { readJasnaResources,resourceThroughput,resourcePair,resourceBytes,resourceValue,resourceTaskMetrics,resourcePhaseLabel,jasnaMeasuredStages,type JasnaResourceSummary,type JasnaResourceStats } from "../jasnaResources";

import "../styles/jasna.css";

type ResourceRun={id:string;label:string;resources:unknown;throughput?:unknown};
function ResourceDetails({value}:{value:JasnaResourceSummary}) {
  const rows:{key:string;label:string;unit:string;stats:JasnaResourceStats|undefined}[]=resourceTaskMetrics.map(([key,label,unit])=>({key,label,unit,stats:value.metrics[key]}));
  for(const gpu of value.gpus)for(const [key,label,unit] of [
    ["usedBytes","整卡已用专用显存","bytes"],["freeBytes","整卡剩余专用显存","bytes"],
    ["utilizationPercent","整卡GPU利用率（NVML）","percent"],["memoryControllerPercent","整卡显存控制器利用率","percent"],
    ["temperatureC","整卡GPU温度","temperature"],["powerW","整卡GPU功耗","power"],
  ])rows.push({key:gpu.uuid+key,label:"GPU "+gpu.index+" · "+label,unit,stats:gpu.metrics[key]});
  return <details><summary>完整指标与阶段</summary>
    <p>{value.status==="cancelled"?"已取消的采样窗口":value.status==="failed"?"运行中断的采样窗口":value.status==="unavailable"?"采样不可用":"资源采样"} · {value.samples} 次采样 · 间隔 {((value.intervalMs??1000)/1000).toFixed(1)} 秒 · 窗口 {((value.elapsedMs??0)/1000).toFixed(1)} 秒</p>
    {value.officialCalls!==undefined&&<p>官方程序调用 {value.officialCalls} 次 · {value.processingObserved?"已进入处理阶段":"未观察到处理阶段"}{value.officialCalls===0?"；本轮未启动官方处理，结合复用或跳过记录判断开销。":""}</p>}
    {value.gpus.map(gpu=><p key={gpu.uuid||gpu.index}>GPU {gpu.index} · {gpu.name} · 专用容量 {resourceBytes(gpu.totalBytes)}</p>)}
    <table><thead><tr><th>指标</th><th>平均</th><th>采样峰值</th><th>最低</th><th>有效采样</th></tr></thead><tbody>
      {rows.map(row=><tr key={row.key}><th>{row.label}</th>{(["average","peak","minimum"] as const).map(key=><td key={key}>{row.stats?.samples?resourceValue(row.stats[key],row.unit):"未采样"}</td>)}<td>{row.stats?.samples??0}</td></tr>)}
    </tbody></table>
    <table><thead><tr><th>阶段</th><th>有效观测时长</th><th>任务内存（平均 / 峰值）</th><th>任务显存（平均 / 峰值）</th><th>整卡GPU（平均 / 峰值）</th></tr></thead><tbody>
      {Object.entries(value.phases??{}).map(([phase,row])=><tr key={phase}><th>{resourcePhaseLabel(phase)}</th><td>{(Math.max(0,...Object.values(row.metrics).map(metric=>metric.observedMs))/1000).toFixed(1)} 秒</td>
        <td>{resourcePair(row.metrics.processWorkingSetBytes)}</td><td>{resourcePair(row.metrics.processDedicatedGpuBytes)}</td>
        <td>{value.gpus.map(gpu=><div key={gpu.uuid||gpu.index}>GPU {gpu.index}：{resourcePair(row.metrics["gpu:"+(gpu.uuid||gpu.index)+":utilizationPercent"],"percent")}</div>)}</td>
      </tr>)}
    </tbody></table>
    {value.stageTimings&&<>
      <table><thead><tr><th>实测阶段</th><th>累计时长</th><th>记录次数</th></tr></thead><tbody>
        {jasnaMeasuredStages.map(([key,label])=>{
          const timing=value.stageTimings?.[key];
          return <tr key={key}><th>{label}</th><td>{timing?(timing.elapsedMs/1000).toFixed(2)+" 秒":"未记录"}</td><td>{timing?.count??"—"}</td></tr>;
        })}
      </tbody></table>
      <p>官方处理区间按程序日志计时，涵盖检测、推理和输出。不同阶段可能重叠。</p>
      {value.stageTimingsPath&&<p className="jasna-resource-path">阶段明细 {value.stageTimingsPath}</p>}
    </>}
    {!!Object.keys(value.issues??{}).length&&<p role="status">采样说明：{Object.values(value.issues!).join("；")}</p>}
    {value.summaryPath&&<p className="jasna-resource-path">记录：{value.summaryPath}</p>}
  </details>;
}
export function JasnaResourceSummary({runs}:{runs:ResourceRun[]}) {
  const unique=[...new Map(runs.map(run=>[run.id,run])).values()];
  const rows=unique.map(run=>({...run,value:readJasnaResources(run.resources)}));
  const sampled=rows.filter(row=>row.value&&Object.values(row.value.metrics).some(metric=>metric.samples>0)).length;
  return <details className="jasna-resource-summary"><summary>资源消耗 · {sampled}/{rows.length} 个配置已采样</summary>
    <div className="jasna-resource-scroll"><table><thead><tr><th>配置</th><th>任务内存（平均 / 峰值）</th><th>任务专用显存（平均 / 峰值）</th><th>整卡GPU（平均 / 峰值）</th><th>最低可用内存 / 专用显存</th><th>成功处理吞吐 / 首张输出</th><th>详细记录</th></tr></thead>
      <tbody>{rows.map(row=><tr key={row.id}><th>{row.label}</th><td>{resourcePair(row.value?.metrics.processWorkingSetBytes)}</td>
        <td>{resourcePair(row.value?.metrics.processDedicatedGpuBytes)}</td>
        <td>{row.value?.gpus.length?row.value.gpus.map(gpu=><div key={gpu.uuid||gpu.index}>GPU {gpu.index}：{resourcePair(gpu.metrics.utilizationPercent,"percent")}</div>):"未采样"}</td>
        <td>RAM：{resourceBytes(row.value?.metrics.systemMemoryAvailableBytes?.minimum)}{row.value?.gpus.map(gpu=><div key={gpu.uuid||gpu.index}>GPU {gpu.index}：{resourceBytes(gpu.metrics.freeBytes?.minimum)}</div>)}</td>
        <td>{resourceThroughput(row.throughput)}</td><td>{row.value?<ResourceDetails value={row.value}/>:"历史记录未采样"}</td>
      </tr>)}</tbody></table></div>
    <p>任务指标包含Jasna及调度子进程；RSS合计可能包含共享页。整机/整卡指标包含其他程序。显存控制器利用率表示读写繁忙程度，不是显存容量。平均值按采样间隔加权；峰值为采样峰值。采样从任务worker执行开始，包含官方初始化和处理，前端输入校验不在窗口内。</p>
  </details>;
}
