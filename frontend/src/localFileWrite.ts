import { invoke } from "@tauri-apps/api/core";

export function writeLocalFile(path: string, contents: Uint8Array): Promise<void> {
  const pathBytes = new TextEncoder().encode(path);
  // Little-endian UTF-8 path length, the path itself, then the file contents.
  const frame = new Uint8Array(4 + pathBytes.length + contents.length);
  new DataView(frame.buffer).setUint32(0, pathBytes.length, true);
  frame.set(pathBytes, 4);
  frame.set(contents, 4 + pathBytes.length);
  return invoke("write_file_bytes", frame);
}
