import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";

const key = "llmchat-training-python";
const directoryKey = "llmchat-training-environment-directory";
const eventName = "llmchat-training-python-change";
export const readTrainingPython = () => localStorage.getItem(key) ?? "";
export const readTrainingEnvironmentDirectory = () => localStorage.getItem(directoryKey) ?? "";
export function saveTrainingPython(path: string, directory?: string) {
  if (directory !== undefined) localStorage.setItem(directoryKey, directory.trim());
  localStorage.setItem(key, path.trim());
  window.dispatchEvent(new Event(eventName));
}
function useTrainingValue(read: () => string) {
  const [path, setPath] = useState(read);
  useEffect(() => {
    const update = () => setPath(read());
    window.addEventListener("storage", update);
    window.addEventListener(eventName, update);
    return () => { window.removeEventListener("storage", update); window.removeEventListener(eventName, update); };
  }, [read]);
  return path;
}

export function useTrainingPython() {
  const value = useTrainingValue(readTrainingPython);
  useEffect(() => {
    if (!isTauri()) return;
    let active = true;
    void invoke<{ training?: { python: string; prefix: string; previousPython: string; previousBasePython?: string } }>("run_style_redraw", {
      directory: "", image: "", steps: 1, regions: [], mode: "scheme-environments", profile: {}, progress: new Channel<string>(),
    }).then(({ training }) => {
      if (!active || !training) return;
      const saved = readTrainingPython().replaceAll("\\", "/").toLowerCase();
      const previous = [training.previousPython, training.previousBasePython].filter((path): path is string => !!path)
        .map(path => path.replaceAll("\\", "/").toLowerCase());
      if (!saved || previous.includes(saved)) saveTrainingPython(training.python, training.prefix);
    }).catch(error => console.error("读取 Conda 训练环境失败", error));
    return () => { active = false; };
  }, []);
  return value;
}
export const useTrainingEnvironmentDirectory = () => useTrainingValue(readTrainingEnvironmentDirectory);
