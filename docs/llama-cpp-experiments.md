# llama.cpp 槽位与隔离实验

设置中的托管服务默认使用 1 槽。切换到 2 槽并重启后，填写的每槽上下文会分别分配给两个槽。填 0 时由运行时从模型决定。服务徽标区分启动配置与 worker 自报的实际槽位、每槽上下文。模型进入休眠后也可查看最后配置的槽位与上下文。

## 复跑入口

在仓库根目录执行，使用本机 llama-server 与已有 GGUF。先加 `-DryRun` 查看实际参数。脚本根据本机 `--help` 检查实验选项，监听独立的回环端口，模型与软件设置沿用原目录。每次只运行一组，前台按 Ctrl+C 结束。

```powershell
$model = 'E:\模型\text.gguf'
.\scripts\start-llama-experiment.ps1 -ModelPath $model -Port 17824 -Slots 2 -ContextPerSlot 4096 -DryRun
.\scripts\start-llama-experiment.ps1 -ModelPath $model -Port 17824 -Slots 2 -ContextPerSlot 4096 -KvCache f16
.\scripts\start-llama-experiment.ps1 -ModelPath $model -Port 17824 -Slots 2 -ContextPerSlot 4096 -KvCache q8_0
```

- **KV 缓存**固定权重、槽数、每槽上下文和 Flash Attention。比较 `f16` 和 `q8_0` 的峰值显存、实际设备分配、延迟与译文。
- **推测解码**用相同权重、缓存和样本分别传 `-Speculation none` 与 `-Speculation ngram-simple`。记录长输出上的接受率、有效 token 及整轮耗时。
- **视觉预算**加 `-ProjectorPath <mmproj.gguf>`。由模型决定预算的对照组省略 token 参数，实验组可传 `-ImageMinTokens 128 -ImageMaxTokens 512`。设置只作用于支持动态分辨率的模型。小字、竖排、密集区域与无文字图分别计分。

在 `http://127.0.0.1:17824/props` 查看 `total_slots` 和 `default_generation_settings.n_ctx`。可用 `-CpuOnly` 检查加载、接口和配置。实际显存与速度使用 GPU 单独测量。

如需走软件的正式翻译路径，在隔离工程为 `llmchat-experiment` 登记地址 `http://127.0.0.1:17824/v1/chat/completions`。正文通过本机测试队列导入同一组样本。保持模型、提示、采样选项一致，分别记录冷启动、权重驻留但文本不同、完全重复三种情况。判断并行时，以两槽的执行区间重叠为依据。 [本机测试队列 API](benchmark-queue-api.md)
