import { invoke, isTauri } from "@tauri-apps/api/core";
import { useCallback, useState } from "react";
import type { ChatModelOption } from "../chatModels";
import { labelForModelId, loadLocalModelProfiles, type ModelProfile } from "../modelPresets";

type Preference = { model: string; useVision: boolean };
type VisionCapabilities = Record<string, boolean>;
export type ImageVisionChoice = ChatModelOption & { needsDetection: boolean };
const preferenceKey = "llmchat-image-recognition";
const capabilityKey = "llmchat-image-ollama-vision";

export function loadImageRecognition(): Preference {
  const saved = localStorage.getItem(preferenceKey);
  if (saved) {
    try {
      const value = JSON.parse(saved);
      if (typeof value?.model === "string" && typeof value.useVision === "boolean") return value;
    } catch { /* Read the previous preference when the saved value is invalid. */ }
  }
  const model = localStorage.getItem("llmchat-ocr-vision-model") || "";
  return { model, useVision: Boolean(model) };
}

export function saveImageRecognition(preference: Preference) {
  localStorage.setItem(preferenceKey, JSON.stringify(preference));
}

function capabilityAddress(value?: string) {
  if (!value) return;
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
        url.username || url.password || url.search || url.hash) return;
    const host = url.hostname === "localhost" ? "127.0.0.1" : url.hostname.replace(/^\[|\]$/g, "");
    return { host, port: Number(url.port || 80) };
  } catch { return; }
}

const modelKey = (origin: { host: string; port: number }, model: string) => JSON.stringify([origin.host, origin.port, model]);

function loadCapabilities(): VisionCapabilities {
  try { return JSON.parse(localStorage.getItem(capabilityKey) || "{}") || {}; }
  catch { return {}; }
}

export function imageVisionModels(catalog: readonly ChatModelOption[], profiles = loadLocalModelProfiles(),
  capabilities = loadCapabilities()): ImageVisionChoice[] {
  return catalog.flatMap(option => {
    if (!option.configured) return [];
    const address = option.provider === "Ollama" ? capabilityAddress(profiles[option.id]?.apiUrl) : undefined;
    const verified = address ? capabilities[modelKey(address, option.id)] : undefined;
    if (!(typeof verified === "boolean" ? verified : option.visionOcr)) return [];
    return [{ ...option, label: labelForModelId(option.label), needsDetection: Boolean(address) && typeof verified !== "boolean" }];
  });
}

export function useImageVisionCatalog(catalog: readonly ChatModelOption[], profiles: Record<string, ModelProfile>) {
  const [capabilities, setCapabilities] = useState(loadCapabilities);
  const groups: Record<string, { host: string; port: number; models: string[] }> = {};
  for (const model of catalog) {
    if (!model.configured || model.provider !== "Ollama") continue;
    const address = capabilityAddress(profiles[model.id]?.apiUrl);
    if (!address) continue;
    const group = groups[JSON.stringify(address)] ??= { ...address, models: [] };
    group.models.push(model.id);
  }
  const targets = JSON.stringify(Object.values(groups));
  const canDetect = isTauri() && targets !== "[]";
  const detect = useCallback(async () => {
    const groups = JSON.parse(targets) as { host: string; port: number; models: string[] }[];
    const results = await Promise.allSettled(groups.map(async group => {
      const result = await invoke<Record<string, boolean>>("ollama_model_vision", group);
      return Object.entries(result).map(([model, visual]) => [modelKey(group, model), visual] as const);
    }));
    const found = results.flatMap(result => result.status === "fulfilled" ? result.value : []);
    if (found.length) {
      const next = { ...loadCapabilities(), ...Object.fromEntries(found) };
      localStorage.setItem(capabilityKey, JSON.stringify(next));
      setCapabilities(next);
    }
    return found.length;
  }, [targets]);
  return { models: imageVisionModels(catalog, profiles, capabilities), detect: canDetect ? detect : undefined };
}
