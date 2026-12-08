# 游戏翻译模型复测 · 2026-12-09

| 配置单 | 模型和权重 | llama.cpp | 每槽上下文 | 槽数 | MTP 草稿 token 上限 |
| --- | --- | --- | ---: | ---: | ---: |
| [默认](presets/game-default-qwen4-20261208.json) | ISTA Q2_K_XL，沿用 12 月 7 日 MTP 更新 | b13077 | 8192 | 1 | 3 |
| [日语](presets/game-japanese-qwen4-20261208.json) | ISTA Q2_K_XL，沿用 12 月 7 日 MTP 更新 | b13077 | 8192 | 1 | 3 |
| [日语 R18](presets/game-japanese-r18-qwen4-20261208.json) | SC117 IQ2_S，沿用本轮基线权重 | b13077 | 8192 | 1 | 2 |

软件从 `6eae36f` 重建便携版，构建用时约 123 秒。通过重建包启动隔离的桌面端和后端，RTX 4060 Ti 16 GB 单卡串行载入模型。三个配置单的 `llamaCpp.runtimeBuild` 记录已验证的运行时。应用游戏配置单会应用工程内的模型和任务选项，运行时版本由独立的 llama.cpp 服务管理。本轮生产服务仍使用 b12977，b13077 在隔离环境完成复测。

## 样本和计分

- 固定 24 条短日语、6 段连续场景、6 条复核和 4 条留出题，核对否定、动作发起人、术语、变量、数字和符号。视觉集为 7 张图、36 条标注文字，包含空白图。
- 正式软件跑完文本流程、正文翻译、语义复核、图片筛选、识字与定位、独立图片文字识别、AI 重绘回读和重绘分类共 8 个阶段。正式图片子集有 12 条标注。识字按规范化后的全文匹配，定位按 IoU ≥ 0.5 单独计数。正式复核列按两条错误的实际修正计分。此轮验证重绘所需的模型调用，未执行最终制图和游戏写回。
- 另测 8 条人为置错和 8 条正确对照。第一组的正式复核触发规则只送审 8 条错误中的 1 条。对同一组做强制送审的接口测试后，再设计了一组能触发正式复核的数字和符号错误，连同 8 条正确对照提交正式软件。结果下方单列。R18 运行采用现有 R18 提示词和同一批日语语义样本，未另作内容拒答率评估。
- 速度使用固定输出长度的 6 次 256 token 生成，表中为解码中位数。正式软件列计入整个八阶段的墙钟时间。下载结束后为 llama.cpp 的关键新旧配对补跑了独立的速度对照。

## 八阶段完整结果

| 候选 | 解码 tok/s | 正式用时 | 正式复核 /2 | 视觉集识字 /36 | 正式识字 /12 | 正式定位 /12 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| ISTA · b12977 | 73.69 | 117.23 秒 | 0 | 36 | 10 | 12 |
| **ISTA · b13077** | 76.31 | 101.09 秒 | 2 | 36 | 12 | 12 |
| SC117 基线权重 · b12977 | 99.57 | 63.17 秒 | 2 | 36 | 12 | 8 |
| **SC117 基线权重 · b13077** | 103.32 | 63.72 秒 | 2 | 36 | 11 | 12 |
| SC117 新 MTP · b12977 | 99.01 | 59.92 秒 | 1 | 36 | 12 | 10 |
| SC117 新 MTP · b13077 | 98.36 | 59.58 秒 | 2 | 36 | 12 | 11 |
| ggml-org 外置 MTP Q4_0 | 84.69 | 68.19 秒 | 2 | 36 | 12 | 11 |
| ggml-org 外置 MTP Q8_0 | 72.73 | 72.67 秒 | 2 | 36 | 12 | 10 |
| Unsloth UD Q4 · 新 graft · b12977 | 37.63 | 143.19 秒 | 0 | 36 | 12 | 12 |
| Unsloth UD Q4 · 新 graft · b13077 | 36.09 | 142.13 秒 | 0 | 36 | 12 | 12 |
| OpenUncensored Q4 · 64K 基线 | 36.66 | 143.77 秒 | 2 | 36 | 12 | 12 |
| AtomicChat AD Q4_K_M | 33.82 | 144.30 秒 | 0 | 36 | 12 | 12 |
| RP v2 · 外置草稿 | 61.57 | 123.13 秒 | 2 | 36 | 11 | 10 |
| RP v2.4 · 无外置草稿 | 50.00 | 105.33 秒 | 2 | 36 | 12 | 12 |
| RP v2.4 · 外置草稿 | 63.67 | 103.05 秒 | 2 | 36 | 11 | 12 |
| Strata Compact · 无 MTP | 70.90 | 32.08 秒 | 0 | 图片请求失败 | — | — |
| Strata Compact · MTP | 56.55 | 34.23 秒 | 0 | 图片请求失败 | — | — |
| Strata Compact · 同包 MTP 和投影器 | 57.10 | 32.74 秒 | 0 | 图片请求失败 | — | — |
| Strata · ISTA GGUF 和视觉投影器 | 95.15 | 99.83 秒 | 0 | 36 | 12 | 12 |
| PolyStrata · 发布版 | 109.45 | 89.66 秒 | 0 | 36 | 12 | 12 |
| PolyStrata · 最新源码 | 123.80 | 88.42 秒 | 0 | 36 | 12 | 12 |

Strata Compact 的正式用时包含提前失败的视觉请求。Strata 的通用 GGUF 路径和 PolyStrata 的图片输入可用，但都返回 HTTP 400，拒绝正式语义复核使用的数组根 JSON Schema。其 0/2 源于接口契约。所有成功返回内容的引擎在本轮空白图上均无文字误检。

### 高风险复核和速度复测

| 候选 | 送审错误数 | 实际纠正 | 正确对照保持 | 下载结束后解码中位数 |
| --- | ---: | ---: | ---: | ---: |
| ISTA · b12977 | 8 | 6/8 | 8/8 | 79.74 tok/s |
| ISTA · b13077 | 8 | 7/8 | 8/8 | 78.41 tok/s |
| SC117 基线权重 · b12977 | 8 | 2/8 | 8/8 | 97.83 tok/s |
| SC117 基线权重 · b13077 | 8 | 4/8 | 8/8 | 105.82 tok/s |
| SC117 新 MTP · b13077 | 8 | 3/8 | 8/8 | 97.71 tok/s |

- ISTA b13077 正确处理「亚纪递出 12 号钥匙、优衣打开 8 号门」。旧运行时改对数值后仍交换了人名。新运行时的纯生成速度下降约 1.7%，正式八阶段用时缩短约 14%，长场景保留了禁止天亮前翻山口和让对方等待两处含义。
- SC117 的旧权重在新版引擎上同时得到更好的实际纠错、正式定位和解码速度。新 MTP 在正式子集多识对一行字，但高风险纠错、定位和独立速度都较低。R18 配置保留旧权重。
- ggml-org Q4_0 的新外置草稿速度较快，但把「让他等」译成「让他继续往前走」。Q8_0 保留了等待含义，正式定位少两条。RP v2.4 加草稿后解码由 50.00 升至 63.67 tok/s，八阶段只缩短 2.28 秒，两种模式都把「让他等」错译成「没等他，继续往前走」。
- 送审触发与模型纠错是独立问题。首组只触发 1/8，第二组 8/8 触发后仍有漏改。上述五组都未修正同一条 RPG Maker 变量编号错译，不能用模型更换证明此类问题已解决。

## 上游更新核对

| 项目 | 本轮核对 |
| --- | --- |
| [Qwen 官方](https://huggingface.co/Qwen/Qwen4-35B-A3B/commit/e45bb9529f2e6c3f4c2c91984926a3e1619f296d)、[ISTA](https://huggingface.co/ISTA-DASLab/Qwen4-35B-A3B-GSQ-RCO-GGUF#speculative-decoding) | 12 月 7 日 MTP 更新已在 ISTA 基线。之后检查到的提交为文档更新。 |
| [Unsloth](https://huggingface.co/unsloth/Qwen4-35B-A3B-GGUF/commit/252c8a4e6592fd0e6e9a603f0230eb55eddcbe5c) | 下载并用新版脚本修补隔离副本。首分片哈希与上次已更新产物完全一致，两套 llama.cpp 分别重测。 |
| [ggml-org](https://huggingface.co/ggml-org/Qwen4-35B-A3B-GGUF/commit/a13293c9b6e09d4a3d767b3f5cad8e0b8491eb11)、[SC117](https://huggingface.co/SC117/Qwen4-35B-A3B-abliterated-GSQ-RCO-GGUF/commit/4c39dde13d1b3a25f31e68e5464f377631d808e3) | 验证了外置 Q4_0 和 Q8_0 两种 MTP，另对 SC117 隔离副本的 MTP 补丁做了哈希与质量对照。 |
| [RP v2.4](https://huggingface.co/master-is-six/Qwen4-35B-A3B-RP-Uncensored-GGUF)、[AtomicChat](https://huggingface.co/AtomicChat/Qwen4-35B-A3B-Uncensored-GGUF)、[OpenUncensored](https://huggingface.co/OpenUncensored/Qwen4-35B-A3B-Uncensored-GGUF) | RP 和 AtomicChat 的新权重及配套视觉投影器下载后验完。OpenUncensored 的模型文件未变，作为 64K 基线复测。 |
| [llama.cpp](https://github.com/ggml-org/llama.cpp/releases/tag/b13077)、[Strata](https://github.com/Niko1221/Strata/releases/tag/v0.2.29)、[PolyStrata](https://github.com/simplexai-labs/PolyStrata/commit/4f87d80317f5303053dc388976226f229712077d) | 验证 llama.cpp 新版、Strata 发布包、PolyStrata 发布包和源码构建。PolyStrata 源码使用隔离的 CUDA 12.9 工具链。 |
| [FlashHead](https://github.com/embedl/flash-head)、Flash-Next、DFlash2 | FlashHead 没找到适用于本机的 Windows 运行包。另两项未找到本轮可运行的新权重或可直接替换的构建。 |

## 对话插件核对

- [dsh-context](https://github.com/bowenliang123/dsh-context) 0.91.1 和 [DSH-better-sidebar](https://github.com/omdsh-dev/DSH-better-sidebar) 0.34.0-alpha.4 在隔离 DSH 中安装并检查了实际界面入口。dsh-context 完整套件 3,185 项通过、150 项跳过。补齐构建产物和临时目录后，受影响的两个测试文件共 47 项通过。Better Sidebar 主运行 4,148 项通过、31 项跳过。单独恢复浏览器 API 后，原先无法收集的文件另有 23 项通过。
- [billion-context](https://github.com/ranxianglei/billion-context) 下载了更新的源码，42 个相关测试全部通过。已发布 npm 版本仍是 0.1.219。[guizang-design](https://github.com/op7418/dsh-guizang-design)、[dsh-pet](https://github.com/PC2005-cloud/dsh-pet/tree/main/dsh-pet) 和 [dsh-ops](https://github.com/T-Auto/dsh-ops) 未发现需要部署的新发布版本。

原始结果保存在工作区 `tmp/update-audit-20261209`。其中 `assets.json` 记录下载来源、提交和校验值，`results/*.jsonl` 指向各次正式软件报告，`review-holdout-index.jsonl` 指向定向复核报告，`quiet-runtime-pairs.jsonl` 记录下载结束后的速度对照。
