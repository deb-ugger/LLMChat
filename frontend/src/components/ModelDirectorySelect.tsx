import { open } from "@tauri-apps/plugin-dialog";
import { UnityDescriptionSelect } from "./UnityDescriptionSelect";

const manualDirectory = "__manual";
const searchingDirectory = "__searching";

export const modelDirectoryKey = (path: string) => path.trim().replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();

export function uniqueModelDirectories(paths: string[]) {
  return [...new Map(paths.filter(path => path.trim()).map(path => [modelDirectoryKey(path), path])).values()];
}

export function ModelDirectorySelect({ label, value, directories, searching, onSearch, disabled, serviceDescription, onChange, onError }: {
  label: string;
  value: string;
  directories: string[];
  searching: boolean;
  onSearch: () => void;
  disabled?: boolean;
  serviceDescription?: string;
  onChange: (path: string) => void | Promise<void>;
  onError: (error: unknown) => void;
}) {
  const paths = uniqueModelDirectories([...directories, value]);
  return <UnityDescriptionSelect label={label} value={value} disabled={disabled} onOpen={onSearch}
    choices={[
      ...paths.map(path => ({ value: path, label: path })),
      ...(searching ? [{ value: searchingDirectory, label: "正在搜索目录…", disabled: true }] : []),
      { value: "", label: "从服务读取", description: serviceDescription },
      { value: manualDirectory, label: "手动选择目录…" },
    ]}
    onChange={async path => {
      try {
        if (path !== manualDirectory) { await onChange(path); return; }
        const selected = await open({ directory: true, multiple: false, defaultPath: value || undefined });
        if (typeof selected === "string") await onChange(selected);
      } catch (error) { onError(error); }
    }} />;
}
