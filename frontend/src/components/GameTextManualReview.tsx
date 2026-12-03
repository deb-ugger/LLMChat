import { useState } from "react";
import { BatchPagination } from "./GameBatchResults";
import { GameFailurePanel, GameFailureTable } from "./GameFailureList";
import { gameSceneKey } from "../gameTextScenes";
import type { GameTextManualReviewItem } from "../gameTextSemantics";
import "./GameTextManualReview.css";

const pageSize = 30;
const title = "待人工确认";
const reasonLabels: Record<string, string> = {
  term: "术语需核对", scene: "场景语境需核对", subject: "主语指代需核对", perspective: "叙述人称需核对",
  numbers: "数值写法需核对", negative: "否定含义需核对", repetition: "译文疑似重复", expansion: "译文疑似增译",
};

function reviewSummary(item: GameTextManualReviewItem) {
  const labels = [...new Set(item.issues.map(issue => reasonLabels[issue.code] ?? "译意需核对"))];
  if (labels.length) return labels.join("、");
  const first = item.reason.split(/[。！？；\n]/u, 1)[0].trim();
  return first && first.length <= 24 ? first : "译意需核对";
}

export function GameTextManualReview({ items, disabled, onOpen }: {
  items: readonly GameTextManualReviewItem[]; disabled: boolean; onOpen: (item: GameTextManualReviewItem) => void;
}) {
  const [page, setPage] = useState(0);
  if (!items.length) return null;
  const pages = Math.ceil(items.length / pageSize), current = Math.min(page, pages - 1);
  return <div className="game-batch-results">
    <GameFailurePanel count={items.length} title={title} className="game-text-manual-review" initiallyExpanded>
      <GameFailureTable title={title} itemLabel="条目" columns={["核对原因"]} rows={items.slice(current * pageSize, (current + 1) * pageSize).map(item => ({
          key: item.entryId + (item.scene ? gameSceneKey(item.scene) : ""), name: "#" + item.entryId,
          cells: [reviewSummary(item)],
          action: "核对", onLocate: () => onOpen(item), disabled,
      }))} />
      {pages > 1 && <BatchPagination title={title} page={current} pages={pages} onPage={setPage} />}
    </GameFailurePanel>
  </div>;
}
