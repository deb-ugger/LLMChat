import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal, flushSync } from "react-dom";
import { requestForceAppClose } from "../appClose";
import "./ClosingProgress.css";

export function useClosingProgress() {
  const [phase, setPhase] = useState<string | null>(null);
  const opened = useRef(false);
  const show = useCallback(async (detail: string) => {
    const wasOpen = opened.current; opened.current = true;
    flushSync(() => setPhase(detail));
    if (wasOpen || document.visibilityState === "hidden") return;
    // Occluded WebView windows may never produce animation frames.
    await new Promise<void>(resolve => {
      let first = 0, second = 0;
      const finish = () => { clearTimeout(timer); cancelAnimationFrame(first); cancelAnimationFrame(second); resolve(); };
      const timer = window.setTimeout(finish, 120);
      first = window.requestAnimationFrame(() => { second = window.requestAnimationFrame(finish); });
    });
  }, []);
  const clear = useCallback(() => { opened.current = false; setPhase(null); }, []);
  return { phase, show, clear };
}

export function ClosingProgress({ phase }: { phase: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [elapsed, setElapsed] = useState(0), [forcing, setForcing] = useState(false);
  useEffect(() => {
    const started = performance.now();
    const timer = setInterval(() => setElapsed(Math.floor((performance.now() - started) / 1000)), 1000);
    return () => clearInterval(timer);
  }, []);
  const slow = elapsed >= 15;
  const duration = [Math.floor(elapsed / 60), elapsed % 60].map(value => String(value).padStart(2, "0")).join(":");
  useLayoutEffect(() => {
    const element = dialog.current!; element.showModal();
    return () => element.close();
  }, []);
  return createPortal(<dialog ref={dialog} className="closing-progress" aria-labelledby="closing-progress-title" aria-describedby="closing-progress-detail" aria-busy="true" onCancel={event => event.preventDefault()}>
    <div className="closing-progress-status">
      <span className="closing-progress-icon" aria-hidden="true"><span className="closing-progress-spinner" /></span>
      <div className="closing-progress-copy">
        <h2 id="closing-progress-title">正在关闭</h2>
        <p id="closing-progress-detail" role="status">{phase}</p>
      </div>
    </div>
    <footer className="closing-progress-footer">
      <div className="closing-progress-wait">
        <span>已等待 <time dateTime={`PT${elapsed}S`}>{duration}</time></span>
        {slow && <span className="closing-progress-risk" id="closing-progress-risk">强制退出可能丢失未保存的修改。</span>}
      </div>
      {slow && <button className="game-confirm-accept" type="button" disabled={forcing} aria-describedby="closing-progress-risk"
        onClick={async () => { setForcing(true); try { await requestForceAppClose(); } finally { setForcing(false); } }}>强制退出</button>}
    </footer>
  </dialog>, document.body);
}
