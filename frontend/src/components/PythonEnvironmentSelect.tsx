import { useMemo } from "react";
import { SearchableSelect } from "./SearchableSelect";

type Props = { value: string; paths: readonly string[]; globalPython?: string | null; id?: string; disabled?: boolean; className?: string;
  "aria-label": string; onChange: (path: string) => void; onBrowse: () => void; onRefresh?: () => void };
const pathKey = (path: string) => path.replaceAll("\\", "/").toLowerCase();
function environmentName(path: string) {
  const parts = path.replaceAll("\\", "/").split("/").filter(Boolean), parent = parts.at(-2);
  return /^(scripts|bin)$/i.test(parent || "") ? parts.at(-3) || "Python" : parent || "Python";
}

/** One selectable row per interpreter: name and path share highlighting and click behavior. */
export function PythonEnvironmentSelect({ value, paths, globalPython, id, disabled, className, onChange, onBrowse, onRefresh, ...props }: Props) {
  const choices = useMemo(() => {
    const entries = new Map<string, { value: string; name: string; description: string; disabled?: boolean }>();
    if (globalPython) entries.set(pathKey(globalPython), { value: globalPython, name: "本地全局配置", description: globalPython });
    for (const path of [...paths, value].filter(Boolean)) {
      const key = pathKey(path), previous = entries.get(key);
      if (!previous) entries.set(key, { value: path, name: environmentName(path), description: path });
      else if (path === value) entries.set(key, { ...previous, value: path, description: path });
    }
    const rows = [...entries.values()];
    if (!globalPython) rows.unshift({ value: "__global_unavailable__", name: "本地全局配置", description: "未检测到系统默认 Python", disabled: true });
    return rows;
  }, [paths, value, globalPython]);
  const descriptions = Object.fromEntries(choices.map(choice => [choice.value, choice.description]));
  const selected = choices.find(choice => choice.value === value);
  return <SearchableSelect {...props} id={id} className={className} value={value} disabled={disabled} preserveOrder
    optionDescriptions={descriptions} placeholder="选择 Python 环境" title={selected ? selected.name + "\n" + selected.description : undefined}
    onOpen={onRefresh} onChange={event => { if (event.target.value === "__manual__") onBrowse(); else onChange(event.target.value); }}>
    {choices.map(choice => <option key={choice.value} value={choice.value} disabled={choice.disabled}>{choice.name}</option>)}
    <option value="__manual__">手动选择 Python…</option>
  </SearchableSelect>;
}
