import { useState } from "react";
import { jasnaMaskOptions, loadJasnaConfig } from "../../jasna";
import type { MosaicSettings } from "../../gameMosaic";
import { openJasnaSchemeConfiguration, useJasnaSchemeHost } from "../../jasnaSchemeConfiguration";
import { showAppNotice } from "../AppNotice";

export function MosaicJasnaConfiguration({ value, disabled = false, onChange }: {
  value: MosaicSettings["jasna"]; disabled?: boolean; onChange: (value: NonNullable<MosaicSettings["jasna"]>) => void;
}) {
  const [scope] = useState(() => "game-mosaic-" + crypto.randomUUID());
  useJasnaSchemeHost({
    load: async () => ({ options: structuredClone(value?.options ?? jasnaMaskOptions("mask-repair")), config: value?.config ?? await loadJasnaConfig() }),
    save: setup => {
      if (disabled) throw new Error("当前图片去码配置正在使用，暂不能替换");
      onChange(structuredClone(setup));
    },
  }, scope);
  const options = value?.options ?? jasnaMaskOptions("mask-repair");
  return <div className="game-flow-field-wide">
    <button type="button" className="unity-btn" disabled={disabled}
      onClick={() => void openJasnaSchemeConfiguration(scope).catch(error => showAppNotice(String(error), "error"))}>配置 Jasna</button>
    <span className="hint">　SD 1.5 · {options.steps} 步 · 强度 {options.strength} · 种子 {options.seed}</span>
  </div>;
}
