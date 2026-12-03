import { useState } from "react";
import { BatchPagination } from "./GameBatchResults";
import { GameFailurePanel, GameFailureTable } from "./GameFailureList";
import { gameSceneKey, gameSceneLabel } from "../gameTextScenes";
import type { GameTextManualReviewItem } from "../gameTextSemantics";
import "./GameTextManualReview.css";

const pageSize = 30;
const title = "待人工确认";

export function GameTextManualReview({ items, disabled, onOpen }: {
  items: readonly GameTextManualReviewItem[]; disabled: boolean; onOpen: (item: GameTextManualReviewItem) => void;
}) {
  const [page, setPage] = useState(0);
  if (!items.length) return null;
  const pages = Math.ceil(items.length / pageSize), current = Math.min(page, pages - 1);
  return <div className="game-batch-results">
    <GameFailurePanel count={items.length} title={title} className="game-text-manual-review" initiallyExpanded>
      <GameFailureTable title={title} itemLabel="条目" columns={["核对原因"]} rows={items.slice(current * pageSize, (current + 1) * pageSize).map(item => {
        const issues = [...new Set(item.issues.map(issue => issue.detail))];
        const reason = item.reason && !issues.includes(item.reason) ? item.reason : "";
        return {
          key: item.entryId + (item.scene ? gameSceneKey(item.scene) : ""), name: "#" + item.entryId,
          cells: [<>
            {item.scene && <small className="game-failure-description">{gameSceneLabel(item.scene)}</small>}
            {issues.length ? issues.join("；") : reason || "本次复核未提供具体原因"}
            {!!issues.length && reason && <small className="game-failure-description">模型说明 · {reason}</small>}
          </>],
          action: "核对", onLocate: () => onOpen(item), disabled,
        };
      })} />
      {pages > 1 && <BatchPagination title={title} page={current} pages={pages} onPage={setPage} />}
    </GameFailurePanel>
  </div>;
}
