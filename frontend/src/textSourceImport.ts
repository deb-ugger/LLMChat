import type { Settings } from "./api";
import { assTextLooksEmpty, type AssDocument, type SrtCue } from "./subtitle";
import { runTextJob, type ParsedText } from "./textProcessing";
import type { EpubSource, TextRanges } from "./textProjectFormats";
import { classifyEntryStatus, promptForScenario, splitTextChunks, type TransEntry } from "./textTranslate";
import { createProject, type TextProject } from "./transProject";

type SourceOptions = Pick<TextProject, "name" | "sourceLang" | "targetLang" | "model" | "glossary" | "preReplace" | "postReplace">;

/** Preserve source positions for subtitle, markup and EPUB export. */
export async function buildTextSourceProject(file: File, text: string, settings: Settings, options: SourceOptions): Promise<TextProject> {
  const lower = file.name.toLowerCase();
  const base = { ...options, sourceFileName: file.name };
  if (lower.endsWith(".epub") || lower.endsWith(".vtt") || lower.endsWith(".md")) {
    const format = lower.endsWith(".epub") ? "epub" : lower.endsWith(".vtt") ? "vtt" : "markdown";
    const input = format === "epub" ? new Uint8Array(await file.arrayBuffer()) : text;
    const parsed = await runTextJob<ParsedText>({ kind: "parse", format, input });
    return createProject({
      ...base, format, entries: parsed.entries,
      prompt: promptForScenario(settings, format === "vtt" ? "subtitle" : "plain"),
      sourceMeta: format === "epub" ? { epub: parsed.metadata as EpubSource } : { textRanges: parsed.metadata as TextRanges },
    });
  }

  if (lower.endsWith(".srt")) {
    const cues = await runTextJob<SrtCue[]>({ kind: "parse", format: "srt", input: text });
    if (!cues.length) throw new Error("未能解析 SRT 字幕");
    return createProject({
      ...base, format: "srt", prompt: promptForScenario(settings, "subtitle"), sourceMeta: { srtCues: cues },
      entries: cues.map((cue, i) => ({
        id: "srt-" + i, src: cue.text, dst: "", status: classifyEntryStatus(cue.text, ""), metaIndex: i,
      })),
    });
  }

  if (lower.endsWith(".ass") || lower.endsWith(".ssa")) {
    const assDoc = await runTextJob<AssDocument>({ kind: "parse", format: "ass", input: text });
    if (!assDoc.dialogues.length) throw new Error("未能解析 ASS 对白行");
    return createProject({
      ...base, format: "ass", prompt: promptForScenario(settings, "subtitle"), sourceMeta: { assDoc },
      entries: assDoc.dialogues.map(({ text }, i) => {
        const empty = assTextLooksEmpty(text);
        return { id: "ass-" + i, src: text, dst: empty ? text : "",
          status: empty ? "skipped" : classifyEntryStatus(text, ""), metaIndex: i };
      }),
    });
  }

  if (lower.endsWith(".json") || text.trimStart().startsWith("{")) {
    const { entries } = await runTextJob<{ entries: TransEntry[] }>({ kind: "parse", format: "json", input: text });
    return createProject({ ...base, format: "json", prompt: promptForScenario(settings, "mtool"), entries });
  }

  const chunks = splitTextChunks(text, 1200);
  return createProject({
    ...base, format: "plain", prompt: promptForScenario(settings, "plain"), sourceMeta: { plainText: text },
    entries: (chunks.length > 1 ? chunks : [text]).map((src, i) => ({
      id: "p-" + i, src, dst: "", status: classifyEntryStatus(src, ""),
    })),
  });
}
