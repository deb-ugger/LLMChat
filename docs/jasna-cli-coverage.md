# Jasna CLI 接入清单

对照来源：Kruk2/jasna 当前 main 的 `jasna/cli_parser.py`、`jasna/session_config.py` 和 `jasna/main.py`。核对日期：2026-11-29。

- 官方源码：https://github.com/Kruk2/jasna/blob/main/jasna/cli_parser.py
- 参数清单：`frontend/src/jasnaCliOptions.json`，前端控件与 Rust 内嵌的 Python 调度器共用，共 71 项配置。
- 其他入口：`--input`、`--output` 由文件／文件夹队列管理；`--stream` 由任务方式选择，`--benchmark` 由独立性能测试入口启动；`--license-code`、`--online`、`--activation-status`、`--version`、`--help` 在 Jasna 设置中操作。
- 支持布尔参数的正反开关、重复的 `--benchmark-video`、图片多候选与文件夹结果列表；空的可选项使用官方默认值。
- 长期配置（程序、Python、结果目录）保存在 Jasna 设置；单次参数在处理页调整并随处理记录保存。许可证码仅在激活时提交，不写入本地配置、处理历史和日志。
- 输入期间保留数字草稿，允许删空和暂时超出范围；失焦后空值标红，有效数字按上下限截取。未显式设置的可选数字不产生空值错误；编辑后可用“使用默认”移除覆盖值。
- 图像参数仅校验并传给图片／文件夹；LTX、Topaz、RTX、DLSS 等参数仅在对应方式启用时传递。普通 LTX 不允许 UNet／Topaz 增强；自动分流后可用于 BasicVSR++ 部分。
- 时间范围、流媒体、补帧、可中断 MP4、自动分流与整幅放大的互斥关系在提交官方程序前校验；显卡、驱动、授权和模型可用性仍由官方判定。
- 停止使用本仓库的取消标记与 Windows Job 结束该任务的进程树；不是官方 GUI 的暂停协议。重试相同参数和输出目录的中断任务复用输出编号，供官方 LTX／时间范围检查点恢复。更改参数或重新处理完成项会生成新结果。
- 官方 GUI 专用交互（分段编辑器、实时视频播放器、图片交互编辑、蒙版建议和种子预览）没有对应 CLI 参数，保留“打开官方界面”入口，不伪造这些 API。
- 日志实时展示并保留尾部 64 KiB；明确报告官方未检测到马赛克的单张图片结果。

## 页面分类与参数归属

- 左侧文件队列、可拖分隔条、右侧参数 Tab；复用 `useDatasetListSplit`，默认 280px、最小 220px，右侧预留 360px（另留 10px 分隔条），支持拖动、双击、方向键与 Home/End。队列宽度单独存储在 `llmchat-jasna-queue-width`，不进入处理记录。
- 每个 Tab 按通用、图片、视频排列。通用字段无标题、无背景、无边框；图片为淡绿，视频为淡蓝，无字段的分段不显示。
- 不存在全局随机种子。图片的 `seed` 对应 `--sd15-seed`；视频 LTX 的 `cli["--ltx-seed"]` 独立保存。BasicVSR++ 不显示 LTX 种子。现有按字段保存的 session 结构继续使用，旧记录无需重复迁移。
- 视频模型家族与 LTX 质量分开展示；质量档位仍对应 `ltx-basic`、`ltx`、`ltx-4step`、`ltx-8step`、`ltx-undistilled`，不改变官方模型名。
- FreeU 官方默认开启。整幅放大目标高度只允许 1080、1440、2160；工作与续跑目录仅作用于视频，不混入图片调用。
- `jasnaLayout.ts` 对 71 项参数明确分类并按队列条目过滤 CLI。文件夹批处理同时保留图片和视频参数，流媒体过滤图片与文件夹，且前后端均拒绝 LTX 流媒体。
- 参数标签旁的问号在悬停或键盘聚焦时直接显示详细作用、适用类型、官方默认、范围或枚举；相关帧数上限随配置变化。复用全局 AppTooltip，无需点击和二次打开；移开、失焦或 Escape 关闭。
- 高级字段错误会定位到对应 Tab 并展开高级参数；隐藏的图片错误不阻止纯视频处理。程序、授权、Python、结果目录和 Topaz 程序位置在独立设置入口中。
- 导出后操作保留官方单次调用语义，不能标成整个本地队列完成动作；操作说明明确其对单个文件／一次文件夹批处理的作用范围。

## 官方 GUI 截图逐项对照

CLI 参数覆盖不等于官方 GUI 功能完整复刻。下列为 2026-11-29 对照官方界面和 GUI/CLI 文档的结果：

| 官方可见项 | 本地位置或差异 |
|---|---|
| 图片步数、强度、变体数量、种子、FreeU | 修复 → 图片；分别为 sd15-steps、sd15-strength、sd15-variants、sd15-seed、sd15-freeu。新会话图片种子为 0，旧记录的指定值继续保留 |
| 检测模型、阈值 | 检测 → 通用字段，无标题和背景 |
| VR180、检测间隔、最短持续帧数、镜头检测 | 检测 → 视频，部分在显示高级参数后可见；使用 vr-mode、max-detection-gap、min-detection-duration、scene-detection |
| 整个视频放大、修复区域增强 | 增强 → 视频；upscale 与 secondary-restoration 分开保存，所选模型的子参数条件展开 |
| 编码、CQ、锐化、60→30、补帧、fMP4、LUT、自定义编码器参数 | 输出 → 视频，部分为高级字段；不是缺失 |
| 工作目录 | 性能 → 视频 → 高级；对应 working-directory，位置与官方输出页不同 |
| 每个视频完成后的命令 | 输出 → 视频 → 高级；对应 post-export-video-command |
| 队列完成后操作 | 仅有官方每次调用后的 post-export-action/command，本地逐文件调用，因此尚不等价于整个本地队列完成后的统一调度 |
| 文件冲突（自动重命名／覆盖／跳过） | 尚无策略选择；当前自动生成带结果编号的新名称 |
| 过时进度（询问等策略） | 尚无 GUI 策略选择；已有同参数重试复用结果编号，不等于完整进度管理 |
| 图片模型已安装状态、交互式处理图片 | 尚无本地模型安装状态查询和官方交互式图片编辑；现有结果对比不等价于交互式修复 |
| 命名预设的新增／保存／切换／重置 | 尚无预设管理；当前只有处理记录与参数恢复 |
| 简洁／高级／专家 | 本地为常用＋显示高级参数两级展示，不能声称与官方三级相同 |

官方参考：https://github.com/Kruk2/jasna/blob/main/docs/en/gui.md 、https://github.com/Kruk2/jasna/blob/main/docs/en/cli.md

分类差异来自本地 v4 的跨类型分段方案：修复合并官方视频模型和图片参数；增强对应官方放大；性能集中 GPU、半精度、批量和工作目录等跨页资源配置。分类标签不是处理步骤，也不应据它的左右顺序推断实际检测与修复的先后。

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

- `scripts/scheme-test-check.py JasnaContracts`：71 项参数路由、布尔反开关、作用域、重复参数、组合限制、数字边界、多候选、文件夹、流媒体、性能测试、查询与凭证脱敏。
- `frontend/scripts/jasna-page-check.mjs`：旧记录恢复、参数持久化、设置与查询、模型兼容性、空值与失焦截取、视频独立校验、页面主题和错误布局。
- TypeScript 类型检查；不包含真实 GPU 修复效果验证。

本机官方程序的 `--version`／`--help` 沙箱复核在保护组件初始化时返回 `WinError 5`（拒绝访问），未获得实际 CLI 帮助输出；不据此判断接口缺失。Rust 工具链未安装适用的 rustfmt，未运行 Rust 编译。本轮不构建便携版。
