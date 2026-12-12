# Jasna 队列 API

通过主窗口的本机接口调用 `jasna` 模块。工作区在“记录与测试”窗口，标签未选中时也可调用。使用已有的官方程序、运行环境、授权和队列处理逻辑。仅执行普通文件处理，不启动性能测试、流媒体、模型下载或队列完成后的外部命令和关机操作。

## 查询和导入

```powershell
.\scripts\app-api.ps1 -Module jasna -Action describe
.\scripts\app-api.ps1 -Module jasna -Action config
.\scripts\app-api.ps1 -Module jasna -Action status
.\scripts\app-api.ps1 -Module jasna -Action import -ArgumentsJson '{"paths":["D:/media/a.png","D:/media/b.mp4"]}'
.\scripts\app-api.ps1 -Module jasna -Action queue -ArgumentsJson '{"offset":0,"limit":20}'
```

- `config` 返回官方程序、Python、输出和状态目录，以及模型、设备和常用图像参数。授权码及自定义命令不在响应中。
- `status` 返回忙碌及中止状态、当前任务编号、进度文字、条目总数和各状态计数。
- `import` 接受单个 `path` 或最多 500 个 `paths`，使用与页面相同的文件格式。先校验所有本机绝对路径，再加入队列。重复路径沿用已有条目，返回新增数量 `added` 和匹配的条目编号 `ids`。导入后不会自动开始。
- `queue` 支持 `id`、`state` 筛选，以及从 0 开始的 `offset` 和 1–200 的 `limit`，默认每次返回 50 条。状态包括 `queued`、`running`、`done`、`failed`、`stopped` 和 `skipped`。

## 运行、中止和结果

```powershell
.\scripts\app-api.ps1 -Module jasna -Action start -ArgumentsJson '{"ids":["条目编号"],"fileConflict":"auto_rename","outdatedProgress":"skip"}'
.\scripts\app-api.ps1 -Module jasna -Action status
.\scripts\app-api.ps1 -Module jasna -Action stop -ArgumentsJson '{"taskId":"任务编号"}'
.\scripts\app-api.ps1 -Module jasna -Action result -ArgumentsJson '{"id":"条目编号"}'
```

`start` 仅在程序与参数校验通过后提交，返回 `accepted`、`taskId` 和实际处理的条目编号 `ids`。不传 `ids` 时，按队列顺序处理待办、失败和已中止的文件。显式指定 `ids` 可以重新处理已完成的文件。请用真实编号替换示例中的占位文字。

接口任务的文件冲突策略 `fileConflict` 默认 `auto_rename`，也可指定 `skip` 或 `overwrite`。过时进度的处理策略 `outdatedProgress` 默认 `skip`，如需从头开始传 `start_over`。这两个参数仅对本次运行生效。输出目录沿用页面设置。

`stop` 只中止当前接口发起的队列任务。建议传 `taskId` 防止中止后续任务。收到请求后查看 `status`，待 `busy` 为假再启动下一批。

`result` 查询已结束的条目，筛选和分页参数与 `queue` 相同。按条目读取 `state`、`error`、`seconds`、`output`、`outputs` 和 `unchanged`。任务编号只用于控制运行，结果按条目编号查询。再次处理同一条目时以最新结果为准。
