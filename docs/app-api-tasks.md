# 对话、语音和文本工程 API

使用已启动的 LLMChat 桌面端，在仓库根目录运行 `scripts/app-api.ps1`。脚本连接本机命名管道，桌面端自动切换到对应模块。三组接口都支持 `actions`、`describe` 和 `status`。从回复的 `data` 读取结果。示例中尖括号里的标识符需换成上一步返回的值。

同一请求因超时需要重试时，重复使用 `-RequestId` 和完全相同的参数。收到 `accepted: true` 后查询状态，避免重复启动。工程和语音任务可能按已有设置调用在线模型或下载缺少的本地模型。

## 对话 chat

```powershell
.\scripts\app-api.ps1 -Module chat -Action status
.\scripts\app-api.ps1 -Module chat -Action create
.\scripts\app-api.ps1 -Module chat -Action list -ArgumentsJson '{"offset":0,"limit":20}'
.\scripts\app-api.ps1 -Module chat -Action rename -ArgumentsJson '{"sessionId":"<sessionId>","title":"文稿讨论"}'
.\scripts\app-api.ps1 -Module chat -Action select-model -ArgumentsJson '{"sessionId":"<sessionId>","model":"<model>"}'
.\scripts\app-api.ps1 -Module chat -Action send -ArgumentsJson '{"sessionId":"<sessionId>","text":"请帮我列出三个小标题。"}'
.\scripts\app-api.ps1 -Module chat -Action status -ArgumentsJson '{"sessionId":"<sessionId>"}'
.\scripts\app-api.ps1 -Module chat -Action result -ArgumentsJson '{"sessionId":"<sessionId>","limit":12}'
```

- 首次进入会启动内嵌 DSH。收到 `MODULE_NOT_READY` 时，等工作区就绪再用新的请求编号查询。无参数的 `status` 列出本地模型 ID。传入 `sessionId` 后，查看运行状态 `running`、排队数 `queued` 和待用户处理的 `pendingInput`。
- `list` 每页默认 50 条，最多 200 条，包含会话工作目录 `cwd`。`create` 返回 `sessionId`。`send` 支持正文和本机附件，按顺序排队，返回 `messageId`。调用方可在第一次发送时指定唯一的 `messageId`，重试同一条消息时保持不变。
- `cancel` 接收 `sessionId`，请求取消正在生成的回复。DSH 的工具调用仍遵循原有审批设置。
- `result` 返回已写入会话的用户和助手正文，按时间正序排列。消息预算默认 24，最大 100。系统注入内容、工具记录及推理过程不输出。若 `hasMore` 为真，带上返回的 `throughSeq` 和 `beforeSeq` 获取更早的记录。只含被过滤事件的页面可能返回空数组。

### 工作区、附件和会话管理

```powershell
.\scripts\app-api.ps1 -Module chat -Action workspace -ArgumentsJson '{"path":"D:/projects/notes"}'
.\scripts\app-api.ps1 -Module chat -Action create -ArgumentsJson '{"workspaceId":"<workspaceId>"}'
.\scripts\app-api.ps1 -Module chat -Action send -ArgumentsJson '{"sessionId":"<sessionId>","text":"对比截图和说明","attachments":["D:/notes/screen.png","D:/notes/readme.txt"]}'
.\scripts\app-api.ps1 -Module chat -Action fork -ArgumentsJson '{"sessionId":"<sessionId>"}'
.\scripts\app-api.ps1 -Module chat -Action archive -ArgumentsJson '{"sessionId":"<sessionId>"}'
```

- `workspace` 为已有目录登记或读取 DSH 工作区，返回 `created`、`workspaceId`、`sessionIds` 等。将该 ID 传给 `create` 可指定新会话工作区。现有会话的工作目录不变。
- 每个附件最多 50 MiB。PNG、JPEG、WebP 和 GIF 作为图片上传，请选择视觉模型。其他普通文件按附件上传，具体识别能力由 DSH 和当前模型决定。允许仅发附件。上传失败时不提交消息。`result` 返回附件摘要，不回传字节和上传凭据。
- `fork` 返回分叉产生的新会话 ID。可传 `atSeq` 指定包含该事件的截点，默认到最近完成的轮次。`pin`、`unpin`、`archive`、`unarchive` 均使用 `sessionId`。归档遇到活动任务会被拒绝。当前 DSH 不提供永久删除会话的 RPC。

### 待确认输入

默认阻塞式提问和审批通过 DSH 原来的交互连接处理。`status` 返回 `requiresWorkbench` 和 `pendingInput`，其中 `question` 表示提问，`approval` 表示审批。API 不接管原连接，也不批准工具或计划。

使用计时提问的会话可通过 `questions` 查询问题。只有 DSH 允许继续回答的普通提问才会标记为 `answerable: true`。取得用户的明确回答后，按 `callId` 提交全部问题的答案。选项传原标签，自定义回答传空 `selected` 和非空 `custom`。若返回 `accepted: false`，请重新查询状态。

```powershell
.\scripts\app-api.ps1 -Module chat -Action questions -ArgumentsJson '{"sessionId":"<sessionId>"}'
.\scripts\app-api.ps1 -Module chat -Action answer -ArgumentsJson '{"sessionId":"<sessionId>","callId":"<callId>","answers":[{"id":"<questionId>","selected":["蓝色"]}]}'
```

## 语音转文字 speech

```powershell
.\scripts\app-api.ps1 -Module speech -Action import -ArgumentsJson '{"paths":["D:/audio/interview.wav"]}'
.\scripts\app-api.ps1 -Module speech -Action ranges -ArgumentsJson '{"id":"<id>","ranges":[{"start":10,"end":35}]}'
.\scripts\app-api.ps1 -Module speech -Action start -ArgumentsJson '{"id":"<id>"}'
.\scripts\app-api.ps1 -Module speech -Action status -ArgumentsJson '{"id":"<id>"}'
.\scripts\app-api.ps1 -Module speech -Action result -ArgumentsJson '{"id":"<id>","page":0}'
```

- `import` 接收本机绝对路径 `path` 或数组 `paths`。检查 `ids` 和 `error`，同批文件允许部分成功。无参数的 `status` 返回全部任务。
- 首次启动前可选用 `ranges`，每段以秒计，按时间排序且不能重叠。传 `ranges: null` 恢复整段。等待 `toolsReady` 为真后启动。首次运行采用语音页当前的模型、语言、输出格式和设置中的目录。
- `pause` 和 `resume` 都接收 `id`。等任务由 `pausing` 进入 `paused` 后再恢复，已开始的任务沿用保存的设置。失败任务也可用 `resume` 重试。
- `status.items` 包含源文件、进度 `offset`、条数 `cueCount`、任务输出目录 `folder`、文件名主干 `outputStem` 和格式 `formats`。`result` 可读取已写入的片段，`page` 从 0 开始，每页 100 条，可传 `query` 搜索。

## 文本翻译工程 text

```powershell
.\scripts\app-api.ps1 -Module text -Action import -ArgumentsJson '{"path":"D:/books/source.md","sourceLang":"en","targetLang":"zh-CN"}'
.\scripts\app-api.ps1 -Module text -Action start
.\scripts\app-api.ps1 -Module text -Action status
.\scripts\app-api.ps1 -Module text -Action result -ArgumentsJson '{"offset":0,"limit":50}'
.\scripts\app-api.ps1 -Module text -Action export
```

- `import` 新建工程，支持与界面相同的 TXT、JSON、Markdown、EPUB 和字幕格式。省略语言时使用已有文本设置。`list` 列举已保存工程。`open` 提供 `folder` 或工程文件绝对路径 `path`。当前工程有未保存修改时先执行 `save`。
- `start`、`resume` 处理待翻译和失败条目。`review` 审校有译文的条目。这三项均可传 `ids` 数组限定范围。`pause` 请求暂停并保存当前进度。待 `busy` 与 `stopping` 均为假后，核对 `error`、`statusLine` 和 `project.stats`。
- `result` 返回当前工程条目及错误和警告，`offset` 从 0 开始，`limit` 默认 100，最多 500。API 启动的任务完成后自动保存工程，不弹出导出对话框。`export` 在文本模块已配置的输出目录生成独立译文文件，使用唯一后缀避免覆盖，返回 `path`。
