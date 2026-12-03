# 本机 HunyuanOCR-1.5 识字与定位

在图片「识字与定位」现有的视觉模型控件中选择已登记的 HunyuanOCR-1.5。服务使用本机 llama.cpp，模型别名采用 `hunyuanocr-1.5-q8` 或带同一版本名称的 llama.cpp 别名，配置记录须含 `runtime: "llama.cpp"`。API 地址为 `http://127.0.0.1:端口/v1/chat/completions`，也支持 localhost。模型文件和服务由本机模型管理流程准备。

软件目录中的 `llama-review/models/HunyuanOCR-1.5-Q8/` 可以放置 `model.gguf` 和 `mmproj.gguf`。托管 llama.cpp 的「更新模型列表」会将该模型与现有目录的模型一起登记；模型仍只在「识字与定位」可选，结果保留为待核对。

适配只对上述本机模型的识字步骤生效。请求沿用图片 API、任务取消和计时，携带 `imageOcrProtocol: "hunyuan-1.5"`。后端验证本机 llama.cpp、模型名称与识字场景，选择只包含 box 和 text 的数组 schema。前端使用官方 spotting_json 提示，校验每个框的四个数值、0–1000 范围与正宽高。沿用原始或自适应图片输入及透明底裁区，结果映射回原图。Hunyuan 路径保留模型返回的文字行与顺序。官方任务定义见 [tasks.py](https://github.com/Tencent-Hunyuan/HunyuanOCR/blob/main/inference/utils/tasks.py)。

主要实现位于 `frontend/src/gameHunyuanOcr.ts`、`frontend/src/gameImageModel.ts`、`frontend/src/gameModelRequest.ts` 和 `backend/src/http/ImageRoutes.cpp`。未评分状态由 `frontend/src/imageTextRules.ts`、`frontend/src/unityImages.ts` 及 `frontend/src/components/UnityImageWorkbench.tsx` 处理，Unity 存储类型位于 `tools/UnityOffline/ImageResources.cs`。

Hunyuan 输出没有模型评分。工程区域显式保存 `confidence: null`，界面显示「未评分」。阈值设为 0 仍须人工核对，图片进入「待人工确认」，原文和框均保留。短文字、纯数字、竖排以及含风险词的结果都受相同确认约束。用户核对后可勾选单个区域参加翻译，其余未勾选区域继续保留。语义复核仍把未知置信度作为复核条件。

Unity 辅助程序用可空数值保存此状态，旧工程缺少 confidence 的反序列化默认值继续为 0。逐图归档沿用缺失置信度语义，省略该数值，并保存未评分的复核原因。原有数值评分、零分和旧归档无需迁移。通用模型继续使用原来的必填置信度协议。

## 依据与回归

已有独立桌面队列的六张合成图中，Hunyuan 的原始回复含 14 个文字框，两张无字图均返回空数组。Qwen3-VL 4B 对同批样本命中 7/14。历史桥接填写的 100 只用于旧客户端实验。生产解析会将此模型的结果标为未知。

正式便携版已用自身的 Hunyuan 协议在隔离合成工程完成真实队列验收。13 张图均归档，20 个标注区中 17 个同时达到文本匹配和框 IoU ≥ 0.5。4 张无字图有 1 张误识为纯符号，已标为不自动翻译。21 个预测区均保留未评分状态。结果见工作区的 `tmp/optimization-20261203/hunyuanocr/native-formal-all/results.json`。完整对照与测试边界见[本地游戏翻译和图片流程验收](performance-20261203.md)。

早期桥接实验的原始回复可在 `tmp/optimization-20261203/hunyuanocr/desktop-verified/results.json` 回放，旧版同六图的 Qwen 对照在 `tmp/optimization-20261203/hunyuanocr/qwen-baseline/results.json`。

轻量离线验证可从仓库根目录运行以下命令，模型请求由内存桩返回，回放读取已保存的原始 JSON。

```powershell
$env:HUNYUAN_OCR_CAPTURE='tmp/optimization-20261203/hunyuanocr/desktop-verified/results.json'
node frontend/scripts/hunyuan-ocr-check.mjs
cd frontend
node node_modules/typescript/bin/tsc -b --noEmit
```

回归覆盖本机模型识别、错误框与普通模型缺评分的拒绝、裁区映射、阈值零时保留待确认状态、人工勾选、工程 JSON 重读、逐图归档和后端 schema。
