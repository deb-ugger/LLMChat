# Jasna 接入与功能说明

对照来源：Kruk2/jasna 的 `jasna/cli_parser.py`、`jasna/gui/models.py`、`jasna/gui/settings_panel.py`、`jasna/gui/image_restore_worker.py`、`jasna/engine_paths.py` 与 `jasna/ltx/model_files.py`。核对日期：2026-11-29。

## 分类与交互

核心五页的名称、参数及顺序以用户提供的官方截图为准，包含后补的 LTX 状态；第六页“其他”集中原截图以外的 CLI 扩展参数与管理入口。

- 模型（BasicVSR++）：BasicVSR++／LTX、时间重叠、降噪强度、最大片段大小、视频解码器、FP16 模式、编译 BasicVSR++。
- 模型（LTX）：BasicVSR++／LTX、模型、种子、大马赛克更清晰、仅大马赛克用 LTX（开关与比例）、LTX 重叠（帧）、LTX 编码器、LTX 解码器、试用模式（速度测试）、视频解码器、FP16 模式。
- 检测：检测模型、检测阈值、VR180 模式、最大检测间隙、最短检测持续帧数、镜头切换检测。
- 放大：整个视频 → 放大视频及所选模型的条件参数；修复区域 → 无、UNet 4x、Topaz TVAI、RTX Super Res 及其条件参数。显示名称使用官方中文标签，参数仍分别保存到原 CLI 字段。
- 输出：文件冲突、编解码器、质量 (CQ)、过时的进度、锐化、将 60 FPS 降至 30 FPS、补帧、处理过程中即可播放（fMP4）、色彩 LUT (.cube)、自定义参数、工作目录、队列完成后、每个视频完成后的命令。自定义命令在选中相应操作时出现。
- 图片：模型状态、交互式处理图片、步数、强度、变体数量、种子、FreeU。
- 其他：检测批量、GPU、日志和进度显示、自定义模型路径、仅 CLI 提供的选项、输出位置及命名模板、模型管理。性能测试仍有独立入口。
- 保留简洁／高级／专家显示等级，不改变参数值；字段错误会定位到相应页面并展开专家级。
- 保留可拖分栏：宽度单独记忆，支持双击复位、方向键和 Home/End，窄窗口上下排列。
- 数字允许删空或暂时超限，失焦后空值保留并报错，有效数字截取到范围内。边界对齐官方控件：片段 10–720、时间重叠 0–30 且小于片段一半、图片步数 5–60、强度 0.1–0.7、变体 1–8、分流比例 2–50%，检测时序过滤最高 10 且小于片段大小。
- 参数下拉框直接显示开启、关闭或具体选项，没有继承空项、“默认：…”或“使用默认”入口。合法的自动模式（如解码器／VAE 自动）继续保留；旧记录中的继承空值按实际有效值显示，不清除用户已有设置。

## 批量调用

- 官方 v0.12.4 的 [文件夹 CLI](https://github.com/Kruk2/jasna/blob/v0.12.4/jasna/main.py) 支持在一次启动中处理多文件，图片、视频分别复用模型会话；CLI 没有对外提供持续提交任意任务的常驻接口。
- 本地多文件队列先检查各项冲突和旧进度，再按文件类型、参数和输出格式合并兼容批次；每个批次调用一次官方程序。文件夹导入展开后的项目也走同一批量入口，保留每项状态、日志、输出命名和变体结果。
- 批次目录在 Jasna 内部状态目录中。同盘优先硬链接输入，无法链接时会显示复制提示并创建副本；非 PNG 图片无损转存为 PNG，保留 EXIF 和色彩配置，结果仍按原目录与命名规则输出，原文件不改动。
- LTX 批次将输入、输出及工作目录位置写入各项处理记录；中断后整批重试仍可合并，沿用原路径与工作目录。以前单文件调用产生的断点、只选择部分旧批次的任务以及 `--segments` 时间范围任务使用单文件入口，避免断点失配；流媒体和性能测试保持各自入口。
- 单项失败保留已完成结果，并继续尚未处理的项目；如果批次在启动阶段失败，不再为每个文件重复启动。停止批次沿用现有取消与进程组退出机制，已完成项保留，尚未完成项可以重新运行。

## 提示来源

`jasnaOfficialHints.json` 从 Kruk2/jasna 的 `jasna/gui/locales/zh.py` 提取中文提示，来源按 AGPL-3.0 标注。保留官方关于作用、显存估算、推荐范围、硬件限制、副作用和组合条件的说明，移除默认值声明。`jasnaHints.ts` 明确映射各参数与对应提示；例如最大片段大小包含 1080p 下 90 约需 4 GB、180 约需 5 GB、4K 约需 1.5 倍及显存不足先降低片段大小的建议。

问号复用全局 AppTooltip，悬停／键盘聚焦直接显示完整内容。提示不再附加“官方默认”或“默认值”行。官方独有的区间编辑器与原生预览在说明中明确指向官方界面；本地进度目录管理的差异也如实注明。

## 预设

- Default 是只读出厂预设。支持新建、另存、保存、切换、恢复与删除自定义命名预设，修改后显示标记。
- 预设保留图片、视频、输出和解码设置，存于 `llmchat-jasna-presets`；所选预设与显示级别可恢复。没有处理记录的新窗口也能恢复所选预设。
- 不保存许可证码、Python 或程序路径到预设。现有处理记录和用户输出目录继续保留。

## 输出、冲突与进度

- 输出支持软件模块保存的结果目录或与输入相同。新默认预设的命名模板为 `{original}_restored.mp4`（图片转换为 PNG），已有模板保留。输出命名模板可用于单文件和展开后的文件夹队列，`{original}` 替换输入文件名；图片保存为 PNG，视频可在模板中指定容器扩展名。
- 文件冲突支持自动重命名、覆盖、跳过。多候选作为一组检查冲突；始终禁止覆盖输入文件，命名模板不能越出目标目录。
- 工作与检查点元数据保存在软件目录 `jasna-state`（或指定工作目录内独立的任务子目录）。部署更新必须保留该目录，不能作为程序资源替换。
- 本地记录输入大小与修改时间、程序变化、实际修复参数和输出位置，以判断中断任务的进度是否过时；图片种子不会影响视频进度。LTX／时间范围任务可以复用相同工作目录；编码、CQ、LUT、锐化变化保留修复进度。
- 过时进度支持询问、重新开始、跳过。询问时先等待用户选择再启动官方处理；重新开始保留原检查点，使用新工作子目录，不递归删除旧数据。
- 队列完成操作由本地队列统一执行一次，绝不传给逐文件官方调用。至少一个文件成功且队列正常结束才执行；停止、取消、全部跳过、性能测试和图片候选预览不会触发。关机先进行 60 秒可取消倒计时，队列完成操作可在运行时修改。每视频完成命令由本地在官方视频处理成功后执行，提供自动加引号的路径占位符及实际的 {log} 日志文件。
- 视频解码器支持自动、VALI、PyAV 硬件和软件，通过官方 `JASNA_DECODE_BACKEND` 环境变量传递；没有伪造额外 CLI 参数。

## 模型与交互式图片

- 检查 SD 1.5、BasicVSR++ 以及所选 LTX 档位／精度／VAE 的实际文件。SD 1.5 与官方 bundle_present 一致，要求 checkpoint（明文或加密）以及 UNet config。文件存在不代表授权或 GPU 已验证。
- 原模型下载、许可证和原生蒙版功能由官方程序管理，提供明确的官方模型管理入口，不修改官方程序、保护组件和资源。
- 本地交互工作台支持逐张选图、独立换种子生成、保留多个候选、原图与候选并排比较、选择后保存。未选候选仅在内部缓存，不自动导出到用户目录。
- 相同输入、种子、参数与程序版本复用候选缓存；生成失败或取消留下的 partial 文件不会作为完成候选复用。保存使用已选候选的缓存编号，并遵守输出冲突策略。
- **接口边界**：官方 CLI 没有交互式 session 和检测蒙版输出。本地新种子需要一次官方 CLI 处理，不等同于官方 GUI 常驻模型的即时预览；官方检测蒙版视图通过“打开官方交互界面”进入官方图片页查看，不伪造蒙版。
- 官方 GUI： https://github.com/Kruk2/jasna/blob/main/docs/en/gui.md
- 官方 CLI： https://github.com/Kruk2/jasna/blob/main/docs/en/cli.md

## CLI 字段映射

| 参数 | 显示名称 | 范围／选项 |
|---|---|---|
| `--output-pattern` | 输出命名模板 | 文本、路径或开关 |
| `--working-directory` | 工作目录 | 文本、路径或开关 |
| `--batch-size` | 检测批量大小 | 1–未设固定上限 |
| `--device` | GPU 设备 | 文本、路径或开关 |
| `--fp16` | FP16 模式 | 文本、路径或开关 |
| `--log-level` | 日志级别 | debug / info / warning / error |
| `--no-progress` | 隐藏官方进度条 | 文本、路径或开关 |
| `--restoration-model-name` | 视频修复模型 | basicvsrpp / ltx-basic / ltx / ltx-4step / ltx-8step / ltx-undistilled |
| `--restoration-model-path` | 视频模型路径 | 文本、路径或开关 |
| `--ltx-large-canvas` | 大马赛克更清晰 | 文本、路径或开关 |
| `--ltx-overlap` | LTX 重叠（帧） | 17 / 25 / 33 / 41 / 49 |
| `--ltx-seed` | 种子 | 0–4294967295 |
| `--ltx-fast` | LTX 加速（RTX 50 系列） | 文本、路径或开关 |
| `--ltx-trial` | 试用模式（速度测试） | 文本、路径或开关 |
| `--ltx-auto-split` | 仅大马赛克用 LTX | 2–50 |
| `--compile-basicvsrpp` | 编译 BasicVSR++ | 文本、路径或开关 |
| `--max-clip-size` | 最大片段大小 | 10–720 |
| `--temporal-overlap` | 时间重叠 | 0–30 |
| `--denoise` | 降噪强度 | none / low / medium / high |
| `--secondary-restoration` | 局部增强 | none / unet-4x / tvai / rtx-super-res |
| `--image-restoration-model-name` | 图片修复模型 | sd-15-jav |
| `--sd15-steps` | 步数 | 5–60 |
| `--sd15-strength` | 强度 | 0.1–0.7 |
| `--sd15-freeu` | FreeU | 文本、路径或开关 |
| `--sd15-seed` | 种子 | 0–4294967295 |
| `--sd15-variants` | 变体数量 | 1–8 |
| `--rtx-scale` | 缩放 | 2 / 4 |
| `--rtx-quality` | 质量 | low / medium / high / ultra |
| `--rtx-denoise` | 降噪 | none / low / medium / high / ultra |
| `--rtx-deblur` | 去模糊 | none / low / medium / high / ultra |
| `--upscale` | 放大视频 | none / span / realplksr / rtx-super-res / dlss5 |
| `--upscale-height` | 输出高度 | 1080 / 1440 / 2160 |
| `--upscale-strength` | 强度 | 0–1 |
| `--upscale-rtx-quality` | 质量 | low / medium / high / ultra |
| `--upscale-rtx-denoise` | 降噪 | none / low / medium / high / ultra |
| `--upscale-rtx-deblur` | 去模糊 | none / low / medium / high / ultra |
| `--upscale-dlss5-preset` | DLSS 模型 | default / j / k / l / m |
| `--upscale-dlss5-style` | 风格 | default / natural / cinematic |
| `--upscale-dlss5-intensity` | 强度 | 0–2 |
| `--tvai-ffmpeg-path` | FFmpeg 路径 | 文本、路径或开关 |
| `--tvai-model` | 模型 | 文本、路径或开关 |
| `--tvai-scale` | 缩放 | 1 / 2 / 4 |
| `--tvai-args` | Topaz 增强参数 | 文本、路径或开关 |
| `--tvai-workers` | 工作线程数 | 1–8 |
| `--tvai-denoise` | 降噪 | 文本、路径或开关 |
| `--detection-model` | 检测模型 | 文本、路径或开关 |
| `--detection-model-path` | 检测模型路径 | 文本、路径或开关 |
| `--detection-score-threshold` | 检测阈值 | 0–1 |
| `--max-detection-gap` | 最大检测间隙 | 0–10 |
| `--min-detection-duration` | 最短检测持续帧数 | 0–10 |
| `--scene-detection` | 镜头切换检测 | 文本、路径或开关 |
| `--vr-mode` | VR180 模式 | auto / off / sbs / sbs-fisheye / tb |
| `--stream-port` | 流媒体端口 | 1–65535 |
| `--stream-segment-duration` | 流媒体分段秒数 | 0.01–未设固定上限 |
| `--no-browser` | 不自动打开浏览器 | 文本、路径或开关 |
| `--codec` | 编解码器 | hevc / h264 / av1 |
| `--cq` | 质量 (CQ) | 0–63 |
| `--encoder-settings` | 自定义参数 | 文本、路径或开关 |
| `--lut` | 色彩 LUT (.cube) | 文本、路径或开关 |
| `--sharpen` | 锐化 | 0–1 |
| `--retarget-high-fps` | 将 60 FPS 降至 30 FPS | 文本、路径或开关 |
| `--frame-generation` | 补帧 | none / 2x |
| `--fmp4` | 处理过程中即可播放（fMP4） | 文本、路径或开关 |
| `--segments` | 仅处理时间范围 | 文本、路径或开关 |
| `--post-export-action` | 全部导出后的操作 | none / shutdown / command |
| `--post-export-command` | 自定义命令 | 文本、路径或开关 |
| `--post-export-video-command` | 每个视频导出后的命令 | 文本、路径或开关 |
| `--benchmark-filter` | 性能测试筛选 | 文本、路径或开关 |
| `--benchmark-video` | 性能测试视频（每行一个） | 文本、路径或开关 |
| `--ltx-vae-encoder` | LTX 编码器 | auto / full / half / max |
| `--ltx-vae-decoder` | LTX 解码器 | auto / full / half / max |

## 定向验证

- `scripts/scheme-test-check.py JasnaContracts`：参数路由、冲突策略、输入保护、进度复用／过时处理、模型文件状态、预览缓存与按需保存、失败预览隔离、队列动作与解码环境。
- `frontend/scripts/jasna-page-check.mjs`：官方分类和三级显示、预设操作与恢复、完整悬停提示、数字交互、分栏记忆、混合队列、交互候选、过时进度询问、队列动作执行次数、停止／跳过／性能测试隔离、主题及窄窗口。
- TypeScript 类型检查。本轮不构建便携版，不包含真实 GPU 修复效果验证；官方程序的沙箱保护组件曾返回 WinError 5，因此模拟调用通过不代表实际模型推理已验收。

## 已有区域逐框处理

- 区域模式按输入框顺序逐框裁剪；相邻框不合并，相同上下文窗口也保留独立任务。每个裁块仍由官方 Jasna 检测、修复，不使用其他重绘模型。
- 区域回贴仅覆盖目标框与配置的融合过渡带，过渡带不覆盖其他已知框；原图透明通道保留。无已有框时仍使用整图。
- 每个结果记录逐框可见 RGB 像素变化量、变化比例、平均绝对差和框外变化量；未改动框标为待复核。像素改动不等于修复完成，运行完成数也不等于已修复数。整批日志中的 `No mosaics detected` 不再作为每张图的未改动判据。
- 官方 v0.12.4 CLI 没有输入外部蒙版的参数，本接入不提供强制蒙版修复开关。
- 下一轮对照配置：[整图基线与逐框512](presets/jasna-image-tests-v2.json)。两组均使用 Large 0.25、35 步、强度 0.6、种子 111、单变体、FreeU 开启。旧配置单和旧归档保留。

## 整图优先补检

- `hybrid` 方式先按当前检测模型与阈值处理整图，仅把 meanAbs 与 changedFrac 均为 0 的已有框逐框裁剪补检一次；不合并相邻框、不放大裁块。
- 默认流程在原阈值逐框补检后结束；仍未动的框保持待复核。检测阈值、步数、强度、种子和 FreeU 等参数不会被流程自动改写。
- 合成只允许补检结果填入此前完全未改动的像素，首轮及前阶段已有变化均保留；其他已知框不受过渡带覆盖。多变体分别判断和回贴，仍未改动的框保持待复核。
- 输出记录包含整图阶段逐框指标及每次补检的区域编号、阈值。补检失败会保留此前输出并明确报告错误。
- 当前单组配置：[整图优先／逐框512](presets/jasna-image-tests-v4.json)。固定 Large、阈值 0.25、35 步、强度 0.6、种子 111、单变体、FreeU 开启。v3 文件作为历史对照保留，不作为当前流程说明。

## 逐框口径与边缘补检

- `meanAbs` 与 `changedFrac` 和结果窗口的逐框 RGB 对照保持一致：保留原图保存的 RGB，含透明像素；meanAbs 为所有通道绝对差均值，changedFrac 为任一通道差值严格大于 8 的像素占比。仅两者都为 0 才是未动。旧的可见非零像素统计单独保留，不能当成 changedFrac。
- 默认逐框补检保持原设定的尺寸和窗口边界处理；不自动切换填边策略。回贴裁到原图范围，仍保护首轮 RGB 和其他已有框。
- 当前整图、逐框两阶段的整批耗时写入 `repair.phaseTimings`；旧记录中的低阈值耗时仍可查看。该计时不是单图纯生成时间。

## 像素变化范围

- 变化比例是超过差分阈值的像素占比；外接矩形描述这些像素分布的边界。范围跨满已有框，不代表框内每个像素都改变；范围较小也不能单独证明内容未处理。
- 差分掩模、外接范围与原图内容应分开核对，不能仅凭低 meanAbs 或低 changedFrac 自动增加步数或强度。
