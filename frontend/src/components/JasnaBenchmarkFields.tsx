import { defaultJasnaOptions, loadJasnaConfig } from "../jasna";
import { openJasnaSchemeConfiguration, useJasnaSchemeHost } from "../jasnaSchemeConfiguration";
import { readGameBenchmarkHistory, type BenchmarkConfig } from "../gameTextBenchmark";
import { openBenchmarkReview } from "../gameAuxWindows";
import { showAppNotice } from "./AppNotice";
import "./jasnaBenchmarkFields.css";

function ConfigHost({ config, locked, scope, onChange }: { config: BenchmarkConfig; locked: boolean; scope: string; onChange: (id: string, value: NonNullable<BenchmarkConfig["jasna"]>) => void }) {
  useJasnaSchemeHost({ load: async () => ({ options: structuredClone(config.jasna?.options ?? defaultJasnaOptions), config: config.jasna?.config ?? await loadJasnaConfig() }),
    save: value => { if (locked) throw new Error("当前配置已经开始运行，不能修改"); onChange(config.id, structuredClone(value)); } }, scope);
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
    <div className="jasna-task-config-summary"><span>SD 1.5</span><dl>
      {[["步数",options.steps],["强度",options.strength],["种子",options.seed],["变体",String(options.cli?.["--sd15-variants"] ?? 1)]].map(([label,value])=><div key={label}><dt>{label}</dt>{" "}<dd>{value}</dd></div>)}
    </dl></div>
  </div>;
}
export function JasnaBenchmarkResults({queueId,scope}:{queueId:string;scope?:string}) {
  async function open(){
    const jasnaRuns=(await readGameBenchmarkHistory(scope,"jasna")).filter(run=>run.performance.benchmark?.queueId===queueId);
    if(!jasnaRuns.length)throw new Error("没有可查看的 Jasna 运行记录");
    await openBenchmarkReview({kind:"benchmark-review",queueId,jasnaRuns,scope,step:"jasna",label:"Jasna",itemUnit:"张"});
  }
  return <button type="button" className="unity-btn jasna-task-results-open" onClick={()=>void open().catch(error=>showAppNotice(String(error),"error"))}>查看结果</button>;
}
