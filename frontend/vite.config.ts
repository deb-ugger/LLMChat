import { paddleBatchingPlugin } from "./build/paddleBatching.mjs";
import fs from "node:fs";
import { spawn } from "node:child_process";
import path from "node:path";
import { createRequire } from "node:module";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { copyPublicAssets, syncDirectory } from "./build/runtimeAssets.mjs";
import { prepareFrontendAssets } from "./build/bundledAssets.mjs";

const host = process.env.TAURI_DEV_HOST;
const frontendRoot = path.resolve(".");
const outputRoot = process.env.LLMCHAT_FRONTEND_OUTPUT_ROOT;
const stagingDirectory = outputRoot ? path.join(outputRoot, "dist-staging") : "dist-staging";
const distDirectory = outputRoot ? path.join(outputRoot, "dist") : path.join(frontendRoot, "dist");
const runtimeDirectory = outputRoot ? path.join(outputRoot, "resources/web-assets") : undefined;
const require = createRequire(import.meta.url);
const pdfjsDistPath = path.dirname(require.resolve("pdfjs-dist/package.json"));

function typecheckBuild(): Plugin {
  let checked: Promise<Error | null>;
  return {
    name: "typecheck-before-publish",
    apply: "build",
    buildStart() {
      const compiler = spawn(process.execPath, [require.resolve("typescript/bin/tsc"), "-b"], {
        cwd: frontendRoot, stdio: "inherit", windowsHide: true,
      });
      checked = new Promise(resolve => {
        compiler.once("error", resolve);
        compiler.once("close", code => resolve(code === 0 ? null : new Error(`TypeScript check failed (${code}).`)));
      });
    },
    async buildEnd(error) {
      if (error) await checked;
    },
    async generateBundle() {
      const error = await checked;
      if (error) throw error;
    },
  };
}

/** Serve pdf.js support files directly in dev. */
function servePdfjsAssets(): Plugin {
  const cmapsSrc = path.join(pdfjsDistPath, "cmaps");
  const fontsSrc = path.join(pdfjsDistPath, "standard_fonts");

  const mountStatic = (prefix: string, root: string) => {
    return (
      req: { url?: string },
      res: NodeJS.WritableStream & {
        statusCode?: number;
        setHeader?: (k: string, v: string) => void;
      },
      next: () => void,
    ) => {
      let rel: string;
      try {
        rel = decodeURIComponent((req.url ?? "").split("?")[0]).replace(/^\//, "");
      } catch {
        res.statusCode = 400;
        return res.end();
      }
      if (!rel) return next();
      const filePath = path.resolve(root, rel);
      const relative = path.relative(root, filePath);
      if (relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) return next();
      if (!fs.statSync(filePath, { throwIfNoEntry: false })?.isFile()) {
        return next();
      }
      res.setHeader?.("Content-Type", "application/octet-stream");
      fs.createReadStream(filePath).pipe(res);
    };
  };

  return {
    name: "serve-pdfjs-assets",
    configureServer(server) {
      server.middlewares.use("/cmaps", mountStatic("/cmaps", cmapsSrc));
      server.middlewares.use(
        "/standard_fonts",
        mountStatic("/standard_fonts", fontsSrc),
      );
    },
  };
}

export default defineConfig(async () => ({
  worker: { format: "es", plugins:()=>[paddleBatchingPlugin()] },
  build: { copyPublicDir: false, outDir: stagingDirectory, emptyOutDir: true, reportCompressedSize: false },
  plugins: [typecheckBuild(), paddleBatchingPlugin(), react(), servePdfjsAssets(), {
    name: "prepare-bundled-assets",
    config(_config, { isPreview }) {
      if (!isPreview) return prepareFrontendAssets(frontendRoot);
    },
    configureServer(server) {
      server.middlewares.use("/ocr-model-data", (req, res) => {
        const model = /^\/(PP-OCRv6_small_(?:det|rec))$/.exec(req.url ?? "")?.[1];
        const file = model && path.join(frontendRoot, "public", "ocr", model + "_onnx_infer.tar");
        if (!file || !fs.statSync(file, { throwIfNoEntry:false })?.isFile()) {
          res.statusCode = 404;
          res.end("OCR model unavailable");
          return;
        }
        res.setHeader("Content-Type", "application/octet-stream");
        const input = fs.createReadStream(file);
        input.on("error", error => res.destroy(error));
        res.on("close", () => input.destroy());
        input.pipe(res);
      });
    },
  }, {
    name: "external-runtime-assets",
    apply: "build",
    writeBundle(options) {
      const staging = path.resolve(options.dir ?? stagingDirectory);
      copyPublicAssets(frontendRoot, staging, runtimeDirectory);
      // Tauri watches dist. Do not invalidate Rust for identical frontend output.
      syncDirectory(staging, distDirectory, undefined, {
        cmaps: path.join(pdfjsDistPath, "cmaps"),
        standard_fonts: path.join(pdfjsDistPath, "standard_fonts"),
      });
    },
  }],
  clearScreen: false,
  resolve: {
    // PaddleOCR is configured for the portable WASM backend. Avoid bundling
    // the full WebGPU runtime and use the explicitly shipped JSEP-capable
    // WASM file instead of emitting a duplicate copy.
    conditions: [
      "module",
      "browser",
      "development|production",
      "onnxruntime-web-use-extern-wasm",
    ],
    alias: [
      {find:/^@tauri-apps\/plugin-dialog$/, replacement:path.join(frontendRoot,"src/appFileDialog.ts")},
      // Match the GPU runtime to the locally shipped PaddleOCR 1.29 JSEP assets.
      {find:/^onnxruntime-web\/webgpu$/,replacement:path.resolve(import.meta.dirname,"node_modules/@paddleocr/paddleocr-js/node_modules/onnxruntime-web/dist/ort.webgpu.bundle.min.mjs")},
      {
        find: /^onnxruntime-web$/,
        replacement: "onnxruntime-web/wasm",
      },
    ],
  },
  // Relative base so cmaps/fonts resolve under Tauri asset protocol
  base: "./",
  optimizeDeps: {
    include: [
      "pdfjs-dist",
      "clipper-lib",
      "js-yaml",
      "@techstark/opencv-js",
      "onnxruntime-web/wasm",
    ],
    // The SDK resolves its module Worker relative to its own package output;
    // dependency pre-bundling moves the entry without moving that Worker.
    exclude: ["@paddleocr/paddleocr-js"],
  },
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      ignored: ["**/src-tauri/**", "**/public/ocr/**", "**/public/ort/**"],
    },
  },
}));
