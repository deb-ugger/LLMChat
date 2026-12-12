# 游戏翻译正式流程接口

全软件入口见[本机应用 API](app-api.md)。游戏工程可以通过 game.open 传入 path 打开。合并后的运行目标包括 text.translation、images.recognition、images.translation 和 mosaic.detect，保留每个子步骤的原始标识。普通出图 images.render 和 AI 重绘 images.redraw 可分别调用。可用目标以当前工程状态返回的 formal 为准。

Windows 客户端通过同用户、同安装目录的命名管道连接主窗口。软件需包含队列 IPC 和正式流程处理器。先打开游戏工程，查询软件返回的工程标识、步骤和可用操作。

```powershell
$status = (& .\scripts\formal-workflow.ps1 -Operation status | ConvertFrom-Json).data
$status.formal | Format-Table target,label,state,taskId,actions
$status.tests | Format-Table id,step,status
```

正式操作沿用工程当前的模型配置、所选内容和页面上的确认流程。运行命令会处理实际工程。示例中的步骤应从当前状态返回的列表选择。

```powershell
$scope = $status.project.scope
& .\scripts\formal-workflow.ps1 -Operation open -Scope $scope -Target view.text
# 查询到 text.translate 允许 start 后启动
& .\scripts\formal-workflow.ps1 -Operation start -Scope $scope -Target text.translate
$status = (& .\scripts\formal-workflow.ps1 -Operation status -Scope $scope | ConvertFrom-Json).data
$active = $status.formal | Where-Object { $_.target -eq 'text.translate' -and $_.state -eq 'running' }
if ($active) {
    & .\scripts\formal-workflow.ps1 -Operation pause -Scope $scope -Target $active.target -TaskId $active.taskId
}
# 状态显示 paused 且 actions 包含 resume 时可续跑
& .\scripts\formal-workflow.ps1 -Operation resume -Scope $scope -Target text.translate
& .\scripts\formal-workflow.ps1 -Operation results -Scope $scope
```

| 操作 | 含义 |
|---|---|
| `formal-capabilities` | 协议版本和支持的操作 |
| `formal-status` | 当前工程的正式步骤、操作能力、计数、运行标识和同工程测试进度 |
| `formal-open` | 调用工程内的步骤栏导航，打开文本、图片、去码、扫描或部署工作区 |
| `formal-start` | 以当前正式参数提交指定步骤 |
| `formal-pause` | 按步骤与运行标识请求停止，实际保存点由该流程决定 |
| `formal-resume` | 继续已有进度，沿用该步骤现有恢复逻辑 |
| `formal-results` | 默认最近 50 条正式归档，指定运行标识可按次查询。支持 `-Offset` 和 `-Limit`，每页最多 100 条 |

在 RPG Maker 等嵌入翻译工程中，`deployment.workflow` 的 `state` 和 `taskId` 对应最近一次一键运行。已完成的运行显示 `done`，即使关闭工程再打开也可以查询。是否可以重新执行以 `actions` 为准。新运行可用其 `taskId` 查询整次部署归档，应用到磁盘的具体文件可通过补丁或图片成品包收据核对。

返回 `accepted` 表示操作已交给页面执行。应继续查询状态和归档确认结果。启动、暂停及恢复支持 `-RequestId`，同一次操作重试时使用同一 UUID。主窗口保留最近 128 个操作回执。工程切换、运行标识失效、测试互斥、步骤尚未挂载和条件未满足分别返回错误码。可用步骤取决于引擎、资源和当前打开的工作区，暂停中的测试不会被正式操作恢复。

正式步骤包括资源扫描 `scan`、文本筛选与翻译 `text.*`、图片筛选、复筛、识字、翻译、复核和出图 `images.*`、打码筛选、复筛和重绘 `mosaic.*`，以及补丁生成与应用 `deployment.*`。运行 `deployment.workflow` 会执行工程配置的一键流程，可能写入游戏目录。Unity 工作区按步骤挂载，先使用 `formal-open` 选择相应的 `view.*`，再读取最新操作列表。工程原先需要人工确认的操作仍会在窗口中等待选择。
