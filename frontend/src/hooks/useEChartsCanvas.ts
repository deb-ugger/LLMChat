import { init, type EChartsType } from "echarts/core";
import { useEffect, useRef, type RefObject } from "react";

type CanvasOptions = {
  enabled?: boolean;
  pixelRatio?: (host: HTMLDivElement) => number;
};

/** Own the canvas for the lifetime of its host. Consumers update options separately. */
export function useEChartsCanvas(hostRef: RefObject<HTMLDivElement | null>, { enabled = true, pixelRatio }: CanvasOptions = {}) {
  const chartRef = useRef<EChartsType | null>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!enabled || !host) return;

    const chart = init(host, undefined, { renderer: "canvas", devicePixelRatio: pixelRatio?.(host) });
    chartRef.current = chart;
    let width = host.clientWidth;
    let height = host.clientHeight;
    let zoom = host.currentCSSZoom;
    let frame: number | undefined;

    const scheduleResize = () => {
      if (frame !== undefined) return;
      frame = requestAnimationFrame(() => {
        frame = undefined;
        const nextWidth = host.clientWidth;
        const nextHeight = host.clientHeight;
        const nextZoom = host.currentCSSZoom;
        if (nextWidth === width && nextHeight === height && nextZoom === zoom) return;
        width = nextWidth;
        height = nextHeight;
        zoom = nextZoom;
        if (width > 0 && height > 0) chart.resize();
      });
    };
    const observer = new ResizeObserver(scheduleResize);
    observer.observe(host);
    window.addEventListener("resize", scheduleResize);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", scheduleResize);
      if (frame !== undefined) cancelAnimationFrame(frame);
      chartRef.current = null;
      chart.dispose();
    };
  }, [hostRef, enabled, pixelRatio]);

  return chartRef;
}
