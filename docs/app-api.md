# LLMChat 本机应用 API

桌面端运行后，在仓库根目录使用 PowerShell。客户端直接向主窗口的同用户命名管道发送 JSON。无需鼠标、键盘、截图服务、调试端口或另起 HTTP 服务。接口在应用内执行，并沿用所选模型、服务地址、网络设置和工程检查。调用在线模型会向已配置的供应商发送所选内容。

## 从这里开始

```powershell
$api = ".\scripts\app-api.ps1"
& $api
& $api -Module app -Action status
& $api -Module image -Action actions
& $api -Module image -Action describe
& $api -Module settings -Action status
& $api -Module game -Action open -ArgumentsJson '{"path":"D:/Games/Demo"}'
& $api -Module game -Action status
& $api -Module presets -Action list
```

默认为本仓库的 dist-portable。其他安装使用 `-ApplicationDirectory` 传入含 llmchat.exe 的目录。可用 `-ArgumentsFile` 传入 UTF-8 JSON 对象。脚本输出单个 JSON，失败时进程返回 2。应用尚未启动、工程尚未挂载和参数错误会分别报告。先查 `app.capabilities` 中的 modules 和 registered。模块首次使用时按需打开，工程内的命令还需要有效工程。查看动作统一使用 `actions`，带专门参数说明的模块还可使用 `describe`。

## 模块与操作

| 模块 | 动作及参数 |
|---|---|
| app | capabilities、status、open，传 page。页面名由 capabilities.pages 返回 |
| chat、speech、text | [会话与附件、语音任务、文本工程](app-api-tasks.md) |
| literature、image、redraw | [PDF、EPUB、图片识字翻译、风格重绘与工作流](app-api-media.md) |
| game | detect、open 传 path。detect 只列出资源，open 自动打开唯一结果。用 status 确认 project，recent 查询最近游戏，stop 停止目录检测，mode 切换 Unity 的 offline 或 runtime，self-check 自检，close 返回列表 |
| project | RPG Maker 与 WOLF 已打开工程的 status、plan、save、retry、close。操作前从 status 核对 path |
| presets、game-text | [配置单的预检与应用、选中条目、编辑译文、场景确认、导入与保存](app-api-game-text.md) |
| game-images | [图片分组、区域编辑、失败重试和加入 AI 重绘](app-api-game-images.md) |
| mosaic | status、list，传 offset 和 limit。修改传 status.path 作为 path。select 传 ids 和 checked，masks 传 id 和 boxes 数组，坐标顺序为左、上、右、下。每张图片用 save 或 discard，采用候选用 adopt，传 id、candidate 和 confirm=true |
| benchmark | status、open。[正式任务](formal-workflow-api.md)及[测试队列](benchmark-queue-api.md)继续使用原脚本 |
| training | datasets、data、import、copy、rename、remove、label、masks、environment、prepare、stop-prepare、start、status、stop、runs、result、model、enable、correct。数据集 id 取 datasets 的 workId 或 path。训练读取软件已有 Python 与环境设置 |
| jasna | [队列、方案和重绘](app-api-jasna.md)，首次调用打开记录与测试窗口 |
| settings | status、theme、update。theme 传 id，取 paper、mist、forest 或 ink。update 传需改动的设置字段，不支持直接改服务端口。禁止向日志打印凭证 |
| storage | status 可传 sizes=true，paths 传目录映射，cleanup 传 ids 和 confirm=true，按原存储规则安排清理 |
| models | list、status、start、stop、restart、idle、overrides、configure、ocr、ocr-install、ocr-remove。服务操作传 runtime，取 llama.cpp 或 ollama。idle 可传 seconds。configure 指定 llama.cpp 的 model，按需传 slots、contextPerSlot、imageMinTokens（视觉模型可选 512、768、1024）。省略保留当前设置，传 null 恢复通用设置或模型默认值。contextPerSlot 传 0 使用模型默认上下文。下次服务启动时生效 |
| stats | status、events、report、pricing、save-pricing、clear。report 传 from、to，可选 page、pageSize、groupBy。写入价格表和清空统计须 confirm=true |
| output | status 传 lines 和 legacy，export 返回日志字符串。响应过大时缩小读取范围 |
| downloads | status 获取下载及可用动作，pause、resume、cancel 和 delete 传 id。删除实际文件还须 confirm=true |
| help | list 读取帮助内容，status 返回页面名称，open、back 切换帮助页 |
| forms | 当前可见表单、弹窗、菜单及辅助窗口，见下节 |

## 从扫描到处理

```powershell
$state = (& .\scripts\formal-workflow.ps1 -Operation status | ConvertFrom-Json).data
$state.formal | Format-Table target,state,actions
& .\scripts\formal-workflow.ps1 -Operation start -Scope $state.project.scope -Target scan
```

等待扫描完成后通过 formal-open 或模块接口进入相应分支。用 `text.translation`、`images.recognition`、`images.translation`、`mosaic.detect` 运行合并步骤。出图可独立选择 `images.render` 和 `images.redraw`。请先查 actions 决定使用 start、resume 或 pause。暂停需携带当前 taskId。对话审批、危险操作与模型权限仍由原有业务规则决定。

## 表单和确认

业务 API 直接传路径、条目和任务编号。对于没有独立业务动作的窗口操作，可以请求表单描述并通过命令 ID 调用。无需屏幕坐标。forms.status 列出同一桌面实例内注册的应用窗口。forms.list 传 window、filter、offset、limit，默认 main，最大 250 项。弹窗打开时仅返回当前弹窗内可用控件。密码字段和凭证控件不参与枚举。窗口刷新、控件变更或打开新弹窗后，请重新读取 ID。

```powershell
& $api -Module forms -Action status
& $api -Module forms -Action list -ArgumentsJson '{"window":"main","filter":"取消"}'
```

`forms.invoke` 执行按钮，`forms.menu` 打开上下文菜单，`forms.set` 传 value 修改输入、选择或勾选。三者都需要对应的 window、id 和显式 confirm=true。如果按钮直接请求本机文件，可额外传 paths 数组，单选只传一项。文件选择只在当前调用栈内生效，异步操作使用相应业务 API。表单接口不能承接 Windows 自身提示框、外部程序或内嵌 DSH 的独立页面。请使用 chat 会话接口处理对话。普通表单命令不会注入任意脚本或转发任意 Tauri 命令。

## 协议与重试

传输沿用 test-queue.ps1 的端点校验、4 字节小端长度、UTF-8 JSON 与读取确认。请求和回复各不超过 8 MiB。下面的示例只查询状态。

```json
{"version":1,"requestId":"ac032697-e92d-4de8-9214-00e37b44f168","operation":"formal-app","module":"app","action":"status","args":{}}
```

读取 ok 和 data，错误在 error.code 与 error.message。accepted 只表示已提交，结果需另查 status 或 result。同一次写操作重试时，用 -RequestId 复用原始 UUID 和相同参数。重复编号对应不同参数会返回 REQUEST_CONFLICT。主窗口只记住最近 64 次变更请求，重启后不跨实例去重。过大响应不保留重放内容。出现 REQUEST_PENDING 时先查进度，切勿直接用新编号重复提交。主窗口不接受远程网络调用；能以同一 Windows 用户运行的本机程序有权请求这些操作。不要将管道桥接到公网。

## 回归检查

- `node frontend/scripts/app-pipe-check.mjs` 在 Windows 使用现有桌面二进制和本次前端创建独立测试目录，验证管道、模块、文件读写和游戏工程。不会更新用户便携版。
- `node frontend/scripts/app-commands-check.mjs` 覆盖参数、错误脱敏、模块登记、重复请求和冲突。
- `node frontend/scripts/app-forms-check.mjs` 使用无头浏览器测试表单控件。可用 GAME_FLOW_TEST_PLAYWRIGHT 和 GAME_FLOW_TEST_EXECUTABLE 指定本机依赖与浏览器路径。
