import { useCallback, useState } from "react";
import type { GameImageStage } from "../gameImageListStatus";

export function useImageListActivity() {
  const [imageActivity, setImageActivity] = useState<ReadonlyMap<string, GameImageStage>>(() => new Map());
  const reportImageActivity = useCallback((stage: GameImageStage, id: string, running: boolean) => {
    setImageActivity(previous => {
      if (running ? previous.get(id) === stage : previous.get(id) !== stage) return previous;
      const next = new Map(previous);
      if (running) next.set(id, stage);
      else next.delete(id);
      return next;
    });
  }, []);
  const clearImageActivity = useCallback((stage: GameImageStage) => {
    setImageActivity(previous => [...previous.values()].includes(stage)
      ? new Map([...previous].filter(([, value]) => value !== stage)) : previous);
  }, []);
  return { imageActivity, reportImageActivity, clearImageActivity };
}
