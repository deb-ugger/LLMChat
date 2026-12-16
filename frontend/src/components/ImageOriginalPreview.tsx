import { useEffect, useRef, useState } from "react";
import { GameImageViewer } from "./GameImageViewer";
import { showAppNotice } from "./AppNotice";

/** Full-resolution viewing shared by list rows and image canvases. */
export function useImageOriginalPreview() {
  const [picture, setPicture] = useState<{ blob: Blob; name: string; width: number; height: number }>();
  const focus = useRef<HTMLElement | null>(null);
  const generation = useRef(0);
  useEffect(() => () => { generation.current++; }, []);
  async function open(read: () => Promise<Blob>, name = "原图") {
    const request = ++generation.current;
    focus.current = document.activeElement as HTMLElement;
    try {
      const blob = await read();
      if (request !== generation.current) return;
      const image = new Image(), url = URL.createObjectURL(blob);
      try {
        image.src = url; await image.decode();
        if (request === generation.current) setPicture({ blob, name, width: image.naturalWidth, height: image.naturalHeight });
      } finally { URL.revokeObjectURL(url); }
    } catch (error) { if (request === generation.current) showAppNotice("查看原图失败：" + String(error), "error"); }
  }
  return { open, element: picture && <GameImageViewer title={picture.name}
    views={[{ label: "原图", width: picture.width, height: picture.height, src: picture.blob }]}
    onClose={() => { generation.current++; setPicture(undefined); focus.current?.focus({ preventScroll: true }); focus.current = null; }} /> };
}
