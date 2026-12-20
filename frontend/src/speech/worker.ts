import { SPEECH_MODELS, normalizeSpeechChunks, type SpeechRequest, type SpeechResponse } from "./transcription";

type ASR = import("@huggingface/transformers").AutomaticSpeechRecognitionPipeline;
let transcriber: ASR | null = null;
let busy = false;
const send = (message: SpeechResponse) => self.postMessage(message);

// Only flag sustained, exact cycles inside one timestamped utterance. Do not join
// neighboring phrases or remove repeated words from the transcript.
function hasSpeechLoop(cues: ReturnType<typeof normalizeSpeechChunks>) {
  return cues.some(({ text }) => {
    if (text.length < 96) return false;
    const chars = [...text];
    for (let period = 1; period <= 16; period++) {
      const minimum = Math.max(96, 12 * period);
      let run = period;
      for (let i = period; i < chars.length; i++) {
        run = chars[i] === chars[i - period] ? run + 1 : period;
        if (run === minimum && chars.slice(i + 1 - period, i + 1).some(c => /[\p{L}\p{N}]/u.test(c))) return true;
      }
    }
    return false;
  });
}

// A constrained retry can vary one character or split the same loop across subtitles.
// Check only the retry, leaving deliberate repetition in normal transcriptions intact.
function retryStillRepeats(cues: ReturnType<typeof normalizeSpeechChunks>) {
  const chars = [...cues.map(cue => cue.text).join("").normalize("NFKC").toLowerCase().replace(/[\s\p{P}]/gu, "")];
  if (chars.length < 40) return false;
  const groups = new Set<string>();
  for (let i = 0; i + 3 < chars.length; i++) groups.add(chars.slice(i, i + 4).join(""));
  return groups.size * 2 <= chars.length - 3;
}

self.onmessage = async (event: MessageEvent<SpeechRequest>) => {
  const request = event.data;
  if (busy) { send({ id: request.id, type: "error", message: "识别线程忙碌" }); return; }
  busy = true;
  try {
    const modelInfo = SPEECH_MODELS.find(model => model.id === request.model);
    if (!modelInfo) throw new Error("不支持的语音模型");
    const { pipeline, env, WhisperTextStreamer, Tensor } = await import("@huggingface/transformers");
    env.allowLocalModels = false;
    env.useBrowserCache = true;
    // Ship the WASM runtime with the application, just as for Manga OCR.
    env.backends.onnx.wasm!.numThreads = 1;
    env.backends.onnx.wasm!.proxy = false;
    env.backends.onnx.wasm!.wasmPaths = {
      mjs: new URL("./manga-ort/ort-wasm-simd-threaded.asyncify.mjs", request.assetBase).href,
      wasm: new URL("./manga-ort/ort-wasm-simd-threaded.asyncify.wasm", request.assetBase).href,
    };
    if (!transcriber) {
      send({ id: request.id, type: "progress", progress: { phase: "download", message: "加载语音识别模型…" } });
      transcriber = await pipeline("automatic-speech-recognition", request.model, {
        device: "wasm", dtype: "q8",
        // This shipped ORT build has a QDQ transpose optimizer regression for
        // Whisper decoders (onnxruntime#28306). Keep the quantized graph intact.
        session_options: { graphOptimizationLevel: "disabled" },
        progress_callback: info => {
          if (info.status === "progress") send({ id: request.id, type: "progress", progress: {
            phase: "download", percent: info.progress,
            message: `${info.file} · ${(info.loaded / 1048576).toFixed(1)} / ${(info.total / 1048576).toFixed(1)} MiB`,
          } });
          else if (info.status === "done") send({ id: request.id, type: "progress", progress: { phase: "download", message: `${info.file} 已就绪` } });
        },
      });
      // Some fine-tuned exports require an explicit position vector, which this
      // SDK's encoder/decoder generation helper omits. Derive it from token IDs.
      const model = transcriber.model;
      if (model.sessions.decoder_model_merged.inputNames.includes("cache_position")) {
        const prepare = model.prepare_inputs_for_generation.bind(model);
        model.prepare_inputs_for_generation = (...args) => {
          const inputs = prepare(...args);
          const length = inputs.decoder_input_ids.dims[1];
          const start = args[0][0].length - length;
          inputs.cache_position = new Tensor("int64", BigInt64Array.from({ length }, (_, index) => BigInt(start + index)), [length]);
          return inputs;
        };
      }
    }
    const duration = request.pcm.length / 16000;
    const windows = Math.max(1, Math.ceil((duration - 30) / 20) + 1);
    let complete = 0, preview = "", lastPreview = 0;
    const language = modelInfo.language === "auto" ? request.language : modelInfo.language;
    let detectedLanguage = language === "auto" ? undefined : language;
    const streamer = new WhisperTextStreamer(transcriber.tokenizer as import("@huggingface/transformers").WhisperTokenizer, {
      skip_prompt: true,
      callback_function: text => {
        if (request.preview === false) return;
        preview = (preview + text).slice(-4000);
        if (performance.now() - lastPreview > 180) {
          send({ id: request.id, type: "preview", text: preview }); lastPreview = performance.now();
        }
      },
      on_finalize: () => {
        complete++;
        send({ id: request.id, type: "progress", progress: { phase: "recognize", percent: Math.min(99, complete / windows * 100), message: `已识别 ${Math.min(complete, windows)} / ${windows} 个音频片段` } });
      },
    });
    const put = streamer.put.bind(streamer);
    streamer.put = value => {
      if (!detectedLanguage && value[0]?.length) {
        const prefix = transcriber!.tokenizer.decode(value[0], { skip_special_tokens: false });
        detectedLanguage = prefix.match(/<\|([a-z]{2,3})\|>/)?.[1];
      }
      if (request.preview !== false) put(value);
    };
    send({ id: request.id, type: "progress", progress: { phase: "recognize", percent: 0, message: "正在本地识别并生成时间戳" } });
    // With at least half the input padded, Kotoba may decode the silent tail repeatedly.
    // An explicit limit skips that seek loop. Longer recordings still need it for the final phrase.
    const singlePass = modelInfo.id === "onnx-community/kotoba-whisper-v2.2-ONNX" && duration <= 15;
    const decode = async (retry: boolean) => {
      const result = await transcriber!(request.pcm, {
        return_timestamps: true, chunk_length_s: 30, stride_length_s: 5,
        ...(modelInfo.englishOnly ? {} : { task: "transcribe", ...(language === "auto" ? {} : { language }) }),
        // Reserve four prefix tokens in Whisper's 448-position decoder.
        ...(retry ? { no_repeat_ngram_size: 12, max_new_tokens: 444 }
          : { streamer, ...(singlePass ? { max_new_tokens: 444 } : {}) }),
      });
      const output = Array.isArray(result) ? result[0] : result;
      return { text: output.text.trim(), cues: normalizeSpeechChunks(output.chunks ?? [], duration), language: detectedLanguage };
    };
    let result = await decode(false);
    if (hasSpeechLoop(result.cues)) {
      send({ id: request.id, type: "progress", progress: { phase: "recognize", message: "检测到连续重复，正在重新识别当前片段" } });
      result = await decode(true);
      if (!result.text || !result.cues.length || hasSpeechLoop(result.cues) || retryStillRepeats(result.cues))
        throw new Error("语音识别连续重复，重试后仍未获得有效字幕。当前片段未保存，请复核音频或更换模型。");
    }
    send({ id: request.id, type: "result", result });
  } catch (error) {
    send({ id: request.id, type: "error", message: error instanceof Error ? error.message : String(error) });
  } finally { busy = false; }
};
