# Jasna 检测优先评估

使用本机官方安装目录中的检测权重，不加载 SD 1.5 或其他重绘模型。
默认比较 `rfdetr-v6-large`、`rfdetr-v6`、`lada-yolo-v4`，统一置信度0.25。

## 输入与真值

当前使用用户提供的GPT、DeepSeek、Grok、Claude四张参考图。Codex在用户这次命名中指GPT。
角色不重新绘制：全身基准直接把JPEG解码成无损PNG，特写只作矩形裁切，不放大补画。所有干净基准均验证与原图/裁切像素一致。
完整数据集32张：四位角色各全身、特写两种视图，含8像素格、12像素格、12像素半强度格和无码对照。
默认读取 `subsets.json` 中的 `detection`：8张12像素打码图和8张无码对照，共16张、16个真实打码区域。
`--subset` 可以指定其他已定义子集，不再根据文件名前缀猜测样本。标注与二值蒙版一致，原图文件不修改。
此前特征对照的历史检测结果仍在 `tmp/codex-jasna-detection-20261130`；当前受管数据集已经替换。

## 两种检测条件

- `whole`：无辅助整图检测，可用于评估未知图片的整图检出能力。
- `regions512`：使用已知区域及其配对无码位置准备裁块，扩边96、最小512；相邻框分别处理。它是有已知框条件下的检测诊断，不等同于未知图片的端到端召回率。

所有预测框均保留，没有按真值位置裁掉误报。重叠裁块和模型联合结果仅用框间NMS去重。

## 指标

直接读取模型的框、置信度与分割输出，不使用重绘像素变化判断检出。

- 首要指标：非空分割输出的框与真值一对一匹配，IoU不低于0.3。
- 同时记录IoU0.5结果与不要求非空分割的框指标。
- 输出TP、FN、FP、召回率、精确率、无码对照误报图片数。
- 一次预测只能匹配一个真值框；使用最大匹配处理相邻小框。
- 另外报告区域框覆盖：真值区域至少50%被检测框覆盖，且预测框至少30%面积与真值并集重合。允许一个合并框覆盖相邻的多个真值区域，避免把合并表示当成完全未检出；这不是分割掩模的逐像素召回率。
- 联合结果是诊断性预测并集，置信度不跨模型平均。需同时查看召回改善和误报变化，不据此自动切换正式默认模型。

## 实现依据与限制

预处理和后处理参照官方 Jasna v0.12.4：

- [RF-DETR模型适配](https://github.com/Kruk2/jasna/blob/v0.12.4/jasna/mosaic/rfdetr.py)：双线性缩放、ImageNet归一化、sigmoid及前16个查询/类别分数。
- [YOLO模型适配](https://github.com/Kruk2/jasna/blob/v0.12.4/jasna/mosaic/yolo.py)：居中填边114、类别独立NMS，IoU阈值0.7，最多32框。

ONNX文件的名称、输入输出张量和YOLO类别来自本机模型元数据；RF-DETR保持官方适配器的类别槽处理方式，不猜测类别名称。
当前运行使用 ONNX Runtime CPU FP32，正式程序使用 TensorRT FP16；尤其在阈值附近，结果可能不同。CPU耗时不用于预测正式GPU速度。

## 运行

```powershell
& 'D:/anaconda3/envs/llmchat-schemes-py313/python.exe' -X utf8 -B scripts/jasna-detect-check.py
& 'D:/anaconda3/envs/llmchat-schemes-py313/python.exe' -X utf8 -B scripts/jasna-detect-eval.py
```

默认产物位于 `tmp/codex-jasna-reference-girls-20261130`，包含逐张预测、指标、状态和红色真值/绿色检测框预览。
已经存在 `report.json` 时拒绝覆盖；另指定 `--output` 可保存新一轮。没有模型或接口不匹配时直接报错，不自动下载或替换模型。

`docs/presets/jasna-reference-girls-detection-tests.json` 是官方程序的兼容对照单，仍会触发重绘。真正的检测指标以独立评估报告为准。
