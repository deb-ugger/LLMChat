type Bounds = { x: number; y: number; width: number; height: number };
const browserWindows = new Map<string, Window>();

export function centeredAuxiliaryPosition(parent: Bounds, child: { width: number; height: number }) {
  return { x: Math.round(parent.x + (parent.width - child.width) / 2), y: Math.round(parent.y + (parent.height - child.height) / 2) };
}

export function openBrowserAuxiliaryWindow(label: string, url: string | URL, width: number, height: number) {
  const existing = browserWindows.get(label);
  if (existing && !existing.closed) { existing.focus(); return; }
  const position = centeredAuxiliaryPosition({ x: window.screenX, y: window.screenY, width: window.outerWidth, height: window.outerHeight }, { width, height });
  const child = window.open(url, label, `popup,width=${width},height=${height},left=${position.x},top=${position.y}`);
  if (!child) throw new Error("浏览器阻止了新窗口");
  browserWindows.set(label, child);
  child.focus();
}
