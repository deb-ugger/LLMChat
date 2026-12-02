import { useRef, useState } from "react";
import type { BenchmarkSnapshot } from "../benchmark/benchmarkRunner";
import { benchmarkQueueAvailability, type QueueControlCommand } from "../benchmark/benchmarkQueueControl";
import { showAppNotice } from "./AppNotice";

export function BenchmarkQueueActions({snapshot,onControl}:{snapshot:BenchmarkSnapshot;onControl?:(kind:QueueControlCommand)=>Promise<unknown>}) {
  const [pending,setPending]=useState(false);
  const pendingRef=useRef(false);
  const available=benchmarkQueueAvailability(snapshot);
  const act=async(kind:QueueControlCommand)=>{
    if(pendingRef.current||!onControl)return;
    pendingRef.current=true;
    setPending(true);
    try {await onControl(kind);}
    catch(error){showAppNotice(String(error),"error");}
    finally{pendingRef.current=false;setPending(false);}
  };
  return <div className="game-benchmark-queue-controls">
    <button type="button" className="unity-btn" disabled={pending||!onControl||!available.canStart} title={available.startReason}
      onClick={()=>void act("benchmark-start-queue")}>全部开始</button>
    <button type="button" className="unity-btn" disabled={pending||!onControl||!available.canPause}
      onClick={()=>void act("benchmark-pause-queue")}>全部暂停</button>
  </div>;
}
