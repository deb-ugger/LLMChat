# 比较两次正文测试

## 抽检未送审译文

从已启用并完成语义复核的正文测试取出全部 `results.items`，合并成一个 JSON 数组。下面的命令按文件和场景类型各抽取最多 3 条，输出到标准输出。使用 PowerShell 7.4 或更新版本时可直接重定向到新的 UTF-8 文件。

```powershell
python scripts/sample-text-archive.py archive.json --per-group 3 --seed 42 > audit.json
```

只抽取归档中已完成、没有复核请求的场景。每个场景独立计数，固定种子下调整输入顺序不会改变样本。未启用复核或中途停止的归档也可能没有复核记录，不能据此判断规则是否漏检。评阅人结合原文、译文和场景填写 `errorCategory`、`severity` 和 `notes`。各组抽样比例可能不同。估算总体漏检比例时，按各组候选数 `eligible` 加权计算组内错误占比。

## 比较两次运行

在同一测试集上运行两个配置。用队列的 `results` 接口获取各自的任务 ID 和运行 ID。带 `textDetails` 的运行支持逐条对照。评测在本地读取已经保存的译文。

在单独的 Python 环境安装 `sacrebleu>=2,<3`。参考集使用 UTF-8 JSON，每项填写人工参考译文。原文唯一时可用 `source`，重复原文或多场景对白用归档返回的稳定样本或场景 `id`。

```json
[{"source":"宿屋に戻る","reference":"返回旅店"},{"id":"归档中的场景ID","reference":"向导"}]
```

```powershell
python scripts/compare-text-archives.py --references references.json --runs $baseTask $baseRun $candidateTask $candidateRun --output comparison.json
```

`--app` 指向正在运行的便携版目录。离线复核可用 `--archives baseline.json candidate.json` 读取两份完整的正文样本数组。分页响应的 `items` 需合并为完整数组。两次运行均须包含参考集中指定的全部样本；分母取参考集条目数。

报告包含每条最终译文、归档状态、已交付数和语料级 chrF。失败、取消和待处理的样本按空译文计入评测。另列候选减基线的平均句级 chrF 差值，以及按样本配对重采样的 95% 区间。上下界衡量平均句级差值。报告保留评分器签名、随机种子和抽样次数，便于复核。比较正确性时还应检查数字、否定、术语和说话人；合理的同义改写可能得到较低的字符相似分。

需要人工比较时加 `--blind-review review.json` 并使用新文件名。参考集可提供 `speaker` 和 `context`。评阅人只打开盲评表，逐条填写 `choice`（A、B、相当或两者均不可用）、错误类别、严重度与说明。报告中的 `blindReviewSystemA` 按样本 ID 记录 A 对应的系统，供评阅完成后揭晓。失败项展示为空，多次执行会保留已有评阅文件。[WMT 的语境与错误标注方法](https://aclanthology.org/2021.tacl-1.87/)
