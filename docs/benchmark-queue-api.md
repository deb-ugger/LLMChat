# Windows 桌面测试队列

在**包含此接口的桌面版本**打开游戏工程，然后从仓库根目录运行 PowerShell 客户端。默认连接本仓库的 dist-portable。使用其他安装目录时传入包含 llmchat.exe 的目录。查询不会启动应用。

~~~powershell
$cli = '.\scripts\test-queue.ps1'
$installation = 'E:\LLMChat'
$status = & $cli status -ApplicationDirectory $installation | ConvertFrom-Json
$scope = $status.data.project.scope
& $cli validate -ApplicationDirectory $installation -Scope $scope -Plan .\plan.json
$importId = [guid]::NewGuid()
$receipt = & $cli import -ApplicationDirectory $installation -Scope $scope -Plan .\plan.json -RequestId $importId | ConvertFrom-Json
$task = $receipt.data.taskIds[0]
& $cli start-all -ApplicationDirectory $installation -Scope $scope
& $cli status -ApplicationDirectory $installation
& $cli pause-all -ApplicationDirectory $installation
& $cli results -ApplicationDirectory $installation -TaskId $task
~~~

正文样例使用本机 Ollama 中实际存在的模型名。省略 samples 时使用工程内勾选文本。固定样本自动使用日语到简体中文。非 Ollama 模型须已在工程配置且端点为回环地址。

~~~json
{"kind":"llmchat-text-test-plan","version":1,"samples":["保存しますか？"],"tasks":[{"name":"本地日译中","model":"qwen3.5:4b","lanes":1,"rounds":1,"ollama":true}]}
~~~

固定初译复核使用 `reviewSamples`，每条提供 `source` 和 `translation`。导入前检查 `capabilities.textPlan.reviewSamples` 与 `localApiUrl` 能力是否可用。它与 `samples` 互斥，原文及初译各最多 16000 字符。模型直接接收这些初译，沿用正式风险筛选、串行批次、候选择优与失败处理。无风险条目会跳过请求，归档仍保留初译。每条可提供最多 8 条 `context`，其中 `translation` 可省略；每项原文或译文最多 1600 字符，实际提示沿用每条共 1600 字符的上下文预算。

~~~json
{"kind":"llmchat-text-test-plan","version":1,"reviewSamples":[{"source":"この道は利用できない。","translation":"这条路可以通行。","context":[{"source":"前文：旅人正打算进入森林。"}]}],"tasks":[{"name":"固定初译复核","model":"qwen3.5:latest","lanes":1,"rounds":1,"localApiUrl":"http://127.0.0.1:19101/v1"}]}
~~~

初译复核仅接受已配置的本机模型 ID，使用 `task.model` 复核，`lanes` 固定为 1。服务端槽位由启动服务的调用方配置。计划使用日语到简体中文并限制在当前本机工程的测试队列。暂停后重跑会从相同初译重新执行该轮，逐条归档保留 `initialTranslation`、显式上下文与所有复核尝试，尚未请求的风险条目标为 `pending`。

正文和初译复核任务均可提供 `localApiUrl`。只接受 HTTP `127.0.0.1` 或 `localhost`，根路径、`/v1`、`/v1/chat/completions` 会统一为 `http://127.0.0.1:端口/v1/chat/completions`。地址不能含凭证、查询参数或片段，模型 ID 须已配置。覆盖保存在任务快照，凭证为空，两端统一走 OpenAI 兼容请求，服务由调用方预先启动。该路径跳过 Ollama 原生服务查看及自动启动。省略该字段时使用原有模型配置和请求方式。

| 操作 | 结果 |
|---|---|
| capabilities | 协议版本、输入上限、计划类型、可用操作 |
| status | 当前工程 scope、队列状态、各任务 ID、保存状态、进度和可恢复状态 |
| validate | 校验计划、工程、模型和样本绑定，返回任务数。实际样本准备在入队时进行 |
| import | 保存待开始任务，按配置单顺序返回 taskIds。相同请求 ID 和内容复用回执，冲突返回 REQUEST_ID_CONFLICT |
| start-all | 按现有顺序启动等待项、待开始项、恢复可执行的暂停测试。单项立即开始仍享有优先权 |
| pause-all | 先停止调度，随后中止当前测试并按现有安全点保存。查询 status 直到 stopping/pausing 结束，检查任务的 status 和 saved |
| start | 用 TaskId 开始待开始任务或恢复暂停任务。沿用界面单项立即开始的优先顺序 |
| stop | 用 TaskId 中止正在运行的测试并暂停队列调度。继续查询 status 确认保存 |
| remove | 用 TaskId 移出未运行的测试任务。已归档结果仍可用 results 读取 |
| results | 以任务 ID 取归档运行 ID、状态、计数、耗时、模型和用量。运行保存逐条正文或逐图数据时，加入 runId、offset、limit 分页读取，每页最多 100 项 |

归档使用原应用已保存的数据。旧版正文运行若只保存了汇总，按任务读取仍返回运行统计，带 runId 读取详情会返回 RESULT_NOT_ARCHIVED。暂停、完成或失败的正式工作均由正式工作流管理。运行中的正式工作优先，等待期间返回 waiting-formal。

**其他测试类型**

- 文本筛选使用文本 v1 加顶层 step 为 screen，并指定工程本地模型。
- 图片测试选用下例格式。step 支持 filter、refine、recognize、imageTranslate、review、render，实际可用步骤取决于当前图片工程。source 为 project 使用工程样本，为 dataset 时提供已登记的数据集 workId 或其完整 manifest 路径。语言、OCR 策略、提示词等由图片工作台提供。复核和图片翻译需要明确配置本地模型。
- 去码筛选与复筛沿用现有 v1–v4 配置单及其校验规则。dataset 必须引用应用已登记的数据集。CLI 不接受自定义模型文件路径。去码重绘使用 kind 为 llmchat-mosaic-redraw-test-plan、version 为 1 的计划，采用工程保存的重绘配置，可提供已登记的 dataset。
- Jasna 沿用 llmchat-jasna-presets v1。在界面导入只载入配置；IPC import 会根据显式选择创建待开始任务。传 -Selection keep 使用工程**已保存**的 Jasna 图片选择和轮次；传 -Selection replace 使用文件的 sampleSelection 和已登记数据集生成该任务的图片快照。两者都不写回界面草稿。未指定选择、没有图片或配置含不支持的路径/命令类选项会报错。

~~~json
{"kind":"llmchat-image-test-plan","version":1,"tasks":[{"name":"工程OCR","step":"recognize","source":"project","model":"","rounds":1,"lanes":1}]}
~~~

大模型识字任务可指定 `imageOcrBudget`，`original` 为原始预算，`adaptive` 为自适应。省略时在导入时读取图片工作台的当前选项，并保存到任务快照。旧队列没有此字段时沿用原始预算。逐轮归档返回实际使用的预算，便于对照。

**协议与错误**

客户端也支持完整 JSON 字符串，包含正式工作流操作时由独立的正式处理器接管。

~~~powershell
$request = @{version=1; requestId=[guid]::NewGuid().ToString(); operation='results'; taskId=$task; runId=$run; offset=0; limit=10}
& $cli -ApplicationDirectory $installation -RequestJson ($request | ConvertTo-Json -Compress)
~~~

响应含 version、ok 和 data 或 error.code/error.message。客户端错误退出码为 2。APP_NOT_RUNNING 表示指定目录的应用未运行，ENDPOINT_UNAVAILABLE 表示启动中、旧版本或管道未连通，APP_STARTING 表示主窗口尚未就绪。NO_PROJECT、PROJECT_CHANGED、PROJECT_REQUIRED、MODEL_UNAVAILABLE、LOCAL_MODEL_REQUIRED、UNSUPPORTED_PLAN_VERSION、INVALID_PLAN、UNKNOWN_DATASET、QUEUE_PAUSING、RESULT_NOT_ARCHIVED 分别用于工程、模型、计划、队列和归档错误。读取超时后保留原请求 ID。NOT_SAVED 或 IMPORT_INCOMPLETE 时请核对队列和回执，勿换新 ID 盲目重复导入。

### 逐条正文

先在任务汇总的 `runs` 里找 `textDetails: true` 的 `runId`，再用上面的分页请求读取 `kind: "text"`。没有 `nextOffset` 时已读到最后一页。响应受传输大小限制，单条超过限制时会返回错误，可用下一条的 offset 继续读。

- `items[].id` 可跨轮次和配置匹配。固定样本按原文及同文第几次出现计算，工程样本还采用文件、资源定位及原文。同一条的场景变体各有自己的 ID，并附实际场景位置。
- 每条记录含 `source`、`status`、已有的 `finalTranslation` 与失败原因。场景变体保留各自的结果、未解决问题与按调用顺序记录的 `attempts`，含发送的文本、返回的候选、复核判定、重试原因和请求错误。候选择优还保留按 A/B 排列的候选与被选标签。暂停前尚未处理的样本可显示为 `pending`。已生成译文但校验未通过时仍可读取译文。
- `bodyMs` 是翻译组从开始处理到校验或排版结束的实耗。共享同一组的条目用 `sharedBodyWith` 引用请求所在变体，`reused` 表示采用了复用译文。模型或引擎调用的实耗记在 `requestMs`，批量复核用 `batchId` 与 `batchSize` 识别共享调用。共享耗时只算一次。分组前的术语准备、底层网络重试和服务端独立推理耗时没有逐条计时。

管道以当前 Windows 用户 SID 和安装目录区分实例，拒绝远程连接，ACL 仅授予该用户。客户端校验管道服务进程的 llmchat.exe 位置。传输格式为 4 字节小端长度 + UTF-8 JSON，收完响应发一个 ACK 字节，单帧上限 8 MiB。主窗口使用应用原有的工程选择、benchmarkRunner、断点和归档。导入回执单独按 requestId 保存，并在入队前分配稳定的归档 UUID。控制请求的重放缓存限当前主窗口会话。
