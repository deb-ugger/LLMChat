# Jasna 接入与功能说明

对照来源：Kruk2/jasna 的 `jasna/cli_parser.py`、`jasna/gui/models.py`、`jasna/gui/settings_panel.py`、`jasna/gui/image_restore_worker.py`、`jasna/engine_paths.py` 与 `jasna/ltx/model_files.py`。核对日期：2026-11-29。

## 分类与交互

- 参数分类与官方一致：模型、检测、放大、输出、图片。视频修复和资源选项在模型页，工作目录在输出页，图片参数独立，不再使用性能 Tab。
- 简洁／高级／专家为三级显示。隐藏选项保留已保存的值，仍按任务适用条件生效；错误会定位到相应 Tab 并展开专家参数。
- 保留 `useDatasetListSplit`：默认 280px、最小 220px，右侧预留 360px，支持拖动、双击复位、方向键和 Home/End。宽度只保存到 `llmchat-jasna-queue-width`，窄窗口上下排列。
- 每个参数的问号复用全局 AppTooltip，悬停或键盘聚焦即可查看作用、适用范围、官方默认和限制，无需点击。通用区域无标题和背景。
- 数字允许删空或暂时超限；空值失焦保留并标红，有效数值失焦按上下限截取。图片种子与 LTX 种子独立，图片默认 0；FreeU 默认开启。目标高度是 1080／1440／2160 的离散选择。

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
- 队列完成操作由本地队列统一执行一次，绝不传给逐文件官方调用。至少一个文件成功且队列正常结束才执行；停止、取消、全部跳过、性能测试和图片候选预览不会触发。每视频完成命令仍由官方处理。
- 视频解码器支持自动、VALI、PyAV 硬件和软件，通过官方 `JASNA_DECODE_BACKEND` 环境变量传递；没有伪造额外 CLI 参数。

## 模型与交互式图片

- 检查 SD 1.5、BasicVSR++ 以及所选 LTX 档位／精度／VAE 的实际文件。SD 1.5 与官方 bundle_present 一致，要求 checkpoint（明文或加密）以及 UNet config。文件存在不代表授权或 GPU 已验证。
- 原模型下载、许可证和原生蒙版功能由官方程序管理，提供明确的官方模型管理入口，不修改官方程序、保护组件和资源。
- 本地交互工作台支持逐张选图、独立换种子生成、保留多个候选、原图与候选并排比较、选择后保存。未选候选仅在内部缓存，不自动导出到用户目录。
- 相同输入、种子、参数与程序版本复用候选缓存；生成失败或取消留下的 partial 文件不会作为完成候选复用。保存使用已选候选的缓存编号，并遵守输出冲突策略。
- **接口边界**：官方 CLI 没有交互式 session 和检测蒙版输出。本地新种子需要一次官方 CLI 处理，不等同于官方 GUI 常驻模型的即时预览；官方检测蒙版视图通过“打开官方交互界面”进入官方图片页查看，不伪造蒙版。
- 官方 GUI： https://github.com/Kruk2/jasna/blob/main/docs/en/gui.md
- 官方 CLI： https://github.com/Kruk2/jasna/blob/main/docs/en/cli.md

## 配置映射

| 分组 | 参数 | 类型 | 默认 | 范围／选项 |
|---|---|---|---|---|
| 运行环境 | `--output-pattern` · 输出命名模板 | string | 自动 | 由官方校验 |
| 运行环境 | `--working-directory` · 工作与续跑目录 | string | 自动 | 由官方校验 |
| 运行环境 | `--batch-size` · 检测批量大小 | integer | 自动 | 1–不限 |
| 运行环境 | `--device` · GPU 设备 | string | cuda:0 | 由官方校验 |
| 运行环境 | `--fp16` · 半精度 | boolean | True | 由官方校验 |
| 运行环境 | `--log-level` · 日志级别 | string | error | debug / info / warning / error |
| 运行环境 | `--no-progress` · 隐藏官方进度条 | boolean | False | 由官方校验 |
| 视频修复 | `--restoration-model-name` · 视频修复模型 | string | basicvsrpp | basicvsrpp / ltx-basic / ltx / ltx-4step / ltx-8step / ltx-undistilled |
| 视频修复 | `--restoration-model-path` · 视频模型路径 | string | 自动 | 由官方校验 |
| 视频修复 | `--ltx-large-canvas` · 大面积马赛克精修 | boolean | False | 由官方校验 |
| 视频修复 | `--ltx-overlap` · LTX 重叠帧数 | integer | 17 | 17 / 25 / 33 / 41 / 49 |
| 视频修复 | `--ltx-seed` · LTX 随机种子 | integer | 20260923 | 0–4294967295 |
| 视频修复 | `--ltx-fast` · LTX 加速（RTX 50 系列） | boolean | False | 由官方校验 |
| 视频修复 | `--ltx-trial` · LTX 试运行（仅测速） | boolean | False | 由官方校验 |
| 视频修复 | `--ltx-auto-split` · LTX 自动分流阈值（画面高度百分比） | number | 自动 | 0.01–100 |
| 视频修复 | `--compile-basicvsrpp` · 编译 BasicVSR++ | boolean | True | 由官方校验 |
| 视频修复 | `--max-clip-size` · 最大处理帧数 | integer | 90 | 1–不限 |
| 视频修复 | `--temporal-overlap` · 时间重叠帧数 | integer | 8 | 0–不限 |
| 视频修复 | `--denoise` · 视频局部去噪 | string | none | none / low / medium / high |
| 局部增强 | `--secondary-restoration` · 局部增强 | string | none | none / unet-4x / tvai / rtx-super-res |
| 图片处理 | `--image-restoration-model-name` · 图片修复模型 | string | sd-15-jav | sd-15-jav |
| 图片处理 | `--sd15-steps` · 图片采样步数 | integer | 25 | 1–100 |
| 图片处理 | `--sd15-strength` · 图片去噪强度 | number | 0.6 | 0.05–0.7 |
| 图片处理 | `--sd15-freeu` · FreeU 细节增强 | boolean | True | 由官方校验 |
| 图片处理 | `--sd15-seed` · 图片随机种子 | integer | 0 | 0–4294967295 |
| 图片处理 | `--sd15-variants` · 图片候选数量 | integer | 1 | 1–不限 |
| RTX 增强 | `--rtx-scale` · RTX 放大倍数 | integer | 4 | 2 / 4 |
| RTX 增强 | `--rtx-quality` · RTX 增强质量 | string | high | low / medium / high / ultra |
| RTX 增强 | `--rtx-denoise` · RTX 去噪 | string | medium | none / low / medium / high / ultra |
| RTX 增强 | `--rtx-deblur` · RTX 去模糊 | string | none | none / low / medium / high / ultra |
| 整幅放大 | `--upscale` · 整幅视频放大模型 | string | none | none / span / realplksr / rtx-super-res / dlss5 |
| 整幅放大 | `--upscale-height` · 整幅视频目标高度 | integer | 2160 | 1080 / 1440 / 2160 |
| 整幅放大 | `--upscale-strength` · 整幅视频放大强度 | number | 1.0 | 0–1 |
| 整幅放大 | `--upscale-rtx-quality` · 整幅 RTX 质量 | string | high | low / medium / high / ultra |
| 整幅放大 | `--upscale-rtx-denoise` · 整幅 RTX 去噪 | string | none | none / low / medium / high / ultra |
| 整幅放大 | `--upscale-rtx-deblur` · 整幅 RTX 去模糊 | string | none | none / low / medium / high / ultra |
| 整幅放大 | `--upscale-dlss5-preset` · DLSS 5 预设 | string | m | default / j / k / l / m |
| 整幅放大 | `--upscale-dlss5-style` · DLSS 5 风格 | string | default | default / natural / cinematic |
| 整幅放大 | `--upscale-dlss5-intensity` · DLSS 5 强度 | number | 1.0 | 0–2 |
| Topaz 增强 | `--tvai-ffmpeg-path` · Topaz FFmpeg 路径 | string | C:\Program Files\Topaz Labs LLC\Topaz Video\ffmpeg.exe | 由官方校验 |
| Topaz 增强 | `--tvai-model` · Topaz 模型 | string | iris-2 | 由官方校验 |
| Topaz 增强 | `--tvai-scale` · Topaz 放大倍数 | integer | 4 | 1 / 2 / 4 |
| Topaz 增强 | `--tvai-args` · Topaz 增强参数 | string | preblur=0:noise=0:details=0:halo=0:blur=0:compression=0:estimate=8:blend=0.2:device=-2:vram=1:instances=1 | 由官方校验 |
| Topaz 增强 | `--tvai-workers` · Topaz 并行数 | integer | 2 | 1–不限 |
| Topaz 增强 | `--tvai-denoise` · Topaz 前置去噪 | boolean | False | 由官方校验 |
| 检测与跟踪 | `--detection-model` · 检测模型 | string | rfdetr-v6 | 由官方校验 |
| 检测与跟踪 | `--detection-model-path` · 检测模型路径 | string | 自动 | 由官方校验 |
| 检测与跟踪 | `--detection-score-threshold` · 检测置信度阈值 | number | 自动 | 0–1 |
| 检测与跟踪 | `--max-detection-gap` · 允许检测缺失帧数 | integer | 2 | 0–不限 |
| 检测与跟踪 | `--min-detection-duration` · 最短检测持续帧数 | integer | 2 | 0–不限 |
| 检测与跟踪 | `--scene-detection` · 场景切换检测 | boolean | True | 由官方校验 |
| VR 视频 | `--vr-mode` · VR 布局 | string | auto | auto / off / sbs / sbs-fisheye / tb |
| 流媒体 | `--stream-port` · 流媒体端口 | integer | 8765 | 1–65535 |
| 流媒体 | `--stream-segment-duration` · 流媒体分段秒数 | number | 4.0 | 0.01–不限 |
| 流媒体 | `--no-browser` · 不自动打开浏览器 | boolean | False | 由官方校验 |
| 编码与时间范围 | `--codec` · 视频编码 | string | 自动 | hevc / h264 / av1 |
| 编码与时间范围 | `--cq` · 编码质量 CQ | integer | 自动 | 0–63 |
| 编码与时间范围 | `--encoder-settings` · 编码器参数 | string | 自动 | 由官方校验 |
| 编码与时间范围 | `--lut` · 颜色 LUT 路径 | string | 自动 | 由官方校验 |
| 编码与时间范围 | `--sharpen` · 锐化强度 | number | 0.0 | 0–1 |
| 编码与时间范围 | `--retarget-high-fps` · 60 帧转 30 帧 | boolean | False | 由官方校验 |
| 编码与时间范围 | `--frame-generation` · 视频补帧 | string | none | none / 2x |
| 编码与时间范围 | `--fmp4` · 可中断播放的 MP4 | boolean | False | 由官方校验 |
| 编码与时间范围 | `--segments` · 仅处理时间范围 | string | 自动 | 由官方校验 |
| 导出后操作 | `--post-export-action` · 全部导出后的操作 | string | none | none / shutdown / command |
| 导出后操作 | `--post-export-command` · 全部导出后的命令 | string | 自动 | 由官方校验 |
| 导出后操作 | `--post-export-video-command` · 每个视频导出后的命令 | string | 自动 | 由官方校验 |
| 性能测试 | `--benchmark-filter` · 性能测试筛选 | string | 自动 | 由官方校验 |
| 性能测试 | `--benchmark-video` · 性能测试视频（每行一个） | lines | 自动 | 由官方校验 |
| 视频修复 | `--ltx-vae-encoder` · LTX 编码器 | string | auto | auto / full / half / max |
| 视频修复 | `--ltx-vae-decoder` · LTX 解码器 | string | auto | auto / full / half / max |

CQ 的可用范围取决于编码与显卡：界面对 H.264／HEVC 限制最高 51，AV1 最高 63；NVIDIA 不接受 0，AMD AV1 最高 51，最终由官方校验。时间重叠帧数最高为 `(最大帧数 - 1) // 2`，检测缺失／持续帧数最高为 `最大帧数 - 1`。

## 定向验证

- `scripts/scheme-test-check.py JasnaContracts`：参数路由、冲突策略、输入保护、进度复用／过时处理、模型文件状态、预览缓存与按需保存、失败预览隔离、队列动作与解码环境。
- `frontend/scripts/jasna-page-check.mjs`：官方分类和三级显示、预设操作与恢复、完整悬停提示、数字交互、分栏记忆、混合队列、交互候选、过时进度询问、队列动作执行次数、停止／跳过／性能测试隔离、主题及窄窗口。
- TypeScript 类型检查。本轮不构建便携版，不包含真实 GPU 修复效果验证；官方程序的沙箱保护组件曾返回 WinError 5，因此模拟调用通过不代表实际模型推理已验收。
