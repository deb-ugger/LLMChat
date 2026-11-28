/** Save the full decoded image as lossless PNG through the application's download history. */
export async function saveImageDownload(read: () => Promise<Blob>, name = "image.png") {
  const fileName = ((name.split(/[\\/]/).at(-1) || "image").replace(/\.(png|jpe?g|gif|webp|svg|avif|bmp|ico|tiff?)$/i, "")
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").replace(/[. ]+$/, "") || "image") + ".png";
  const { isTauri } = await import("@tauri-apps/api/core");
  let path: string | null = null;
  if (isTauri()) {
    const { save } = await import("@tauri-apps/plugin-dialog");
    path = await save({ defaultPath: fileName, filters: [{ name: "PNG 图片", extensions: ["png"] }] });
    if (!path) return;
  }
  const url = URL.createObjectURL(await read()), image = new Image();
  try {
    image.src = url; await image.decode();
    const canvas = new OffscreenCanvas(image.naturalWidth, image.naturalHeight), context = canvas.getContext("2d");
    if (!context) throw new Error("无法读取图片像素");
    context.drawImage(image, 0, 0);
    const png = await canvas.convertToBlob({ type: "image/png" });
    const { writeDownloadedFile, downloadBrowserFile } = await import("./outputFiles");
    if (path) await writeDownloadedFile(path, new Uint8Array(await png.arrayBuffer()), "图片");
    else downloadBrowserFile(png, fileName, "图片");
  } finally { URL.revokeObjectURL(url); }
}
