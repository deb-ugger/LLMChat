import type { UnityProgress } from "../unityOffline";
import { getEngineInfo } from "../translateEngines";

const engineColors: Record<string, string> = { bing: "#326df0", google: "#238b73", mymemory: "#c58a16", youdao: "#9254c8", baidu: "#d95765", sogou: "#238baf", niutrans: "#7a8545" };
export const gameTextStageLabels = { screening: "筛选文本", names: "统一术语", layout: "断行与校验" };
const activityLabels = { translating: "翻译正文", reusing: "复用译文", formatting: "断行与校验", saving: "提交结果" } as const;

type LatestTranslation = NonNullable<UnityProgress["translation"]>["last"];

function translationStages(progress: UnityProgress | null | undefined, showIdle = false) {
  const active = progress?.translation?.active ?? [];
  if (progress?.textStage) return <div className="game-text-progress-stages">
    <span>{gameTextStageLabels[progress.textStage]}{progress.total ? ` · ${progress.completed} / ${progress.total}` : ""}</span>
    {progress.model && <span data-tooltip={progress.model}>{progress.model}</span>}
  </div>;
  if (!progress?.translation && !showIdle) return null;
  return <ol className="game-text-progress-stages" aria-label="正文处理步骤">
    {Object.entries(activityLabels).map(([phase, label]) => {
      const count = active.filter(item => item.phase === phase).length;
      return <li key={phase} data-active={count > 0}>{label}{count > 0 ? ` · ${count} 项` : ""}</li>;
    })}
  </ol>;
}

function latestTranslation(last: LatestTranslation, onLocate: (id: string) => void) {
  if (!last) return null;
  return <div className="game-text-latest" data-failed={last.failed}>
    <span className="game-text-latest-label">最近已处理</span>
    <strong className="game-text-latest-id" title={"条目 #" + last.id}>条目 #{last.id}</strong>
    <span className="game-text-latest-result">{last.failed ? "失败 · 已记录" : "已完成"}</span>
    <button type="button" className="game-text-latest-locate" aria-label={"定位条目 #" + last.id} onClick={() => onLocate(last.id)}>
      定位条目 <span aria-hidden="true">›</span>
    </button>
  </div>;
}

export function UnityTranslationOverview({ progress, last, onLocate }: {
  progress?: UnityProgress | null; last: LatestTranslation; onLocate: (id: string) => void;
}) {
  return <>{translationStages(progress, !!last)}{latestTranslation(last, onLocate)}</>;
}

export function UnityTranslationProgress({ progress, running, failure, onLocate, showOverview = true }: {
  progress: UnityProgress; running: boolean; failure?: string; onLocate: (id: string) => void; showOverview?: boolean;
}) {
  const characters = progress.engineStats?.reduce((sum, engine) => sum + engine.characters, 0) || 0;
  return <div className="unity-translation-progress" aria-label="文本翻译详细进度">
    {showOverview && translationStages(progress)}
    {!!progress.engineStats?.length && <section className="unity-engine-meters" aria-label="各翻译引擎累计处理字符占比">
      <div className="unity-engine-stack" role="img" aria-label={`各引擎累计处理 ${characters.toLocaleString("zh-CN")} 字符`} style={{ height: 10 }}>
        {progress.engineStats.map(engine => <span key={engine.id} className="unity-engine-segment" data-tooltip={`${getEngineInfo(engine.id)?.label || engine.id}：${engine.characters.toLocaleString("zh-CN")} 字符`} style={{ width: `${characters ? engine.characters / characters * 100 : 0}%`, backgroundColor: engineColors[engine.id] || "var(--accent,#326df0)" }} />)}
      </div>
      <div className="unity-engine-list">
        {progress.engineStats.map(engine => {
          const { entryId } = engine;
          const name = getEngineInfo(engine.id)?.label || engine.id;
          const share = `${(characters ? engine.characters * 100 / characters : 0).toFixed(1)}%`;
          const count = `${engine.characters.toLocaleString("zh-CN")} 字符${running && engine.speed != null ? ` · ${engine.speed.toFixed(1)} 字符/秒` : ""}`;
          const content = <>
            <span className="unity-engine-swatch" aria-hidden="true" style={{ backgroundColor: engineColors[engine.id] || "var(--accent,#326df0)" }} />
            <span className="unity-engine-name">{name}</span>
            <span className="unity-engine-share">{share}</span>
            <span className="unity-engine-chars">{count}</span>
            <span className="unity-engine-jump">{entryId && `#${entryId}`}</span>
          </>;
          if (!entryId) return <div key={engine.id} className="unity-engine-item">{content}</div>;
          const locateLabel = `定位到条目 #${entryId}`;
          return <button type="button" key={engine.id} className="unity-engine-item is-jumpable"
            aria-label={`${name}，${share}，${count}，${locateLabel}`} data-tooltip={locateLabel} onClick={() => onLocate(entryId)}>
            {content}
          </button>;
        })}
      </div>
    </section>}
    {showOverview && latestTranslation(progress.translation?.last, onLocate)}
    {failure
      ? <p className="game-text-progress-failure" role="alert">{failure}</p>
      : (running || progress.textStage) && progress.detail && <p className="unity-task-detail">{progress.detail.replace(/\s*·\s*失败\s*\d+\s*条\s*$/, "")}</p>}
  </div>;
}
