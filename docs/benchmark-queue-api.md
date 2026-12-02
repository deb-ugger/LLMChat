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
| results | 以任务 ID 取归档运行 ID、状态、计数、耗时、模型和用量。含逐图归档时，加 runId、offset、limit 取图片、区域、原因及译文，每页最多100张 |

归档使用原应用已保存的数据。正文测试的归档包含运行统计，逐图详情仅在相应运行写入它们时存在。暂停、完成或失败的正式工作均由正式工作流管理。运行中的正式工作优先，等待期间返回 waiting-formal。

**其他测试类型**

- 文本筛选使用文本 v1 加顶层 step 为 screen，并指定工程本地模型。
- 图片测试选用下例格式。step 支持 filter、refine、recognize、imageTranslate、review、render，实际可用步骤取决于当前图片工程。source 为 project 使用工程样本，为 dataset 时提供已登记的数据集 workId 或其完整 manifest 路径。语言、OCR 策略、提示词等由图片工作台提供。复核和图片翻译需要明确配置本地模型。
- 去码筛选与复筛沿用现有 v1–v4 配置单及其校验规则。dataset 必须引用应用已登记的数据集。CLI 不接受自定义模型文件路径。去码重绘使用 kind 为 llmchat-mosaic-redraw-test-plan、version 为 1 的计划，采用工程保存的重绘配置，可提供已登记的 dataset。
- Jasna 沿用 llmchat-jasna-presets v1。在界面导入只载入配置；IPC import 会根据显式选择创建待开始任务。传 -Selection keep 使用工程**已保存**的 Jasna 图片选择和轮次；传 -Selection replace 使用文件的 sampleSelection 和已登记数据集生成该任务的图片快照。两者都不写回界面草稿。未指定选择、没有图片或配置含不支持的路径/命令类选项会报错。

~~~json
{"kind":"llmchat-image-test-plan","version":1,"tasks":[{"name":"工程OCR","step":"recognize","source":"project","model":"","rounds":1,"lanes":1}]}
~~~

**协议与错误**

客户端也支持完整 JSON 字符串，包含正式工作流操作时由独立的正式处理器接管。

~~~powershell
$request = @{version=1; requestId=[guid]::NewGuid().ToString(); operation='results'; taskId=$task; runId=$run; offset=0; limit=10}
& $cli -ApplicationDirectory $installation -RequestJson ($request | ConvertTo-Json -Compress)
~~~

响应含 version、ok 和 data 或 error.code/error.message。客户端错误退出码为 2。APP_NOT_RUNNING 表示指定目录的应用未运行，ENDPOINT_UNAVAILABLE 表示启动中、旧版本或管道未连通，APP_STARTING 表示主窗口尚未就绪。NO_PROJECT、PROJECT_CHANGED、PROJECT_REQUIRED、MODEL_UNAVAILABLE、LOCAL_MODEL_REQUIRED、UNSUPPORTED_PLAN_VERSION、INVALID_PLAN、UNKNOWN_DATASET、QUEUE_PAUSING、RESULT_NOT_ARCHIVED 分别用于工程、模型、计划、队列和归档错误。读取超时后保留原请求 ID。NOT_SAVED 或 IMPORT_INCOMPLETE 时请核对队列和回执，勿换新 ID 盲目重复导入。

管道以当前 Windows 用户 SID 和安装目录区分实例，拒绝远程连接，ACL 仅授予该用户。客户端校验管道服务进程的 llmchat.exe 位置。传输格式为 4 字节小端长度 + UTF-8 JSON，收完响应发一个 ACK 字节，单帧上限 8 MiB。主窗口使用应用原有的工程选择、benchmarkRunner、断点和归档。导入回执单独按 requestId 保存，并在入队前分配稳定的归档 UUID。控制请求的重放缓存限当前主窗口会话。
