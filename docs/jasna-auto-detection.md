# Jasna 无标注窗口检测实验

这是独立检测工具，不加载SD1.5，不重绘，也不改已有补检或便携版默认配置。输入仅为原图和模型预测，没有标注框参数。

自动候选复用现有像素网格扫描，扩边96、最小256；超过512的范围拆成512窗口。同时用512窗口、重叠128覆盖整图，检查网格提名遗漏的原尺寸小目标。窗口保留原像素，裁块上限512，重复窗口只检测一次，等同整图的窗口复用整图输出。所有候选仍由本地官方v6、阈值0.25确认。

相邻框问题另作消融：记录RF-DETR实际正分割logit的连通区域，裁到模型自己的预测框内，忽略少于4个低分辨率像素或不足总面积5%的小岛；至少两块时才用连通框替换该预测框。整图中同一父框的副本按IoU去重，其他整图预测保留。单块和空块不强行分裂；连通框只是定位诊断，不称为分割像素召回率，也不默认用于修复。

```powershell
& 'D:/anaconda3/envs/llmchat-schemes-py313/python.exe' -X utf8 -B scripts/jasna-auto-detect.py C:/safe/image.png --output tmp/new-detection.json
& 'D:/anaconda3/envs/llmchat-schemes-py313/python.exe' -X utf8 -B scripts/jasna-auto-detect-eval.py --output tmp/new-safe-auto-eval
```

评估使用已确认非露骨的32张夹具，含24张正样本、48框及8张无码对照。复用此前相同输入的官方v6整图预测；新增推理只用于新的自动窗口和连通定位消融。`predictions.json`先保存无GT预测，全部推理结束后才附加真值评分。严格IoU≥0.3一对一匹配、框覆盖、完全无相交框、重叠但未匹配、输出跨越相邻GT及无码误报分别记录。

不能把已知框裁块或重建马赛克覆盖率当自动检出率。CPU FP32与正式TensorRT FP16可能不同；这一轮不降低阈值、不更换模型、不扩大裁块，不修改清晰度参数。只有独立指标显示收益，才考虑产品入口集成。

官方RF-DETR后处理依据：[官方实现](https://github.com/Kruk2/jasna/blob/main/jasna/mosaic/rfdetr.py)。保留其Top16、sigmoid置信度和正logit分割口径。
