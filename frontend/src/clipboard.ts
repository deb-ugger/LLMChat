export async function copyText(text: string): Promise<boolean> {
  const value = text.trim();
  if (!value) return false;
  try {
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    const textarea = document.createElement("textarea");
    textarea.value = value;
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    try {
      document.body.appendChild(textarea);
      textarea.select();
      return document.execCommand("copy");
    } catch {
      return false;
    } finally {
      textarea.remove();
    }
  }
}

export async function copyImage(blob: Blob): Promise<void> {
  const url = URL.createObjectURL(blob), image = new window.Image();
  try {
    image.src = url; await image.decode();
    const width = image.naturalWidth, height = image.naturalHeight;
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext("2d");
    if (!context) throw new Error("无法读取图片像素");
    context.drawImage(image, 0, 0);
    const { isTauri } = await import("@tauri-apps/api/core");
    if (isTauri()) {
      const [{ Image }, { writeImage }] = await Promise.all([import("@tauri-apps/api/image"), import("@tauri-apps/plugin-clipboard-manager")]);
      const native = await Image.new(new Uint8Array(context.getImageData(0, 0, width, height).data.buffer), width, height);
      try { await writeImage(native); } finally { await native.close(); }
    } else {
      await navigator.clipboard.write([new ClipboardItem({ "image/png": await canvas.convertToBlob({ type: "image/png" }) })]);
    }
  } finally { URL.revokeObjectURL(url); }
}
