# 游戏正文与配置单 API

先在本机 LLMChat 打开 RPG、WOLF 或 Unity 离线工程。通过 `scripts/app-api.ps1` 调用，参数使用 `-ArgumentsJson` 或指定 UTF-8 文件的 `-ArgumentsFile`。两个模块都支持 `describe`。配置单接口不需要打开配置窗口。

## 选择工程

游戏工程的标识由 `status` 返回。嵌入式工程使用 `embedded:` 前缀，Unity 离线工程使用 `unity:` 前缀。直接复制返回的 `scope`，保留路径的大小写和分隔符。仅有一个可用工程时可以省略；批量修改建议始终显式传入，防止工程切换后操作其他内容。

```powershell
.\scripts\app-api.ps1 -Module presets -Action status
.\scripts\app-api.ps1 -Module game-text -Action status
.\scripts\app-api.ps1 -Module game-text -Action list -ArgumentsJson '{"offset":0,"limit":25,"filter":"failed"}'
```

`game-text.status` 返回 `projects`，包括工程标识、目标语言、条目数、是否就绪、是否忙碌、有无未保存修改和导入预览状态。扫描完成且 `ready` 为真后可读取条目。正在运行、保存或处理导入预览时，部分写入操作不可用。

## 正文条目

| 操作 | 参数和效果 |
| --- | --- |
| `list` | `offset` 从 0 开始，`limit` 默认 50，可选 1 至 200。按 `nextOffset` 翻页。可传 `query` 匹配原文和译文，`filter` 可选 `all`、`selected`、`failed`、`pending`。待译包括空译文及其他目标语言的译文。 |
| `select` | `ids` 为条目 ID 字符串数组，`selected` 为布尔值。存在无效 ID 时整批拒绝。 |
| `edit` | `id`、`translation` 必填。校验合格后修改当前目标语言译文。 |
| `scenes` | RPG/WOLF 按 `id` 查询各事件位置、译文、复核状态与场景标识 `key`。 |
| `confirm` | RPG/WOLF 按 `id` 标记人工确认。可以传入修订后的 `translation`，省略时确认现有译文。 |
| `save` | 保存当前文本工程的修改。Unity 仅提交文本改动。 |
| `retry` | 按 `id` 重试失败条目，沿用工程翻译服务、模型及复核设置，可能产生用量。 |

可传 `target` 核对当前目标语言，单条操作还可传 `source` 核对原文。多场景原文的 `edit` 和 `confirm` 须将 `scenes` 返回的 `key` 作为 `sceneKey`。明确要用通用译文覆盖该条当前目标语言的场景差异时，可改用 `allScenes: true`。普通修改和确认后需调用 `save`。

```powershell
.\scripts\app-api.ps1 -Module game-text -Action select -ArgumentsJson '{"ids":["17","18"],"selected":true}'
.\scripts\app-api.ps1 -Module game-text -Action edit -ArgumentsJson '{"id":"17","source":"宿屋に戻る","target":"zh-CN","translation":"返回旅店"}'
.\scripts\app-api.ps1 -Module game-text -Action save
```

### 导入译文

先保存本次手工修改，再调用 `import`。传入本机 JSON 或 CSV 文件绝对路径 `path`，使用当前模块已有的译文文件格式。默认 `mode: "fill"` 填补缺译；`"replace"` 可覆盖已有译文，Unity 还可清空对应条目。

- RPG/WOLF 将结果放入工作区，返回修改量、错误、部分匹配及未使用条目数。检查后调用 `save`。
- Unity 创建预览。此时 `list` 和 `edit` 针对预览内容。调用 `cancel-import` 放弃，或调用 `apply-import` 校验并保存。实际修改会重置生成补丁进度。

## 测试配置单

`presets.status` 返回 `scopes`。`list` 列出工程的内置和自定义配置单。`read` 按 `id` 读取配置，省略时返回当前工程配置。详情中的 `value` 可用于保存。抽检比例为 `value.text.options.reviewSamplePercent`，可选 0、1、5、10、20、50、100。0 关闭额外抽检。

```powershell
.\scripts\app-api.ps1 -Module presets -Action list
.\scripts\app-api.ps1 -Module presets -Action read -ArgumentsJson '{"id":"builtin:japanese"}'
.\scripts\app-api.ps1 -Module presets -Action save -ArgumentsJson '{"name":"当前工程配置"}'
.\scripts\app-api.ps1 -Module presets -Action check-apply -ArgumentsJson '{"id":"builtin:japanese","parts":["text","images"]}'
.\scripts\app-api.ps1 -Module presets -Action apply -ArgumentsJson '{"id":"builtin:japanese","part":"text"}'
```

`save` 使用 `name` 新建自定义配置，指定已有自定义配置的 `id` 时更新。省略 `value` 则捕获当前工程设置；提供时须为完整配置。内置配置不可覆盖，配置单不可携带凭证。

`check-apply` 和 `apply` 需要配置单 `id`，范围可选 `part` 或 `parts`，取值为 `text`、`images`、`mosaic`。省略范围表示整份配置。`check-apply` 返回可应用部分与受阻原因。正式应用时还会检查所需模型和最新任务状态。存在受阻部分时默认不写入；明确传入 `allowPartial: true` 时仅应用可用部分。返回的 `applied`、`blocked` 和 `replacements` 分别列出实际应用范围、跳过原因和内置模型替换情况。
